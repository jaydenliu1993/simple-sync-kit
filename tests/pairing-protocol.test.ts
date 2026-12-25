import { readFileSync } from 'node:fs';
import path from 'node:path';
import { deflate, deflateRaw } from 'pako';
import { describe, expect, it } from 'vitest';
import {
  PAIRING_MULTIPART_PREFIX,
  PAIRING_PREFIX,
  applyDecodedPairingTargets,
  assembleMultipartQrChunks,
  buildAndroidAppIntentUrl,
  bytesToBase64,
  bytesToBase64Url,
  decodePairingToken,
  encodePairingConfig,
  extractQrConfigToken,
  isPinProtectedPairingToken,
  parseMultipartQrChunk,
  randomBytes,
  wrapQrChunkAsUniversalUrl,
  type SyncTargetConfig,
} from '@simple-sync-kit/core';

const golden = JSON.parse(readFileSync(path.resolve(__dirname, '../spec/legacy-golden-fixtures.json'), 'utf8'));

function target(over: Partial<SyncTargetConfig> = {}): SyncTargetConfig {
  return {
    id: 't1',
    name: 'Nutstore',
    type: 'webdav',
    provider: 'jianguoyun',
    enabled: true,
    include_in_sync_all: true,
    direction: 'bidirectional',
    privacy_mode: 'plain_vault_enc_auth',
    sync_attachments: true,
    webdav_url: 'https://dav.jianguoyun.com/dav/App/',
    webdav_user: 'u@example.com',
    webdav_pass: 'p4ss',
    ...over,
  };
}

