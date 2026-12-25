import { normalizeRelPath } from '../layout';
import {
  SyncError,
  type FetchLike,
  type ISyncStorageAdapter,
  type StorageListEntry,
  type StorageReadResult,
  type StorageTestResult,
  type SyncTargetConfig,
} from '../types';
import {
  fetchWithRateLimitRetry,
  formatHttpStorageError,
  toNetworkError,
  type RateLimitRetryOptions,
} from './errors';

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  return toHex(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
}

async function hmacSha256(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const raw = typeof key === 'string' ? enc.encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    raw as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(data)));
}

/** RFC 3986 URI encoding required by AWS Signature Version 4. */
function uriEncode(s: string, keepSlash = false): string {
  const encoded = encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return keepSlash ? encoded.replace(/%2F/g, '/') : encoded;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export interface SigV4Input {
  method: string;
  url: URL;
  headers: Record<string, string>;
  payloadHash: string;
  accessKey: string;
  secretKey: string;
  region: string;
  service?: string;
  now?: Date;
}

/**
 * Pure WebCrypto AWS Signature Version 4 signer.
 * Compatible with AWS S3, Cloudflare R2, Aliyun OSS, Tencent COS, and MinIO.
 */
export async function signSigV4(input: SigV4Input): Promise<Record<string, string>> {
  const service = input.service || 's3';
  const now = input.now || new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers)) {
    headers[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  }
  headers['host'] = input.url.host;
  headers['x-amz-date'] = amzDate;
  headers['x-amz-content-sha256'] = input.payloadHash;

  const sortedHeaderNames = Object.keys(headers).sort();
  const canonicalHeaders = sortedHeaderNames.map((n) => `${n}:${headers[n]}\n`).join('');
  const signedHeaders = sortedHeaderNames.join(';');

  const canonicalQuery = [...input.url.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonicalPath =
    input.url.pathname
      .split('/')
      .map((seg) => uriEncode(safeDecode(seg)))
      .join('/') || '/';

  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalPath,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${input.region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = await hmacSha256(`AWS4${input.secretKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, input.region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  headers['authorization'] =
    `AWS4-HMAC-SHA256 Credential=${input.accessKey}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return headers;
}

function parseEndpointUrl(rawEndpoint: string): URL | null {
  let ep = String(rawEndpoint || '').trim();
  if (!ep || ep.includes('<') || ep.includes('>')) return null;
  if (!/^https?:\/\//i.test(ep)) {
    ep = `https://${ep}`;
  }
  try {
    return new URL(ep);
  } catch {
    return null;
  }
}

function resolvePathStyle(target: SyncTargetConfig, endpoint: URL | null): boolean {
  if (typeof target.s3_force_path_style === 'boolean') {
    return target.s3_force_path_style;
  }
  if (!endpoint) return false;
  const host = endpoint.hostname.toLowerCase();
  const isIpOrLocal =
    host === 'localhost' ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    host.startsWith('[');
  const isPathStyleProvider =
    target.provider === 'r2' ||
    target.provider === 'minio' ||
    host.endsWith('.r2.cloudflarestorage.com');
  return isIpOrLocal || isPathStyleProvider;
}

export class S3CompatibleAdapter implements ISyncStorageAdapter {
  readonly targetId: string;
  readonly targetType = 's3' as const;
  private readonly name: string;
  private readonly endpoint: URL | null;
  private readonly region: string;
  private readonly bucket: string;
  private readonly prefix: string;
  private readonly accessKey: string;
  private readonly secretKey: string;
  private readonly pathStyle: boolean;
  private moveSupported = true;

  constructor(
    target: SyncTargetConfig,
    private readonly fetchFn: FetchLike,
    private readonly retry: RateLimitRetryOptions = {},
    private readonly nowFn: () => Date = () => new Date(),
  ) {
    this.targetId = target.id;
    this.name = target.name;
    this.endpoint = parseEndpointUrl(target.s3_endpoint || '');
    this.region = (target.s3_region || '').trim() || 'auto';
    this.bucket = (target.s3_bucket || '').trim();
    this.prefix = normalizeRelPath(target.s3_prefix || '');
    this.accessKey = (target.s3_access_key || '').trim();
    this.secretKey = (target.s3_secret_key || '').trim();
    this.pathStyle = resolvePathStyle(target, this.endpoint);
  }

  private assertConfigured(): URL {
    const prefix = this.name ? `[${this.name}] ` : '';
    if (!this.endpoint) {
      throw new SyncError({
        code: 'INVALID_CONFIG',
        message: `${prefix}S3 Endpoint 未配置或格式无效`,
        targetName: this.name,
      });
    }
    if (!this.bucket) {
      throw new SyncError({
        code: 'INVALID_CONFIG',
        message: `${prefix}S3 Bucket 存储桶名称未配置`,
        targetName: this.name,
      });
    }
    if (!this.accessKey || !this.secretKey) {
      throw new SyncError({
        code: 'INVALID_CONFIG',
        message: `${prefix}S3 AccessKey / SecretKey 未配置`,
        targetName: this.name,
      });
    }
    return this.endpoint;
  }

  private key(rel: string): string {
    const clean = normalizeRelPath(rel);
    return this.prefix ? (clean ? `${this.prefix}/${clean}` : this.prefix) : clean;
  }

  private buildUrl(objectKey: string, query = ''): URL {
    const endpoint = this.assertConfigured();
    const basePath = endpoint.pathname.replace(/\/+$/, '');
    const encKey = objectKey
      .split('/')
      .filter(Boolean)
      .map((seg) => uriEncode(seg))
      .join('/');

    let host = endpoint.host;
    let path: string;
    if (this.pathStyle) {
      path = `${basePath}/${uriEncode(this.bucket)}${encKey ? '/' + encKey : ''}`;
    } else {
      const bucketPrefix = `${this.bucket.toLowerCase()}.`;
      if (!host.toLowerCase().startsWith(bucketPrefix)) {
        host = `${this.bucket}.${host}`;
      }
      path = `${basePath}${encKey ? '/' + encKey : '/'}`;
    }
    return new URL(`${endpoint.protocol}//${host}${path}${query ? '?' + query : ''}`);
  }

  private async send(
    method: string,
    objectKey: string,
    opts: { query?: string; headers?: Record<string, string>; body?: Uint8Array } = {},
  ): Promise<Response> {
    const url = this.buildUrl(objectKey, opts.query);
    const body = opts.body;
    const payloadHash = await sha256Hex(body ?? '');

    // Re-sign on every attempt so retried 429/503 requests carry a fresh x-amz-date
    const executeSigned: FetchLike = async () => {
      const signedHeaders = await signSigV4({
        method,
        url,
        headers: opts.headers || {},
        payloadHash,
        accessKey: this.accessKey,
        secretKey: this.secretKey,
        region: this.region,
        now: this.nowFn(),
      });
      delete signedHeaders['host'];
      return this.fetchFn(url.toString(), {
        method,
        headers: signedHeaders,
        body: body as BodyInit | undefined,
        credentials: 'omit',
      });
    };

    try {
      return await fetchWithRateLimitRetry(executeSigned, url.toString(), undefined, this.retry);
    } catch (e) {
      throw toNetworkError(e, method, this.name);
    }
  }

  async testConnection(): Promise<StorageTestResult> {
    const start = Date.now();
    const probe = `.simple-sync-probe-${Date.now().toString(36)}.tmp`;
    try {
      const put = await this.send('PUT', this.key(probe), {
        headers: { 'Content-Type': 'text/plain' },
        body: enc.encode('ok'),
      });
      if (!put.ok) {
        throw await formatHttpStorageError(put, '写入测试', this.name);
      }
      const del = await this.send('DELETE', this.key(probe));
      if (!del.ok && del.status !== 404) {
        throw await formatHttpStorageError(del, '删除测试', this.name);
      }
      return {
        ok: true,
        latency_ms: Math.max(0, Date.now() - start),
        message: '连接成功，S3 对象存储读写权限正常',
      };
    } catch (e) {
      const err = e instanceof SyncError ? e : toNetworkError(e, '连接测试', this.name);
      return {
        ok: false,
        latency_ms: Math.max(0, Date.now() - start),
        message: err.message,
        status: err.status,
        error_code: err.code,
      };
    }
  }

  /** S3 object storage has a flat key namespace and does not require directory pre-creation. */
  async ensureDir(_relDir: string): Promise<void> {
    /* no-op */
  }

  async getFile(relPath: string): Promise<Uint8Array | null> {
    const res = await this.getFileConditional(relPath);
    return res.data;
  }

  async getFileConditional(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult> {
    const headers: Record<string, string> = {};
    if (ifNoneMatch) {
      headers['If-None-Match'] = ifNoneMatch;
    }
    const resp = await this.send('GET', this.key(relPath), { headers });
    if (resp.status === 304) {
      return {
        data: null,
        notModified: true,
        etag: resp.headers?.get?.('ETag') || ifNoneMatch,
      };
    }
    if (resp.status === 404) {
      return { data: null };
    }
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, '读取文件', this.name);
    }
    return {
      data: new Uint8Array(await resp.arrayBuffer()),
      etag: resp.headers?.get?.('ETag') || undefined,
    };
  }

  async putFile(
    relPath: string,
    data: Uint8Array,
    contentType = 'application/octet-stream',
  ): Promise<{ etag?: string }> {
    const resp = await this.send('PUT', this.key(relPath), {
      headers: { 'Content-Type': contentType },
      body: data,
    });
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, '写入文件', this.name);
    }
    return { etag: resp.headers?.get?.('ETag') || undefined };
  }

  async deleteFile(relPath: string): Promise<void> {
    const resp = await this.send('DELETE', this.key(relPath));
    if (!resp.ok && resp.status !== 404) {
      throw await formatHttpStorageError(resp, '删除文件', this.name);
    }
  }

  async moveFile(fromRelPath: string, toRelPath: string): Promise<boolean> {
    if (!this.moveSupported) return false;
    const fromClean = normalizeRelPath(fromRelPath);
    const toClean = normalizeRelPath(toRelPath);
    if (fromClean === toClean) return true;

    const fromKey = this.key(fromClean);
    const toKey = this.key(toClean);
    const encodedSourceKey = fromKey
      .split('/')
      .filter(Boolean)
      .map((seg) => uriEncode(seg))
      .join('/');
    const copySource = `/${uriEncode(this.bucket)}/${encodedSourceKey}`;

    const copy = await this.send('PUT', toKey, {
      headers: { 'x-amz-copy-source': copySource },
    });
    if (copy.status === 501 || copy.status === 405) {
      this.moveSupported = false;
      return false;
    }
    if (copy.status === 404) {
      return false;
    }
    if (!copy.ok) {
      throw await formatHttpStorageError(copy, '服务端复制文件', this.name);
    }
    // S3 CopyObject can occasionally return HTTP 200 with an <Error> XML payload on internal failure
    if (!copy.bodyUsed && typeof copy.text === 'function') {
      const copyBody = await copy.text();
      if (/<Error[\s>]/i.test(copyBody)) {
        return false;
      }
    }
    await this.deleteFile(fromClean);
    return true;
  }

  async listFiles(relDir = ''): Promise<StorageListEntry[]> {
    const dir = normalizeRelPath(relDir);
    const full = this.key(dir);
    const prefix = full ? `${full}/` : '';
    const out: StorageListEntry[] = [];
    let token = '';
    const stripLen = this.prefix ? this.prefix.length + 1 : 0;

    for (let page = 0; page < 100; page++) {
      const query = [
        'delimiter=%2F',
        'list-type=2',
        ...(token ? [`continuation-token=${uriEncode(token)}`] : []),
        `prefix=${uriEncode(prefix)}`,
      ].join('&');
      const resp = await this.send('GET', '', { query });
      if (!resp.ok) {
        throw await formatHttpStorageError(resp, '列出目录', this.name);
      }
      const xml = await resp.text();
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const rawKey = /<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1];
        if (!rawKey) continue;
        const decodedKey = unescapeXml(rawKey);
        if (decodedKey === prefix) continue;
        const rel = decodedKey.slice(stripLen);
        if (!rel) continue;
        out.push({
          path: rel,
          isDir: false,
          etag: /<ETag>([\s\S]*?)<\/ETag>/.exec(m[1])?.[1]?.replace(/&quot;/g, '"'),
          size: Number(/<Size>(\d+)<\/Size>/.exec(m[1])?.[1]) || 0,
          lastModified: /<LastModified>([\s\S]*?)<\/LastModified>/.exec(m[1])?.[1],
        });
      }
      for (const m of xml.matchAll(/<CommonPrefixes>\s*<Prefix>([\s\S]*?)<\/Prefix>/g)) {
        const rel = unescapeXml(m[1]).slice(stripLen).replace(/\/$/, '');
        if (rel) {
          out.push({ path: rel, isDir: true });
        }
      }
      const next = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1];
      if (/<IsTruncated>true<\/IsTruncated>/i.test(xml) && next) {
        token = unescapeXml(next);
      } else {
        break;
      }
    }
    return out;
  }
}

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}
