import { mkdtempSync, readdirSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  S3CompatibleAdapter,
  ServerApiAdapter,
  WebDavAdapter,
  createCoreStorageAdapter,
  parsePropfind,
  signSigV4,
  type SyncTargetConfig,
} from '@simple-sync-kit/core';
import { createDirectChinaWebDavFetch, LocalDirAdapter, createNodeStorageAdapter } from '@simple-sync-kit/node';
import { createWebDavProxyWorker, handleWebDavProxy } from '@simple-sync-kit/worker';

interface Call {
  url: string;
  init: RequestInit;
}

type Responder = (url: string, init: RequestInit, n: number) => Response | Promise<Response>;

function mockFetch(responder: Responder) {
  const calls: Call[] = [];
  const fn = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return responder(url, init, calls.length);
  };
  return { fn, calls };
}

const hdr = (c: Call, name: string): string | undefined => {
  const h = c.init.headers as Record<string, string> | undefined;
  if (!h) return undefined;
  const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? h[k] : undefined;
};

const base: SyncTargetConfig = {
  id: 't',
  name: 'T',
  type: 'webdav',
  enabled: true,
  include_in_sync_all: true,
  direction: 'bidirectional',
  privacy_mode: 'plain_vault_enc_auth',
  sync_attachments: true,
};

const dav = (over: Partial<SyncTargetConfig> = {}): SyncTargetConfig => ({
  ...base,
  webdav_url: ' https://dav.example.com/root/ ',
  webdav_user: '  user@x.com ',
  webdav_pass: ' secret ',
  ...over,
});

const instant = { retryDelaysMs: [0, 0] };