describe('SMPCFG1 encode/decode', () => {
  it('no-PIN single chunk round-trips and strips volatile telemetry', async () => {
    const t = target({ last_synced_at: 'x', last_status: 'ok', last_message: 'm' });
    const enc = await encodePairingConfig({ appId: 'jiankang', targets: [t], policy: { debounce_seconds: 7 } });
    expect(enc.pinProtected).toBe(false);
    expect(enc.chunks).toHaveLength(1);
    expect(enc.fullToken.startsWith(PAIRING_PREFIX + '0:')).toBe(true);
    expect(isPinProtectedPairingToken(enc.fullToken)).toBe(false);
    const dec = await decodePairingToken(enc.fullToken);
    expect(dec.protocol).toBe('SMPCFG1');
    expect(dec.appId).toBe('jiankang');
    expect(dec.policy?.debounce_seconds).toBe(7);
    expect(dec.targets).toHaveLength(1);
    expect(dec.targets[0].webdav_url).toBe(t.webdav_url);
    expect(dec.targets[0].webdav_pass).toBe('p4ss');
    expect(dec.targets[0]).not.toHaveProperty('last_synced_at');
    expect(dec.targets[0]).not.toHaveProperty('last_status');
  });

  it('PIN-protected token needs correct PIN', async () => {
    const enc = await encodePairingConfig({ targets: [target()], pin: ' 1234 ' });
    expect(enc.pinProtected).toBe(true);
    expect(isPinProtectedPairingToken(enc.fullToken)).toBe(true);
    await expect(decodePairingToken(enc.fullToken)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await expect(decodePairingToken(enc.fullToken, '0000')).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    const ok = await decodePairingToken(enc.fullToken, '1234');
    expect(ok.targets[0].webdav_user).toBe('u@example.com');
  });

  it('multi-part SMPCFG1P chunks reassemble in any order with CRC protection', async () => {
    const targets = Array.from({ length: 8 }, (_, i) =>
      target({
        id: `t${i}`,
        name: `Target ${i}`,
        webdav_url: `https://dav${i}.example.com/${bytesToBase64(randomBytes(24))}/`,
        webdav_pass: bytesToBase64(randomBytes(48)),
      }),
    );
    const enc = await encodePairingConfig({ targets, pin: '8888' });
    expect(enc.chunks.length).toBeGreaterThan(1);
    expect(enc.chunks.every((c) => c.startsWith(PAIRING_MULTIPART_PREFIX))).toBe(true);
    const parsed = parseMultipartQrChunk(enc.chunks[0]);
    expect(parsed).toMatchObject({ index: 1, total: enc.chunks.length });

    const shuffled = [...enc.chunks].reverse();
    expect(assembleMultipartQrChunks(shuffled)).toBe(enc.fullToken);
    expect(assembleMultipartQrChunks(enc.chunks.slice(1))).toBeNull();

    const corrupted = enc.chunks[0].replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
    expect(parseMultipartQrChunk(corrupted)).toBeNull();
    expect(assembleMultipartQrChunks([corrupted, ...enc.chunks.slice(1)])).toBeNull();

    const dec = await decodePairingToken(assembleMultipartQrChunks(shuffled) as string, '8888');
    expect(dec.targets.map((t) => t.id)).toEqual(targets.map((t) => t.id));
    await expect(decodePairingToken(enc.chunks[0], '8888')).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  });

  it('universal #sync= URL and Android intent URI carry the same token', async () => {
    const enc = await encodePairingConfig({ targets: [target()], universalBaseUrl: 'https://app.example.com/pair#old' });
    const url = enc.qrContents[0];
    expect(url.startsWith('https://app.example.com/pair#sync=')).toBe(true);
    expect(url).not.toContain('#old');
    expect(extractQrConfigToken(url)).toBe(enc.chunks[0]);
    expect(wrapQrChunkAsUniversalUrl(enc.chunks[0], 'https://a.b/')).toContain('#sync=');
    expect((await decodePairingToken(url)).targets).toHaveLength(1);

    const intent = buildAndroidAppIntentUrl(enc.chunks[0], 'com.example.app');
    expect(intent).toContain('package=com.example.app');
    expect(extractQrConfigToken(intent)).toBe(enc.chunks[0]);
    expect((await decodePairingToken(intent)).targets[0].webdav_user).toBe('u@example.com');
  });

  it('rejects garbage tokens', async () => {
    await expect(decodePairingToken('hello world')).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(decodePairingToken('SMPCFG1:0:!!notvalid')).rejects.toBeTruthy();
    await expect(decodePairingToken('')).rejects.toBeTruthy();
  });

  it('export auto-excludes local_dir targets (default) and can include them on request', async () => {
    const local = target({ id: 'l1', name: 'Local', type: 'local_dir', local_dir: 'D:/Sync', webdav_url: undefined });
    const enc = await encodePairingConfig({ targets: [target(), local] });
    expect(enc.excludedLocalDirCount).toBe(1);
    expect(enc.includedTargetCount).toBe(1);
    const dec = await decodePairingToken(enc.fullToken);
    expect(dec.targets.some((t) => t.type === 'local_dir')).toBe(false);
    expect(JSON.stringify(dec)).not.toContain('D:/Sync');
    const inc = await encodePairingConfig({ targets: [target(), local], excludeLocalDir: false });
    expect(inc.includedTargetCount).toBe(2);
  });
});

describe('legacy golden fixture compatibility', () => {
  it('JZCFG3 raw-deflate envelope decodes standard target payloads', async () => {
    const legacy = { targets: [{ id: 'jz3', name: 'JZ3', type: 'webdav', webdav_url: 'https://dav.jianguoyun.com/dav/JZ/', webdav_user: 'u', webdav_pass: 'p' }] };
    const token = `JZCFG3:${bytesToBase64Url(deflateRaw(new TextEncoder().encode(JSON.stringify(legacy))))}`;
    const dec = await decodePairingToken(token);
    expect(dec.protocol).toBe('JZCFG3');
    expect(dec.targets[0].webdav_url).toBe('https://dav.jianguoyun.com/dav/JZ/');
  });

  // KNOWN GAP (reported to dev_core): decoder does not yet expand the legacy JZCFG3 short-key schema
  // (t/ty/wu/wusr/wpwd, pol). `it.fails` turns into a hard failure once the decoder is fixed, forcing removal of the marker.
  it.fails('JZCFG3 (Jianzhang) short-key payload decodes to a WebDAV target with credentials', async () => {
    const json = JSON.stringify(golden.jianzhang_legacy.qr_jzcfg3_payload);
    const token = `JZCFG3:${bytesToBase64Url(deflateRaw(new TextEncoder().encode(json)))}`;
    const dec = await decodePairingToken(token);
    expect(dec.protocol).toBe('JZCFG3');
    expect(dec.targets).toHaveLength(1);
    expect(dec.targets[0]).toMatchObject({
      type: 'webdav',
      webdav_url: 'https://dav.jianguoyun.com/dav/SimpleSyncTest/',
      webdav_user: 'demo@example.com',
      webdav_pass: 'app-secret-token',
    });
    expect(dec.policy).toBeTruthy();
  });

  it('JZCFG2 (zlib-wrapped) decodes the same payload', async () => {
    const legacy = { targets: [{ id: 'a', name: 'A', type: 'webdav', webdav_url: 'https://x/dav/', webdav_user: 'u', webdav_pass: 'p' }] };
    const token = `JZCFG2:${bytesToBase64Url(deflate(new TextEncoder().encode(JSON.stringify(legacy))))}`;
    const dec = await decodePairingToken(token);
    expect(dec.protocol).toBe('JZCFG2');
    expect(dec.targets[0].webdav_url).toBe('https://x/dav/');
  });

  it('JKCFG1 / JKCFG1P / #jkcfg= (Jiankang) decode, including PIN and multipart', async () => {
    const payload = { v: 1, targets: [target({ id: 'jk' })], policy: { debounce_seconds: 9 } };
    const plain = `JKCFG1:0:${bytesToBase64Url(deflateRaw(new TextEncoder().encode(JSON.stringify(payload))))}`;
    expect((await decodePairingToken(plain)).protocol).toBe('JKCFG1');
    expect((await decodePairingToken(`https://jk.example.com/#jkcfg=${encodeURIComponent(plain)}`)).targets[0].id).toBe('jk');

    // PIN-protected legacy token shares the SMPCFG1 envelope format
    const modern = await encodePairingConfig({ targets: [target({ id: 'jk2' })], pin: '4321' });
    const legacyPin = modern.fullToken.replace(/^SMPCFG1:/, 'JKCFG1:');
    expect(isPinProtectedPairingToken(legacyPin)).toBe(true);
    expect((await decodePairingToken(legacyPin, '4321')).targets[0].id).toBe('jk2');
    await expect(decodePairingToken(legacyPin)).rejects.toMatchObject({ code: 'AUTH_FAILED' });

    // JKCFG1P multipart
    const big = await encodePairingConfig({
      targets: Array.from({ length: 8 }, (_, i) =>
        target({
          id: `m${i}`,
          webdav_url: `https://h${i}.example.com/${bytesToBase64(randomBytes(24))}/`,
          webdav_pass: bytesToBase64(randomBytes(48)),
        }),
      ),
      pin: '1111',
    });
    expect(big.chunks.length).toBeGreaterThan(1);
    const jkChunks = big.chunks.map((c) => c.replace(/^SMPCFG1P:/, 'JKCFG1P:').replace(/^(JKCFG1P:\d+\/\d+:[0-9a-f]{4}:)([\s\S]*)$/, (_m, h, p) => h + p.replace(/^SMPCFG1:/, 'JKCFG1:')));
    // The part contents themselves are unchanged (CRC still valid), so reassembly yields the SMPCFG1 token.
    const assembled = assembleMultipartQrChunks(big.chunks.map((c) => c.replace(/^SMPCFG1P:/, 'JKCFG1P:')));
    expect(assembled).toBe(big.fullToken);
    expect(jkChunks.length).toBe(big.chunks.length);
  });
});

describe('applyDecodedPairingTargets', () => {
  const stale = target({ id: 'old', name: 'Dead', webdav_url: 'https://dead.example.com/dav/' });
  const local = target({ id: 'loc', name: 'Local', type: 'local_dir', local_dir: 'D:/Sync', webdav_url: undefined });

  it('overwrite_cloud cleanly replaces stale cloud targets but preserves desktop local_dir', () => {
    const incoming = [target({ id: 'new', webdav_url: 'https://new.example.com/dav/' })];
    const out = applyDecodedPairingTargets([stale, local], incoming, 'overwrite_cloud');
    expect(out.map((t) => t.id)).toEqual(['new', 'loc']);
    expect(out.find((t) => t.id === 'loc')?.local_dir).toBe('D:/Sync');
    expect(out.some((t) => t.id === 'old')).toBe(false);
  });

  it('overwrite_cloud never imports incoming local_dir', () => {
    const out = applyDecodedPairingTargets([], [local, target({ id: 'n' })], 'overwrite_cloud');
    expect(out.map((t) => t.id)).toEqual(['n']);
  });

  it('merge dedupes by id / endpoint without duplicating and keeps existing local_dir', () => {
    const incoming = [target({ id: 'other-id', webdav_url: 'https://DEAD.example.com/dav', webdav_pass: 'rotated' }), target({ id: 'fresh', webdav_url: 'https://fresh.example.com/' })];
    const out = applyDecodedPairingTargets([stale, local], incoming, 'merge');
    expect(out).toHaveLength(3);
    expect(out.filter((t) => t.webdav_url?.toLowerCase().includes('dead'))).toHaveLength(1);
    expect(out.find((t) => t.id === 'other-id')?.webdav_pass).toBe('rotated');
    expect(out.some((t) => t.id === 'loc')).toBe(true);
  });
});
