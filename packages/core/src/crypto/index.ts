/**
 * simple-sync-kit - platform-agnostic crypto layer (100% WebCrypto, zero Node.js dependencies).
 */
import type { AesGcmEnvelope, LegacyJianzhangShardEnvelope, UnlockedUserKeys, UserKeyBundle } from '../types';

export const DEFAULT_KDF_ITERATIONS = 100000;
export const CHUNK_SIZE_BYTES = 4 * 1024 * 1024;
export const CHUNK_MAGIC_V2 = 'SSE1';
export const CHUNK_MAGIC_LEGACY_JIANKANG = 'JKE1';

const IV_BYTES = 12;
const TAG_BYTES = 16;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Narrow Uint8Array to BufferSource (avoids TS ArrayBufferLike variance issues). */
function bs(u: Uint8Array): BufferSource {
  return u as unknown as BufferSource;
}

function subtle(): SubtleCrypto {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c || !c.subtle) throw new Error('simple-sync-kit: WebCrypto (crypto.subtle) is unavailable');
  return c.subtle;
}

// ============================================================
// 1. Encoding & hashing
// ============================================================

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  let s = (b64 || '').trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  while (s.length % 4 !== 0) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let off = 0; off < length; off += 65536) {
    globalThis.crypto.getRandomValues(out.subarray(off, Math.min(length, off + 65536)));
  }
  return out;
}

export function randomBase64(length = 32): string {
  return bytesToBase64(randomBytes(length));
}

export function generateUuid(): string {
  const c = globalThis.crypto as Crypto & { randomUUID?: () => string };
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  return toHex(new Uint8Array(await subtle().digest('SHA-256', bs(bytes))));
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

// ============================================================
// 2. Password derivation & verification
// ============================================================

export async function deriveKeyBytesFromPassword(
  password: string,
  saltB64: string,
  iterations = DEFAULT_KDF_ITERATIONS,
): Promise<Uint8Array> {
  const base = await subtle().importKey('raw', bs(enc.encode(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle().deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: bs(base64ToBytes(saltB64)), iterations },
    base,
    256,
  );
  return new Uint8Array(bits);
}

/** Returns `pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>`. */
export async function hashPassword(
  password: string,
  existingSaltB64?: string,
  iterations = DEFAULT_KDF_ITERATIONS,
): Promise<string> {
  const salt = existingSaltB64 || randomBase64(16);
  const key = await deriveKeyBytesFromPassword(password, salt, iterations);
  return `pbkdf2_sha256$${iterations}$${salt}$${bytesToBase64(key)}`;
}

/** Legacy jianzhang weak mobile hash (read-only verification so old accounts can log in and auto-upgrade). */
export function legacyJianzhangMobileHash(password: string): string {
  const input = `jz_salt_v1:${password}`;
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `msha:${hex1}${hex2}${(input.length >>> 0).toString(16).padStart(8, '0')}`;
}

export function isLegacyPasswordHash(storedHash: string): boolean {
  const s = String(storedHash || '');
  return !s.startsWith('pbkdf2_sha256$') && !s.startsWith('pbkdf2$');
}

/**
 * Constant-time password verification transparently supporting:
 * - Standard simple-sync-kit / jiankang format: `pbkdf2_sha256$<iter>$<saltB64>$<hashB64>`
 * - Legacy jianzhang unified format: `pbkdf2$<iter>$<saltB64>$<hashB64>`
 * - Legacy jianzhang mobile weak hash: `msha:<hex>` (caller should re-hash on successful login)
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  try {
    const raw = String(storedHash || '');
    if (!raw) return false;
    if (raw.startsWith('msha:')) {
      const expected = enc.encode(raw);
      const actual = enc.encode(legacyJianzhangMobileHash(password));
      return constantTimeEqual(actual, expected);
    }
    const parts = raw.split('$');
    if (parts.length !== 4 || (parts[0] !== 'pbkdf2_sha256' && parts[0] !== 'pbkdf2')) return false;
    const iterations = Number.parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations <= 0) return false;
    const key = await deriveKeyBytesFromPassword(password, parts[2], iterations);
    return constantTimeEqual(key, base64ToBytes(parts[3]));
  } catch {
    return false;
  }
}

/**
 * Canonical deterministic hash of an AuthSnapshot (sorted by lowercase username/member_uuid,
 * excluding device-local volatile fields such as `id`, `is_default`, `created_at`, top-level `updated_at`).
 * Enables reliable remote-vs-local self-healing comparison without churn across devices.
 */
export async function canonicalAuthSnapshotHash(snapshot: {
  members?: Array<Record<string, unknown>>;
  deleted_members?: Array<Record<string, unknown>>;
}): Promise<string> {
  const members = (snapshot?.members || [])
    .filter((x) => x && (x.username || x.member_uuid))
    .map((x) => [
      String(x.username || '').trim().toLowerCase(),
      String(x.member_uuid || '').trim(),
      String(x.display_name ?? x.name ?? ''),
      String(x.password_hash || ''),
      String(x.kdf_salt || ''),
      String(x.wrapped_umk || ''),
      String(x.public_key || ''),
      String(x.wrapped_private_key || ''),
      String(x.auth_updated_at ?? x.updated_at ?? ''),
      String(x.avatar_color || ''),
    ])
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));

  const deleted = (snapshot?.deleted_members || [])
    .filter((x) => x && (x.username || x.entity_uuid || x.member_uuid))
    .map((x) => [
      String(x.username || '').trim().toLowerCase(),
      String(x.entity_uuid ?? x.member_uuid ?? '').trim(),
      String(x.deleted_at || ''),
    ])
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));

  return sha256Hex(JSON.stringify({ m: members, d: deleted }));
}