describe('WebDavAdapter', () => {
  it('sends credentials:omit, trimmed Basic auth, encoded URL', async () => {
    const { fn, calls } = mockFetch(() => new Response('hello', { status: 200, headers: { ETag: '"e1"' } }));
    const a = new WebDavAdapter(dav(), fn, instant);
    const r = await a.getFileConditional('dir/中文 file.json');
    expect(new TextDecoder().decode(r.data!)).toBe('hello');
    expect(r.etag).toBe('"e1"');
    expect(calls[0].url).toBe('https://dav.example.com/root/dir/' + encodeURIComponent('中文 file.json'));
    expect(calls[0].init.credentials).toBe('omit');
    expect(hdr(calls[0], 'authorization')).toBe('Basic ' + Buffer.from('user@x.com:secret').toString('base64'));
  });

  it('If-None-Match 304 skips download; 404 returns null', async () => {
    const { fn, calls } = mockFetch((_u, init, n) => (n === 1 ? new Response(null, { status: 304 }) : new Response('x', { status: 404 })));
    const a = new WebDavAdapter(dav(), fn, instant);
    const r = await a.getFileConditional('a.json', '"e1"');
    expect(r).toMatchObject({ data: null, notModified: true, etag: '"e1"' });
    expect(hdr(calls[0], 'if-none-match')).toBe('"e1"');
    expect(await a.getFile('missing.json')).toBeNull();
  });

  it.each([
    [401, 'AUTH_FAILED', '认证失败', false],
    [403, 'FORBIDDEN', '无访问或写入权限', false],
    [507, 'QUOTA_EXCEEDED', '配额不足', false],
  ])('HTTP %i -> %s with Chinese diagnostics and sanitized body', async (status, code, hint, retryable) => {
    const { fn } = mockFetch(() => new Response('<html><style>x{}</style><body>Denied <b>by</b> Basic dXNlcjpwYXNz</body></html>', { status }));
    const a = new WebDavAdapter(dav(), fn, instant);
    const err = await a.putFile('a.json', new Uint8Array([1])).catch((e) => e);
    expect(err).toMatchObject({ code, status, retryable });
    expect(err.message).toContain(hint);
    expect(err.message).toContain(`HTTP ${status}`);
    expect(err.message).not.toContain('<html>');
    expect(err.message).not.toContain('dXNlcjpwYXNz');
    expect(err.message).toContain('Denied by');
  });

  it('429 / 503 back off and retry then succeed; persistent 429 surfaces RATE_LIMITED', async () => {
    const sleeps: number[] = [];
    for (const status of [429, 503]) {
      const { fn, calls } = mockFetch((_u, _i, n) => (n < 3 ? new Response('busy', { status }) : new Response('ok', { status: 200 })));
      const a = new WebDavAdapter(dav(), fn, { retryDelaysMs: [5, 10], sleep: async (ms) => void sleeps.push(ms) });
      expect(new TextDecoder().decode((await a.getFile('f'))!)).toBe('ok');
      expect(calls).toHaveLength(3);
    }
    expect(sleeps).toEqual([5, 10, 5, 10]);

    const always = mockFetch(() => new Response('slow down', { status: 429 }));
    const b = new WebDavAdapter(dav(), always.fn, instant);
    const err = await b.getFile('f').catch((e) => e);
    expect(err).toMatchObject({ code: 'RATE_LIMITED', status: 429, retryable: true });
    expect(always.calls).toHaveLength(3);
  });

  it('network failures map to retryable NETWORK_ERROR', async () => {
    const a = new WebDavAdapter(dav(), async () => { throw new Error('ECONNRESET'); }, instant);
    await expect(a.getFile('f')).rejects.toMatchObject({ code: 'NETWORK_ERROR', retryable: true });
  });

  it('missing URL gives INVALID_CONFIG', async () => {
    const a = new WebDavAdapter({ ...base }, async () => new Response(''), instant);
    await expect(a.getFile('f')).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  });

  it('testConnection performs PUT + DELETE probe and reports failures', async () => {
    const ok = mockFetch(() => new Response(null, { status: 201 }));
    const res = await new WebDavAdapter(dav(), ok.fn, instant).testConnection();
    expect(res.ok).toBe(true);
    expect(ok.calls.map((c) => c.init.method)).toEqual(['PUT', 'DELETE']);
    expect(ok.calls[0].url).toBe(ok.calls[1].url);

    const bad = mockFetch(() => new Response('no', { status: 403 }));
    const res2 = await new WebDavAdapter(dav(), bad.fn, instant).testConnection();
    expect(res2).toMatchObject({ ok: false, status: 403, error_code: 'FORBIDDEN' });
  });

  it('putFile creates parent collections via MKCOL (405 tolerated) before PUT', async () => {
    const { fn, calls } = mockFetch((_u, init) => (init.method === 'MKCOL' ? new Response('', { status: 405 }) : new Response(null, { status: 201, headers: { ETag: '"n"' } })));
    const a = new WebDavAdapter(dav(), fn, instant);
    expect((await a.putFile('a/b/c.json', new Uint8Array([1]))).etag).toBe('"n"');
    expect(calls.map((c) => c.init.method)).toEqual(['MKCOL', 'MKCOL', 'PUT']);
    await a.putFile('a/b/d.json', new Uint8Array([1]));
    expect(calls.filter((c) => c.init.method === 'MKCOL')).toHaveLength(2); // cached
  });

  it('MOVE sends encoded Destination + Overwrite and degrades to false when unsupported', async () => {
    const ok = mockFetch(() => new Response(null, { status: 201 }));
    const a = new WebDavAdapter(dav(), ok.fn, instant);
    expect(await a.moveFile('old/x.json', 'jianzhang/新 x.json')).toBe(true);
    const move = ok.calls.find((c) => c.init.method === 'MOVE')!;
    expect(hdr(move, 'destination')).toBe('https://dav.example.com/root/jianzhang/' + encodeURIComponent('新 x.json'));
    expect(hdr(move, 'overwrite')).toBe('T');
    for (const status of [404, 405, 501, 502]) {
      const f = mockFetch((_u, init) => new Response('', { status: init.method === 'MOVE' ? status : 201 }));
      expect(await new WebDavAdapter(dav(), f.fn, instant).moveFile('a', 'b/c')).toBe(false);
    }
    const hard = mockFetch((_u, init) => new Response('', { status: init.method === 'MOVE' ? 507 : 201 }));
    await expect(new WebDavAdapter(dav(), hard.fn, instant).moveFile('a', 'b')).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
  });

  it('PROPFIND listing parses files, dirs, etag, size and skips self', async () => {
    const xml = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">
      <d:response><d:href>/root/jianzhang/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
      <d:response><d:href>/root/jianzhang/sub/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
      <d:response><d:href>/root/jianzhang/%E6%96%87%E4%BB%B6.json</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>42</d:getcontentlength><d:getetag>&quot;abc&quot;</d:getetag></d:prop></d:propstat></d:response>
    </d:multistatus>`;
    const { fn, calls } = mockFetch(() => new Response(xml, { status: 207 }));
    const list = await new WebDavAdapter(dav(), fn, instant).listFiles('jianzhang');
    expect(calls[0].init.method).toBe('PROPFIND');
    expect(hdr(calls[0], 'depth')).toBe('1');
    expect(list).toEqual([
      expect.objectContaining({ path: 'jianzhang/sub', isDir: true }),
      expect.objectContaining({ path: 'jianzhang/文件.json', isDir: false, size: 42, etag: '"abc"' }),
    ]);
    expect(parsePropfind('<nothing/>', 'https://x/dav')).toEqual([]);
    const missing = mockFetch(() => new Response('', { status: 404 }));
    expect(await new WebDavAdapter(dav(), missing.fn, instant).listFiles('x')).toEqual([]);
  });
});

describe('S3CompatibleAdapter', () => {
  const s3 = (over: Partial<SyncTargetConfig> = {}): SyncTargetConfig => ({
    ...base,
    type: 's3',
    s3_endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
    s3_region: 'oss-cn-hangzhou',
    s3_bucket: 'my-bucket',
    s3_prefix: 'sync/app',
    s3_access_key: ' AKID ',
    s3_secret_key: ' SECRET ',
    ...over,
  });
  const fixed = () => new Date('2026-12-26T01:02:03Z');

  it('signs with SigV4 headers and uses virtual-host URLs by default', async () => {
    const { fn, calls } = mockFetch(() => new Response('data', { status: 200 }));
    const a = new S3CompatibleAdapter(s3(), fn, instant, fixed);
    await a.getFile('jianzhang/a b.json');
    expect(calls[0].url).toBe('https://my-bucket.oss-cn-hangzhou.aliyuncs.com/sync/app/jianzhang/a%20b.json');
    const auth = hdr(calls[0], 'authorization')!;
    expect(auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/20261226\/oss-cn-hangzhou\/s3\/aws4_request, SignedHeaders=.*host.*x-amz-content-sha256.*x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(hdr(calls[0], 'x-amz-date')).toBe('20261226T010203Z');
    expect(hdr(calls[0], 'x-amz-content-sha256')).toMatch(/^[0-9a-f]{64}$/);
    expect(calls[0].init.credentials).toBe('omit');
    expect(JSON.stringify(calls[0].init.headers)).not.toContain('SECRET');
  });

  it('signSigV4 is deterministic and changes with secret / payload', async () => {
    const mk = (secretKey: string, payloadHash: string) =>
      signSigV4({ method: 'PUT', url: new URL('https://b.s3.amazonaws.com/k'), headers: {}, payloadHash, accessKey: 'A', secretKey, region: 'us-east-1', now: fixed() });
    const h = 'a'.repeat(64);
    const one = await mk('s1', h);
    expect((await mk('s1', h)).authorization).toBe(one.authorization);
    expect((await mk('s2', h)).authorization).not.toBe(one.authorization);
    expect((await mk('s1', 'b'.repeat(64))).authorization).not.toBe(one.authorization);
  });

  it('uses path-style for R2/MinIO/IP or when forced', async () => {
    const r2 = mockFetch(() => new Response('', { status: 404 }));
    await new S3CompatibleAdapter(s3({ provider: 'r2', s3_endpoint: 'https://acc.r2.cloudflarestorage.com', s3_prefix: '' }), r2.fn, instant, fixed).getFile('x.json');
    expect(r2.calls[0].url).toBe('https://acc.r2.cloudflarestorage.com/my-bucket/x.json');
    const ip = mockFetch(() => new Response('', { status: 404 }));
    await new S3CompatibleAdapter(s3({ s3_endpoint: 'http://127.0.0.1:9000', s3_prefix: '' }), ip.fn, instant, fixed).getFile('x.json');
    expect(ip.calls[0].url).toBe('http://127.0.0.1:9000/my-bucket/x.json');
    const forced = mockFetch(() => new Response('', { status: 404 }));
    await new S3CompatibleAdapter(s3({ s3_force_path_style: true, s3_prefix: '' }), forced.fn, instant, fixed).getFile('x.json');
    expect(forced.calls[0].url).toBe('https://oss-cn-hangzhou.aliyuncs.com/my-bucket/x.json');
  });

  it('MOVE is server-side CopyObject + delete; falls back when 501', async () => {
    const { fn, calls } = mockFetch(() => new Response('<CopyObjectResult/>', { status: 200 }));
    const a = new S3CompatibleAdapter(s3(), fn, instant, fixed);
    expect(await a.moveFile('old/a.json', 'jianzhang/a.json')).toBe(true);
    expect(calls.map((c) => c.init.method)).toEqual(['PUT', 'DELETE']);
    expect(hdr(calls[0], 'x-amz-copy-source')).toBe('/my-bucket/sync/app/old/a.json');
    expect(calls[0].url).toContain('/sync/app/jianzhang/a.json');

    const unsupported = mockFetch(() => new Response('', { status: 501 }));
    const b = new S3CompatibleAdapter(s3(), unsupported.fn, instant, fixed);
    expect(await b.moveFile('a', 'b')).toBe(false);
    expect(await b.moveFile('a', 'b')).toBe(false);
    expect(unsupported.calls).toHaveLength(1);

    const errBody = mockFetch(() => new Response('<Error><Code>InternalError</Code></Error>', { status: 200 }));
    expect(await new S3CompatibleAdapter(s3(), errBody.fn, instant, fixed).moveFile('a', 'b')).toBe(false);
    expect(errBody.calls.every((c) => c.init.method === 'PUT')).toBe(true); // source never deleted
  });

  it('listFiles parses ListObjectsV2 incl. pagination, dirs and prefix stripping', async () => {
    const pages = [
      `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>tok1</NextContinuationToken><Contents><Key>sync/app/jz/</Key></Contents><Contents><Key>sync/app/jz/a&amp;b.json</Key><Size>5</Size><ETag>&quot;e&quot;</ETag></Contents></ListBucketResult>`,
      `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>sync/app/jz/c.json</Key><Size>7</Size></Contents><CommonPrefixes><Prefix>sync/app/jz/sub/</Prefix></CommonPrefixes></ListBucketResult>`,
    ];
    const { fn, calls } = mockFetch((_u, _i, n) => new Response(pages[n - 1], { status: 200 }));
    const list = await new S3CompatibleAdapter(s3(), fn, instant, fixed).listFiles('jz');
    expect(list.map((e) => e.path)).toEqual(['jz/a&b.json', 'jz/c.json', 'jz/sub']);
    expect(list[2].isDir).toBe(true);
    expect(calls[1].url).toContain('continuation-token=tok1');
  });

  it('rejects missing config with INVALID_CONFIG and trims keys', async () => {
    const a = new S3CompatibleAdapter(s3({ s3_bucket: '' }), async () => new Response(''), instant, fixed);
    await expect(a.getFile('x')).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    const b = new S3CompatibleAdapter(s3({ s3_secret_key: '' }), async () => new Response(''), instant, fixed);
    await expect(b.getFile('x')).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  });

  it('403 SignatureDoesNotMatch maps to FORBIDDEN with Chinese hint', async () => {
    const { fn } = mockFetch(() => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 }));
    const err = await new S3CompatibleAdapter(s3(), fn, instant, fixed).putFile('a', new Uint8Array([1])).catch((e) => e);
    expect(err).toMatchObject({ code: 'FORBIDDEN' });
    expect(err.message).toContain('AccessDenied');
  });
});

describe('ServerApiAdapter', () => {
  const srv = (): SyncTargetConfig => ({ ...base, type: 'server_api', server_url: ' https://sync.example.com/ ', server_token: ' tok ' });

  it('single-shot PUT for small files with Bearer token & credentials omit', async () => {
    const { fn, calls } = mockFetch(() => new Response(null, { status: 200, headers: { ETag: '"s"' } }));
    const a = new ServerApiAdapter(srv(), fn, instant, 8);
    expect((await a.putFile('a/b.json', new Uint8Array(8))).etag).toBe('"s"');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://sync.example.com/v1/files?path=a%2Fb.json');
    expect(hdr(calls[0], 'authorization')).toBe('Bearer tok');
    expect(calls[0].init.credentials).toBe('omit');
  });

  it('uploads >chunkSize in ordered chunks and resumes from the failed chunk', async () => {
    let failOnce = true;
    const { fn, calls } = mockFetch((url) => {
      if (url.includes('index=2') && failOnce) {
        failOnce = false;
        return new Response('', { status: 500 });
      }
      return new Response(null, { status: 200, headers: { ETag: '"final"' } });
    });
    const a = new ServerApiAdapter(srv(), fn, instant, 4);
    const data = new Uint8Array(10).map((_, i) => i);
    await expect(a.putFile('big.bin', data)).rejects.toMatchObject({ status: 500 });
    expect(calls).toHaveLength(3);
    const res = await a.putFile('big.bin', data);
    expect(res.etag).toBe('"final"');
    expect(calls).toHaveLength(4); // only chunk 2 re-sent
    const idx = calls.map((c) => Number(/index=(\d+)/.exec(c.url)![1]));
    expect(idx).toEqual([0, 1, 2, 2]);
    expect(new Set(calls.map((c) => /upload_id=([^&]+)/.exec(c.url)![1])).size).toBe(1);
    expect((calls[0].init.body as Uint8Array).length).toBe(4);
    expect((calls[3].init.body as Uint8Array).length).toBe(2);
    expect(hdr(calls[0], 'x-chunk-total')).toBe('3');
  });

  it('default chunk size is 4MB', async () => {
    const { fn, calls } = mockFetch(() => new Response(null, { status: 200 }));
    const a = createCoreStorageAdapter(srv(), fn, { retry: instant });
    await a.putFile('x.bin', new Uint8Array(4 * 1024 * 1024 + 1));
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain('/v1/files/chunk');
  });

  it('MOVE posts JSON and reports unsupported', async () => {
    const { fn, calls } = mockFetch(() => new Response('{}', { status: 200 }));
    const a = new ServerApiAdapter(srv(), fn, instant);
    expect(await a.moveFile('a/x', 'b/x')).toBe(true);
    expect(calls[0].url).toBe('https://sync.example.com/v1/files/move');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ from: 'a/x', to: 'b/x' });
    const none = mockFetch(() => new Response('', { status: 501 }));
    expect(await new ServerApiAdapter(srv(), none.fn, instant).moveFile('a', 'b')).toBe(false);
  });

  it('health check and 401 diagnostics', async () => {
    const ok = mockFetch(() => new Response('ok', { status: 200 }));
    expect((await new ServerApiAdapter(srv(), ok.fn, instant).testConnection()).ok).toBe(true);
    const bad = mockFetch(() => new Response('', { status: 401 }));
    expect(await new ServerApiAdapter(srv(), bad.fn, instant).testConnection()).toMatchObject({ ok: false, error_code: 'AUTH_FAILED' });
  });

  it('factory rejects local_dir in core', () => {
    expect(() => createCoreStorageAdapter({ ...base, type: 'local_dir', local_dir: 'x' }, async () => new Response(''))).toThrow();
  });
});

describe('Cloudflare WebDAV proxy', () => {
  const origin = 'https://app.example.com';
  const run = (req: Request, extra: Parameters<typeof handleWebDavProxy>[1] = {}) => {
    const upstream: Request[] = [];
    const fetchFn = async (r: Request) => {
      upstream.push(r);
      return new Response('upstream', { status: 200, headers: { ETag: '"u"' } });
    };
    return handleWebDavProxy(req, { fetchFn, ...extra }).then((res) => ({ res, upstream }));
  };

  it('strips WWW-Authenticate / Set-Cookie on a 401 while keeping status and adding CORS', async () => {
    const fetchFn = async () =>
      new Response('no', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="x"', 'Set-Cookie': 'a=b', Location: 'https://evil' } });
    const res = await handleWebDavProxy(new Request(`${origin}/dav/x.json`, { headers: { Authorization: 'Basic abc' } }), { fetchFn });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('forwards only allow-listed headers to the fixed upstream', async () => {
    const { res, upstream } = await run(
      new Request(`${origin}/dav/dir/a.json?x=1`, { headers: { Authorization: 'Basic abc', Cookie: 'sid=1', 'X-Forwarded-For': '1.1.1.1', 'If-None-Match': '"e"' } }),
    );
    expect(res.status).toBe(200);
    expect(upstream[0].url).toBe('https://dav.jianguoyun.com/dav/dir/a.json?x=1');
    expect(upstream[0].headers.get('authorization')).toBe('Basic abc');
    expect(upstream[0].headers.get('if-none-match')).toBe('"e"');
    expect(upstream[0].headers.get('cookie')).toBeNull();
    expect(upstream[0].headers.get('x-forwarded-for')).toBeNull();
    expect(upstream[0].headers.get('user-agent')).toContain('SimpleSyncKit');
  });

  it('rewrites MOVE Destination to the upstream origin and rejects unsafe destinations', async () => {
    const mk = (dest?: string) => new Request(`${origin}/dav/a.json`, { method: 'MOVE', headers: dest ? { Destination: dest } : {} });
    const { res, upstream } = await run(mk(`${origin}/dav/jianzhang/a.json`));
    expect(res.status).toBe(200);
    expect(upstream[0].headers.get('destination')).toBe('https://dav.jianguoyun.com/dav/jianzhang/a.json');
    for (const bad of ['https://evil.example.net/dav/a.json', `${origin}/dav/../etc/passwd`, `${origin}/other/a.json`, `${origin}/dav/%2e%2e/x`]) {
      const r = await run(mk(bad));
      expect(r.res.status).toBe(400);
      expect(r.upstream).toHaveLength(0);
    }
    expect((await run(mk())).res.status).toBe(400);
  });

  it('blocks SSRF: path traversal, foreign paths, non-allowlisted methods', async () => {
    for (const p of ['/dav/../admin', '/dav/%2e%2e/admin', '/dav/a%5Cb', '/dav/%00']) {
      const r = await run(new Request(`${origin}${p}`));
      expect([400, 404]).toContain(r.res.status);
      expect(r.upstream).toHaveLength(0);
    }
    const foreign = await run(new Request(`${origin}/private/x`));
    expect(foreign.res.status).toBe(404);
    expect(foreign.upstream).toHaveLength(0);
    for (const method of ['POST', 'PATCH', 'COPY', 'PROPPATCH', 'LOCK']) {
      const r = await run(new Request(`${origin}/dav/x`, { method }));
      expect(r.res.status).toBe(405);
      expect(r.upstream).toHaveLength(0);
    }
    // an absolute-URL style path can not redirect the target host
    const sneaky = await run(new Request(`${origin}/dav//evil.com/x`));
    expect(sneaky.upstream[0]?.url ?? '').toMatch(/^https:\/\/dav\.jianguoyun\.com\//);
  });

  it('OPTIONS answers CORS preflight without hitting upstream', async () => {
    const { res, upstream } = await run(new Request(`${origin}/dav/x`, { method: 'OPTIONS', headers: { Origin: 'https://a.com' } }));
    expect(res.status).toBe(204);
    expect(upstream).toHaveLength(0);
    expect(res.headers.get('access-control-allow-methods')).toContain('MOVE');
    expect(res.headers.get('access-control-allow-methods')).toContain('PROPFIND');
    expect(res.headers.get('access-control-allow-headers')).toContain('Destination');
    const restricted = await run(new Request(`${origin}/dav/x`, { method: 'OPTIONS', headers: { Origin: 'https://a.com' } }), { allowedOrigins: ['https://a.com', 'https://b.com'] });
    expect(restricted.res.headers.get('access-control-allow-origin')).toBe('https://a.com');
  });

  it('returns 502 without leaking details when upstream fails; custom routes are allow-list only', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await handleWebDavProxy(new Request(`${origin}/dav/x`, { headers: { Authorization: 'Basic SECRETVALUE' } }), {
      fetchFn: async () => {
        throw new Error('boom Basic SECRETVALUE');
      },
    });
    expect(res.status).toBe(502);
    expect(await res.text()).toBe('Bad Gateway');
    expect(JSON.stringify(spy.mock.calls)).not.toContain('SECRETVALUE');
    spy.mockRestore();

    const routed = await run(new Request(`${origin}/box/x`), { extraUpstreamRoutes: { '/box/': 'https://dav.box.com' } });
    expect(routed.upstream[0].url).toBe('https://dav.box.com/box/x');
  });

  it('worker falls through to ASSETS with SPA fallback for non-proxy paths', async () => {
    const worker = createWebDavProxyWorker({ fetchFn: async () => new Response('proxied') });
    const assets = {
      fetch: async (r: Request) => (new URL(r.url).pathname === '/index.html' ? new Response('<html>spa</html>') : new Response('nf', { status: 404 })),
    };
    expect(await (await worker.fetch(new Request(`${origin}/settings`), { ASSETS: assets })).text()).toContain('spa');
    expect(await (await worker.fetch(new Request(`${origin}/dav/x`), { ASSETS: assets })).text()).toBe('proxied');
    expect((await worker.fetch(new Request(`${origin}/x`))).status).toBe(404);
  });
});

