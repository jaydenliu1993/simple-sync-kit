import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CHUNK_SIZE_BYTES,
  CHUNK_MAGIC_LEGACY_JIANKANG,
  base64ToBytes,
  bytesToBase64,
  createUserKeyBundle,
  decryptBytesAesGcm,
  decryptChunkedBinary,
  decryptLegacyJianzhangShard,
  deriveKeyBytesFromPassword,
  encryptBytesAesGcm,
  encryptChunkedBinary,
  encryptLegacyJianzhangShard,
  hashPassword,
  isChunkedEncryptedBinary,
  randomBytes,
  rewrapUmkWithNewPassword,
  sha256Hex,
  unlockUserKeyBundle,
  unwrapKeyWithRsaPrivate,
  verifyPassword,
  wrapKeyWithRsaPublic,
} from '@simple-sync-kit/core';

const vectors = JSON.parse(readFileSync(path.resolve(__dirname, '../spec/crypto-test-vectors.json'), 'utf8'));
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('spec/crypto-test-vectors.json', () => {
  it('SHA-256 vectors match', async () => {
    for (const v of vectors.sha256_vectors) expect(await sha256Hex(v.input)).toBe(v.expected_hex);
  });

  it('PBKDF2 vectors (100k standard & 60k legacy Jianzhang) match', async () => {
    const iters = vectors.pbkdf2_vectors.map((v: { iterations: number }) => v.iterations);
    expect(iters).toContain(100000);
    expect(iters).toContain(60000);
    for (const v of vectors.pbkdf2_vectors) {
      const key = await deriveKeyBytesFromPassword(v.password, v.salt_b64, v.iterations);
      expect(key.length).toBe(v.key_len_bytes);
      expect(hex(key)).toBe(v.expected_hex);
    }
  });
});

describe('password hashing', () => {
  it('verifies correct password, rejects wrong/malformed, supports legacy 60k hashes', async () => {
    const h = await hashPassword('s3cret-密码');
    expect(h.startsWith('pbkdf2_sha256$100000$')).toBe(true);
    expect(await verifyPassword('s3cret-密码', h)).toBe(true);
    expect(await verifyPassword('s3cret-密码x', h)).toBe(false);
    expect(await verifyPassword('s3cret-密码', 'garbage')).toBe(false);
    expect(await verifyPassword('s3cret-密码', 'md5$1$a$b')).toBe(false);
    const v = vectors.pbkdf2_vectors[1];
    const legacy = `pbkdf2_sha256$60000$${v.salt_b64}$${bytesToBase64(base64ToBytes(hexToB64(v.expected_hex)))}`;
    expect(await verifyPassword(v.password, legacy)).toBe(true);
    expect(await verifyPassword('nope', legacy)).toBe(false);
  });
});

function hexToB64(h: string): string {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return bytesToBase64(out);
}

describe('AES-GCM AAD', () => {
  it('round-trips and rejects tampered ciphertext / wrong AAD / wrong key', async () => {
    const key = randomBytes(32);
    const plain = new TextEncoder().encode('hello');
    const aad = new TextEncoder().encode('ctx-1');
    const env = await encryptBytesAesGcm(plain, key, aad);
    expect(new TextDecoder().decode(await decryptBytesAesGcm(env, key, aad))).toBe('hello');
    await expect(decryptBytesAesGcm(env, key, new TextEncoder().encode('ctx-2'))).rejects.toBeTruthy();
    await expect(decryptBytesAesGcm(env, key)).rejects.toBeTruthy();
    await expect(decryptBytesAesGcm(env, randomBytes(32), aad)).rejects.toBeTruthy();
    const ct = base64ToBytes(env.ct);
    ct[0] ^= 1;
    await expect(decryptBytesAesGcm({ ...env, ct: bytesToBase64(ct) }, key, aad)).rejects.toBeTruthy();
  });
});

describe('UMK + RSA-OAEP key bundle', () => {
  it('creates, unlocks, rejects wrong password, and rewraps on password change', async () => {
    const { bundle } = await createBundle('pw-one');
    const unlocked = await unlockUserKeyBundle('pw-one', bundle);
    expect(unlocked.umkB64).toBeTruthy();
    expect(unlocked.privateKey).toBeTruthy();
    await expect(unlockUserKeyBundle('wrong', bundle)).rejects.toBeTruthy();

    const rewrapped = await rewrapUmkWithNewPassword(unlocked.umkB64, 'pw-two');
    const newBundle = { ...bundle, ...rewrapped };
    const again = await unlockUserKeyBundle('pw-two', newBundle);
    expect(again.umkB64).toBe(unlocked.umkB64);
    expect(again.publicKeyB64).toBe(bundle.public_key);
    await expect(unlockUserKeyBundle('pw-one', newBundle)).rejects.toBeTruthy();

    const shared = bytesToBase64(randomBytes(32));
    const wrapped = await wrapKeyWithRsaPublic(shared, bundle.public_key);
    expect(await unwrapKeyWithRsaPrivate(wrapped, again.privateKey!)).toBe(shared);
  });
});