// ============================================================
// 3. AES-256-GCM
// ============================================================

export async function importAesKeyFromRaw(rawKeyBytes: Uint8Array, usages: KeyUsage[] = ['encrypt', 'decrypt']): Promise<CryptoKey> {
  if (rawKeyBytes.length !== 32) throw new Error('simple-sync-kit: AES-256 key must be exactly 32 bytes');
  return subtle().importKey('raw', bs(rawKeyBytes), { name: 'AES-GCM' }, false, usages);
}

export async function encryptBytesAesGcm(
  plain: Uint8Array,
  rawKeyBytes: Uint8Array,
  aad?: Uint8Array,
): Promise<AesGcmEnvelope> {
  const key = await importAesKeyFromRaw(rawKeyBytes, ['encrypt']);
  const iv = randomBytes(IV_BYTES);
  const params: AesGcmParams = { name: 'AES-GCM', iv: bs(iv), tagLength: 128 };
  if (aad) params.additionalData = bs(aad);
  const ct = new Uint8Array(await subtle().encrypt(params, key, bs(plain)));
  return { v: 1, alg: 'AES-256-GCM', iv: bytesToBase64(iv), ct: bytesToBase64(ct) };
}

export async function decryptBytesAesGcm(
  env: AesGcmEnvelope,
  rawKeyBytes: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  const key = await importAesKeyFromRaw(rawKeyBytes, ['decrypt']);
  const params: AesGcmParams = { name: 'AES-GCM', iv: bs(base64ToBytes(env.iv)), tagLength: 128 };
  if (aad) params.additionalData = bs(aad);
  return new Uint8Array(await subtle().decrypt(params, key, bs(base64ToBytes(env.ct))));
}

export async function encryptJsonWithKey(value: unknown, rawKeyBytes: Uint8Array, aad?: Uint8Array): Promise<AesGcmEnvelope> {
  return encryptBytesAesGcm(enc.encode(JSON.stringify(value)), rawKeyBytes, aad);
}