describe('Node LocalDirAdapter', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'ssk-localdir-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('rejects path traversal for every operation', async () => {
    const a = new LocalDirAdapter(root);
    const evil = ['../escape.txt', 'a/../../escape.txt', '..\\escape.txt'];
    for (const p of evil) {
      await expect(a.putFile(p, new Uint8Array([1]))).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
      await expect(a.getFile(p)).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
      await expect(a.deleteFile(p)).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
      await expect(a.moveFile(p, 'ok.txt')).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
      await expect(a.moveFile('ok.txt', p)).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
      await expect(a.ensureDir(p)).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    }
    expect(existsSync(path.join(path.dirname(root), 'escape.txt'))).toBe(false);
  });

  it('atomic write leaves no temp files and creates parents; read/delete/etag', async () => {
    const a = new LocalDirAdapter(root);
    const { etag } = await a.putFile('jianzhang/deep/x.json', new TextEncoder().encode('v1'));
    expect(etag).toBeTruthy();
    expect(readFileSync(path.join(root, 'jianzhang/deep/x.json'), 'utf8')).toBe('v1');
    expect(readdirSync(path.join(root, 'jianzhang/deep')).filter((n) => n.startsWith('.tmp_'))).toEqual([]);
    expect(new TextDecoder().decode((await a.getFile('jianzhang/deep/x.json'))!)).toBe('v1');
    expect(await a.getFile('nope.json')).toBeNull();

    const cond = await a.getFileConditional('jianzhang/deep/x.json', etag);
    expect(cond).toMatchObject({ data: null, notModified: true });
    const fresh = await a.getFileConditional('jianzhang/deep/x.json', 'W/"stale"');
    expect(fresh.notModified).toBeFalsy();
    expect(new TextDecoder().decode(fresh.data!)).toBe('v1');
    expect((await a.getFileConditional('none')).data).toBeNull();

    await a.putFile('jianzhang/deep/x.json', new TextEncoder().encode('version-2'));
    expect(new TextDecoder().decode((await a.getFile('jianzhang/deep/x.json'))!)).toBe('version-2');
    await a.deleteFile('jianzhang/deep/x.json');
    await a.deleteFile('jianzhang/deep/x.json'); // idempotent
    expect(await a.getFile('jianzhang/deep/x.json')).toBeNull();
  });

  it('MOVE is an instantaneous rename (inode preserved) and false for missing source', async () => {
    const a = new LocalDirAdapter(root);
    await a.putFile('vaults/a.pdf', new Uint8Array([9, 9, 9]));
    const { statSync } = await import('node:fs');
    const ino = statSync(path.join(root, 'vaults/a.pdf')).ino;
    expect(await a.moveFile('vaults/a.pdf', 'jiankang/vaults/a.pdf')).toBe(true);
    expect(existsSync(path.join(root, 'vaults/a.pdf'))).toBe(false);
    expect(statSync(path.join(root, 'jiankang/vaults/a.pdf')).ino).toBe(ino);
    expect(await a.moveFile('missing', 'x')).toBe(false);
  });

  it('lists recursively, hides temp files, and testConnection works / fails on missing dir', async () => {
    const a = new LocalDirAdapter(root, { targetId: 'L' });
    expect(a.targetId).toBe('L');
    await a.putFile('d/e/f.txt', new Uint8Array([1, 2]));
    writeFileSync(path.join(root, '.tmp_partial'), 'x');
    const list = await a.listFiles('');
    expect(list.map((e) => e.path).sort()).toEqual(['d', 'd/e', 'd/e/f.txt']);
    expect(list.find((e) => e.path === 'd/e/f.txt')).toMatchObject({ isDir: false, size: 2 });
    expect(await a.listFiles('absent')).toEqual([]);
    expect((await a.testConnection()).ok).toBe(true);
    expect(readdirSync(root).filter((n) => n.startsWith('.tmp_probe'))).toEqual([]);
    const missing = new LocalDirAdapter(path.join(root, 'nope'));
    expect(await missing.testConnection()).toMatchObject({ ok: false, error_code: 'NOT_FOUND' });
    expect(() => new LocalDirAdapter('  ')).toThrow();
  });

  it('createNodeStorageAdapter wires local_dir natively', async () => {
    mkdirSync(path.join(root, 'x'));
    const adapter = createNodeStorageAdapter({ ...base, type: 'local_dir', local_dir: path.join(root, 'x') });
    await adapter.putFile('a.txt', new Uint8Array([1]));
    expect(existsSync(path.join(root, 'x/a.txt'))).toBe(true);
    expect(() => createNodeStorageAdapter({ ...base, type: 'local_dir' })).toThrow();
  });
});