async function createBundle(pw: string) {
  const res = (await createUserKeyBundle(pw)) as unknown;
  const bundle = (res && typeof res === 'object' && 'bundle' in (res as object) ? (res as { bundle: unknown }).bundle : res) as Parameters<
    typeof unlockUserKeyBundle
  >[1];
  return { bundle };
}

describe('chunked binary encryption', () => {
  it('SSE1 round-trips small, empty and multi-chunk (>4MB) payloads', async () => {
    const key = bytesToBase64(randomBytes(32));
    for (const size of [0, 17, CHUNK_SIZE_BYTES + 123]) {
      const plain = randomBytes(size);
      const enc = await encryptChunkedBinary(plain, key);
      expect(new TextDecoder().decode(enc.subarray(0, 4))).toBe('SSE1');
      expect(isChunkedEncryptedBinary(enc)).toBe(true);
      const out = await decryptChunkedBinary(enc, key);
      expect(out.length).toBe(size);
      expect(Buffer.from(out).equals(Buffer.from(plain))).toBe(true);
    }
  });

  it('rejects tampering, wrong key, and non-container data', async () => {
    const key = bytesToBase64(randomBytes(32));
    const enc = await encryptChunkedBinary(new Uint8Array([1, 2, 3, 4]), key);
    const bad = enc.slice();
    bad[bad.length - 1] ^= 0xff;
    await expect(decryptChunkedBinary(bad, key)).rejects.toBeTruthy();
    await expect(decryptChunkedBinary(enc, bytesToBase64(randomBytes(32)))).rejects.toBeTruthy();
    await expect(decryptChunkedBinary(new Uint8Array(40), key)).rejects.toBeTruthy();
    await expect(decryptChunkedBinary(enc.subarray(0, enc.length - 5), key)).rejects.toBeTruthy();
  });

  it('transparently decrypts legacy JKE1 (.jkenc) containers', async () => {
    const key = bytesToBase64(randomBytes(32));
    const plain = new TextEncoder().encode('legacy attachment bytes');
    const enc = await encryptChunkedBinary(plain, key);
    const legacy = enc.slice();
    legacy.set(new TextEncoder().encode(CHUNK_MAGIC_LEGACY_JIANKANG), 0);
    expect(isChunkedEncryptedBinary(legacy)).toBe(true);
    expect(new TextDecoder().decode(await decryptChunkedBinary(legacy, key))).toBe('legacy attachment bytes');
  });
});

describe('legacy Jianzhang shard envelopes', () => {
  const meta = {
    ledger_uuid: 'led-1',
    ledger_name: '日常账本',
    device_id: 'dev-win01',
    scope: 'private' as const,
    owner_username: 'admin',
    content_hash: 'abc123',
    updated_at: '2026-12-20 10:00:00',
  };

  it('v4 private & shared envelopes round-trip and bind AAD metadata', async () => {
    const key = randomBytes(32);
    for (const scope of ['private', 'shared'] as const) {
      const m = { ...meta, scope };
      const env = await encryptLegacyJianzhangShard({ rows: [1, 2, 3] }, key, m);
      expect(env.format).toBe('jianzhang_e2ee_shard_v4');
      expect(await decryptLegacyJianzhangShard(env, key)).toEqual({ rows: [1, 2, 3] });
      await expect(decryptLegacyJianzhangShard({ ...env, content_hash: 'tampered' }, key)).rejects.toBeTruthy();
      await expect(decryptLegacyJianzhangShard({ ...env, owner_username: 'mallory' }, key)).rejects.toBeTruthy();
      await expect(decryptLegacyJianzhangShard(env, randomBytes(32))).rejects.toBeTruthy();
    }
  });

  it('v3 envelopes use no AAD and still decrypt', async () => {
    const key = randomBytes(32);
    const env = await encryptLegacyJianzhangShard({ a: 1 }, key, meta, 'jianzhang_e2ee_shard_v3');
    expect(env.format).toBe('jianzhang_e2ee_shard_v3');
    expect(await decryptLegacyJianzhangShard({ ...env, content_hash: 'other' }, key)).toEqual({ a: 1 });
  });

  it('rejects non-envelope input', async () => {
    await expect(decryptLegacyJianzhangShard({ format: 'x' } as never, randomBytes(32))).rejects.toBeTruthy();
  });
});