export async function decryptJsonWithKey<T = unknown>(env: AesGcmEnvelope, rawKeyBytes: Uint8Array, aad?: Uint8Array): Promise<T> {
  return JSON.parse(dec.decode(await decryptBytesAesGcm(env, rawKeyBytes, aad))) as T;
}

// ============================================================
// 4. Chunked binary encryption (SSE1 / legacy JKE1)
// ============================================================

function writeU32LE(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff;
  buf[off + 1] = (v >>> 8) & 0xff;
  buf[off + 2] = (v >>> 16) & 0xff;
  buf[off + 3] = (v >>> 24) & 0xff;
}

function readU32LE(buf: Uint8Array, off: number): number {
  return (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0;
}

/** Per-chunk nonce = baseNonce with the trailing 4 bytes XOR-ed with the chunk index (LE). */
function chunkNonce(base: Uint8Array, index: number): Uint8Array {
  const n = base.slice();
  const idx = new Uint8Array(4);
  writeU32LE(idx, 0, index);
  for (let i = 0; i < 4; i++) n[IV_BYTES - 4 + i] ^= idx[i];
  return n;
}

export async function encryptChunkedBinary(plain: Uint8Array, keyB64: string): Promise<Uint8Array> {
  const key = await importAesKeyFromRaw(base64ToBytes(keyB64), ['encrypt']);
  const chunkCount = Math.max(1, Math.ceil(plain.length / CHUNK_SIZE_BYTES));
  const baseNonce = randomBytes(IV_BYTES);
  const parts: Uint8Array[] = [];
  const header = new Uint8Array(24);
  header.set(enc.encode(CHUNK_MAGIC_V2), 0);
  writeU32LE(header, 4, CHUNK_SIZE_BYTES);
  writeU32LE(header, 8, chunkCount);
  header.set(baseNonce, 12);
  parts.push(header);
  let total = header.length;
  for (let i = 0; i < chunkCount; i++) {
    const slice = plain.subarray(i * CHUNK_SIZE_BYTES, Math.min(plain.length, (i + 1) * CHUNK_SIZE_BYTES));
    const ct = new Uint8Array(
      await subtle().encrypt({ name: 'AES-GCM', iv: bs(chunkNonce(baseNonce, i)), tagLength: 128 }, key, bs(slice)),
    );
    const lenBuf = new Uint8Array(4);
    writeU32LE(lenBuf, 0, ct.length);
    parts.push(lenBuf, ct);
    total += 4 + ct.length;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function isChunkedEncryptedBinary(encoded: Uint8Array): boolean {
  if (encoded.length < 24) return false;
  const magic = dec.decode(encoded.subarray(0, 4));
  return magic === CHUNK_MAGIC_V2 || magic === CHUNK_MAGIC_LEGACY_JIANKANG;
}

/** Transparently decrypts both `SSE1` and legacy `JKE1` (.jkenc) containers. */
export async function decryptChunkedBinary(encoded: Uint8Array, keyB64: string): Promise<Uint8Array> {
  if (!isChunkedEncryptedBinary(encoded)) throw new Error('simple-sync-kit: unrecognized encrypted binary container');
  const key = await importAesKeyFromRaw(base64ToBytes(keyB64), ['decrypt']);
  const chunkCount = readU32LE(encoded, 8);
  const baseNonce = encoded.slice(12, 12 + IV_BYTES);
  let off = 24;
  const plains: Uint8Array[] = [];
  let total = 0;
  for (let i = 0; i < chunkCount; i++) {
    if (off + 4 > encoded.length) throw new Error('simple-sync-kit: truncated encrypted container');
    const len = readU32LE(encoded, off);
    off += 4;
    if (len < TAG_BYTES || off + len > encoded.length) throw new Error('simple-sync-kit: corrupt encrypted chunk');
    const p = new Uint8Array(
      await subtle().decrypt(
        { name: 'AES-GCM', iv: bs(chunkNonce(baseNonce, i)), tagLength: 128 },
        key,
        bs(encoded.subarray(off, off + len)),
      ),
    );
    off += len;
    plains.push(p);
    total += p.length;
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of plains) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ============================================================
// 5. Account three-layer key bundle (PBKDF2 -> KEK -> UMK -> RSA-OAEP-2048)
// ============================================================

export async function createUserKeyBundle(
  password: string,
  iterations = DEFAULT_KDF_ITERATIONS,
): Promise<UserKeyBundle> {
  const salt = randomBase64(16);
  const kek = await deriveKeyBytesFromPassword(password, salt, iterations);
  const umk = randomBytes(32);
  const pair = await subtle().generateKey(
    { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['encrypt', 'decrypt'],
  );
  const spki = new Uint8Array(await subtle().exportKey('spki', pair.publicKey));
  const pkcs8 = new Uint8Array(await subtle().exportKey('pkcs8', pair.privateKey));
  const wrappedUmk = await encryptBytesAesGcm(umk, kek);
  const wrappedPriv = await encryptBytesAesGcm(pkcs8, umk);
  return {
    kdf_salt: salt,
    kdf_iterations: iterations,
    wrapped_umk: JSON.stringify(wrappedUmk),
    public_key: bytesToBase64(spki),
    wrapped_private_key: JSON.stringify(wrappedPriv),
  };
}

export async function unlockUserKeyBundle(password: string, bundle: UserKeyBundle): Promise<UnlockedUserKeys> {
  const kek = await deriveKeyBytesFromPassword(password, bundle.kdf_salt, bundle.kdf_iterations ?? DEFAULT_KDF_ITERATIONS);
  const umk = await decryptBytesAesGcm(JSON.parse(bundle.wrapped_umk) as AesGcmEnvelope, kek);
  const umkKey = await importAesKeyFromRaw(umk);
  let privateKey: CryptoKey | undefined;
  if (bundle.wrapped_private_key) {
    const pkcs8 = await decryptBytesAesGcm(JSON.parse(bundle.wrapped_private_key) as AesGcmEnvelope, umk);
    privateKey = await subtle().importKey('pkcs8', bs(pkcs8), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt', 'unwrapKey']);
  }
  return { umkB64: bytesToBase64(umk), umkKey, privateKey, publicKeyB64: bundle.public_key };
}

/** Re-wraps the existing UMK under a KEK derived from a new password (public/private keys stay valid). */
export async function rewrapUmkWithNewPassword(
  umkB64: string,
  newPassword: string,
  iterations = DEFAULT_KDF_ITERATIONS,
): Promise<Pick<UserKeyBundle, 'kdf_salt' | 'kdf_iterations' | 'wrapped_umk'>> {
  const salt = randomBase64(16);
  const kek = await deriveKeyBytesFromPassword(newPassword, salt, iterations);
  const wrapped = await encryptBytesAesGcm(base64ToBytes(umkB64), kek);
  return { kdf_salt: salt, kdf_iterations: iterations, wrapped_umk: JSON.stringify(wrapped) };
}

export async function wrapKeyWithRsaPublic(rawKeyB64: string, publicKeyB64: string): Promise<string> {
  const pub = await subtle().importKey('spki', bs(base64ToBytes(publicKeyB64)), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const ct = await subtle().encrypt({ name: 'RSA-OAEP' }, pub, bs(base64ToBytes(rawKeyB64)));
  return bytesToBase64(new Uint8Array(ct));
}

/** Returns the unwrapped raw key as base64. Accepts an unlocked CryptoKey or base64 PKCS#8. */
export async function unwrapKeyWithRsaPrivate(wrappedB64: string, privateKey: CryptoKey | string): Promise<string> {
  const priv =
    typeof privateKey === 'string'
      ? await subtle().importKey('pkcs8', bs(base64ToBytes(privateKey)), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt'])
      : privateKey;
  const raw = await subtle().decrypt({ name: 'RSA-OAEP' }, priv, bs(base64ToBytes(wrappedB64)));
  return bytesToBase64(new Uint8Array(raw));
}

// ============================================================
// 6. Legacy Jianzhang E2EE shard envelopes (v3 / v4 with AAD)
// ============================================================

export function isLegacyJianzhangShardEnvelope(value: unknown): value is LegacyJianzhangShardEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    (v.format === 'jianzhang_e2ee_shard_v3' || v.format === 'jianzhang_e2ee_shard_v4') &&
    typeof v.iv === 'string' &&
    typeof v.data === 'string'
  );
}

type LegacyShardMeta = Omit<LegacyJianzhangShardEnvelope, 'iv' | 'data' | 'format'>;

/** AAD binding a v4 shard ciphertext to its identifying metadata (SDK pipe-delimited variant). */
export function buildLegacyJianzhangShardAad(
  meta: Pick<LegacyJianzhangShardEnvelope, 'ledger_uuid' | 'device_id' | 'scope' | 'owner_username' | 'content_hash'>,
): Uint8Array {
  return enc.encode(
    ['jianzhang_e2ee_shard_v4', meta.ledger_uuid, meta.device_id, meta.scope, meta.owner_username, meta.content_hash].join('|'),
  );
}

/** Canonical production SimpleLedger v1.3–v1.4 JSON-array AAD binding outer headers & key_envelopes keys. */
export function buildLegacyJianzhangShardJsonAad(
  header: Pick<
    LegacyJianzhangShardEnvelope,
    'format' | 'ledger_uuid' | 'scope' | 'owner_username' | 'sharing_updated_at' | 'ledger_updated_at' | 'is_archived' | 'key_envelopes'
  >,
): Uint8Array {
  const envKeys = Object.keys(header.key_envelopes || {})
    .map((k) => k.trim().toLowerCase())
    .sort();
  return enc.encode(
    JSON.stringify([
      header.format,
      String(header.ledger_uuid || '').trim(),
      header.scope,
      String(header.owner_username || '').trim().toLowerCase(),
      String(header.sharing_updated_at || ''),
      String(header.ledger_updated_at || ''),
      header.is_archived ? 1 : 0,
      envKeys,
    ]),
  );
}

export async function encryptLegacyJianzhangShard(
  payload: unknown,
  rawKeyBytes: Uint8Array,
  meta: LegacyShardMeta,
  format: LegacyJianzhangShardEnvelope['format'] = 'jianzhang_e2ee_shard_v4',
): Promise<LegacyJianzhangShardEnvelope> {
  const aad = format === 'jianzhang_e2ee_shard_v4' ? buildLegacyJianzhangShardAad(meta) : undefined;
  const env = await encryptJsonWithKey(payload, rawKeyBytes, aad);
  return { ...meta, format, iv: env.iv, data: env.ct };
}

export async function decryptLegacyJianzhangShard<T = unknown>(
  envelope: LegacyJianzhangShardEnvelope,
  rawKeyBytes: Uint8Array,
): Promise<T> {
  if (!isLegacyJianzhangShardEnvelope(envelope)) throw new Error('simple-sync-kit: not a legacy Jianzhang shard envelope');
  const cipherEnv: AesGcmEnvelope = { v: 1, alg: 'AES-256-GCM', iv: envelope.iv, ct: envelope.data };
  if (envelope.format !== 'jianzhang_e2ee_shard_v4') {
    return decryptJsonWithKey<T>(cipherEnv, rawKeyBytes);
  }
  // Support BOTH canonical production SimpleLedger v1.3-v1.4 JSON-array AAD and SDK pipe-delimited AAD
  try {
    return await decryptJsonWithKey<T>(cipherEnv, rawKeyBytes, buildLegacyJianzhangShardJsonAad(envelope));
  } catch {
    return decryptJsonWithKey<T>(cipherEnv, rawKeyBytes, buildLegacyJianzhangShardAad(envelope));
  }
}