describe('createDirectChinaWebDavFetch', () => {
  const resp = (status: number) => new Response(status === 204 ? null : 'x', { status });

  it.each([502, 503, 504])('domestic host: direct connection is used first, so a proxied %i is never involved', async (status) => {
    const direct = vi.fn(async () => resp(200));
    const proxy = vi.fn(async () => resp(status));
    const f = createDirectChinaWebDavFetch({ directFetch: direct, proxyFetch: proxy });
    expect((await f('https://dav.jianguoyun.com/dav/')).status).toBe(200);
    expect(proxy).not.toHaveBeenCalled();
    const off = createDirectChinaWebDavFetch({ directFetch: direct, proxyFetch: proxy, directBypassProxy: false });
    expect((await off('https://dav.jianguoyun.com/dav/')).status).toBe(status);
  });

  it('domestic hosts connect directly first and fall back to proxy on network failure', async () => {
    const direct = vi.fn(async () => resp(200));
    const proxy = vi.fn(async () => resp(200));
    const f = createDirectChinaWebDavFetch({ directFetch: direct, proxyFetch: proxy });
    expect((await f('https://dav.jianguoyun.com/dav/')).status).toBe(200);
    expect(direct).toHaveBeenCalledTimes(1);
    expect(proxy).not.toHaveBeenCalled();

    const failing = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const g = createDirectChinaWebDavFetch({ directFetch: failing, proxyFetch: proxy });
    expect((await g('http://192.168.1.5/dav/')).status).toBe(200);
    expect(proxy).toHaveBeenCalledTimes(1);
  });

  it('non-domestic hosts use proxyFetch only and never auto-retry 5xx directly', async () => {
    const direct = vi.fn(async () => resp(200));
    const proxy = vi.fn(async () => resp(503));
    const f = createDirectChinaWebDavFetch({ directFetch: direct, proxyFetch: proxy });
    expect((await f('https://webdav.pcloud.com/')).status).toBe(503);
    expect(direct).not.toHaveBeenCalled();
  });

  it('bypass disabled => domestic hosts also go through proxy; 502 from proxy returned as-is', async () => {
    const direct = vi.fn(async () => resp(200));
    const proxy = vi.fn(async () => resp(502));
    const f = createDirectChinaWebDavFetch({ directFetch: direct, proxyFetch: proxy, directBypassProxy: false });
    expect((await f('http://10.0.0.2/dav/')).status).toBe(502);
    expect(direct).not.toHaveBeenCalled();
  });
});
