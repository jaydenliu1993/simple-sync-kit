'use strict';

var pako = require('pako');

// packages/core/src/types.ts
var SIMPLE_SYNC_KIT_VERSION = "1.1.1";
var SIMPLE_SYNC_LAYOUT_VERSION = 2;
var SIMPLE_SYNC_PROTOCOL_VERSION = 2;
var SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL = 2;
var DEFAULT_SYNC_POLICY = {
  auto_sync_enabled: true,
  push_on_change: true,
  debounce_seconds: 3,
  pull_on_login: true,
  login_pull_delay_ms: 300,
  poll_interval_seconds: 180,
  direct_china_webdav: true,
  rate_limit_cooldown_seconds: 600
};
var SyncError = class extends Error {
  code;
  status;
  retryable;
  detail;
  targetName;
  constructor(params) {
    super(params.message);
    this.name = "SyncError";
    this.code = params.code;
    this.status = params.status;
    this.retryable = Boolean(params.retryable);
    this.detail = params.detail;
    this.targetName = params.targetName;
  }
};

// packages/core/src/layout.ts
var _lastTsMs = 0;
function nextMonotonicTimestamp() {
  let now = Date.now();
  if (now <= _lastTsMs) now = _lastTsMs + 1;
  _lastTsMs = now;
  const d = new Date(now);
  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}
function sanitizePathSegment(raw, maxLen = 48) {
  const cleaned = (raw || "unnamed").trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/\s+/g, "_").replace(/^\.+|\.+$/g, "").replace(/_+/g, "_");
  const safe = (cleaned || "unnamed").slice(0, maxLen).replace(/^\.+|\.+$/g, "");
  const result = safe || "unnamed";
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(result) ? `_${result}` : result;
}
function normalizeAppId(appId) {
  const clean = (appId || "").trim().replace(/[^A-Za-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "");
  if (!clean) {
    throw new Error("simple-sync-kit: appId must be a non-empty alphanumeric identifier");
  }
  return clean;
}
function safeDecodeSegment(seg) {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}
function normalizeTargetRootForApp(target, rawAppId) {
  if (!rawAppId || !rawAppId.trim()) return target;
  const appId = normalizeAppId(rawAppId);
  const needle = appId.toLowerCase();
  if (target.type === "webdav" && target.webdav_url) {
    const trimmed = target.webdav_url.trim().replace(/\/+$/, "");
    if (!trimmed) return target;
    try {
      const u = new URL(trimmed);
      const rawSegs = u.pathname.split("/").filter(Boolean);
      if (rawSegs.length > 0 && safeDecodeSegment(rawSegs[rawSegs.length - 1]).toLowerCase() === needle) {
        const parentSegs = rawSegs.slice(0, -1);
        const parentPath = parentSegs.length > 0 ? `/${parentSegs.join("/")}` : "";
        return { ...target, webdav_url: `${u.origin}${parentPath}` };
      }
    } catch {
      const stripped = trimmed.replace(new RegExp(`/${appId}$`, "i"), "");
      if (stripped !== trimmed) return { ...target, webdav_url: stripped };
    }
    return target;
  }
  if (target.type === "local_dir" && target.local_dir) {
    const trimmed = target.local_dir.trim();
    if (!trimmed) return target;
    const usesBackslash = trimmed.includes("\\") && !trimmed.includes("/");
    const sep = usesBackslash ? "\\" : "/";
    const cleaned = trimmed.replace(/[\\/]+$/, "");
    const parts = cleaned.split(/[\\/]/);
    if (parts.length >= 2 && parts[parts.length - 1].toLowerCase() === needle) {
      const parentParts = parts.slice(0, -1);
      let parent = parentParts.join(sep);
      if (/^[A-Za-z]:$/.test(parent)) parent = `${parent}${sep}`;
      else if (!parent) parent = sep;
      return { ...target, local_dir: parent };
    }
    return target;
  }
  if (target.type === "s3" && target.s3_prefix) {
    const cleaned = target.s3_prefix.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!cleaned) return target;
    const parts = cleaned.split("/").filter(Boolean);
    if (parts.length > 0 && parts[parts.length - 1].toLowerCase() === needle) {
      return { ...target, s3_prefix: parts.slice(0, -1).join("/") };
    }
    return target;
  }
  return target;
}
function formatEffectiveSyncDir(target, rawAppId) {
  if (!rawAppId || !rawAppId.trim()) return "";
  const appId = normalizeAppId(rawAppId);
  const norm = normalizeTargetRootForApp(target, appId);
  if (norm.type === "webdav") {
    const raw = (norm.webdav_url || "").trim().replace(/\/+$/, "");
    if (!raw) return "";
    try {
      const u = new URL(raw);
      const decodedPath = u.pathname.split("/").map((seg) => seg ? safeDecodeSegment(seg) : "").join("/").replace(/\/+$/, "");
      return `${u.origin}${decodedPath}/${appId}`;
    } catch {
      return `${raw}/${appId}`;
    }
  }
  if (norm.type === "local_dir") {
    const raw = (norm.local_dir || "").trim();
    if (!raw) return "";
    const sep = raw.includes("\\") && !raw.includes("/") ? "\\" : "/";
    const base = raw.replace(/[\\/]+$/, "");
    if (/^[A-Za-z]:$/.test(base)) return `${base}${sep}${appId}`;
    return `${base}${sep}${appId}`;
  }
  if (norm.type === "s3") {
    const bucket = (norm.s3_bucket || "").trim();
    const prefix = (norm.s3_prefix || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!bucket) return "";
    return prefix ? `${bucket}/${prefix}/${appId}` : `${bucket}/${appId}`;
  }
  if (norm.type === "server_api") {
    const raw = (norm.server_url || "").trim().replace(/\/+$/, "");
    return raw ? `${raw} \xB7 ${appId}/` : "";
  }
  return "";
}
function normalizeRelPath(relPath) {
  const parts = (relPath || "").replace(/\\/g, "/").split("/").filter((seg) => seg.length > 0 && seg !== ".");
  for (const seg of parts) {
    if (seg === "..") {
      throw new Error(`Illegal path traversal segment in sync path: ${relPath}`);
    }
  }
  return parts.join("/");
}
var REGISTRY_PATH = ".simple-sync/registry.json";
function buildAppSyncPaths(rawAppId) {
  const appId = normalizeAppId(rawAppId);
  return {
    appId,
    registry: REGISTRY_PATH,
    root: appId,
    manifest: `${appId}/manifest.json`,
    authMembers: `${appId}/config/auth_members.enc.json`,
    appSettings: `${appId}/config/app_settings.json`,
    secretsEnc: `${appId}/config/secrets.enc.json`,
    indexManifest: `${appId}/index/index_manifest.json`,
    migrationCheckpoint: `${appId}/index/migration_checkpoint.json`,
    shardsDir: `${appId}/shards`,
    vaultsDir: `${appId}/vaults`,
    snapshotsDir: `${appId}/snapshots`,
    shardPath(scopeUuid, deviceId) {
      const safeScope = sanitizePathSegment(scopeUuid, 64);
      const safeDev = sanitizePathSegment(deviceId, 40);
      return `${appId}/shards/${safeScope}/dev_${safeDev}.ssync.json`;
    },
    vaultPath(relAttachmentPath, encrypted = false) {
      const clean = normalizeRelPath(relAttachmentPath).replace(/^vaults\//i, "");
      const base = `${appId}/vaults/${clean}`;
      return encrypted && !base.endsWith(".ssenc") ? `${base}.ssenc` : base;
    },
    snapshotPath(timestampSlug, schemaVersion = 1) {
      const safeTs = sanitizePathSegment(timestampSlug, 32);
      const month = /^\d{4}-\d{2}/.test(safeTs) ? safeTs.slice(0, 7) : "archive";
      return `${appId}/snapshots/${month}/${appId}_${safeTs}_v${schemaVersion}.sqlite.gz`;
    }
  };
}
var LEGACY_JIANZHANG_PATHS = {
  authMembers: "members_auth.jzauth.json",
  indexManifest: "sync_manifest.jzindex.json",
  shardSuffixes: [".jzsync.json", ".jzshare.json"]
};
var LEGACY_JIANKANG_PATHS = {
  manifest: "manifest.json",
  authMembers: "config/auth_members.jya.json",
  appSettings: "config/app_settings.json",
  syncTargetsEnc: "config/sync_targets.enc.json",
  recognitionProvidersEnc: "config/recognition_providers.enc.json",
  indexManifest: "database/index_manifest.json",
  vaultsPrefix: "vaults/",
  snapshotsPrefix: "database/snapshots/"
};

// packages/core/src/crypto/index.ts
var DEFAULT_KDF_ITERATIONS = 1e5;
var CHUNK_SIZE_BYTES = 4 * 1024 * 1024;
var CHUNK_MAGIC_V2 = "SSE1";
var CHUNK_MAGIC_LEGACY_JIANKANG = "JKE1";
var IV_BYTES = 12;
var TAG_BYTES = 16;
var enc = new TextEncoder();
var dec = new TextDecoder();
function bs(u) {
  return u;
}
function subtle() {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new Error("simple-sync-kit: WebCrypto (crypto.subtle) is unavailable");
  return c.subtle;
}
function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(bin);
}
function base64ToBytes(b64) {
  let s = (b64 || "").trim().replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  while (s.length % 4 !== 0) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function randomBytes(length) {
  const out = new Uint8Array(length);
  for (let off = 0; off < length; off += 65536) {
    globalThis.crypto.getRandomValues(out.subarray(off, Math.min(length, off + 65536)));
  }
  return out;
}
function randomBase64(length = 32) {
  return bytesToBase64(randomBytes(length));
}
function generateUuid() {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const b = randomBytes(16);
  b[6] = b[6] & 15 | 64;
  b[8] = b[8] & 63 | 128;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function toHex(bytes) {
  return Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
}
async function sha256Hex(data) {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  return toHex(new Uint8Array(await subtle().digest("SHA-256", bs(bytes))));
}
function constantTimeEqual(a, b) {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}
async function deriveKeyBytesFromPassword(password, saltB64, iterations = DEFAULT_KDF_ITERATIONS) {
  const base = await subtle().importKey("raw", bs(enc.encode(password)), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle().deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: bs(base64ToBytes(saltB64)), iterations },
    base,
    256
  );
  return new Uint8Array(bits);
}
async function hashPassword(password, existingSaltB64, iterations = DEFAULT_KDF_ITERATIONS) {
  const salt = existingSaltB64 || randomBase64(16);
  const key = await deriveKeyBytesFromPassword(password, salt, iterations);
  return `pbkdf2_sha256$${iterations}$${salt}$${bytesToBase64(key)}`;
}
function legacyJianzhangMobileHash(password) {
  const input = `jz_salt_v1:${password}`;
  let h1 = 3735928559 ^ input.length;
  let h2 = 1103547991 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507) ^ Math.imul(h2 ^ h2 >>> 13, 3266489909);
  h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507) ^ Math.imul(h1 ^ h1 >>> 13, 3266489909);
  const hex1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const hex2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `msha:${hex1}${hex2}${(input.length >>> 0).toString(16).padStart(8, "0")}`;
}
function isLegacyPasswordHash(storedHash) {
  const s = String(storedHash || "");
  return !s.startsWith("pbkdf2_sha256$") && !s.startsWith("pbkdf2$");
}
async function verifyPassword(password, storedHash) {
  try {
    const raw = String(storedHash || "");
    if (!raw) return false;
    if (raw.startsWith("msha:")) {
      const expected = enc.encode(raw);
      const actual = enc.encode(legacyJianzhangMobileHash(password));
      return constantTimeEqual(actual, expected);
    }
    const parts = raw.split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256" && parts[0] !== "pbkdf2") return false;
    const iterations = Number.parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations <= 0) return false;
    const key = await deriveKeyBytesFromPassword(password, parts[2], iterations);
    return constantTimeEqual(key, base64ToBytes(parts[3]));
  } catch {
    return false;
  }
}
async function canonicalAuthSnapshotHash(snapshot) {
  const members = (snapshot?.members || []).filter((x) => x && (x.username || x.member_uuid)).map((x) => [
    String(x.username || "").trim().toLowerCase(),
    String(x.member_uuid || "").trim(),
    String(x.display_name ?? x.name ?? ""),
    String(x.password_hash || ""),
    String(x.kdf_salt || ""),
    String(x.wrapped_umk || ""),
    String(x.public_key || ""),
    String(x.wrapped_private_key || ""),
    String(x.auth_updated_at ?? x.updated_at ?? ""),
    String(x.avatar_color || "")
  ]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const deleted = (snapshot?.deleted_members || []).filter((x) => x && (x.username || x.entity_uuid || x.member_uuid)).map((x) => [
    String(x.username || "").trim().toLowerCase(),
    String(x.entity_uuid ?? x.member_uuid ?? "").trim(),
    String(x.deleted_at || "")
  ]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  return sha256Hex(JSON.stringify({ m: members, d: deleted }));
}
async function importAesKeyFromRaw(rawKeyBytes, usages = ["encrypt", "decrypt"]) {
  if (rawKeyBytes.length !== 32) throw new Error("simple-sync-kit: AES-256 key must be exactly 32 bytes");
  return subtle().importKey("raw", bs(rawKeyBytes), { name: "AES-GCM" }, false, usages);
}
async function encryptBytesAesGcm(plain, rawKeyBytes, aad) {
  const key = await importAesKeyFromRaw(rawKeyBytes, ["encrypt"]);
  const iv = randomBytes(IV_BYTES);
  const params = { name: "AES-GCM", iv: bs(iv), tagLength: 128 };
  if (aad) params.additionalData = bs(aad);
  const ct = new Uint8Array(await subtle().encrypt(params, key, bs(plain)));
  return { v: 1, alg: "AES-256-GCM", iv: bytesToBase64(iv), ct: bytesToBase64(ct) };
}
async function decryptBytesAesGcm(env, rawKeyBytes, aad) {
  const key = await importAesKeyFromRaw(rawKeyBytes, ["decrypt"]);
  const params = { name: "AES-GCM", iv: bs(base64ToBytes(env.iv)), tagLength: 128 };
  if (aad) params.additionalData = bs(aad);
  return new Uint8Array(await subtle().decrypt(params, key, bs(base64ToBytes(env.ct))));
}
async function encryptJsonWithKey(value, rawKeyBytes, aad) {
  return encryptBytesAesGcm(enc.encode(JSON.stringify(value)), rawKeyBytes, aad);
}
async function decryptJsonWithKey(env, rawKeyBytes, aad) {
  return JSON.parse(dec.decode(await decryptBytesAesGcm(env, rawKeyBytes, aad)));
}
function writeU32LE(buf, off, v) {
  buf[off] = v & 255;
  buf[off + 1] = v >>> 8 & 255;
  buf[off + 2] = v >>> 16 & 255;
  buf[off + 3] = v >>> 24 & 255;
}
function readU32LE(buf, off) {
  return (buf[off] | buf[off + 1] << 8 | buf[off + 2] << 16 | buf[off + 3] << 24) >>> 0;
}
function chunkNonce(base, index) {
  const n = base.slice();
  const idx = new Uint8Array(4);
  writeU32LE(idx, 0, index);
  for (let i = 0; i < 4; i++) n[IV_BYTES - 4 + i] ^= idx[i];
  return n;
}
async function encryptChunkedBinary(plain, keyB64) {
  const key = await importAesKeyFromRaw(base64ToBytes(keyB64), ["encrypt"]);
  const chunkCount = Math.max(1, Math.ceil(plain.length / CHUNK_SIZE_BYTES));
  const baseNonce = randomBytes(IV_BYTES);
  const parts = [];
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
      await subtle().encrypt({ name: "AES-GCM", iv: bs(chunkNonce(baseNonce, i)), tagLength: 128 }, key, bs(slice))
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
function isChunkedEncryptedBinary(encoded) {
  if (encoded.length < 24) return false;
  const magic = dec.decode(encoded.subarray(0, 4));
  return magic === CHUNK_MAGIC_V2 || magic === CHUNK_MAGIC_LEGACY_JIANKANG;
}
async function decryptChunkedBinary(encoded, keyB64) {
  if (!isChunkedEncryptedBinary(encoded)) throw new Error("simple-sync-kit: unrecognized encrypted binary container");
  const key = await importAesKeyFromRaw(base64ToBytes(keyB64), ["decrypt"]);
  const chunkCount = readU32LE(encoded, 8);
  const baseNonce = encoded.slice(12, 12 + IV_BYTES);
  let off = 24;
  const plains = [];
  let total = 0;
  for (let i = 0; i < chunkCount; i++) {
    if (off + 4 > encoded.length) throw new Error("simple-sync-kit: truncated encrypted container");
    const len = readU32LE(encoded, off);
    off += 4;
    if (len < TAG_BYTES || off + len > encoded.length) throw new Error("simple-sync-kit: corrupt encrypted chunk");
    const p = new Uint8Array(
      await subtle().decrypt(
        { name: "AES-GCM", iv: bs(chunkNonce(baseNonce, i)), tagLength: 128 },
        key,
        bs(encoded.subarray(off, off + len))
      )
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
async function createUserKeyBundle(password, iterations = DEFAULT_KDF_ITERATIONS) {
  const salt = randomBase64(16);
  const kek = await deriveKeyBytesFromPassword(password, salt, iterations);
  const umk = randomBytes(32);
  const pair = await subtle().generateKey(
    { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["encrypt", "decrypt"]
  );
  const spki = new Uint8Array(await subtle().exportKey("spki", pair.publicKey));
  const pkcs8 = new Uint8Array(await subtle().exportKey("pkcs8", pair.privateKey));
  const wrappedUmk = await encryptBytesAesGcm(umk, kek);
  const wrappedPriv = await encryptBytesAesGcm(pkcs8, umk);
  return {
    kdf_salt: salt,
    kdf_iterations: iterations,
    wrapped_umk: JSON.stringify(wrappedUmk),
    public_key: bytesToBase64(spki),
    wrapped_private_key: JSON.stringify(wrappedPriv)
  };
}
async function unlockUserKeyBundle(password, bundle) {
  const kek = await deriveKeyBytesFromPassword(password, bundle.kdf_salt, bundle.kdf_iterations ?? DEFAULT_KDF_ITERATIONS);
  const umk = await decryptBytesAesGcm(JSON.parse(bundle.wrapped_umk), kek);
  const umkKey = await importAesKeyFromRaw(umk);
  let privateKey;
  if (bundle.wrapped_private_key) {
    const pkcs8 = await decryptBytesAesGcm(JSON.parse(bundle.wrapped_private_key), umk);
    privateKey = await subtle().importKey("pkcs8", bs(pkcs8), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt", "unwrapKey"]);
  }
  return { umkB64: bytesToBase64(umk), umkKey, privateKey, publicKeyB64: bundle.public_key };
}
async function rewrapUmkWithNewPassword(umkB64, newPassword, iterations = DEFAULT_KDF_ITERATIONS) {
  const salt = randomBase64(16);
  const kek = await deriveKeyBytesFromPassword(newPassword, salt, iterations);
  const wrapped = await encryptBytesAesGcm(base64ToBytes(umkB64), kek);
  return { kdf_salt: salt, kdf_iterations: iterations, wrapped_umk: JSON.stringify(wrapped) };
}
async function wrapKeyWithRsaPublic(rawKeyB64, publicKeyB64) {
  const pub = await subtle().importKey("spki", bs(base64ToBytes(publicKeyB64)), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const ct = await subtle().encrypt({ name: "RSA-OAEP" }, pub, bs(base64ToBytes(rawKeyB64)));
  return bytesToBase64(new Uint8Array(ct));
}
async function unwrapKeyWithRsaPrivate(wrappedB64, privateKey) {
  const priv = typeof privateKey === "string" ? await subtle().importKey("pkcs8", bs(base64ToBytes(privateKey)), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]) : privateKey;
  const raw = await subtle().decrypt({ name: "RSA-OAEP" }, priv, bs(base64ToBytes(wrappedB64)));
  return bytesToBase64(new Uint8Array(raw));
}
function isLegacyJianzhangShardEnvelope(value) {
  if (!value || typeof value !== "object") return false;
  const v = value;
  return (v.format === "jianzhang_e2ee_shard_v3" || v.format === "jianzhang_e2ee_shard_v4") && typeof v.iv === "string" && typeof v.data === "string";
}
function buildLegacyJianzhangShardAad(meta) {
  return enc.encode(
    ["jianzhang_e2ee_shard_v4", meta.ledger_uuid, meta.device_id, meta.scope, meta.owner_username, meta.content_hash].join("|")
  );
}
function buildLegacyJianzhangShardJsonAad(header) {
  const envKeys = Object.keys(header.key_envelopes || {}).map((k) => k.trim().toLowerCase()).sort();
  return enc.encode(
    JSON.stringify([
      header.format,
      String(header.ledger_uuid || "").trim(),
      header.scope,
      String(header.owner_username || "").trim().toLowerCase(),
      String(header.sharing_updated_at || ""),
      String(header.ledger_updated_at || ""),
      header.is_archived ? 1 : 0,
      envKeys
    ])
  );
}
async function encryptLegacyJianzhangShard(payload, rawKeyBytes, meta, format = "jianzhang_e2ee_shard_v4") {
  const aad = format === "jianzhang_e2ee_shard_v4" ? buildLegacyJianzhangShardAad(meta) : void 0;
  const env = await encryptJsonWithKey(payload, rawKeyBytes, aad);
  return { ...meta, format, iv: env.iv, data: env.ct };
}
async function decryptLegacyJianzhangShard(envelope, rawKeyBytes) {
  if (!isLegacyJianzhangShardEnvelope(envelope)) throw new Error("simple-sync-kit: not a legacy Jianzhang shard envelope");
  const cipherEnv = { v: 1, alg: "AES-256-GCM", iv: envelope.iv, ct: envelope.data };
  if (envelope.format !== "jianzhang_e2ee_shard_v4") {
    return decryptJsonWithKey(cipherEnv, rawKeyBytes);
  }
  try {
    return await decryptJsonWithKey(cipherEnv, rawKeyBytes, buildLegacyJianzhangShardJsonAad(envelope));
  } catch {
    return decryptJsonWithKey(cipherEnv, rawKeyBytes, buildLegacyJianzhangShardAad(envelope));
  }
}
var PAIRING_PREFIX = "SMPCFG1:";
var PAIRING_MULTIPART_PREFIX = "SMPCFG1P:";
var PAIRING_URL_FRAGMENT = "#sync=";
var PAIRING_MAX_SINGLE = 520;
var PAIRING_SLICE_SIZE = 420;
var PAIRING_PIN_ITERATIONS = 2e4;
var enc2 = new TextEncoder();
var dec2 = new TextDecoder();
function bs2(u) {
  return u;
}
function invalid(message) {
  return new SyncError({ code: "INVALID_CONFIG", message });
}
function crc16(text) {
  let crc = 65535;
  for (const b of enc2.encode(text)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 32768 ? (crc << 1 ^ 4129) & 65535 : crc << 1 & 65535;
  }
  return crc.toString(16).padStart(4, "0");
}
async function derivePinKey(pin, salt, usage) {
  const s = globalThis.crypto.subtle;
  const base = await s.importKey("raw", bs2(enc2.encode(pin.trim())), "PBKDF2", false, ["deriveKey"]);
  return s.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: bs2(salt), iterations: PAIRING_PIN_ITERATIONS },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    [usage]
  );
}
async function pinEncrypt(plain, pin) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await derivePinKey(pin, salt, "encrypt");
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: bs2(iv) }, key, bs2(plain)));
  return `${bytesToBase64Url(salt)}.${bytesToBase64Url(iv)}.${bytesToBase64Url(ct)}`;
}
async function pinDecrypt(saltB64, ivB64, ctB64, pin) {
  try {
    const key = await derivePinKey(pin, base64ToBytes(saltB64), "decrypt");
    return new Uint8Array(
      await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: bs2(base64ToBytes(ivB64)) }, key, bs2(base64ToBytes(ctB64)))
    );
  } catch {
    throw new SyncError({ code: "AUTH_FAILED", message: "Incorrect pairing PIN" });
  }
}
function stripVolatile(t) {
  const { last_synced_at: _a, last_status: _b, last_message: _c, ...rest } = t;
  return rest;
}
async function encodePairingConfig(options) {
  const excludeLocal = options.excludeLocalDir !== false;
  const all = options.targets || [];
  const targets = all.filter((t) => !(excludeLocal && t.type === "local_dir")).map(stripVolatile);
  const payload = { v: 1, targets };
  if (options.appId) payload.app_id = options.appId;
  if (options.policy) payload.policy = options.policy;
  if (options.extras) payload.extras = options.extras;
  const compressed = pako.deflateRaw(enc2.encode(JSON.stringify(payload)), { level: 9 });
  const pin = (options.pin || "").trim();
  const body = pin ? `1:${await pinEncrypt(compressed, pin)}` : `0:${bytesToBase64Url(compressed)}`;
  const fullToken = `${PAIRING_PREFIX}${body}`;
  const chunks = [];
  if (fullToken.length <= PAIRING_MAX_SINGLE) {
    chunks.push(fullToken);
  } else {
    const n = Math.ceil(fullToken.length / PAIRING_SLICE_SIZE);
    for (let i = 0; i < n; i++) {
      const part = fullToken.slice(i * PAIRING_SLICE_SIZE, (i + 1) * PAIRING_SLICE_SIZE);
      chunks.push(`${PAIRING_MULTIPART_PREFIX}${i + 1}/${n}:${crc16(part)}:${part}`);
    }
  }
  const qrContents = options.universalBaseUrl ? chunks.map((c) => wrapQrChunkAsUniversalUrl(c, options.universalBaseUrl)) : chunks.slice();
  return {
    fullToken,
    chunks,
    qrContents,
    pinProtected: Boolean(pin),
    excludedLocalDirCount: all.length - targets.length,
    includedTargetCount: targets.length
  };
}
function wrapQrChunkAsUniversalUrl(chunk, baseUrl) {
  const base = baseUrl.trim().replace(/#.*$/, "");
  return `${base}${PAIRING_URL_FRAGMENT}${encodeURIComponent(chunk)}`;
}
var TOKEN_RE = /(?:SMPCFG1P?|JKCFG1P?|JZCFG[23]):[^\s"'<>]+/i;
function extractQrConfigToken(content) {
  const text = (content || "").trim();
  if (!text) return null;
  const frag = /#(?:sync|jkcfg)=([^\s&]+)/i.exec(text);
  if (frag) {
    let v = frag[1];
    try {
      v = decodeURIComponent(v);
    } catch {
    }
    return v.trim() || null;
  }
  const intent = /[;?&]S\.(?:token|sync)=([^;&\s]+)/i.exec(text);
  if (intent) {
    try {
      return decodeURIComponent(intent[1]);
    } catch {
      return intent[1];
    }
  }
  const m = TOKEN_RE.exec(text);
  return m ? m[0] : null;
}
function buildAndroidAppIntentUrl(chunk, packageName, scheme = "simplesync") {
  return `intent://pair#Intent;scheme=${scheme};package=${packageName};S.token=${encodeURIComponent(chunk)};end`;
}
function parseMultipartQrChunk(raw) {
  const m = /^(SMPCFG1P|JKCFG1P):(\d+)\/(\d+):([0-9a-f]{4}):([\s\S]+)$/i.exec((raw || "").trim());
  if (!m) return null;
  const index = Number(m[2]);
  const total = Number(m[3]);
  if (!(index >= 1 && total >= 1 && index <= total)) return null;
  const part = m[5];
  if (crc16(part) !== m[4].toLowerCase()) return null;
  return { prefix: m[1].toUpperCase(), index, total, crc: m[4].toLowerCase(), part };
}
function assembleMultipartQrChunks(rawChunks) {
  const parsed = rawChunks.map(parseMultipartQrChunk);
  if (parsed.length === 0 || parsed.some((p) => !p)) return null;
  const list = parsed;
  const total = list[0].total;
  const byIndex = /* @__PURE__ */ new Map();
  for (const p of list) {
    if (p.total !== total) return null;
    byIndex.set(p.index, p.part);
  }
  if (byIndex.size !== total) return null;
  let out = "";
  for (let i = 1; i <= total; i++) out += byIndex.get(i);
  return out;
}
function isPinProtectedPairingToken(token) {
  return /^(?:SMPCFG1|JKCFG1):1:/i.test((token || "").trim());
}
function tryInflate(bytes) {
  for (const fn of [pako.inflateRaw, pako.inflate]) {
    try {
      return fn(bytes);
    } catch {
    }
  }
  return null;
}
function bytesToPayloadJson(bytes) {
  const inflated = tryInflate(bytes);
  const text = dec2.decode(inflated ?? bytes).replace(/^\uFEFF/, "");
  try {
    return JSON.parse(text);
  } catch {
    throw invalid("Pairing token payload is corrupted");
  }
}
function asRecord(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : void 0;
}
var str = (v) => typeof v === "string" && v.trim() ? v.trim() : void 0;
function normalizeTargets(p) {
  const base = {
    enabled: true,
    include_in_sync_all: true,
    direction: "bidirectional",
    privacy_mode: "plain_vault_enc_auth",
    sync_attachments: true
  };
  const list = Array.isArray(p.targets) ? p.targets : Array.isArray(p.sync_targets) ? p.sync_targets : [];
  const out = [];
  for (const item of list) {
    const r = asRecord(item);
    if (!r) continue;
    const type = str(r.type) ?? (r.s3_bucket ? "s3" : r.server_url ? "server_api" : "webdav");
    out.push({
      ...base,
      ...r,
      id: str(r.id) ?? `t_${bytesToBase64Url(randomBytes(6))}`,
      name: str(r.name) ?? type,
      type
    });
  }
  if (out.length === 0) {
    const w = asRecord(p.webdav);
    const url = str(p.webdav_url) ?? str(p.url) ?? str(w?.url);
    if (url) {
      out.push({
        ...base,
        id: str(p.id) ?? `t_${bytesToBase64Url(randomBytes(6))}`,
        name: str(p.name) ?? "WebDAV",
        type: "webdav",
        webdav_url: url,
        webdav_user: str(p.webdav_user) ?? str(p.user) ?? str(p.username) ?? str(w?.user) ?? str(w?.username),
        webdav_pass: str(p.webdav_pass) ?? str(p.pass) ?? str(p.password) ?? str(w?.pass) ?? str(w?.password)
      });
    }
  }
  return out.filter((t) => t.type !== void 0);
}
function toResult(protocol, json) {
  const p = asRecord(json);
  if (!p) throw invalid("Pairing token payload is not an object");
  const result = { protocol, targets: normalizeTargets(p) };
  const appId = str(p.app_id) ?? str(p.appId);
  if (appId) result.appId = appId;
  const policy = asRecord(p.policy);
  if (policy) result.policy = policy;
  const extras = asRecord(p.extras);
  if (extras) result.extras = extras;
  return result;
}
function requirePin(pin) {
  const v = (pin || "").trim();
  if (!v) throw new SyncError({ code: "AUTH_FAILED", message: "This pairing code is PIN protected" });
  return v;
}
function parsePinEnvelope(body) {
  const compact = body.split(".");
  if (compact.length === 3 && compact.every(Boolean)) return [compact[0], compact[1], compact[2]];
  let obj;
  try {
    obj = asRecord(JSON.parse(body));
  } catch {
    try {
      obj = asRecord(JSON.parse(dec2.decode(base64ToBytes(body))));
    } catch {
    }
  }
  const salt = str(obj?.salt) ?? str(obj?.s);
  const iv = str(obj?.iv) ?? str(obj?.i);
  const ct = str(obj?.ct) ?? str(obj?.data) ?? str(obj?.c) ?? str(obj?.d);
  if (!salt || !iv || !ct) throw invalid("Malformed PIN-protected pairing token");
  return [salt, iv, ct];
}
async function decodeFlagged(rest, pin) {
  const m = /^([01]):([\s\S]*)$/.exec(rest);
  if (!m) throw invalid("Malformed pairing token");
  if (m[1] === "1") {
    const [s, i, c] = parsePinEnvelope(m[2]);
    return bytesToPayloadJson(await pinDecrypt(s, i, c, requirePin(pin)));
  }
  return bytesToPayloadJson(base64ToBytes(m[2]));
}
async function decodePairingToken(rawToken, pin) {
  const extracted = extractQrConfigToken(rawToken) ?? (rawToken || "").trim();
  const token = extracted.replace(/\s+/g, "");
  const multi = parseMultipartQrChunk(token);
  if (multi) {
    if (multi.total !== 1) throw invalid("Incomplete multipart pairing code: assemble all chunks first");
    return decodePairingToken(multi.part, pin);
  }
  const m = /^(SMPCFG1|JKCFG1|JZCFG3|JZCFG2):([\s\S]*)$/i.exec(token);
  if (!m) throw invalid("Unrecognized pairing token");
  const protocol = m[1].toUpperCase();
  const rest = m[2];
  if (protocol === "SMPCFG1" || protocol === "JKCFG1") {
    return toResult(protocol, await decodeFlagged(rest, pin));
  }
  if (/^1:/.test(rest)) return toResult(protocol, await decodeFlagged(rest, pin));
  return toResult(protocol, bytesToPayloadJson(base64ToBytes(rest.replace(/^0:/, ""))));
}
function endpointKey(t) {
  const norm = (s) => (s || "").trim().toLowerCase().replace(/\/+$/, "");
  switch (t.type) {
    case "webdav":
      return `webdav|${norm(t.webdav_url)}`;
    case "s3":
      return `s3|${norm(t.s3_endpoint)}|${norm(t.s3_bucket)}|${norm(t.s3_prefix)}`;
    case "server_api":
      return `server_api|${norm(t.server_url)}`;
    default:
      return `${t.type}|${norm(t.local_dir)}`;
  }
}
function applyDecodedPairingTargets(existingTargets, incomingTargets, mode = "overwrite_cloud") {
  if (mode === "overwrite_cloud") {
    const keptLocal = existingTargets.filter((t) => t.type === "local_dir");
    const cloud = incomingTargets.filter((t) => t.type !== "local_dir");
    return [...cloud.map((t) => ({ ...t })), ...keptLocal];
  }
  const result = existingTargets.map((t) => ({ ...t }));
  for (const inc of incomingTargets) {
    const key = endpointKey(inc);
    const idx = result.findIndex((e) => e.id === inc.id || endpointKey(e) === key);
    if (idx >= 0) result[idx] = { ...inc, local_dir: inc.local_dir ?? result[idx].local_dir };
    else result.push({ ...inc });
  }
  const seenIds = /* @__PURE__ */ new Set();
  const seenKeys = /* @__PURE__ */ new Set();
  return result.filter((t) => {
    const k = endpointKey(t);
    if (seenIds.has(t.id) || seenKeys.has(k)) return false;
    seenIds.add(t.id);
    seenKeys.add(k);
    return true;
  });
}

// packages/core/src/adapters/errors.ts
function sanitizeErrorBody(raw, maxLen = 160) {
  const cleaned = String(raw || "").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&amp;/gi, "&").replace(/\b(Basic|Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]").replace(/\s+/g, " ").trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}
function classifyStatus(status) {
  switch (status) {
    case 401:
      return {
        code: "AUTH_FAILED",
        retryable: false,
        hint: "\u8BA4\u8BC1\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u8D26\u53F7\u3001\u5BC6\u7801\u6216\u5E94\u7528\u4E13\u7528\u5BC6\u7801/Token \u662F\u5426\u6B63\u786E\uFF08\u575A\u679C\u4E91\u7B49\u9700\u4F7F\u7528\u5E94\u7528\u5BC6\u7801\uFF09"
      };
    case 403:
      return {
        code: "FORBIDDEN",
        retryable: false,
        hint: "\u65E0\u8BBF\u95EE\u6216\u5199\u5165\u6743\u9650\uFF0C\u8BF7\u68C0\u67E5\u76EE\u5F55\u6388\u6743\u8303\u56F4\u3001\u8D26\u53F7\u6743\u9650\u6216\u5B58\u50A8\u6876\u8BBF\u95EE\u7B56\u7565"
      };
    case 404:
      return {
        code: "NOT_FOUND",
        retryable: false,
        hint: "\u76EE\u6807\u8DEF\u5F84\u4E0D\u5B58\u5728\uFF0C\u8BF7\u68C0\u67E5\u670D\u52A1\u5730\u5740\u3001\u540C\u6B65\u76EE\u5F55\u6216\u5B58\u50A8\u6876\u540D\u79F0\u662F\u5426\u6B63\u786E"
      };
    case 429:
      return {
        code: "RATE_LIMITED",
        retryable: true,
        hint: "\u8BF7\u6C42\u8FC7\u4E8E\u9891\u7E41\u89E6\u53D1\u9650\u6D41\uFF0C\u7CFB\u7EDF\u5C06\u81EA\u52A8\u9000\u907F\u51B7\u5374\u540E\u91CD\u8BD5\uFF0C\u4E5F\u53EF\u9002\u5F53\u8C03\u5927\u540C\u6B65\u95F4\u9694"
      };
    case 503:
      return {
        code: "RATE_LIMITED",
        retryable: true,
        hint: "\u670D\u52A1\u6682\u65F6\u4E0D\u53EF\u7528\u6216\u89E6\u53D1\u5E76\u53D1\u9650\u6D41\uFF0C\u7CFB\u7EDF\u5C06\u81EA\u52A8\u9000\u907F\u540E\u91CD\u8BD5"
      };
    case 507:
      return {
        code: "QUOTA_EXCEEDED",
        retryable: false,
        hint: "\u4E91\u7AEF\u5B58\u50A8\u7A7A\u95F4\u914D\u989D\u4E0D\u8DB3\uFF0C\u8BF7\u6E05\u7406\u7F51\u76D8\u7A7A\u95F4\u6216\u5347\u7EA7\u5B58\u50A8\u5BB9\u91CF"
      };
    default:
      return {
        code: status >= 500 ? "NETWORK_ERROR" : "UNKNOWN",
        retryable: status >= 500,
        hint: status >= 500 ? "\u670D\u52A1\u7AEF\u7F51\u5173\u6216\u5185\u90E8\u5F02\u5E38\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5" : "\u670D\u52A1\u7AEF\u8FD4\u56DE\u5F02\u5E38\u54CD\u5E94\uFF0C\u8BF7\u68C0\u67E5\u540C\u6B65\u76EE\u6807\u914D\u7F6E"
      };
  }
}
async function formatHttpStorageError(resp, actionLabel, targetName) {
  let detail = "";
  try {
    if (!resp.bodyUsed && typeof resp.text === "function") {
      detail = sanitizeErrorBody(await resp.text(), 160);
    }
  } catch {
    detail = "";
  }
  const info = classifyStatus(resp.status);
  const prefix = targetName ? `[${targetName}] ` : "";
  const suffix = detail ? `\uFF08\u670D\u52A1\u7AEF\u54CD\u5E94\uFF1A${detail}\uFF09` : "";
  const message = `${prefix}${actionLabel}\u5931\u8D25\uFF08HTTP ${resp.status}\uFF09\uFF1A${info.hint}${suffix}`;
  return new SyncError({
    code: info.code,
    message,
    status: resp.status,
    retryable: info.retryable,
    detail: detail || void 0,
    targetName
  });
}
var defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function buildDefaultDelays(maxRetries = 2, baseDelayMs = 1e3) {
  const out = [];
  for (let i = 0; i < maxRetries; i++) {
    const exp = baseDelayMs * Math.pow(2, i);
    const jitter = Math.floor(Math.random() * 300);
    out.push(exp + jitter);
  }
  return out;
}
async function fetchWithRateLimitRetry(fetchFn, url, init, options = {}) {
  const hasCustomDelays = Array.isArray(options.retryDelaysMs);
  const delays = hasCustomDelays ? options.retryDelaysMs : buildDefaultDelays(options.maxRetries ?? 2, options.baseDelayMs ?? 1e3);
  const statuses = options.retryStatuses ?? [429, 503];
  const sleep = options.sleep ?? defaultSleep;
  const maxCap = options.maxRetryDelayMs ?? 15e3;
  let attempt = 0;
  for (; ; ) {
    const resp = await fetchFn(url, init);
    if (!statuses.includes(resp.status) || attempt >= delays.length) {
      return resp;
    }
    let wait = delays[attempt] ?? 0;
    if (!hasCustomDelays) {
      const retryAfterSec = Number(resp.headers?.get?.("Retry-After"));
      if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
        wait = Math.min(Math.max(wait, retryAfterSec * 1e3), maxCap);
      }
    }
    attempt++;
    if (wait > 0) {
      await sleep(wait);
    }
  }
}
function toNetworkError(e, actionLabel, targetName) {
  if (e instanceof SyncError) return e;
  const rawMsg = e instanceof Error ? e.message : String(e);
  const detail = sanitizeErrorBody(rawMsg, 160);
  const prefix = targetName ? `[${targetName}] ` : "";
  return new SyncError({
    code: "NETWORK_ERROR",
    message: `${prefix}${actionLabel}\u5931\u8D25\uFF1A\u7F51\u7EDC\u8FDE\u63A5\u5F02\u5E38\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u72B6\u6001\u6216\u670D\u52A1\u5730\u5740${detail ? `\uFF08${detail}\uFF09` : ""}`,
    retryable: true,
    detail: detail || void 0,
    targetName
  });
}

// packages/core/src/adapters/webdav.ts
var PROPFIND_ALLPROP_XML = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>';
function normalizeWebDavBaseUrl(url) {
  const trimmed = String(url || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    const encodedPath = u.pathname.split("/").map((seg) => {
      if (!seg) return "";
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch {
        return encodeURIComponent(seg);
      }
    }).join("/");
    return `${u.origin}${encodedPath}`.replace(/\/+$/, "");
  } catch {
    return trimmed;
  }
}
function detectPureBrowserPwa() {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return { active: false, origin: "" };
  }
  if (/Electron/i.test(navigator.userAgent)) return { active: false, origin: "" };
  if (window.Capacitor?.isNativePlatform?.()) {
    return { active: false, origin: "" };
  }
  if (window.location?.protocol !== "https:") return { active: false, origin: "" };
  return { active: true, origin: window.location.origin };
}
function resolveBrowserWebDavUrl(rawUrl, options = {}) {
  const trimmed = normalizeWebDavBaseUrl(rawUrl);
  if (!trimmed) return trimmed;
  const detected = detectPureBrowserPwa();
  const active = options.isPureBrowserPwa ?? detected.active;
  const origin = (options.origin ?? detected.origin).replace(/\/+$/, "");
  if (!active || !origin) return trimmed;
  const hosts = (options.proxiedHosts ?? ["dav.jianguoyun.com"]).map((h) => h.toLowerCase());
  try {
    const u = new URL(trimmed);
    if (hosts.includes(u.hostname.toLowerCase()) && u.pathname.startsWith("/dav/")) {
      const encodedPath = u.pathname.split("/").map((seg) => {
        if (!seg) return "";
        try {
          return encodeURIComponent(decodeURIComponent(seg));
        } catch {
          return encodeURIComponent(seg);
        }
      }).join("/");
      return `${origin}${encodedPath}`.replace(/\/+$/, "");
    }
  } catch {
  }
  return trimmed;
}
function encodeUrlPathSegments(path) {
  const clean = normalizeRelPath(path);
  if (!clean) return "";
  return clean.split("/").map((seg) => encodeURIComponent(seg)).join("/");
}
function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}
var WebDavAdapter = class {
  constructor(target, fetchFn, retry = {}, proxyOptions, probeDir = "") {
    this.fetchFn = fetchFn;
    this.retry = retry;
    this.targetId = target.id;
    this.name = target.name;
    this.probeDir = normalizeRelPath(probeDir);
    const rawUrl = target.webdav_url || "";
    this.baseUrl = proxyOptions === false ? normalizeWebDavBaseUrl(rawUrl) : resolveBrowserWebDavUrl(rawUrl, proxyOptions ?? {});
    const user = (target.webdav_user || "").trim();
    const pass = (target.webdav_pass || "").trim();
    if (user || pass) {
      this.authHeader = `Basic ${utf8ToBase64(`${user}:${pass}`)}`;
    }
  }
  fetchFn;
  retry;
  targetId;
  targetType = "webdav";
  baseUrl;
  authHeader;
  name;
  probeDir;
  knownDirs = /* @__PURE__ */ new Set();
  url(rel, trailingSlash = false) {
    const enc4 = encodeUrlPathSegments(rel);
    const full = enc4 ? `${this.baseUrl}/${enc4}` : this.baseUrl;
    const result = trailingSlash && !full.endsWith("/") ? `${full}/` : full;
    return /[^\x00-\x7f]/.test(result) ? encodeURI(result) : result;
  }
  async req(rel, method, headers = {}, body, trailingSlash = false) {
    if (!this.baseUrl) {
      throw new SyncError({
        code: "INVALID_CONFIG",
        message: `${this.name ? `[${this.name}] ` : ""}WebDAV \u670D\u52A1\u5730\u5740\u672A\u914D\u7F6E`,
        targetName: this.name
      });
    }
    const mergedHeaders = { ...headers };
    if (this.authHeader) {
      mergedHeaders["Authorization"] = this.authHeader;
    }
    const init = {
      method,
      headers: mergedHeaders,
      credentials: "omit",
      body
    };
    try {
      return await fetchWithRateLimitRetry(this.fetchFn, this.url(rel, trailingSlash), init, this.retry);
    } catch (e) {
      throw toNetworkError(e, method, this.name);
    }
  }
  async testConnection() {
    const start = Date.now();
    const probeName = `.simple-sync-probe-${Date.now().toString(36)}.tmp`;
    const probe = this.probeDir ? `${this.probeDir}/${probeName}` : probeName;
    let autoCreatedDir = false;
    try {
      let put = await this.req(probe, "PUT", { "Content-Type": "text/plain" }, new TextEncoder().encode("ok"));
      if (put.status === 404 || put.status === 409) {
        if (this.probeDir) {
          await this.ensureDir(this.probeDir);
          autoCreatedDir = true;
          put = await this.req(probe, "PUT", { "Content-Type": "text/plain" }, new TextEncoder().encode("ok"));
        } else {
          const mk = await this.req("", "MKCOL", {}, void 0, true);
          if (mk.ok || mk.status === 201 || mk.status === 405) {
            autoCreatedDir = true;
            put = await this.req(probe, "PUT", { "Content-Type": "text/plain" }, new TextEncoder().encode("ok"));
          }
        }
      }
      if (!put.ok) {
        throw await formatHttpStorageError(put, "\u5199\u5165\u6D4B\u8BD5", this.name);
      }
      const del = await this.req(probe, "DELETE");
      if (!del.ok && del.status !== 404) {
        throw await formatHttpStorageError(del, "\u5220\u9664\u6D4B\u8BD5", this.name);
      }
      return {
        ok: true,
        latency_ms: Math.max(0, Date.now() - start),
        message: autoCreatedDir ? "\u8FDE\u63A5\u6210\u529F\uFF0C\u5DF2\u81EA\u52A8\u521B\u5EFA\u540C\u6B65\u5B50\u76EE\u5F55\u5E76\u9A8C\u8BC1\u8BFB\u5199\u6743\u9650\u6B63\u5E38" : "\u8FDE\u63A5\u6210\u529F\uFF0CWebDAV \u8BFB\u5199\u6743\u9650\u6B63\u5E38"
      };
    } catch (e) {
      const err = e instanceof SyncError ? e : toNetworkError(e, "\u8FDE\u63A5\u6D4B\u8BD5", this.name);
      return {
        ok: false,
        latency_ms: Math.max(0, Date.now() - start),
        message: err.message,
        status: err.status,
        error_code: err.code
      };
    }
  }
  async ensureDir(relDir) {
    const clean = normalizeRelPath(relDir);
    if (!clean) return;
    const parts = clean.split("/");
    let cur = "";
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (this.knownDirs.has(cur)) continue;
      const resp = await this.req(cur, "MKCOL", {}, void 0, true);
      if (resp.ok || resp.status === 405 || resp.status === 301 || resp.status === 302) {
        this.knownDirs.add(cur);
        continue;
      }
      throw await formatHttpStorageError(resp, "\u521B\u5EFA\u76EE\u5F55", this.name);
    }
  }
  async getFile(relPath) {
    const res = await this.getFileConditional(relPath);
    return res.data;
  }
  async getFileConditional(relPath, ifNoneMatch) {
    const clean = normalizeRelPath(relPath);
    const headers = {};
    if (ifNoneMatch) {
      headers["If-None-Match"] = ifNoneMatch;
    }
    const resp = await this.req(clean, "GET", headers);
    if (resp.status === 304) {
      return {
        data: null,
        notModified: true,
        etag: resp.headers?.get?.("ETag") || ifNoneMatch
      };
    }
    if (resp.status === 404) {
      return { data: null };
    }
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, "\u8BFB\u53D6\u6587\u4EF6", this.name);
    }
    const data = new Uint8Array(await resp.arrayBuffer());
    return {
      data,
      etag: resp.headers?.get?.("ETag") || void 0
    };
  }
  async putFile(relPath, data, contentType = "application/octet-stream") {
    const clean = normalizeRelPath(relPath);
    const idx = clean.lastIndexOf("/");
    if (idx > 0) {
      await this.ensureDir(clean.slice(0, idx));
    }
    let resp = await this.req(clean, "PUT", { "Content-Type": contentType }, data);
    if (resp.status === 404 || resp.status === 409) {
      const mk = await this.req("", "MKCOL", {}, void 0, true);
      if (mk.ok || mk.status === 201 || mk.status === 405) {
        if (idx > 0) await this.ensureDir(clean.slice(0, idx));
        resp = await this.req(clean, "PUT", { "Content-Type": contentType }, data);
      }
    }
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, "\u5199\u5165\u6587\u4EF6", this.name);
    }
    return { etag: resp.headers?.get?.("ETag") || void 0 };
  }
  async deleteFile(relPath) {
    const clean = normalizeRelPath(relPath);
    const resp = await this.req(clean, "DELETE");
    if (!resp.ok && resp.status !== 404) {
      throw await formatHttpStorageError(resp, "\u5220\u9664\u6587\u4EF6", this.name);
    }
  }
  async deleteDir(relDir, options) {
    const dir = normalizeRelPath(relDir);
    if (!dir) return;
    if (!options?.verifiedNoFiles) {
      const entries = await this.listFiles(dir);
      if (entries.length > 0) return;
    }
    const resp = await this.req(dir, "DELETE", {}, void 0, true);
    if (resp.ok || resp.status === 404 || resp.status === 405 || resp.status === 409) {
      this.knownDirs.delete(dir);
      for (const known of [...this.knownDirs]) {
        if (known.startsWith(`${dir}/`)) this.knownDirs.delete(known);
      }
      return;
    }
    throw await formatHttpStorageError(resp, "\u5220\u9664\u7A7A\u76EE\u5F55", this.name);
  }
  async moveFile(fromRelPath, toRelPath) {
    const from = normalizeRelPath(fromRelPath);
    const to = normalizeRelPath(toRelPath);
    if (from === to) return true;
    const idx = to.lastIndexOf("/");
    if (idx > 0) {
      await this.ensureDir(to.slice(0, idx));
    }
    const resp = await this.req(from, "MOVE", {
      Destination: this.url(to),
      Overwrite: "T"
    });
    if (resp.ok) return true;
    if (resp.status === 404 || resp.status === 405 || resp.status === 501 || resp.status === 502) {
      return false;
    }
    throw await formatHttpStorageError(resp, "\u79FB\u52A8\u6587\u4EF6", this.name);
  }
  async listFiles(relDir = "") {
    const dir = normalizeRelPath(relDir);
    const resp = await this.req(
      dir,
      "PROPFIND",
      { Depth: "1", "Content-Type": "application/xml; charset=utf-8" },
      PROPFIND_ALLPROP_XML,
      true
    );
    if (resp.status === 404) return [];
    if (!resp.ok && resp.status !== 207) {
      throw await formatHttpStorageError(resp, "\u5217\u51FA\u76EE\u5F55", this.name);
    }
    const xml = await resp.text();
    return parsePropfind(xml, this.baseUrl, dir);
  }
};
function pickTag(block, tag) {
  const m = block.match(new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, "i"));
  return m ? m[1].trim() : void 0;
}
function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
function extractBasePath(baseUrl) {
  try {
    return safeDecode(new URL(baseUrl).pathname).replace(/\/+$/, "");
  } catch {
    if (baseUrl.startsWith("/")) {
      return safeDecode(baseUrl.split(/[?#]/)[0]).replace(/\/+$/, "");
    }
    return "";
  }
}
function parsePropfind(xml, baseUrl, relDir = "") {
  const out = [];
  const basePath = extractBasePath(baseUrl);
  const self = normalizeRelPath(relDir);
  const responseRe = /<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi;
  const rawItems = [];
  let match;
  while ((match = responseRe.exec(xml)) !== null) {
    const block = match[1];
    const hrefRaw = pickTag(block, "href");
    if (!hrefRaw) continue;
    let pathname = hrefRaw.replace(/&amp;/g, "&").trim();
    if (/^https?:\/\//i.test(pathname)) {
      try {
        pathname = new URL(pathname).pathname;
      } catch {
      }
    }
    const decoded = safeDecode(pathname);
    rawItems.push({
      decodedPath: decoded,
      hadTrailingSlash: /\/$/.test(decoded) && decoded !== "/",
      block
    });
  }
  let effectiveBase = basePath;
  if (rawItems.length > 0) {
    const matchesConfiguredBase = Boolean(basePath) && rawItems.some(
      ({ decodedPath }) => decodedPath === basePath || decodedPath === `${basePath}/` || decodedPath.startsWith(`${basePath}/`)
    );
    if (!matchesConfiguredBase && rawItems[0]) {
      const firstClean = rawItems[0].decodedPath.replace(/\/+$/, "");
      if (self && firstClean.endsWith(`/${self}`)) {
        const candidate = firstClean.slice(0, firstClean.length - self.length - 1);
        if (rawItems.every((it) => it.decodedPath === candidate || it.decodedPath.startsWith(`${candidate}/`))) {
          effectiveBase = candidate;
        }
      } else if (!self && firstClean && rawItems.every((it) => it.decodedPath === firstClean || it.decodedPath.startsWith(`${firstClean}/`))) {
        effectiveBase = firstClean;
      }
    }
  }
  const seen = /* @__PURE__ */ new Set();
  for (const item of rawItems) {
    let rel = item.decodedPath;
    if (effectiveBase) {
      if (rel === effectiveBase || rel === `${effectiveBase}/`) {
        rel = "";
      } else if (rel.startsWith(`${effectiveBase}/`)) {
        rel = rel.slice(effectiveBase.length + 1);
      }
    }
    let path;
    try {
      path = normalizeRelPath(rel);
    } catch {
      continue;
    }
    if (!path || path === self || seen.has(path)) continue;
    seen.add(path);
    const resourceType = pickTag(item.block, "resourcetype");
    const isDir = /<(?:[\w-]+:)?collection\b/i.test(resourceType ?? item.block) || item.hadTrailingSlash;
    const etag = pickTag(item.block, "getetag")?.replace(/&quot;/g, '"');
    const sizeStr = pickTag(item.block, "getcontentlength");
    out.push({
      path,
      isDir,
      etag: etag || void 0,
      size: sizeStr && /^\d+$/.test(sizeStr) ? Number(sizeStr) : void 0,
      lastModified: pickTag(item.block, "getlastmodified") || void 0
    });
  }
  return out;
}

// packages/core/src/adapters/s3.ts
var enc3 = new TextEncoder();
function toHex2(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}
async function sha256Hex2(data) {
  const bytes = typeof data === "string" ? enc3.encode(data) : data;
  return toHex2(await crypto.subtle.digest("SHA-256", bytes));
}
async function hmacSha256(key, data) {
  const raw = typeof key === "string" ? enc3.encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    raw,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, enc3.encode(data)));
}
function uriEncode(s, keepSlash = false) {
  const encoded = encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()
  );
  return keepSlash ? encoded.replace(/%2F/g, "/") : encoded;
}
function safeDecode2(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
async function signSigV4(input) {
  const service = input.service || "s3";
  const now = input.now || /* @__PURE__ */ new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const headers = {};
  for (const [k, v] of Object.entries(input.headers)) {
    headers[k.toLowerCase()] = String(v).trim().replace(/\s+/g, " ");
  }
  headers["host"] = input.url.host;
  headers["x-amz-date"] = amzDate;
  headers["x-amz-content-sha256"] = input.payloadHash;
  const sortedHeaderNames = Object.keys(headers).sort();
  const canonicalHeaders = sortedHeaderNames.map((n) => `${n}:${headers[n]}
`).join("");
  const signedHeaders = sortedHeaderNames.join(";");
  const canonicalQuery = [...input.url.searchParams.entries()].map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort((a, b) => a[0] === b[0] ? a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0 : a[0] < b[0] ? -1 : 1).map(([k, v]) => `${k}=${v}`).join("&");
  const canonicalPath = input.url.pathname.split("/").map((seg) => uriEncode(safeDecode2(seg))).join("/") || "/";
  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalPath,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash
  ].join("\n");
  const credentialScope = `${dateStamp}/${input.region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex2(canonicalRequest)
  ].join("\n");
  const kDate = await hmacSha256(`AWS4${input.secretKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, input.region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex2(await hmacSha256(kSigning, stringToSign));
  headers["authorization"] = `AWS4-HMAC-SHA256 Credential=${input.accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return headers;
}
function parseEndpointUrl(rawEndpoint) {
  let ep = String(rawEndpoint || "").trim();
  if (!ep || ep.includes("<") || ep.includes(">")) return null;
  if (!/^https?:\/\//i.test(ep)) {
    ep = `https://${ep}`;
  }
  try {
    return new URL(ep);
  } catch {
    return null;
  }
}
function resolvePathStyle(target, endpoint) {
  if (typeof target.s3_force_path_style === "boolean") {
    return target.s3_force_path_style;
  }
  if (!endpoint) return false;
  const host = endpoint.hostname.toLowerCase();
  const isIpOrLocal = host === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");
  const isPathStyleProvider = target.provider === "r2" || target.provider === "minio" || host.endsWith(".r2.cloudflarestorage.com");
  return isIpOrLocal || isPathStyleProvider;
}
var S3CompatibleAdapter = class {
  constructor(target, fetchFn, retry = {}, nowFn = () => /* @__PURE__ */ new Date()) {
    this.fetchFn = fetchFn;
    this.retry = retry;
    this.nowFn = nowFn;
    this.targetId = target.id;
    this.name = target.name;
    this.endpoint = parseEndpointUrl(target.s3_endpoint || "");
    this.region = (target.s3_region || "").trim() || "auto";
    this.bucket = (target.s3_bucket || "").trim();
    this.prefix = normalizeRelPath(target.s3_prefix || "");
    this.accessKey = (target.s3_access_key || "").trim();
    this.secretKey = (target.s3_secret_key || "").trim();
    this.pathStyle = resolvePathStyle(target, this.endpoint);
  }
  fetchFn;
  retry;
  nowFn;
  targetId;
  targetType = "s3";
  name;
  endpoint;
  region;
  bucket;
  prefix;
  accessKey;
  secretKey;
  pathStyle;
  moveSupported = true;
  assertConfigured() {
    const prefix = this.name ? `[${this.name}] ` : "";
    if (!this.endpoint) {
      throw new SyncError({
        code: "INVALID_CONFIG",
        message: `${prefix}S3 Endpoint \u672A\u914D\u7F6E\u6216\u683C\u5F0F\u65E0\u6548`,
        targetName: this.name
      });
    }
    if (!this.bucket) {
      throw new SyncError({
        code: "INVALID_CONFIG",
        message: `${prefix}S3 Bucket \u5B58\u50A8\u6876\u540D\u79F0\u672A\u914D\u7F6E`,
        targetName: this.name
      });
    }
    if (!this.accessKey || !this.secretKey) {
      throw new SyncError({
        code: "INVALID_CONFIG",
        message: `${prefix}S3 AccessKey / SecretKey \u672A\u914D\u7F6E`,
        targetName: this.name
      });
    }
    return this.endpoint;
  }
  key(rel) {
    const clean = normalizeRelPath(rel);
    return this.prefix ? clean ? `${this.prefix}/${clean}` : this.prefix : clean;
  }
  buildUrl(objectKey, query = "") {
    const endpoint = this.assertConfigured();
    const basePath = endpoint.pathname.replace(/\/+$/, "");
    const encKey = objectKey.split("/").filter(Boolean).map((seg) => uriEncode(seg)).join("/");
    let host = endpoint.host;
    let path;
    if (this.pathStyle) {
      path = `${basePath}/${uriEncode(this.bucket)}${encKey ? "/" + encKey : ""}`;
    } else {
      const bucketPrefix = `${this.bucket.toLowerCase()}.`;
      if (!host.toLowerCase().startsWith(bucketPrefix)) {
        host = `${this.bucket}.${host}`;
      }
      path = `${basePath}${encKey ? "/" + encKey : "/"}`;
    }
    return new URL(`${endpoint.protocol}//${host}${path}${query ? "?" + query : ""}`);
  }
  async send(method, objectKey, opts = {}) {
    const url = this.buildUrl(objectKey, opts.query);
    const body = opts.body;
    const payloadHash = await sha256Hex2(body ?? "");
    const executeSigned = async () => {
      const signedHeaders = await signSigV4({
        method,
        url,
        headers: opts.headers || {},
        payloadHash,
        accessKey: this.accessKey,
        secretKey: this.secretKey,
        region: this.region,
        now: this.nowFn()
      });
      delete signedHeaders["host"];
      return this.fetchFn(url.toString(), {
        method,
        headers: signedHeaders,
        body,
        credentials: "omit"
      });
    };
    try {
      return await fetchWithRateLimitRetry(executeSigned, url.toString(), void 0, this.retry);
    } catch (e) {
      throw toNetworkError(e, method, this.name);
    }
  }
  async testConnection() {
    const start = Date.now();
    const probe = `.simple-sync-probe-${Date.now().toString(36)}.tmp`;
    try {
      const put = await this.send("PUT", this.key(probe), {
        headers: { "Content-Type": "text/plain" },
        body: enc3.encode("ok")
      });
      if (!put.ok) {
        throw await formatHttpStorageError(put, "\u5199\u5165\u6D4B\u8BD5", this.name);
      }
      const del = await this.send("DELETE", this.key(probe));
      if (!del.ok && del.status !== 404) {
        throw await formatHttpStorageError(del, "\u5220\u9664\u6D4B\u8BD5", this.name);
      }
      return {
        ok: true,
        latency_ms: Math.max(0, Date.now() - start),
        message: "\u8FDE\u63A5\u6210\u529F\uFF0CS3 \u5BF9\u8C61\u5B58\u50A8\u8BFB\u5199\u6743\u9650\u6B63\u5E38"
      };
    } catch (e) {
      const err = e instanceof SyncError ? e : toNetworkError(e, "\u8FDE\u63A5\u6D4B\u8BD5", this.name);
      return {
        ok: false,
        latency_ms: Math.max(0, Date.now() - start),
        message: err.message,
        status: err.status,
        error_code: err.code
      };
    }
  }
  /** S3 object storage has a flat key namespace and does not require directory pre-creation. */
  async ensureDir(_relDir) {
  }
  async getFile(relPath) {
    const res = await this.getFileConditional(relPath);
    return res.data;
  }
  async getFileConditional(relPath, ifNoneMatch) {
    const headers = {};
    if (ifNoneMatch) {
      headers["If-None-Match"] = ifNoneMatch;
    }
    const resp = await this.send("GET", this.key(relPath), { headers });
    if (resp.status === 304) {
      return {
        data: null,
        notModified: true,
        etag: resp.headers?.get?.("ETag") || ifNoneMatch
      };
    }
    if (resp.status === 404) {
      return { data: null };
    }
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, "\u8BFB\u53D6\u6587\u4EF6", this.name);
    }
    return {
      data: new Uint8Array(await resp.arrayBuffer()),
      etag: resp.headers?.get?.("ETag") || void 0
    };
  }
  async putFile(relPath, data, contentType = "application/octet-stream") {
    const resp = await this.send("PUT", this.key(relPath), {
      headers: { "Content-Type": contentType },
      body: data
    });
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, "\u5199\u5165\u6587\u4EF6", this.name);
    }
    return { etag: resp.headers?.get?.("ETag") || void 0 };
  }
  async deleteFile(relPath) {
    const resp = await this.send("DELETE", this.key(relPath));
    if (!resp.ok && resp.status !== 404) {
      throw await formatHttpStorageError(resp, "\u5220\u9664\u6587\u4EF6", this.name);
    }
  }
  async moveFile(fromRelPath, toRelPath) {
    if (!this.moveSupported) return false;
    const fromClean = normalizeRelPath(fromRelPath);
    const toClean = normalizeRelPath(toRelPath);
    if (fromClean === toClean) return true;
    const fromKey = this.key(fromClean);
    const toKey = this.key(toClean);
    const encodedSourceKey = fromKey.split("/").filter(Boolean).map((seg) => uriEncode(seg)).join("/");
    const copySource = `/${uriEncode(this.bucket)}/${encodedSourceKey}`;
    const copy = await this.send("PUT", toKey, {
      headers: { "x-amz-copy-source": copySource }
    });
    if (copy.status === 501 || copy.status === 405) {
      this.moveSupported = false;
      return false;
    }
    if (copy.status === 404) {
      return false;
    }
    if (!copy.ok) {
      throw await formatHttpStorageError(copy, "\u670D\u52A1\u7AEF\u590D\u5236\u6587\u4EF6", this.name);
    }
    if (!copy.bodyUsed && typeof copy.text === "function") {
      const copyBody = await copy.text();
      if (/<Error[\s>]/i.test(copyBody)) {
        return false;
      }
    }
    await this.deleteFile(fromClean);
    return true;
  }
  async listFiles(relDir = "") {
    const dir = normalizeRelPath(relDir);
    const full = this.key(dir);
    const prefix = full ? `${full}/` : "";
    const out = [];
    let token = "";
    const stripLen = this.prefix ? this.prefix.length + 1 : 0;
    for (let page = 0; page < 100; page++) {
      const query = [
        "delimiter=%2F",
        "list-type=2",
        ...token ? [`continuation-token=${uriEncode(token)}`] : [],
        `prefix=${uriEncode(prefix)}`
      ].join("&");
      const resp = await this.send("GET", "", { query });
      if (!resp.ok) {
        throw await formatHttpStorageError(resp, "\u5217\u51FA\u76EE\u5F55", this.name);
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
          lastModified: /<LastModified>([\s\S]*?)<\/LastModified>/.exec(m[1])?.[1]
        });
      }
      for (const m of xml.matchAll(/<CommonPrefixes>\s*<Prefix>([\s\S]*?)<\/Prefix>/g)) {
        const rel = unescapeXml(m[1]).slice(stripLen).replace(/\/$/, "");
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
};
function unescapeXml(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

// packages/core/src/adapters/serverApi.ts
var SERVER_API_CHUNK_SIZE = 4 * 1024 * 1024;
function fingerprintBytes(data) {
  const len = data.byteLength;
  if (len === 0) return "0:0";
  const head = data[0];
  const mid = data[len >> 1];
  const tail = data[len - 1];
  return `${len}:${head}-${mid}-${tail}`;
}
function generateUploadId() {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint8Array(8);
    crypto.getRandomValues(buf);
    let hex = "";
    for (let i = 0; i < buf.length; i++) {
      hex += buf[i].toString(16).padStart(2, "0");
    }
    return `${Date.now().toString(36)}_${hex}`;
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
var ServerApiAdapter = class {
  constructor(target, fetchFn, retry = {}, chunkSize = SERVER_API_CHUNK_SIZE) {
    this.fetchFn = fetchFn;
    this.retry = retry;
    this.chunkSize = chunkSize;
    this.targetId = target.id;
    this.name = target.name;
    this.baseUrl = (target.server_url || "").trim().replace(/\/+$/, "");
    this.token = (target.server_token || "").trim();
  }
  fetchFn;
  retry;
  chunkSize;
  targetId;
  targetType = "server_api";
  name;
  baseUrl;
  token;
  pendingSessions = /* @__PURE__ */ new Map();
  async req(path, init = {}, actionLabel = "\u8BF7\u6C42") {
    if (!this.baseUrl) {
      throw new SyncError({
        code: "INVALID_CONFIG",
        message: `${this.name ? `[${this.name}] ` : ""}\u81EA\u5EFA\u540C\u6B65\u670D\u52A1\u5668\u5730\u5740\u672A\u914D\u7F6E`,
        targetName: this.name
      });
    }
    const headers = { ...init.headers || {} };
    if (this.token) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }
    try {
      return await fetchWithRateLimitRetry(
        this.fetchFn,
        `${this.baseUrl}${path}`,
        { ...init, headers, credentials: "omit" },
        this.retry
      );
    } catch (e) {
      throw toNetworkError(e, actionLabel, this.name);
    }
  }
  fileUrl(rel, endpoint = "/v1/files") {
    return `${endpoint}?path=${encodeURIComponent(normalizeRelPath(rel))}`;
  }
  async testConnection() {
    const start = Date.now();
    try {
      const resp = await this.req("/v1/health", { method: "GET" }, "\u5065\u5EB7\u68C0\u67E5");
      if (!resp.ok) {
        throw await formatHttpStorageError(resp, "\u5065\u5EB7\u68C0\u67E5", this.name);
      }
      return {
        ok: true,
        latency_ms: Math.max(0, Date.now() - start),
        message: "\u81EA\u5EFA\u540C\u6B65\u670D\u52A1\u5668\u8FDE\u63A5\u6210\u529F"
      };
    } catch (e) {
      const err = e instanceof SyncError ? e : toNetworkError(e, "\u8FDE\u63A5\u6D4B\u8BD5", this.name);
      return {
        ok: false,
        latency_ms: Math.max(0, Date.now() - start),
        message: err.message,
        status: err.status,
        error_code: err.code
      };
    }
  }
  async ensureDir(_relDir) {
  }
  async getFile(relPath) {
    const res = await this.getFileConditional(relPath);
    return res.data;
  }
  async getFileConditional(relPath, ifNoneMatch) {
    const headers = {};
    if (ifNoneMatch) {
      headers["If-None-Match"] = ifNoneMatch;
    }
    const resp = await this.req(this.fileUrl(relPath), { method: "GET", headers }, "\u8BFB\u53D6\u6587\u4EF6");
    if (resp.status === 304) {
      return {
        data: null,
        notModified: true,
        etag: resp.headers?.get?.("ETag") || ifNoneMatch
      };
    }
    if (resp.status === 404) {
      return { data: null };
    }
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, "\u8BFB\u53D6\u6587\u4EF6", this.name);
    }
    return {
      data: new Uint8Array(await resp.arrayBuffer()),
      etag: resp.headers?.get?.("ETag") || void 0
    };
  }
  async putFile(relPath, data, contentType = "application/octet-stream") {
    const clean = normalizeRelPath(relPath);
    if (data.byteLength <= this.chunkSize) {
      const resp = await this.req(
        this.fileUrl(clean),
        {
          method: "PUT",
          headers: { "Content-Type": contentType },
          body: data
        },
        "\u5199\u5165\u6587\u4EF6"
      );
      if (!resp.ok) {
        throw await formatHttpStorageError(resp, "\u5199\u5165\u6587\u4EF6", this.name);
      }
      return { etag: resp.headers?.get?.("ETag") || void 0 };
    }
    const total = Math.ceil(data.byteLength / this.chunkSize);
    const sessionKey = `${clean}::${fingerprintBytes(data)}`;
    let session = this.pendingSessions.get(sessionKey);
    if (!session || session.totalChunks !== total) {
      session = {
        uploadId: generateUploadId(),
        nextChunkIndex: 0,
        totalChunks: total
      };
      this.pendingSessions.set(sessionKey, session);
    }
    let etag;
    for (let i = session.nextChunkIndex; i < total; i++) {
      const startOffset = i * this.chunkSize;
      const endOffset = Math.min(data.byteLength, (i + 1) * this.chunkSize);
      const part = data.subarray(startOffset, endOffset);
      const chunkUrl = `${this.fileUrl(clean, "/v1/files/chunk")}&upload_id=${encodeURIComponent(session.uploadId)}&index=${i}&total=${total}`;
      const resp = await this.req(
        chunkUrl,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Upload-Content-Type": contentType,
            "X-Chunk-Index": String(i),
            "X-Chunk-Total": String(total),
            "X-Total-Size": String(data.byteLength)
          },
          body: part
        },
        `\u5206\u5757\u4E0A\u4F20(${i + 1}/${total})`
      );
      if (!resp.ok) {
        if (resp.status === 404 || resp.status === 410 || resp.status === 400) {
          this.pendingSessions.delete(sessionKey);
        }
        throw await formatHttpStorageError(resp, `\u5206\u5757\u4E0A\u4F20(${i + 1}/${total})`, this.name);
      }
      session.nextChunkIndex = i + 1;
      if (i === total - 1) {
        etag = resp.headers?.get?.("ETag") || void 0;
        if (!etag && resp.headers?.get?.("Content-Type")?.includes("application/json")) {
          try {
            const payload = await resp.json();
            if (payload?.etag) etag = payload.etag;
          } catch {
          }
        }
      }
    }
    this.pendingSessions.delete(sessionKey);
    return { etag };
  }
  async deleteFile(relPath) {
    const resp = await this.req(this.fileUrl(relPath), { method: "DELETE" }, "\u5220\u9664\u6587\u4EF6");
    if (!resp.ok && resp.status !== 404) {
      throw await formatHttpStorageError(resp, "\u5220\u9664\u6587\u4EF6", this.name);
    }
  }
  async moveFile(fromRelPath, toRelPath) {
    const from = normalizeRelPath(fromRelPath);
    const to = normalizeRelPath(toRelPath);
    if (from === to) return true;
    const resp = await this.req(
      "/v1/files/move",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from, to })
      },
      "\u79FB\u52A8\u6587\u4EF6"
    );
    if (resp.ok) return true;
    if (resp.status === 404 || resp.status === 405 || resp.status === 501) {
      return false;
    }
    throw await formatHttpStorageError(resp, "\u79FB\u52A8\u6587\u4EF6", this.name);
  }
  async listFiles(relDir = "") {
    const clean = normalizeRelPath(relDir);
    const resp = await this.req(
      `/v1/files?list=1&path=${encodeURIComponent(clean)}`,
      {
        method: "GET",
        headers: { Accept: "application/json" }
      },
      "\u5217\u51FA\u76EE\u5F55"
    );
    if (resp.status === 404) return [];
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, "\u5217\u51FA\u76EE\u5F55", this.name);
    }
    const json = await resp.json();
    return Array.isArray(json) ? json : json.files || [];
  }
};

// packages/core/src/adapters/memory.ts
var FAULT_META = {
  401: { code: "AUTH_FAILED", retryable: false, msg: "\u8BA4\u8BC1\u5931\u8D25" },
  403: { code: "FORBIDDEN", retryable: false, msg: "\u65E0\u8BBF\u95EE\u6743\u9650" },
  404: { code: "NOT_FOUND", retryable: false, msg: "\u76EE\u6807\u8DEF\u5F84\u4E0D\u5B58\u5728" },
  429: { code: "RATE_LIMITED", retryable: true, msg: "\u8BF7\u6C42\u8FC7\u4E8E\u9891\u7E41\u89E6\u53D1\u9650\u6D41" },
  503: { code: "RATE_LIMITED", retryable: true, msg: "\u670D\u52A1\u6682\u65F6\u4E0D\u53EF\u7528\u6216\u89E6\u53D1\u9650\u6D41" },
  507: { code: "QUOTA_EXCEEDED", retryable: false, msg: "\u4E91\u7AEF\u5B58\u50A8\u7A7A\u95F4\u914D\u989D\u4E0D\u8DB3" }
};
var textEncoder = new TextEncoder();
var textDecoder = new TextDecoder();
var MemoryStorageAdapter = class {
  constructor(targetId = "memory", options = {}) {
    this.targetId = targetId;
    this.supportsMove = options.supportsMove ?? true;
    this.targetType = options.targetType ?? "webdav";
  }
  targetId;
  targetType;
  files = /* @__PURE__ */ new Map();
  dirs = /* @__PURE__ */ new Set();
  stats = {
    puts: 0,
    gets: 0,
    deletes: 0,
    moves: 0,
    lists: 0,
    ensureDirs: 0,
    tests: 0,
    notModified: 0
  };
  supportsMove;
  faults = [];
  counter = 0;
  injectFault(fault) {
    this.faults.push({
      ...fault,
      remaining: fault.times ?? 1,
      skip: fault.after ?? 0
    });
  }
  clearFaults() {
    this.faults = [];
  }
  resetStats() {
    for (const k of Object.keys(this.stats)) {
      this.stats[k] = 0;
    }
  }
  registerParentDirs(cleanRelPath) {
    const idx = cleanRelPath.lastIndexOf("/");
    if (idx <= 0) return;
    let cur = "";
    for (const part of cleanRelPath.slice(0, idx).split("/")) {
      cur = cur ? `${cur}/${part}` : part;
      this.dirs.add(cur);
    }
  }
  checkFault(op, rel = "") {
    const normRel = rel ? normalizeRelPath(rel) : "";
    for (const f of this.faults) {
      if (f.remaining <= 0) continue;
      if (f.op && f.op !== "*" && f.op !== op) continue;
      if (f.pathPrefix !== void 0) {
        const normPrefix = normalizeRelPath(f.pathPrefix);
        if (!normRel.startsWith(normPrefix)) continue;
      }
      if (f.skip > 0) {
        f.skip--;
        continue;
      }
      f.remaining--;
      if (f.kind === "network") {
        throw new SyncError({
          code: "NETWORK_ERROR",
          message: `[${this.targetId}] \u7F51\u7EDC\u8FDE\u63A5\u4E2D\u65AD`,
          retryable: true,
          targetName: this.targetId
        });
      }
      const meta = FAULT_META[f.kind];
      throw new SyncError({
        code: meta.code,
        message: `[${this.targetId}] ${meta.msg}\uFF08HTTP ${f.kind}\uFF09`,
        status: f.kind,
        retryable: meta.retryable,
        targetName: this.targetId
      });
    }
  }
  nextEtag() {
    return `"mem-${++this.counter}"`;
  }
  async testConnection() {
    this.stats.tests++;
    try {
      this.checkFault("test");
      return { ok: true, latency_ms: 0, message: "\u5185\u5B58\u5B58\u50A8\u8FDE\u63A5\u6B63\u5E38" };
    } catch (e) {
      const err = e;
      return {
        ok: false,
        latency_ms: 0,
        message: err.message,
        status: err.status,
        error_code: err.code
      };
    }
  }
  async ensureDir(relDir) {
    this.stats.ensureDirs++;
    const clean = normalizeRelPath(relDir);
    this.checkFault("ensureDir", clean);
    let cur = "";
    for (const part of clean.split("/").filter(Boolean)) {
      cur = cur ? `${cur}/${part}` : part;
      this.dirs.add(cur);
    }
  }
  async getFile(relPath) {
    const res = await this.getFileConditional(relPath);
    return res.data;
  }
  async getFileConditional(relPath, ifNoneMatch) {
    this.stats.gets++;
    const clean = normalizeRelPath(relPath);
    this.checkFault("get", clean);
    const entry = this.files.get(clean);
    if (!entry) return { data: null };
    if (ifNoneMatch && ifNoneMatch === entry.etag) {
      this.stats.notModified++;
      return { data: null, notModified: true, etag: entry.etag };
    }
    return { data: entry.data.slice(), etag: entry.etag };
  }
  async putFile(relPath, data, contentType) {
    this.stats.puts++;
    const clean = normalizeRelPath(relPath);
    this.checkFault("put", clean);
    this.registerParentDirs(clean);
    const etag = this.nextEtag();
    this.files.set(clean, {
      data: data.slice(),
      etag,
      contentType,
      lastModified: (/* @__PURE__ */ new Date()).toUTCString()
    });
    return { etag };
  }
  async deleteFile(relPath) {
    this.stats.deletes++;
    const clean = normalizeRelPath(relPath);
    this.checkFault("delete", clean);
    this.files.delete(clean);
  }
  async deleteDir(relDir, options) {
    const dir = normalizeRelPath(relDir);
    if (!dir) return;
    const prefix = `${dir}/`;
    for (const f of this.files.keys()) {
      if (f.startsWith(prefix)) return;
    }
    if (options?.verifiedNoFiles) {
      for (const d of [...this.dirs]) {
        if (d === dir || d.startsWith(prefix)) this.dirs.delete(d);
      }
      return;
    }
    for (const d of this.dirs) {
      if (d !== dir && d.startsWith(prefix)) return;
    }
    this.dirs.delete(dir);
  }
  async moveFile(fromRelPath, toRelPath) {
    const from = normalizeRelPath(fromRelPath);
    const to = normalizeRelPath(toRelPath);
    this.checkFault("move", from);
    if (!this.supportsMove) return false;
    const entry = this.files.get(from);
    if (!entry) return false;
    this.stats.moves++;
    if (from === to) return true;
    this.registerParentDirs(to);
    this.files.delete(from);
    this.files.set(to, {
      ...entry,
      etag: this.nextEtag(),
      lastModified: (/* @__PURE__ */ new Date()).toUTCString()
    });
    return true;
  }
  async listFiles(relDir = "") {
    this.stats.lists++;
    const dir = normalizeRelPath(relDir);
    this.checkFault("list", dir);
    const prefix = dir ? `${dir}/` : "";
    const out = /* @__PURE__ */ new Map();
    for (const [p, entry] of this.files) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (!rest) continue;
      const slashIdx = rest.indexOf("/");
      if (slashIdx < 0) {
        out.set(p, {
          path: p,
          isDir: false,
          etag: entry.etag,
          size: entry.data.byteLength,
          lastModified: entry.lastModified
        });
      } else {
        const subDir = prefix + rest.slice(0, slashIdx);
        if (!out.has(subDir)) {
          out.set(subDir, { path: subDir, isDir: true });
        }
      }
    }
    for (const d of this.dirs) {
      if (!d.startsWith(prefix) || d === dir) continue;
      const rest = d.slice(prefix.length);
      if (rest && !rest.includes("/") && !out.has(d)) {
        out.set(d, { path: d, isDir: true });
      }
    }
    return [...out.values()];
  }
  // Convenience helpers for clean test setup and assertions (do not affect stats unless via adapter methods)
  hasFile(relPath) {
    return this.files.has(normalizeRelPath(relPath));
  }
  listAllFilePaths() {
    return [...this.files.keys()].sort();
  }
  seedText(relPath, content) {
    const clean = normalizeRelPath(relPath);
    this.registerParentDirs(clean);
    this.files.set(clean, {
      data: textEncoder.encode(content),
      etag: this.nextEtag(),
      contentType: "text/plain; charset=utf-8",
      lastModified: (/* @__PURE__ */ new Date()).toUTCString()
    });
  }
  seedJson(relPath, value) {
    this.seedText(relPath, JSON.stringify(value, null, 2));
  }
  readTextDirect(relPath) {
    const entry = this.files.get(normalizeRelPath(relPath));
    return entry ? textDecoder.decode(entry.data) : null;
  }
  readJsonDirect(relPath) {
    const raw = this.readTextDirect(relPath);
    return raw !== null ? JSON.parse(raw) : null;
  }
};

// packages/core/src/adapters/index.ts
function createCoreStorageAdapter(target, fetchFn, options = {}) {
  const resolvedFetch = fetchFn ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : void 0);
  if (!resolvedFetch) {
    throw new SyncError({
      code: "INVALID_CONFIG",
      message: `${target.name ? `[${target.name}] ` : ""}\u672A\u63D0\u4F9B\u53EF\u7528\u7684 fetch \u5B9E\u73B0`,
      targetName: target.name
    });
  }
  const effectiveTarget = options.appId ? normalizeTargetRootForApp(target, options.appId) : target;
  const probeDir = options.appId ? normalizeAppId(options.appId) : "";
  switch (effectiveTarget.type) {
    case "webdav":
      return new WebDavAdapter(effectiveTarget, resolvedFetch, options.retry, void 0, probeDir);
    case "s3":
      return new S3CompatibleAdapter(effectiveTarget, resolvedFetch, options.retry, options.now);
    case "server_api":
      return new ServerApiAdapter(effectiveTarget, resolvedFetch, options.retry, options.serverChunkSize);
    default:
      throw new SyncError({
        code: "INVALID_CONFIG",
        message: `${effectiveTarget.name ? `[${effectiveTarget.name}] ` : ""}\u6838\u5FC3\u5C42\u4E0D\u652F\u6301\u7684\u5B58\u50A8\u7C7B\u578B\uFF1A${effectiveTarget.type}\uFF08\u672C\u5730\u76EE\u5F55\u8BF7\u4F7F\u7528 @simple-sync-kit/node \u9002\u914D\u5668\uFF09`,
        targetName: effectiveTarget.name
      });
  }
}

// packages/core/src/presets/index.ts
var SYNC_TARGET_PRESETS = [
  // ── 1. 国内 WebDAV (4) ──────────────────────────────────────
  {
    key: "webdav_jianguoyun",
    region: "domestic",
    category: "webdav",
    type: "webdav",
    label: "\u575A\u679C\u4E91 WebDAV",
    defaultName: "\u575A\u679C\u4E91 WebDAV",
    provider: "jianguoyun",
    webdav_url: "https://dav.jianguoyun.com/dav/SimpleSync",
    hint: "\u586B\u5199\u591A\u5E94\u7528\u901A\u7528\u7684\u540C\u6B65\u6839\u76EE\u5F55\u5373\u53EF\uFF08\u5982 https://dav.jianguoyun.com/dav/\u8F6F\u4EF6\u540C\u6B65/DAV\uFF09\uFF0C\u8F6F\u4EF6\u4F1A\u81EA\u52A8\u5728\u5176\u4E2D\u6309\u5E94\u7528\u540D\uFF08\u5982 SimpleWell / SimpleLedger\uFF09\u72EC\u7ACB\u5EFA\u76EE\u5F55\u9694\u79BB\uFF1B\u5BC6\u7801\u8BF7\u4F7F\u7528\u575A\u679C\u4E91\u7B2C\u4E09\u65B9\u5E94\u7528\u4E13\u7528\u5BC6\u7801\u3002"
  },
  {
    key: "webdav_alist",
    region: "domestic",
    category: "webdav",
    type: "webdav",
    label: "Alist / OpenList WebDAV",
    defaultName: "Alist WebDAV",
    provider: "alist",
    webdav_url: "http://127.0.0.1:5244/dav/SimpleSync",
    hint: "\u901A\u8FC7 Alist / OpenList \u805A\u5408\u6302\u8F7D\u767E\u5EA6\u3001\u963F\u91CC\u3001\u5938\u514B\u3001\u5929\u7FFC\u7B49\u7F51\u76D8\uFF0C\u5730\u5740\u8DEF\u5F84\u901A\u5E38\u4EE5 /dav/ \u5F00\u5934\u5E76\u9700\u5F00\u542F\u7528\u6237 WebDAV \u5199\u5165\u6743\u9650\u3002"
  },
  {
    key: "webdav_123pan",
    region: "domestic",
    category: "webdav",
    type: "webdav",
    label: "123\u4E91\u76D8 WebDAV",
    defaultName: "123\u4E91\u76D8 WebDAV",
    provider: "123pan",
    webdav_url: "https://webdav.123pan.cn/webdav/SimpleSync",
    hint: "\u8BF7\u5728 123\u4E91\u76D8\u300C\u8BBE\u7F6E \u2192 WebDAV \u7BA1\u7406\u300D\u5F00\u542F\u670D\u52A1\u5E76\u590D\u5236\u4E13\u5C5E\u8D26\u53F7\u4E0E\u5E94\u7528\u5BC6\u7801\uFF0C\u652F\u6301\u5927\u9644\u4EF6\u9AD8\u901F\u76F4\u4F20\u3002"
  },
  {
    key: "webdav_pikpak",
    region: "domestic",
    category: "webdav",
    type: "webdav",
    label: "PikPak WebDAV",
    defaultName: "PikPak WebDAV",
    provider: "pikpak",
    webdav_url: "https://dav.mypikpak.com/SimpleSync",
    hint: "\u8BF7\u5728 PikPak \u8BBE\u7F6E\u4E2D\u542F\u7528 WebDAV \u529F\u80FD\u5E76\u4F7F\u7528\u7CFB\u7EDF\u751F\u6210\u7684 WebDAV \u4E13\u7528\u7528\u6237\u540D\u4E0E\u5BC6\u7801\u3002"
  },
  // ── 2. 海外 WebDAV (5) ──────────────────────────────────────
  {
    key: "webdav_teracloud",
    region: "international",
    category: "webdav",
    type: "webdav",
    label: "InfiniCLOUD (TeraCLOUD)",
    defaultName: "InfiniCLOUD WebDAV",
    provider: "teracloud",
    webdav_url: "https://aki.teracloud.jp/dav/SimpleSync",
    hint: "\u8BF7\u5C06\u8282\u70B9\u57DF\u540D\uFF08\u5982 aki / yama / nagi\uFF09\u66FF\u6362\u4E3A\u60A8\u7684 InfiniCLOUD My Page \u4E2D\u663E\u793A\u7684\u4E13\u5C5E WebDAV Connection URL\uFF0C\u5E76\u4F7F\u7528 Apps Password\u3002"
  },
  {
    key: "webdav_koofr",
    region: "international",
    category: "webdav",
    type: "webdav",
    label: "Koofr WebDAV",
    defaultName: "Koofr WebDAV",
    provider: "koofr",
    webdav_url: "https://app.koofr.net/dav/Koofr/SimpleSync",
    hint: "\u8BF7\u5728 Koofr\u300CPreferences \u2192 Password \u2192 App Passwords\u300D\u4E2D\u521B\u5EFA\u5E94\u7528\u4E13\u7528\u5BC6\u7801\uFF0C\u8D26\u53F7\u586B\u5199\u6CE8\u518C\u90AE\u7BB1\u3002"
  },
  {
    key: "webdav_pcloud",
    region: "international",
    category: "webdav",
    type: "webdav",
    label: "pCloud WebDAV",
    defaultName: "pCloud WebDAV",
    provider: "pcloud",
    webdav_url: "https://webdav.pcloud.com/SimpleSync",
    hint: "\u6B27\u6D32\u533A\u8D26\u53F7\u8BF7\u5C06\u57DF\u540D\u5207\u6362\u4E3A https://ewebdav.pcloud.com/SimpleSync\uFF1B\u82E5\u5F00\u542F\u4E86\u53CC\u91CD\u9A8C\u8BC1\uFF0C\u8BF7\u5148\u5173\u95ED\u6216\u4F7F\u7528\u652F\u6301 Basic Auth \u7684\u51ED\u636E\u3002"
  },
  {
    key: "webdav_box",
    region: "international",
    category: "webdav",
    type: "webdav",
    label: "Box WebDAV",
    defaultName: "Box WebDAV",
    provider: "box",
    webdav_url: "https://dav.box.com/dav/SimpleSync",
    hint: "\u4F7F\u7528 Box \u90AE\u7BB1\u4E0E\u5BC6\u7801\uFF08\u82E5\u542F\u7528 2FA \u6216 SSO\uFF0C\u9700\u5728 Box \u5B89\u5168\u8BBE\u7F6E\u4E2D\u914D\u7F6E\u5916\u90E8\u5BC6\u7801\uFF09\u3002"
  },
  {
    key: "webdav_yandex",
    region: "international",
    category: "webdav",
    type: "webdav",
    label: "Yandex Disk WebDAV",
    defaultName: "Yandex Disk",
    provider: "yandex",
    webdav_url: "https://webdav.yandex.com/SimpleSync",
    hint: "\u8BF7\u5728 Yandex ID\u300CSecurity \u2192 App passwords \u2192 Files (WebDAV)\u300D\u751F\u6210\u72EC\u7ACB\u5E94\u7528\u5BC6\u7801\u3002"
  },
  // ── 3. 自建 WebDAV (3) ──────────────────────────────────────
  {
    key: "webdav_nextcloud",
    region: "self_hosted",
    category: "webdav",
    type: "webdav",
    label: "Nextcloud / ownCloud",
    defaultName: "Nextcloud WebDAV",
    provider: "nextcloud",
    webdav_url: "https://cloud.example.com/remote.php/dav/files/admin/SimpleSync",
    hint: "\u8BF7\u5C06\u5730\u5740\u4E2D\u7684\u57DF\u540D\u4E0E\u7528\u6237\u540D\uFF08admin\uFF09\u66FF\u6362\u4E3A\u60A8\u7684\u5B9E\u9645\u8D26\u53F7\uFF0C\u5E76\u5728 Nextcloud\u300C\u4E2A\u4EBA\u8BBE\u7F6E \u2192 \u5B89\u5168\u300D\u4E2D\u521B\u5EFA\u5E94\u7528\u5BC6\u7801\u3002"
  },
  {
    key: "webdav_nas",
    region: "self_hosted",
    category: "webdav",
    type: "webdav",
    label: "\u7FA4\u6656 / \u98DE\u725B fnOS / \u7EFF\u8054 NAS",
    defaultName: "NAS WebDAV",
    provider: "nas",
    webdav_url: "http://192.168.1.100:5005/SimpleSync",
    hint: "\u652F\u6301\u7FA4\u6656 DSM WebDAV Server\uFF08\u9ED8\u8BA4 5005 / HTTPS 5006\uFF09\u3001\u98DE\u725B fnOS\u3001\u7EFF\u8054\u3001\u5A01\u8054\u901A\u3001\u6781\u7A7A\u95F4\u7B49\u81EA\u5EFA NAS WebDAV \u670D\u52A1\u3002"
  },
  {
    key: "webdav_custom",
    region: "self_hosted",
    category: "webdav",
    type: "webdav",
    label: "\u81EA\u5B9A\u4E49 WebDAV",
    defaultName: "\u81EA\u5B9A\u4E49 WebDAV",
    provider: "custom",
    webdav_url: "",
    hint: "\u586B\u5199\u4EFB\u610F\u517C\u5BB9\u6807\u51C6 RFC 4918 WebDAV \u534F\u8BAE\u7684\u670D\u52A1\u5668\u5730\u5740\uFF08\u5982 Caddy / Nginx / Apache / Rclone serve webdav\uFF09\uFF0C\u79FB\u52A8\u7AEF\u8FDE\u63A5\u516C\u7F51\u9700\u4F7F\u7528 HTTPS\u3002"
  },
  // ── 4. S3 对象存储 (5: R2 / OSS / COS / MinIO / AWS S3) ─────
  {
    key: "s3_r2",
    region: "international",
    category: "s3",
    type: "s3",
    label: "Cloudflare R2",
    defaultName: "Cloudflare R2",
    provider: "r2",
    s3_endpoint: "",
    s3_region: "auto",
    s3_force_path_style: true,
    hint: "\u514D\u4E0B\u884C\u6D41\u91CF\u8D39\u3002Endpoint \u586B\u5199 https://<AccountID>.r2.cloudflarestorage.com\uFF0C\u5728 R2 API Tokens \u521B\u5EFA Object Read & Write \u4EE4\u724C\uFF0C\u5E76\u4E3A\u5B58\u50A8\u6876\u914D\u7F6E CORS\uFF08\u66B4\u9732 ETag\uFF09\u3002"
  },
  {
    key: "s3_oss",
    region: "domestic",
    category: "s3",
    type: "s3",
    label: "\u963F\u91CC\u4E91 OSS",
    defaultName: "\u963F\u91CC\u4E91 OSS",
    provider: "oss",
    s3_endpoint: "https://oss-cn-hangzhou.aliyuncs.com",
    s3_region: "cn-hangzhou",
    s3_force_path_style: false,
    hint: "\u8BF7\u6839\u636E Bucket \u6240\u5728\u5730\u57DF\u4FEE\u6539 Endpoint \u4E0E Region\uFF08\u5982 oss-cn-shanghai.aliyuncs.com\uFF09\uFF0C\u5EFA\u8BAE\u4F7F\u7528\u4EC5\u6388\u6743\u8BE5 Bucket \u8BFB\u5199\u7684 RAM \u5B50\u8D26\u53F7\u5BC6\u94A5\u3002"
  },
  {
    key: "s3_cos",
    region: "domestic",
    category: "s3",
    type: "s3",
    label: "\u817E\u8BAF\u4E91 COS",
    defaultName: "\u817E\u8BAF\u4E91 COS",
    provider: "cos",
    s3_endpoint: "https://cos.ap-guangzhou.myqcloud.com",
    s3_region: "ap-guangzhou",
    s3_force_path_style: false,
    hint: "Bucket \u540D\u79F0\u9700\u5305\u542B APPID \u540E\u7F00\uFF08\u4F8B\u5982 my-sync-1250000000\uFF09\uFF0CEndpoint \u4E0E Region \u8BF7\u4E0E\u5B58\u50A8\u6876\u6240\u5C5E\u5730\u57DF\u4FDD\u6301\u4E00\u81F4\u3002"
  },
  {
    key: "s3_minio",
    region: "self_hosted",
    category: "s3",
    type: "s3",
    label: "MinIO \u81EA\u5EFA\u5BF9\u8C61\u5B58\u50A8",
    defaultName: "MinIO S3",
    provider: "minio",
    s3_endpoint: "http://127.0.0.1:9000",
    s3_region: "us-east-1",
    s3_force_path_style: true,
    hint: "\u9002\u7528\u4E8E\u5C40\u57DF\u7F51\u6216\u4E91\u670D\u52A1\u5668\u81EA\u5EFA MinIO / Garage / SeaweedFS S3 \u7F51\u5173\uFF0C\u9ED8\u8BA4\u542F\u7528 Path-Style \u8DEF\u5F84\u5BFB\u5740\u6A21\u5F0F\u3002"
  },
  {
    key: "s3_aws",
    region: "international",
    category: "s3",
    type: "s3",
    label: "AWS S3 / \u901A\u7528 S3 \u517C\u5BB9",
    defaultName: "AWS S3",
    provider: "s3",
    s3_endpoint: "https://s3.us-east-1.amazonaws.com",
    s3_region: "us-east-1",
    s3_force_path_style: false,
    hint: "\u9002\u7528\u4E8E Amazon S3\u3001Backblaze B2\u3001Wasabi\u3001DigitalOcean Spaces \u7B49\u6807\u51C6 AWS Signature V4 \u517C\u5BB9\u5BF9\u8C61\u5B58\u50A8\u3002"
  },
  // ── 5. 本地网盘目录（仅桌面端） (9) ─────────────────────────
  {
    key: "local_jianguoyun",
    region: "domestic",
    category: "local_dir",
    type: "local_dir",
    label: "\u575A\u679C\u4E91\u672C\u5730\u540C\u6B65\u76EE\u5F55",
    defaultName: "\u575A\u679C\u4E91\u672C\u5730\u76EE\u5F55",
    provider: "jianguoyun",
    hint: "\u4EC5\u684C\u9762\u7AEF\u53EF\u7528\uFF1A\u9009\u62E9\u7535\u8111\u4E0A\u575A\u679C\u4E91\u5BA2\u6237\u7AEF\u5DF2\u6302\u8F7D\u7684\u672C\u5730\u540C\u6B65\u6587\u4EF6\u5939\uFF08\u96F6 API \u9650\u6D41\uFF0C\u7531\u575A\u679C\u4E91\u5BA2\u6237\u7AEF\u540E\u53F0\u540C\u6B65\uFF09\u3002"
  },
  {
    key: "local_baidu",
    region: "domestic",
    category: "local_dir",
    type: "local_dir",
    label: "\u767E\u5EA6\u7F51\u76D8\u540C\u6B65\u7A7A\u95F4",
    defaultName: "\u767E\u5EA6\u7F51\u76D8\u672C\u5730\u76EE\u5F55",
    provider: "baidu",
    hint: "\u4EC5\u684C\u9762\u7AEF\u53EF\u7528\uFF1A\u9009\u62E9\u767E\u5EA6\u7F51\u76D8 PC \u5BA2\u6237\u7AEF\u5F00\u542F\u300C\u540C\u6B65\u7A7A\u95F4\u300D\u540E\u7684\u672C\u5730\u76EE\u5F55\uFF0C\u5B9E\u73B0\u514D\u63A5\u53E3\u914D\u7F6E\u81EA\u52A8\u5907\u4EFD\u3002"
  },
  {
    key: "local_quark",
    region: "domestic",
    category: "local_dir",
    type: "local_dir",
    label: "\u5938\u514B\u7F51\u76D8\u540C\u6B65\u76EE\u5F55",
    defaultName: "\u5938\u514B\u7F51\u76D8\u672C\u5730\u76EE\u5F55",
    provider: "quark",
    hint: "\u4EC5\u684C\u9762\u7AEF\u53EF\u7528\uFF1A\u9009\u62E9\u5938\u514B\u7F51\u76D8\u684C\u9762\u5BA2\u6237\u7AEF\u8BBE\u7F6E\u7684\u672C\u5730\u81EA\u52A8\u5907\u4EFD\u6216\u540C\u6B65\u6587\u4EF6\u5939\u3002"
  },
  {
    key: "local_onedrive",
    region: "international",
    category: "local_dir",
    type: "local_dir",
    label: "OneDrive \u672C\u5730\u540C\u6B65\u76EE\u5F55",
    defaultName: "OneDrive \u672C\u5730\u76EE\u5F55",
    provider: "onedrive",
    hint: "\u4EC5\u684C\u9762\u7AEF\u53EF\u7528\uFF1A\u9009\u62E9 Windows \u5185\u7F6E OneDrive \u6587\u4EF6\u5939\u4E0B\u7684\u5B50\u76EE\u5F55\uFF08\u5982 C:\\Users\\\u7528\u6237\u540D\\OneDrive\\SimpleSync\uFF09\uFF0C\u5EFA\u8BAE\u5BF9\u8BE5\u76EE\u5F55\u52FE\u9009\u300C\u59CB\u7EC8\u4FDD\u7559\u5728\u6B64\u8BBE\u5907\u4E0A\u300D\u3002"
  },
  {
    key: "local_icloud",
    region: "international",
    category: "local_dir",
    type: "local_dir",
    label: "iCloud Drive \u672C\u5730\u76EE\u5F55",
    defaultName: "iCloud Drive \u76EE\u5F55",
    provider: "icloud",
    hint: "\u4EC5\u684C\u9762\u7AEF\u53EF\u7528\uFF1A\u9009\u62E9 iCloud \u4E91\u76D8\u684C\u9762\u5BA2\u6237\u7AEF\u540C\u6B65\u76EE\u5F55\uFF0C\u4FBF\u4E8E\u5728\u591A\u53F0\u684C\u9762\u8BBE\u5907\u95F4\u514D\u914D\u670D\u52A1\u5668\u540C\u6B65\u3002"
  },
  {
    key: "local_gdrive",
    region: "international",
    category: "local_dir",
    type: "local_dir",
    label: "Google Drive \u672C\u5730\u76EE\u5F55",
    defaultName: "Google Drive \u76EE\u5F55",
    provider: "gdrive",
    hint: "\u4EC5\u684C\u9762\u7AEF\u53EF\u7528\uFF1A\u9009\u62E9 Google Drive for Desktop \u955C\u50CF\u6216\u6D41\u5F0F\u6302\u8F7D\u76D8\u4E0B\u7684\u540C\u6B65\u6587\u4EF6\u5939\u3002"
  },
  {
    key: "local_dropbox",
    region: "international",
    category: "local_dir",
    type: "local_dir",
    label: "Dropbox \u672C\u5730\u540C\u6B65\u76EE\u5F55",
    defaultName: "Dropbox \u672C\u5730\u76EE\u5F55",
    provider: "dropbox",
    hint: "\u4EC5\u684C\u9762\u7AEF\u53EF\u7528\uFF1A\u9009\u62E9 Dropbox \u684C\u9762\u5BA2\u6237\u7AEF\u672C\u5730\u540C\u6B65\u6587\u4EF6\u5939\u4E0B\u7684\u5B50\u76EE\u5F55\uFF0C\u5EFA\u8BAE\u8BBE\u4E3A\u672C\u5730\u79BB\u7EBF\u53EF\u7528\u3002"
  },
  {
    key: "local_nas_smb",
    region: "self_hosted",
    category: "local_dir",
    type: "local_dir",
    label: "\u5C40\u57DF\u7F51 NAS / SMB \u6302\u8F7D\u76D8",
    defaultName: "NAS SMB \u6302\u8F7D\u76EE\u5F55",
    provider: "nas",
    hint: "\u4EC5\u684C\u9762\u7AEF\u53EF\u7528\uFF1A\u9009\u62E9\u5DF2\u6620\u5C04\u4E3A\u672C\u5730\u76D8\u7B26\uFF08\u5982 Z:\\SimpleSync\uFF09\u6216 UNC \u7F51\u7EDC\u8DEF\u5F84\uFF08\\\\NAS\\Share\\SimpleSync\uFF09\u7684\u5C40\u57DF\u7F51\u5171\u4EAB\u76EE\u5F55\u3002"
  },
  {
    key: "local_custom",
    region: "self_hosted",
    category: "local_dir",
    type: "local_dir",
    label: "\u81EA\u5B9A\u4E49\u672C\u5730\u76EE\u5F55 / \u79FB\u52A8\u786C\u76D8",
    defaultName: "\u672C\u5730\u5907\u4EFD\u76EE\u5F55",
    provider: "custom",
    hint: "\u4EC5\u684C\u9762\u7AEF\u53EF\u7528\uFF1A\u9009\u62E9\u672C\u673A\u4EFB\u610F\u78C1\u76D8\u76EE\u5F55\u3001\u52A0\u5BC6\u76D8\uFF08VeraCrypt / BitLocker\uFF09\u3001Syncthing \u6587\u4EF6\u5939\u6216\u5916\u63A5\u79FB\u52A8\u56FA\u6001\u786C\u76D8\u8FDB\u884C\u79BB\u7EBF\u591A\u526F\u672C\u5BB9\u707E\u3002"
  },
  // ── 6. 自建同步服务器 (2) ───────────────────────────────────
  {
    key: "server_https",
    region: "self_hosted",
    category: "server_api",
    type: "server_api",
    label: "\u81EA\u5EFA\u540C\u6B65\u670D\u52A1\uFF08\u516C\u7F51 HTTPS\uFF09",
    defaultName: "\u81EA\u5EFA\u540C\u6B65\u670D\u52A1\u5668",
    provider: "custom",
    server_url: "https://sync.example.com",
    hint: "\u8FDE\u63A5\u90E8\u7F72\u5728\u4E91\u670D\u52A1\u5668\u6216\u53CD\u5411\u4EE3\u7406\u540E\u7684 SimpleSync Server API\uFF08\u652F\u6301 Bearer Token \u9274\u6743\u30014MB \u5927\u9644\u4EF6\u5206\u5757\u7EED\u4F20\u4E0E\u670D\u52A1\u7AEF\u539F\u5B50\u79FB\u52A8\uFF09\u3002"
  },
  {
    key: "server_lan_docker",
    region: "self_hosted",
    category: "server_api",
    type: "server_api",
    label: "\u81EA\u5EFA\u540C\u6B65\u670D\u52A1\uFF08\u5C40\u57DF\u7F51 Docker\uFF09",
    defaultName: "\u5C40\u57DF\u7F51 Docker \u540C\u6B65\u670D\u52A1",
    provider: "nas",
    server_url: "http://192.168.1.100:8787",
    hint: "\u8FDE\u63A5\u5BB6\u5EAD\u6216\u529E\u516C\u5C40\u57DF\u7F51 NAS / \u8F6F\u8DEF\u7531 Docker \u5BB9\u5668\u8FD0\u884C\u7684 SimpleSync Server API\uFF0C\u5185\u7F51\u5343\u5146\u9AD8\u901F\u540C\u6B65\u96F6\u516C\u7F51\u6D41\u91CF\u3002"
  }
];
function randomShortId() {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  }
  return Math.random().toString(36).slice(2, 10);
}
function findSyncTargetPreset(keyOrProvider) {
  const needle = String(keyOrProvider || "").trim().toLowerCase();
  if (!needle) return void 0;
  return SYNC_TARGET_PRESETS.find((p) => p.key.toLowerCase() === needle) ?? SYNC_TARGET_PRESETS.find((p) => p.provider.toLowerCase() === needle);
}
function isLocalDirSupportedOnPlatform(platform = "desktop") {
  switch (platform) {
    case "desktop":
    case "windows":
    case "electron":
    case "node":
      return true;
    case "mobile":
    case "web":
    case "ios":
    case "android":
      return false;
    default:
      return true;
  }
}
function filterPresetsByPlatform(platform = "desktop", presets = SYNC_TARGET_PRESETS) {
  const allowLocal = isLocalDirSupportedOnPlatform(platform);
  return allowLocal ? [...presets] : presets.filter((p) => p.type !== "local_dir");
}
function getSyncPresetGroupLabel(preset) {
  if (preset.category === "webdav") {
    if (preset.region === "domestic") return "\u56FD\u5185 WebDAV";
    if (preset.region === "international") return "\u6D77\u5916 WebDAV";
    return "\u81EA\u5EFA WebDAV";
  }
  if (preset.category === "s3") return "S3 \u5BF9\u8C61\u5B58\u50A8";
  if (preset.category === "local_dir") return "\u672C\u5730\u7F51\u76D8\u76EE\u5F55";
  return "\u81EA\u5EFA\u670D\u52A1\u5668";
}
function expandAppTemplate(raw, safeAppId) {
  if (!raw) return "";
  const replacement = safeAppId || "SimpleSync";
  return raw.replace(/\{app_id\}|\{appId\}/g, replacement);
}
function buildTargetFromPreset(preset, appId) {
  const resolved = typeof preset === "string" ? findSyncTargetPreset(preset) : preset;
  if (!resolved) {
    throw new SyncError({
      code: "INVALID_CONFIG",
      message: `\u672A\u627E\u5230\u540C\u6B65\u9884\u8BBE\uFF1A${String(preset)}`
    });
  }
  const safeAppId = appId && appId.trim() ? normalizeAppId(appId) : void 0;
  const idPrefix = safeAppId ? `${safeAppId}_${resolved.key}` : resolved.key;
  const id = `${idPrefix}_${randomShortId()}`;
  const base = {
    id,
    name: expandAppTemplate(resolved.defaultName, safeAppId) || resolved.defaultName,
    type: resolved.type,
    provider: resolved.provider,
    enabled: true,
    include_in_sync_all: true,
    direction: "bidirectional",
    privacy_mode: "plain_vault_enc_auth",
    sync_attachments: true,
    sync_snapshots: true
  };
  switch (resolved.type) {
    case "webdav":
      return {
        ...base,
        webdav_url: expandAppTemplate(resolved.webdav_url, safeAppId),
        webdav_user: "",
        webdav_pass: ""
      };
    case "s3":
      return {
        ...base,
        s3_endpoint: expandAppTemplate(resolved.s3_endpoint, safeAppId),
        s3_region: resolved.s3_region ?? "auto",
        s3_bucket: "",
        s3_prefix: "",
        s3_access_key: "",
        s3_secret_key: "",
        s3_force_path_style: resolved.s3_force_path_style ?? false
      };
    case "server_api":
      return {
        ...base,
        server_url: expandAppTemplate(resolved.server_url, safeAppId),
        server_username: "",
        server_token: ""
      };
    case "local_dir":
      return {
        ...base,
        local_dir: ""
      };
  }
}
function normalizeHttpEndpoint(raw, ensureHttps = false) {
  let trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (ensureHttps && !/^https?:\/\//i.test(trimmed) && !trimmed.startsWith("/")) {
    trimmed = `https://${trimmed}`;
  }
  try {
    const u = new URL(trimmed);
    const cleanPath = u.pathname.replace(/\/+$/, "");
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${cleanPath}`;
  } catch {
    return trimmed;
  }
}
function normalizeTargetEndpoint(target) {
  switch (target.type) {
    case "webdav":
      return normalizeHttpEndpoint(target.webdav_url || "");
    case "s3": {
      const ep = normalizeHttpEndpoint(target.s3_endpoint || "", true);
      const bucket = String(target.s3_bucket || "").trim();
      const prefix = String(target.s3_prefix || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      if (!ep && !bucket) return "";
      const base = bucket ? `${ep}/${bucket}` : ep;
      return prefix ? `${base}/${prefix}` : base;
    }
    case "server_api":
      return normalizeHttpEndpoint(target.server_url || "");
    case "local_dir": {
      const raw = String(target.local_dir || "").trim();
      if (!raw) return "";
      let norm = raw.replace(/\\/g, "/").replace(/\/+$/, "");
      if (/^[A-Za-z]:$/.test(norm)) {
        norm = norm.toLowerCase();
      } else if (/^[A-Za-z]:\//.test(norm)) {
        norm = norm[0].toLowerCase() + norm.slice(1);
      }
      return norm || "/";
    }
    default:
      return "";
  }
}
function hasUnfilledPlaceholder(value) {
  return /<[a-z0-9_-]+>/i.test(value);
}
function isTargetConfigured(target) {
  if (!target || !target.type) return false;
  switch (target.type) {
    case "webdav": {
      const url = (target.webdav_url || "").trim();
      const user = (target.webdav_user || "").trim();
      const pass = (target.webdav_pass || "").trim();
      return Boolean(url && !hasUnfilledPlaceholder(url) && user && pass);
    }
    case "s3": {
      const ep = (target.s3_endpoint || "").trim();
      const bucket = (target.s3_bucket || "").trim();
      const ak = (target.s3_access_key || "").trim();
      const sk = (target.s3_secret_key || "").trim();
      return Boolean(ep && !hasUnfilledPlaceholder(ep) && bucket && ak && sk);
    }
    case "server_api": {
      const url = (target.server_url || "").trim();
      const token = (target.server_token || "").trim();
      return Boolean(url && !hasUnfilledPlaceholder(url) && token);
    }
    case "local_dir": {
      const dir = (target.local_dir || "").trim();
      return Boolean(dir);
    }
    default:
      return false;
  }
}
function resolveActiveSyncTargets(targets, platform = "desktop", specificTargetId) {
  const allowLocal = isLocalDirSupportedOnPlatform(platform);
  return targets.filter((t) => {
    if (!allowLocal && t.type === "local_dir") return false;
    if (!t.enabled || !isTargetConfigured(t)) return false;
    if (specificTargetId !== void 0) {
      return t.id === specificTargetId;
    }
    return t.include_in_sync_all !== false;
  });
}
function summarizeSyncStatus(targets, platform = "desktop") {
  const allowLocal = isLocalDirSupportedOnPlatform(platform);
  let hiddenLocalDirCount = 0;
  const platformTargets = [];
  for (const t of targets) {
    if (!allowLocal && t.type === "local_dir") {
      hiddenLocalDirCount++;
      continue;
    }
    platformTargets.push(t);
  }
  const enabledTargets = platformTargets.filter((t) => t.enabled);
  const configuredTargets = enabledTargets.filter((t) => isTargetConfigured(t));
  const activeTargets = configuredTargets.filter((t) => t.include_in_sync_all !== false);
  let okCount = 0;
  let errorCount = 0;
  let cooldownCount = 0;
  let lastSyncedAt;
  let lastErrorMessage;
  for (const t of configuredTargets) {
    if (t.last_status === "ok") okCount++;
    else if (t.last_status === "error") {
      errorCount++;
      if (!lastErrorMessage && t.last_message) lastErrorMessage = t.last_message;
    } else if (t.last_status === "cooldown") {
      cooldownCount++;
      if (!lastErrorMessage && t.last_message) lastErrorMessage = t.last_message;
    }
    if (t.last_synced_at && (!lastSyncedAt || t.last_synced_at > lastSyncedAt)) {
      lastSyncedAt = t.last_synced_at;
    }
  }
  let overallStatus;
  let label;
  if (configuredTargets.length === 0) {
    overallStatus = "unconfigured";
    label = "\u672A\u914D\u7F6E\u540C\u6B65\u76EE\u6807";
  } else if (errorCount > 0) {
    overallStatus = "error";
    label = errorCount === configuredTargets.length ? "\u540C\u6B65\u5F02\u5E38" : `\u90E8\u5206\u76EE\u6807\u5F02\u5E38\uFF08${errorCount}/${configuredTargets.length}\uFF09`;
  } else if (cooldownCount > 0) {
    overallStatus = "cooldown";
    label = "\u9650\u6D41\u51B7\u5374\u4E2D";
  } else if (okCount > 0) {
    overallStatus = "ok";
    label = `\u5DF2\u540C\u6B65\uFF08${configuredTargets.length} \u4E2A\u76EE\u6807\uFF09`;
  } else {
    overallStatus = "idle";
    label = `\u5F85\u540C\u6B65\uFF08${configuredTargets.length} \u4E2A\u76EE\u6807\uFF09`;
  }
  return {
    overallStatus,
    label,
    totalCount: platformTargets.length,
    enabledCount: enabledTargets.length,
    configuredCount: configuredTargets.length,
    activeCount: activeTargets.length,
    okCount,
    errorCount,
    cooldownCount,
    hiddenLocalDirCount,
    lastSyncedAt,
    lastErrorMessage
  };
}
function getSyncTargetTypeLabel(type) {
  switch (type) {
    case "webdav":
      return "WebDAV \u4E91\u76D8";
    case "s3":
      return "S3 \u5BF9\u8C61\u5B58\u50A8";
    case "server_api":
      return "\u81EA\u5EFA\u540C\u6B65\u670D\u52A1";
    case "local_dir":
      return "\u672C\u5730\u540C\u6B65\u76EE\u5F55";
    default:
      return String(type);
  }
}
function getSyncProviderLabel(provider) {
  switch (provider) {
    case "jianguoyun":
      return "\u575A\u679C\u4E91";
    case "alist":
      return "Alist / OpenList";
    case "123pan":
      return "123\u4E91\u76D8";
    case "pikpak":
      return "PikPak";
    case "teracloud":
      return "InfiniCLOUD";
    case "koofr":
      return "Koofr";
    case "pcloud":
      return "pCloud";
    case "box":
      return "Box";
    case "yandex":
      return "Yandex Disk";
    case "nextcloud":
      return "Nextcloud";
    case "nas":
      return "\u7FA4\u6656 / \u98DE\u725B NAS";
    case "baidu":
      return "\u767E\u5EA6\u7F51\u76D8";
    case "quark":
      return "\u5938\u514B\u7F51\u76D8";
    case "onedrive":
      return "OneDrive";
    case "icloud":
      return "iCloud Drive";
    case "gdrive":
      return "Google Drive";
    case "dropbox":
      return "Dropbox";
    case "r2":
      return "Cloudflare R2";
    case "oss":
      return "\u963F\u91CC\u4E91 OSS";
    case "cos":
      return "\u817E\u8BAF\u4E91 COS";
    case "minio":
      return "MinIO";
    case "s3":
      return "AWS S3";
    case "custom":
    default:
      return "\u81EA\u5B9A\u4E49";
  }
}

// packages/core/src/engine/protocol.ts
var textEncoder2 = new TextEncoder();
var textDecoder2 = new TextDecoder();
function utf8Encode(s) {
  return textEncoder2.encode(s);
}
function utf8Decode(b) {
  return textDecoder2.decode(b);
}
function dirnameOf(path) {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : "";
}
function parseJsonBytes(bytes) {
  if (!bytes) return null;
  try {
    return JSON.parse(utf8Decode(bytes));
  } catch {
    return null;
  }
}
async function readJson(adapter, path) {
  return parseJsonBytes(await adapter.getFile(path));
}
async function writeBytes(adapter, path, data, contentType = "application/octet-stream") {
  const dir = dirnameOf(path);
  if (dir) await adapter.ensureDir(dir);
  await adapter.putFile(path, data, contentType);
}
async function writeJson(adapter, path, value) {
  await writeBytes(adapter, path, utf8Encode(JSON.stringify(value, null, 2)), "application/json");
}
function isPropagatedError(e) {
  return e instanceof SyncError && (e.code === "RATE_LIMITED" || e.code === "NETWORK_ERROR" || e.code === "AUTH_FAILED" || e.code === "FORBIDDEN" || e.code === "QUOTA_EXCEEDED" || e.code === "PROTOCOL_INCOMPATIBLE");
}
async function stableHash(value, ignoreKeys = ["updated_at"]) {
  const canon = (v, top) => {
    if (Array.isArray(v)) return v.map((x) => canon(x, false));
    if (v && typeof v === "object") {
      const out = {};
      for (const k of Object.keys(v).sort()) {
        if (top && ignoreKeys.includes(k)) continue;
        out[k] = canon(v[k], false);
      }
      return out;
    }
    return v;
  };
  return sha256Hex(JSON.stringify(canon(value, true)));
}
function isoNow(d) {
  return d.toISOString();
}
async function updateRegistry(adapter, entry, now, options = {}) {
  try {
    const existing = await readJson(adapter, REGISTRY_PATH);
    const apps = existing && existing.apps && typeof existing.apps === "object" ? { ...existing.apps } : {};
    for (const stale of options.removeAppIds ?? []) {
      if (stale && stale !== entry.app_id) delete apps[stale];
    }
    const prev = apps[entry.app_id];
    apps[entry.app_id] = { ...prev, ...entry, migrated_from: entry.migrated_from ?? prev?.migrated_from };
    if (apps[entry.app_id].migrated_from === void 0) delete apps[entry.app_id].migrated_from;
    const next = { schema: "simple_sync_registry_v1", updated_at: isoNow(now), apps };
    await writeJson(adapter, REGISTRY_PATH, next);
  } catch (e) {
    if (e instanceof SyncError && (e.code === "FORBIDDEN" || e.code === "NOT_FOUND")) {
      return;
    }
    throw e;
  }
}
async function encodeShardFile(shard, keyB64, envelopeHeader) {
  const file = {
    schema: "simple_sync_shard_v2",
    scope_id: shard.scope_id,
    device_id: shard.device_id,
    content_hash: shard.content_hash,
    updated_at: shard.updated_at,
    encrypted: keyB64 !== null,
    ...envelopeHeader ? { envelope_header: envelopeHeader } : {},
    meta: shard.meta
  };
  if (keyB64 !== null) file.enc = await encryptJsonWithKey(shard.payload, base64ToBytes(keyB64));
  else file.payload = shard.payload;
  return utf8Encode(JSON.stringify(file));
}
function readRemoteShardEnvelopeHeader(bytes) {
  const file = parseJsonBytes(bytes);
  if (!file || file.schema !== "simple_sync_shard_v2") return null;
  return file.envelope_header ?? null;
}
async function decodeShardFile(bytes, keyB64) {
  const file = parseJsonBytes(bytes);
  if (!file || file.schema !== "simple_sync_shard_v2" || typeof file.scope_id !== "string") return null;
  let payload = file.payload;
  if (file.enc) {
    if (!keyB64) throw new Error("shard is encrypted but no key is available");
    payload = await decryptJsonWithKey(file.enc, base64ToBytes(keyB64));
  }
  return {
    scope_id: file.scope_id,
    device_id: file.device_id,
    content_hash: file.content_hash,
    updated_at: file.updated_at,
    payload,
    meta: file.meta
  };
}
function resolveScopeKey(delegate, desc) {
  return desc?.sharedKeyB64 ?? delegate.getUnlockedKeys()?.umkB64 ?? null;
}

// packages/core/src/migrator/index.ts
var DEFAULT_GRACE_PERIOD_DAYS = 14;
var LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL = 99;
var DAY_MS = 24 * 60 * 60 * 1e3;
var CHECKPOINT_FLUSH_EVERY = 10;
var JIANZHANG_PROBES = [LEGACY_JIANZHANG_PATHS.indexManifest, LEGACY_JIANZHANG_PATHS.authMembers];
var JIANKANG_PROBES = [LEGACY_JIANKANG_PATHS.indexManifest, LEGACY_JIANKANG_PATHS.authMembers, LEGACY_JIANKANG_PATHS.manifest];
function candidateKinds(appId) {
  const lower = appId.toLowerCase();
  if (lower === "jianzhang" || lower === "simpleledger") return ["jianzhang"];
  if (lower === "jiankang" || lower === "simplewell") return ["jiankang"];
  return ["jianzhang", "jiankang"];
}
function legacyV2AliasPrefixes(appId) {
  const lower = appId.toLowerCase();
  if (lower === "simplewell") {
    return [
      { prefix: `${appId}/jiankang`, aliasAppId: "jiankang" },
      { prefix: "jiankang", aliasAppId: "jiankang" }
    ];
  }
  if (lower === "simpleledger") {
    return [
      { prefix: `${appId}/jianzhang`, aliasAppId: "jianzhang" },
      { prefix: "jianzhang", aliasAppId: "jianzhang" }
    ];
  }
  return [];
}
function legacyAuthPath(kind) {
  if (kind === "jianzhang") return LEGACY_JIANZHANG_PATHS.authMembers;
  if (kind === "jiankang") return LEGACY_JIANKANG_PATHS.authMembers;
  return null;
}
function legacyIndexPath(kind) {
  if (kind === "jianzhang") return LEGACY_JIANZHANG_PATHS.indexManifest;
  if (kind === "jiankang") return LEGACY_JIANKANG_PATHS.indexManifest;
  return null;
}
function joinPrefix(prefix, rel) {
  const p = prefix ? normalizeRelPath(prefix) : "";
  const r = rel ? normalizeRelPath(rel) : "";
  if (!p) return r;
  if (!r) return p;
  if (r === p || r.startsWith(`${p}/`)) return r;
  return `${p}/${r}`;
}
function resolveV2SourcePath(sourcePrefix, srcAppId, storedPath) {
  const clean = normalizeRelPath(storedPath);
  const srcClean = normalizeRelPath(sourcePrefix);
  if (clean.startsWith(`${srcClean}/`)) return clean;
  const appPrefix = `${normalizeAppId(srcAppId)}/`;
  const inner = clean.startsWith(appPrefix) ? clean.slice(appPrefix.length) : clean;
  return `${srcClean}/${inner}`;
}
function isProtectedV2Path(relPath, paths) {
  const p = normalizeRelPath(relPath);
  if (p === paths.manifest || p === paths.authMembers || p === paths.appSettings || p === paths.secretsEnc || p === paths.indexManifest || p === paths.migrationCheckpoint || p === REGISTRY_PATH) {
    return true;
  }
  return p.startsWith(`${paths.shardsDir}/`) || p.startsWith(`${paths.vaultsDir}/`) || p.startsWith(`${paths.snapshotsDir}/`);
}
function normalizeAuth(raw) {
  if (!raw || typeof raw !== "object") return null;
  const r = raw;
  if (!Array.isArray(r.members)) return null;
  return {
    schema: typeof r.schema === "string" ? r.schema : typeof r.format === "string" ? r.format : void 0,
    updated_at: typeof r.updated_at === "string" ? r.updated_at : "",
    members: r.members,
    deleted_members: Array.isArray(r.deleted_members) ? r.deleted_members : void 0
  };
}
function isV2Manifest(m) {
  return !!m && typeof m === "object" && typeof m.layout_version === "number" && m.layout_version >= SIMPLE_SYNC_LAYOUT_VERSION;
}
function stripVaultsPrefix(p) {
  return normalizeRelPath(p).replace(/^vaults\//i, "");
}
var SimpleSyncMigrator = class {
  nowFn;
  graceDays;
  constructor(options = {}) {
    this.nowFn = options.now ?? (() => /* @__PURE__ */ new Date());
    this.graceDays = options.graceDays ?? DEFAULT_GRACE_PERIOD_DAYS;
  }
  // ============================================================
  // Phase 1 - detection & dual read
  // ============================================================
  async detectLegacyLayout(adapter, rawAppId) {
    const appId = normalizeAppId(rawAppId);
    const paths = buildAppSyncPaths(appId);
    const manifest = await readJson(adapter, paths.manifest);
    if (isV2Manifest(manifest)) {
      return {
        migrated: true,
        kind: manifest.migration?.from_layout ?? "none",
        source_prefix: manifest.migration?.legacy_source_prefix ?? "",
        manifest,
        legacy_paths: []
      };
    }
    for (const alias of legacyV2AliasPrefixes(appId)) {
      const aliasManifestPath = `${alias.prefix}/manifest.json`;
      const aliasManifest = await readJson(adapter, aliasManifestPath);
      if (isV2Manifest(aliasManifest)) {
        return {
          migrated: false,
          kind: "v2_rename",
          source_prefix: alias.prefix,
          manifest: aliasManifest,
          legacy_paths: [aliasManifestPath]
        };
      }
      const aliasCheckpointPath = `${alias.prefix}/index/migration_checkpoint.json`;
      if (await adapter.getFile(aliasCheckpointPath)) {
        return {
          migrated: false,
          kind: "v2_rename",
          source_prefix: alias.prefix,
          manifest: null,
          legacy_paths: [aliasCheckpointPath]
        };
      }
    }
    const prefixes = [appId, ""];
    for (const prefix of prefixes) {
      for (const kind of candidateKinds(appId)) {
        const probes = kind === "jianzhang" ? JIANZHANG_PROBES : JIANKANG_PROBES;
        const found = [];
        for (const rel of probes) {
          const p = joinPrefix(prefix, rel);
          const bytes = await adapter.getFile(p);
          if (!bytes) continue;
          if (rel === LEGACY_JIANKANG_PATHS.manifest) {
            const parsed = parseJsonBytes(bytes);
            if (!parsed || parsed.schema === "simple_sync_manifest_v2") continue;
          }
          found.push(p);
        }
        if (found.length > 0) {
          return { migrated: false, kind, source_prefix: prefix, manifest: null, legacy_paths: found };
        }
      }
    }
    return { migrated: false, kind: "none", source_prefix: "", manifest: null, legacy_paths: [] };
  }
  /** Prefer `<app_id>/config/auth_members.enc.json`; fall back through transitional v2 and legacy v1 paths. */
  async readAuthWithLegacyFallback(adapter, rawAppId) {
    const appId = normalizeAppId(rawAppId);
    const paths = buildAppSyncPaths(appId);
    const v2 = normalizeAuth(await readJson(adapter, paths.authMembers));
    if (v2) return { snapshot: v2, source: "v2", path: paths.authMembers };
    for (const alias of legacyV2AliasPrefixes(appId)) {
      const p = `${alias.prefix}/config/auth_members.enc.json`;
      const aliased = normalizeAuth(await readJson(adapter, p));
      if (aliased) return { snapshot: aliased, source: "v2_rename", path: p };
    }
    for (const prefix of [appId, ""]) {
      for (const kind of candidateKinds(appId)) {
        const rel = legacyAuthPath(kind);
        if (!rel) continue;
        const p = joinPrefix(prefix, rel);
        const legacy = normalizeAuth(await readJson(adapter, p));
        if (legacy) return { snapshot: legacy, source: kind, path: p };
      }
    }
    return { snapshot: null, source: "none" };
  }
  // ============================================================
  // Phase 2 / 3 - migrate or sweep
  // ============================================================
  async ensureMigratedOrSweep(params) {
    const appId = normalizeAppId(params.appId ?? params.delegate.appId);
    const now = params.now ?? this.nowFn();
    const detection = await this.detectLegacyLayout(params.adapter, appId);
    const ctx = (kind, sourcePrefix) => ({
      adapter: params.adapter,
      delegate: params.delegate,
      appId,
      paths: buildAppSyncPaths(appId),
      kind,
      sourcePrefix,
      now,
      privacyMode: params.privacyMode ?? "plain_vault_enc_auth"
    });
    if (detection.migrated && detection.manifest) {
      const migratedCtx = ctx(
        detection.manifest.migration?.from_layout ?? "none",
        detection.manifest.migration?.legacy_source_prefix ?? ""
      );
      await this.tidyLeftoverMigrationArtifacts(migratedCtx);
      return this.sweepGracePeriod(migratedCtx, detection.manifest);
    }
    if (detection.kind === "none") {
      return {
        detected: "none",
        migrated: false,
        resumed: false,
        grace_sweep_merged: 0,
        migrated_shards: 0,
        attachments_moved: 0,
        attachments_copied: 0,
        legacy_cleanup_eligible: false,
        legacy_cleaned: false,
        message: "\u672A\u53D1\u73B0\u65E7\u7248\u76EE\u5F55\uFF0C\u65E0\u9700\u8FC1\u79FB"
      };
    }
    if (detection.kind === "v2_rename") {
      return this.runV2NamespaceMigration(
        ctx("v2_rename", detection.source_prefix ?? ""),
        detection.manifest,
        params.graceDays ?? this.graceDays
      );
    }
    return this.runMigration(ctx(detection.kind, detection.source_prefix ?? ""), params.graceDays ?? this.graceDays);
  }
  // ============================================================
  // Phase 2A - seamless v2 namespace migration (e.g. `SimpleWell/jiankang/` -> `SimpleWell/`)
  // ============================================================
  async runV2NamespaceMigration(ctx, srcManifest, graceDays) {
    const { adapter, delegate, paths, appId, sourcePrefix, now } = ctx;
    const srcAppId = normalizeAppId(srcManifest?.app_id ?? sourcePrefix.split("/").pop() ?? appId);
    const outerPrefix = sourcePrefix.includes("/") ? sourcePrefix.slice(0, sourcePrefix.lastIndexOf("/")) : "";
    let checkpoint = await readJson(adapter, paths.migrationCheckpoint);
    const resumed = !!checkpoint && checkpoint.schema === "simple_sync_migration_checkpoint_v1" && checkpoint.from_layout === "v2_rename" && checkpoint.source_prefix === sourcePrefix;
    if (!resumed || !checkpoint) {
      checkpoint = {
        schema: "simple_sync_migration_checkpoint_v1",
        app_id: appId,
        from_layout: "v2_rename",
        source_prefix: sourcePrefix,
        started_at: isoNow(now),
        updated_at: isoNow(now),
        auth_migrated: false,
        settings_migrated: false,
        migrated_legacy_shards: [],
        migrated_attachment_ids: [],
        moved_count: 0,
        copied_count: 0,
        legacy_paths_discovered: []
      };
    }
    const cp = checkpoint;
    const saveCheckpoint = async () => {
      cp.updated_at = isoNow(this.nowFn());
      await writeJson(adapter, paths.migrationCheckpoint, cp);
    };
    const sourceCleanupFiles = /* @__PURE__ */ new Set([
      `${sourcePrefix}/manifest.json`,
      `${sourcePrefix}/config/auth_members.enc.json`,
      `${sourcePrefix}/config/app_settings.json`,
      `${sourcePrefix}/config/secrets.enc.json`,
      `${sourcePrefix}/config/sync_targets.enc.json`,
      `${sourcePrefix}/config/recognition_providers.enc.json`,
      `${sourcePrefix}/index/index_manifest.json`,
      `${sourcePrefix}/index/migration_checkpoint.json`
    ]);
    if (!cp.auth_migrated) {
      const auth = normalizeAuth(await readJson(adapter, `${sourcePrefix}/config/auth_members.enc.json`));
      if (auth) {
        const existing = normalizeAuth(await readJson(adapter, paths.authMembers));
        if (!existing) await writeJson(adapter, paths.authMembers, { ...auth, schema: "simple_sync_auth_v2" });
        await delegate.mergeAuthSnapshot(auth);
      }
      cp.auth_migrated = true;
      await saveCheckpoint();
    }
    if (!cp.settings_migrated) {
      const settingsBytes = await adapter.getFile(`${sourcePrefix}/config/app_settings.json`);
      const settings = parseJsonBytes(settingsBytes);
      if (settingsBytes && settings) {
        if (!await adapter.getFile(paths.appSettings)) {
          await writeBytes(adapter, paths.appSettings, settingsBytes, "application/json");
        }
        await delegate.mergeAppSettings?.(settings);
      }
      const secretsBytes = await adapter.getFile(`${sourcePrefix}/config/secrets.enc.json`);
      if (secretsBytes && !await adapter.getFile(paths.secretsEnc)) {
        await writeBytes(adapter, paths.secretsEnc, secretsBytes, "application/json");
      }
      cp.settings_migrated = true;
      await saveCheckpoint();
    }
    const srcIndex = await readJson(adapter, `${sourcePrefix}/index/index_manifest.json`);
    const migratedShardPaths = [];
    const migratedShardHashes = {};
    const keys = delegate.getUnlockedKeys();
    if (srcIndex && Array.isArray(srcIndex.shards)) {
      for (const storedShardPath of srcIndex.shards) {
        const srcPath = resolveV2SourcePath(sourcePrefix, srcAppId, storedShardPath);
        sourceCleanupFiles.add(srcPath);
        const bytes = await adapter.getFile(srcPath);
        if (!bytes) continue;
        let decoded = null;
        try {
          decoded = await decodeShardFile(bytes, keys?.umkB64 ?? null);
        } catch {
          decoded = null;
        }
        if (decoded) {
          if (!cp.migrated_legacy_shards.includes(srcPath)) {
            await delegate.mergeScopeShard(decoded);
            cp.migrated_legacy_shards.push(srcPath);
          }
          const destPath = paths.shardPath(decoded.scope_id, decoded.device_id);
          if (decoded.device_id !== delegate.deviceId) {
            await writeBytes(adapter, destPath, bytes, "application/json");
            if (!migratedShardPaths.includes(destPath)) migratedShardPaths.push(destPath);
            migratedShardHashes[destPath] = decoded.content_hash;
          }
        } else {
          const relInner = srcPath.startsWith(`${sourcePrefix}/`) ? srcPath.slice(sourcePrefix.length + 1) : srcPath;
          const destPath = `${paths.root}/${relInner}`;
          await writeBytes(adapter, destPath, bytes, "application/json");
          if (!migratedShardPaths.includes(destPath)) migratedShardPaths.push(destPath);
          const storedHash = srcIndex.shard_hashes?.[storedShardPath];
          if (storedHash) migratedShardHashes[destPath] = storedHash;
        }
      }
    }
    await saveCheckpoint();
    const newAttachments = {};
    const srcAtts = srcIndex?.attachments && typeof srcIndex.attachments === "object" ? srcIndex.attachments : {};
    let sinceFlush = 0;
    for (const [attId, att] of Object.entries(srcAtts)) {
      if (!att || typeof att.rel_path !== "string" || !att.rel_path) continue;
      const cleanRel = stripVaultsPrefix(att.rel_path).replace(/\.(jkenc|ssenc)$/i, "");
      const encrypted = Boolean(att.encrypted) || /\.(jkenc|ssenc)$/i.test(att.rel_path);
      const oldPath = `${sourcePrefix}/vaults/${cleanRel}${encrypted && !cleanRel.endsWith(".ssenc") ? ".ssenc" : ""}`;
      const newPath = paths.vaultPath(cleanRel, encrypted);
      newAttachments[attId] = {
        att_id: attId,
        rel_path: cleanRel,
        sha256: att.sha256 ?? "",
        encrypted,
        size: att.size ?? 0,
        updated_at: att.updated_at
      };
      if (cp.migrated_attachment_ids.includes(attId)) continue;
      const r = await this.relocateFile(adapter, oldPath, newPath);
      if (r === "moved" || r === "in_place") cp.moved_count++;
      else if (r === "copied") {
        cp.copied_count++;
        sourceCleanupFiles.add(oldPath);
      }
      cp.migrated_attachment_ids.push(attId);
      if (++sinceFlush >= CHECKPOINT_FLUSH_EVERY) {
        sinceFlush = 0;
        await saveCheckpoint();
      }
    }
    await saveCheckpoint();
    await this.relocateSubtreeBestEffort(adapter, `${sourcePrefix}/snapshots`, paths.snapshotsDir, sourceCleanupFiles);
    await this.writeNewLayoutIndex(ctx, newAttachments, migratedShardPaths, migratedShardHashes);
    const origMig = srcManifest?.migration;
    const carriedFromLayout = origMig && origMig.from_layout !== "none" && origMig.from_layout !== "v2_rename" ? origMig.from_layout : "v2_rename";
    await updateRegistry(
      adapter,
      {
        app_id: appId,
        app_name: delegate.appName,
        layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
        updated_at: isoNow(now),
        migrated_from: carriedFromLayout
      },
      now,
      { removeAppIds: srcAppId !== appId ? [srcAppId] : [] }
    );
    const carriedLegacySnapshot = (origMig?.legacy_paths_snapshot ?? []).map((p) => joinPrefix(outerPrefix, p)).filter((p) => !isProtectedV2Path(p, paths));
    const record = {
      from_layout: carriedFromLayout,
      legacy_source_prefix: origMig?.legacy_source_prefix ?? outerPrefix,
      started_at: origMig?.started_at ?? cp.started_at,
      completed_at: isoNow(this.nowFn()),
      grace_until: origMig?.grace_until ?? isoNow(new Date(now.getTime() + graceDays * DAY_MS)),
      legacy_cleaned_at: origMig?.legacy_cleaned_at,
      migrated_shards: cp.migrated_legacy_shards.length,
      migrated_attachments_moved: cp.moved_count,
      migrated_attachments_copied: cp.copied_count,
      legacy_paths_snapshot: carriedLegacySnapshot,
      last_legacy_index_hash: origMig?.last_legacy_index_hash
    };
    const manifest = {
      schema: "simple_sync_manifest_v2",
      app_id: appId,
      app_name: delegate.appName,
      app_version: delegate.appVersion,
      layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
      protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
      min_compatible_client_protocol: SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL,
      db_schema_version: delegate.dbSchemaVersion,
      privacy_mode: ctx.privacyMode,
      last_device_id: delegate.deviceId,
      updated_at: isoNow(now),
      migration: record
    };
    await writeJson(adapter, paths.manifest, manifest);
    try {
      await adapter.deleteFile(paths.migrationCheckpoint);
    } catch (e) {
      if (isPropagatedError(e)) throw e;
    }
    for (const oldFile of sourceCleanupFiles) {
      if (isProtectedV2Path(oldFile, paths)) continue;
      try {
        await adapter.deleteFile(oldFile);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    if (outerPrefix === appId) {
      try {
        await adapter.deleteFile(`${appId}/${REGISTRY_PATH}`);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
      await this.pruneEmptyDirTree(adapter, `${appId}/.simple-sync`);
    }
    await this.pruneEmptyDirTree(adapter, sourcePrefix);
    await delegate.persistLocalState?.();
    return {
      detected: "v2_rename",
      migrated: true,
      resumed,
      grace_sweep_merged: 0,
      migrated_shards: record.migrated_shards,
      attachments_moved: record.migrated_attachments_moved,
      attachments_copied: record.migrated_attachments_copied,
      legacy_cleanup_eligible: false,
      legacy_cleaned: false,
      grace_until: record.grace_until,
      message: `\u5DF2\u5C06\u76EE\u5F55\u89C4\u8303\u5316\u8FC1\u79FB\u81F3 ${appId}/\uFF08\u5206\u7247 ${record.migrated_shards}\uFF0C\u9644\u4EF6\u642C\u8FC1 ${record.migrated_attachments_moved} / \u590D\u5236 ${record.migrated_attachments_copied}\uFF09`
    };
  }
  // ============================================================
  // Phase 2B - legacy v1 -> unified v2 migration (in-place or root)
  // ============================================================
  async runMigration(ctx, graceDays) {
    const { adapter, delegate, paths, appId, kind, sourcePrefix, now } = ctx;
    let checkpoint = await readJson(adapter, paths.migrationCheckpoint);
    const resumed = !!checkpoint && checkpoint.schema === "simple_sync_migration_checkpoint_v1" && checkpoint.from_layout === kind && (checkpoint.source_prefix ?? "") === sourcePrefix;
    if (!resumed || !checkpoint) {
      checkpoint = {
        schema: "simple_sync_migration_checkpoint_v1",
        app_id: appId,
        from_layout: kind,
        source_prefix: sourcePrefix,
        started_at: isoNow(now),
        updated_at: isoNow(now),
        auth_migrated: false,
        settings_migrated: false,
        migrated_legacy_shards: [],
        migrated_attachment_ids: [],
        moved_count: 0,
        copied_count: 0,
        legacy_paths_discovered: []
      };
    }
    const cp = checkpoint;
    const saveCheckpoint = async () => {
      cp.updated_at = isoNow(this.nowFn());
      await writeJson(adapter, paths.migrationCheckpoint, cp);
    };
    const discovered = new Set(cp.legacy_paths_discovered);
    const indexRel = legacyIndexPath(kind);
    const indexPath = indexRel ? joinPrefix(sourcePrefix, indexRel) : null;
    const indexBytes = indexPath ? await adapter.getFile(indexPath) : null;
    const legacyIndex = parseJsonBytes(indexBytes) ?? {};
    const legacyIndexHash = indexBytes ? await sha256Hex(indexBytes) : void 0;
    if (indexPath && indexBytes) discovered.add(indexPath);
    if (!cp.auth_migrated) {
      const authRel = legacyAuthPath(kind);
      const authPath = authRel ? joinPrefix(sourcePrefix, authRel) : null;
      const auth = authPath ? normalizeAuth(await readJson(adapter, authPath)) : null;
      if (auth && authPath) {
        discovered.add(authPath);
        const existing = normalizeAuth(await readJson(adapter, paths.authMembers));
        if (!existing) await writeJson(adapter, paths.authMembers, { ...auth, schema: "simple_sync_auth_v2" });
        await delegate.mergeAuthSnapshot(auth);
      }
      cp.auth_migrated = true;
      cp.legacy_paths_discovered = [...discovered];
      await saveCheckpoint();
    }
    if (!cp.settings_migrated) {
      if (kind === "jiankang") {
        const legacySettingsPath = joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.appSettings);
        const settingsBytes = await adapter.getFile(legacySettingsPath);
        const settings = parseJsonBytes(settingsBytes);
        if (settingsBytes && settings) {
          if (!isProtectedV2Path(legacySettingsPath, paths)) discovered.add(legacySettingsPath);
          if (legacySettingsPath !== paths.appSettings && !await adapter.getFile(paths.appSettings)) {
            await writeBytes(adapter, paths.appSettings, settingsBytes, "application/json");
          }
          await delegate.mergeAppSettings?.(settings);
        }
        const blobMap = [
          [joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.syncTargetsEnc), `${appId}/config/sync_targets.enc.json`],
          [
            joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.recognitionProvidersEnc),
            `${appId}/config/recognition_providers.enc.json`
          ]
        ];
        for (const [from, to] of blobMap) {
          const bytes = await adapter.getFile(from);
          if (!bytes) continue;
          if (!isProtectedV2Path(from, paths)) discovered.add(from);
          if (from !== to && !await adapter.getFile(to)) await writeBytes(adapter, to, bytes, "application/json");
        }
      }
      cp.settings_migrated = true;
      cp.legacy_paths_discovered = [...discovered];
      await saveCheckpoint();
    }
    const shardPaths = await this.discoverLegacyShards(adapter, kind, legacyIndex, sourcePrefix);
    await this.migrateShards(ctx, shardPaths, cp.migrated_legacy_shards, false, async (p, merged) => {
      if (merged) discovered.add(p);
      cp.legacy_paths_discovered = [...discovered];
      if (cp.migrated_legacy_shards.length % CHECKPOINT_FLUSH_EVERY === 0) await saveCheckpoint();
    });
    await saveCheckpoint();
    const newAttachments = {};
    await this.migrateAttachments(ctx, legacyIndex, cp, newAttachments, discovered, saveCheckpoint);
    await this.writeNewLayoutIndex(ctx, newAttachments);
    await updateRegistry(
      adapter,
      {
        app_id: appId,
        app_name: delegate.appName,
        layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
        updated_at: isoNow(now),
        migrated_from: kind
      },
      now
    );
    if (kind === "jiankang" && joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.manifest) !== paths.manifest) {
      await this.bumpLegacyJiankangManifest(adapter, sourcePrefix);
    }
    const legacyManifestPath = joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.manifest);
    const legacySnapshot = [...discovered].filter((p) => p !== legacyManifestPath && !isProtectedV2Path(p, paths));
    const record = {
      from_layout: kind,
      legacy_source_prefix: sourcePrefix,
      started_at: cp.started_at,
      completed_at: isoNow(this.nowFn()),
      grace_until: isoNow(new Date(now.getTime() + graceDays * DAY_MS)),
      migrated_shards: cp.migrated_legacy_shards.length,
      migrated_attachments_moved: cp.moved_count,
      migrated_attachments_copied: cp.copied_count,
      legacy_paths_snapshot: legacySnapshot,
      last_legacy_index_hash: legacyIndexHash
    };
    const manifest = {
      schema: "simple_sync_manifest_v2",
      app_id: appId,
      app_name: delegate.appName,
      app_version: delegate.appVersion,
      layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
      protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
      min_compatible_client_protocol: SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL,
      db_schema_version: delegate.dbSchemaVersion,
      privacy_mode: ctx.privacyMode,
      last_device_id: delegate.deviceId,
      updated_at: isoNow(now),
      migration: record
    };
    await writeJson(adapter, paths.manifest, manifest);
    try {
      await adapter.deleteFile(paths.migrationCheckpoint);
    } catch (e) {
      if (isPropagatedError(e)) throw e;
    }
    await delegate.persistLocalState?.();
    return {
      detected: kind,
      migrated: true,
      resumed,
      grace_sweep_merged: 0,
      migrated_shards: record.migrated_shards,
      attachments_moved: record.migrated_attachments_moved,
      attachments_copied: record.migrated_attachments_copied,
      legacy_cleanup_eligible: false,
      legacy_cleaned: false,
      grace_until: record.grace_until,
      message: `\u5DF2\u81EA\u52A8\u8FC1\u79FB\u81F3\u7EDF\u4E00\u76EE\u5F55 v2\uFF08${appId}/ \xB7 \u5206\u7247 ${record.migrated_shards}\uFF0C\u9644\u4EF6\u642C\u8FC1 ${record.migrated_attachments_moved} / \u590D\u5236 ${record.migrated_attachments_copied}\uFF09`
    };
  }
  async discoverLegacyShards(adapter, kind, index, sourcePrefix) {
    const out = /* @__PURE__ */ new Set();
    if (Array.isArray(index.shards)) {
      for (const s of index.shards) {
        if (typeof s === "string" && s) out.add(joinPrefix(sourcePrefix, s));
      }
    }
    if (kind === "jianzhang" && adapter.listFiles) {
      try {
        for (const e of await adapter.listFiles(sourcePrefix)) {
          if (e.isDir) continue;
          if (LEGACY_JIANZHANG_PATHS.shardSuffixes.some((suf) => e.path.endsWith(suf))) {
            out.add(normalizeRelPath(e.path));
          }
        }
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    return [...out].sort();
  }
  /**
   * Decrypt + merge legacy shards. Returns merged record count.
   * `onlyChanged` (grace sweep) skips shards whose bytes hash equals the stored state hash.
   */
  async migrateShards(ctx, shardPaths, done, onlyChanged, after) {
    const { adapter, delegate, kind, appId } = ctx;
    let merged = 0;
    let processed = 0;
    for (const p of shardPaths) {
      if (!onlyChanged && done.includes(p)) continue;
      const bytes = await adapter.getFile(p);
      if (!bytes) {
        if (!done.includes(p)) done.push(p);
        continue;
      }
      const hash = await sha256Hex(bytes);
      const stateKey = `legacy_shard_hash:${appId}:${p}`;
      if (onlyChanged && await delegate.getSyncState(stateKey) === hash) continue;
      const outcome = await this.decodeLegacyShard(ctx, p, bytes);
      let didMerge = false;
      if (outcome.skip) {
        if (!done.includes(p)) done.push(p);
        await delegate.setSyncState(stateKey, hash);
        if (after) await after(p, false);
        continue;
      }
      if (delegate.mergeLegacyShard) {
        merged += await delegate.mergeLegacyShard({
          fromLayout: kind,
          legacyPath: p,
          rawPayload: outcome.payload,
          unwrappedSharedKeyB64: outcome.sharedKeyB64
        });
        didMerge = true;
      } else if (this.looksLikeScopeShard(outcome.payload)) {
        merged += await delegate.mergeScopeShard(outcome.payload);
        didMerge = true;
      }
      processed++;
      if (!done.includes(p)) done.push(p);
      await delegate.setSyncState(stateKey, hash);
      if (after) await after(p, didMerge);
    }
    return { merged, processed };
  }
  looksLikeScopeShard(v) {
    return !!v && typeof v === "object" && typeof v.scope_id === "string" && "payload" in v;
  }
  async decodeLegacyShard(ctx, path, bytes) {
    const { delegate } = ctx;
    const keys = delegate.getUnlockedKeys();
    if (isChunkedEncryptedBinary(bytes)) {
      if (!keys) throw this.needUnlock(path);
      try {
        const plain = await decryptChunkedBinary(bytes, keys.umkB64);
        return { skip: false, payload: parseJsonBytes(plain) };
      } catch {
        return { skip: true };
      }
    }
    const raw = parseJsonBytes(bytes);
    if (raw === null) return { skip: true };
    if (isLegacyJianzhangShardEnvelope(raw)) {
      const env = raw;
      if (!keys) throw this.needUnlock(path);
      const username = delegate.getCurrentUsername()?.trim().toLowerCase() || "";
      try {
        if (env.scope === "shared") {
          let wrapped;
          if (username && env.key_envelopes) {
            wrapped = env.key_envelopes[username];
            if (!wrapped) {
              for (const [k, v] of Object.entries(env.key_envelopes)) {
                if (k.trim().toLowerCase() === username) {
                  wrapped = v;
                  break;
                }
              }
            }
          }
          if (!wrapped || !keys.privateKey) return { skip: true };
          const sharedKeyB64 = await unwrapKeyWithRsaPrivate(wrapped, keys.privateKey);
          const payload2 = await decryptLegacyJianzhangShard(env, base64ToBytes(sharedKeyB64));
          return { skip: false, payload: payload2, sharedKeyB64 };
        }
        if (username && env.owner_username && env.owner_username.trim().toLowerCase() !== username) return { skip: true };
        const payload = await decryptLegacyJianzhangShard(env, base64ToBytes(keys.umkB64));
        return { skip: false, payload };
      } catch {
        return { skip: true };
      }
    }
    const maybeEnv = raw;
    if (maybeEnv && typeof maybeEnv === "object" && typeof maybeEnv.iv === "string" && typeof maybeEnv.ct === "string") {
      if (!keys) throw this.needUnlock(path);
      try {
        const payload = await decryptJsonWithKey(maybeEnv, base64ToBytes(keys.umkB64));
        return { skip: false, payload };
      } catch {
        return { skip: true };
      }
    }
    return { skip: false, payload: raw };
  }
  needUnlock(path) {
    return new SyncError({
      code: "AUTH_FAILED",
      message: "\u8FC1\u79FB\u52A0\u5BC6\u5206\u7247\u9700\u8981\u5148\u767B\u5F55\u5E76\u89E3\u9501\u5BC6\u94A5\uFF0C\u767B\u5F55\u540E\u5C06\u81EA\u52A8\u7EE7\u7EED\u8FC1\u79FB",
      detail: path,
      retryable: false
    });
  }
  async migrateAttachments(ctx, legacyIndex, cp, out, discovered, save) {
    const { adapter, paths, sourcePrefix } = ctx;
    const entries = legacyIndex.attachments && typeof legacyIndex.attachments === "object" ? legacyIndex.attachments : {};
    let sinceFlush = 0;
    for (const [attId, att] of Object.entries(entries)) {
      if (!att || typeof att.rel_path !== "string" || !att.rel_path) continue;
      const mapped = this.mapAttachment(paths, sourcePrefix, attId, att);
      out[attId] = mapped.entry;
      if (cp.migrated_attachment_ids.includes(attId)) continue;
      const result = await this.relocateFile(adapter, mapped.oldPath, mapped.newPath);
      if (result === "moved" || result === "in_place") cp.moved_count++;
      else if (result === "copied") cp.copied_count++;
      if (result === "copied" && !isProtectedV2Path(mapped.oldPath, paths)) discovered.add(mapped.oldPath);
      cp.migrated_attachment_ids.push(attId);
      cp.legacy_paths_discovered = [...discovered];
      if (++sinceFlush >= CHECKPOINT_FLUSH_EVERY) {
        sinceFlush = 0;
        await save();
      }
    }
    await save();
  }
  mapAttachment(paths, sourcePrefix, attId, att) {
    const rawRel = normalizeRelPath(att.rel_path);
    const oldPath = joinPrefix(sourcePrefix, rawRel);
    const vaultRel = stripVaultsPrefix(rawRel);
    const encrypted = Boolean(att.encrypted) || /\.(jkenc|ssenc)$/i.test(vaultRel);
    const cleanRel = vaultRel.replace(/\.(jkenc|ssenc)$/i, "");
    const newPath = paths.vaultPath(cleanRel, encrypted);
    return {
      oldPath,
      newPath,
      entry: {
        att_id: attId,
        rel_path: cleanRel,
        sha256: att.sha256 ?? "",
        encrypted,
        size: att.size ?? 0,
        updated_at: att.updated_at
      }
    };
  }
  /** Move preferred; copy fallback; in-place zero-op when `from === to`. */
  async relocateFile(adapter, from, to) {
    const cleanFrom = normalizeRelPath(from);
    const cleanTo = normalizeRelPath(to);
    if (cleanFrom === cleanTo) {
      return await adapter.getFile(cleanTo) ? "in_place" : "missing";
    }
    const dir = dirnameOf(cleanTo);
    if (dir) await adapter.ensureDir(dir);
    if (adapter.moveFile) {
      try {
        if (await adapter.moveFile(cleanFrom, cleanTo)) return "moved";
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    const data = await adapter.getFile(cleanFrom);
    if (!data) return await adapter.getFile(cleanTo) ? "moved" : "missing";
    await adapter.putFile(cleanTo, data, "application/octet-stream");
    return "copied";
  }
  async relocateSubtreeBestEffort(adapter, fromDir, toDir, cleanupFiles) {
    if (!adapter.listFiles) return;
    const queue = [normalizeRelPath(fromDir)];
    const visited = /* @__PURE__ */ new Set();
    while (queue.length > 0) {
      const cur = queue.shift();
      if (!cur || visited.has(cur)) continue;
      visited.add(cur);
      let entries;
      try {
        entries = await adapter.listFiles(cur);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
        continue;
      }
      for (const ent of entries) {
        const p = normalizeRelPath(ent.path);
        if (ent.isDir) {
          queue.push(p);
          continue;
        }
        const suffix = p.startsWith(`${fromDir}/`) ? p.slice(fromDir.length + 1) : p;
        const dest = `${toDir}/${suffix}`;
        const r = await this.relocateFile(adapter, p, dest);
        if (r === "copied") cleanupFiles.add(p);
      }
    }
  }
  async pruneEmptyDirTree(adapter, rootDir) {
    if (!adapter.deleteDir) return false;
    const cleanRoot = normalizeRelPath(rootDir);
    if (!cleanRoot) return false;
    const dirsToPrune = [cleanRoot];
    let foundAnyFile = false;
    let listedSuccessfully = false;
    if (adapter.listFiles) {
      const queue = [cleanRoot];
      const visited = /* @__PURE__ */ new Set([cleanRoot]);
      while (queue.length > 0) {
        const cur = queue.shift();
        let entries;
        try {
          entries = await adapter.listFiles(cur);
          listedSuccessfully = true;
        } catch (e) {
          if (isPropagatedError(e)) throw e;
          continue;
        }
        for (const ent of entries) {
          if (!ent.isDir) {
            foundAnyFile = true;
            continue;
          }
          const p = normalizeRelPath(ent.path);
          if (p && !visited.has(p)) {
            visited.add(p);
            dirsToPrune.push(p);
            queue.push(p);
          }
        }
      }
    }
    if (listedSuccessfully && !foundAnyFile && adapter.targetType === "webdav") {
      try {
        await adapter.deleteDir(cleanRoot, { verifiedNoFiles: true });
        return true;
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    dirsToPrune.sort((a, b) => b.split("/").length - a.split("/").length || b.length - a.length);
    for (const dir of dirsToPrune) {
      try {
        await adapter.deleteDir(dir);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    return !foundAnyFile;
  }
  async writeNewLayoutIndex(ctx, attachments, extraShards = [], extraShardHashes = {}) {
    const { adapter, delegate, paths, appId, now } = ctx;
    const existing = await readJson(adapter, paths.indexManifest);
    const mergedShards = /* @__PURE__ */ new Set([...Array.isArray(existing?.shards) ? existing.shards : [], ...extraShards]);
    const index = {
      schema: "simple_sync_index_v2",
      app_id: appId,
      protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
      updated_at: isoNow(now),
      shards: [...mergedShards],
      shard_hashes: { ...existing?.shard_hashes ?? {}, ...extraShardHashes },
      attachments: { ...existing?.attachments ?? {}, ...attachments }
    };
    const scopes = await delegate.listSyncScopes();
    for (const desc of scopes) {
      const shard = await delegate.exportScopeShard(desc.scopeId);
      if (!shard) continue;
      let key = null;
      if (ctx.privacyMode === "full_e2ee") {
        key = resolveScopeKey(delegate, desc);
        if (!key) throw this.needUnlock(desc.scopeId);
      }
      const p = paths.shardPath(shard.scope_id, shard.device_id);
      await writeBytes(adapter, p, await encodeShardFile(shard, key), "application/json");
      if (!index.shards.includes(p)) index.shards.push(p);
      index.shard_hashes[p] = shard.content_hash;
      await delegate.setSyncState(`pushed_hash:${adapter.targetId}:${desc.scopeId}`, shard.content_hash);
    }
    await writeJson(adapter, paths.indexManifest, index);
    return index;
  }
  async bumpLegacyJiankangManifest(adapter, sourcePrefix) {
    const p = joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.manifest);
    const legacy = await readJson(adapter, p);
    if (!legacy || legacy.schema === "simple_sync_manifest_v2") return;
    const current = typeof legacy.min_compatible_client_protocol === "number" ? legacy.min_compatible_client_protocol : 0;
    if (current >= LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL) return;
    await writeJson(adapter, p, {
      ...legacy,
      min_compatible_client_protocol: LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL
    });
  }
  /**
   * One-shot self-healing tidy after migration is already finalized:
   * cleans any stale `migration_checkpoint.json` (from concurrent device runs) and any empty transitional
   * alias directory shell (e.g. `SimpleWell/jiankang/` left behind if a prior WebDAV cleanup hit rate limits).
   * Cached via `tidy_v2_rename:<targetId>:<appId>` so steady-state syncs incur 0 extra HTTP requests.
   */
  async tidyLeftoverMigrationArtifacts(ctx) {
    const { adapter, delegate, paths, appId } = ctx;
    const tidyKey = `tidy_v2_rename:${adapter.targetId}:${appId}`;
    if (await delegate.getSyncState(tidyKey) === "done") return;
    try {
      const cp = await adapter.getFile(paths.migrationCheckpoint);
      if (cp) {
        await adapter.deleteFile(paths.migrationCheckpoint);
      }
      let allAliasesClean = true;
      for (const alias of legacyV2AliasPrefixes(appId)) {
        if (!adapter.listFiles || !adapter.deleteDir) continue;
        const top = await adapter.listFiles(alias.prefix);
        if (top.length > 0) {
          const pruned = await this.pruneEmptyDirTree(adapter, alias.prefix);
          if (!pruned) allAliasesClean = false;
        } else {
          await adapter.deleteDir(alias.prefix).catch(() => void 0);
        }
      }
      if (allAliasesClean) {
        await delegate.setSyncState(tidyKey, "done");
      }
    } catch (e) {
      if (!isPropagatedError(e)) return;
    }
  }
  // ============================================================
  // Phase 3 - grace period sweep
  // ============================================================
  async sweepGracePeriod(ctx, manifest) {
    const { adapter, delegate, paths, now, appId, sourcePrefix } = ctx;
    const mig = manifest.migration;
    const base = {
      detected: mig?.from_layout ?? "none",
      migrated: false,
      resumed: false,
      grace_sweep_merged: 0,
      migrated_shards: mig?.migrated_shards ?? 0,
      attachments_moved: mig?.migrated_attachments_moved ?? 0,
      attachments_copied: mig?.migrated_attachments_copied ?? 0,
      legacy_cleanup_eligible: false,
      legacy_cleaned: Boolean(mig?.legacy_cleaned_at),
      grace_until: mig?.grace_until,
      message: "\u5DF2\u662F\u7EDF\u4E00\u76EE\u5F55 v2"
    };
    if (!mig || mig.from_layout === "none" || mig.from_layout === "v2_rename" || mig.legacy_cleaned_at) return base;
    const graceEnd = Date.parse(mig.grace_until);
    if (Number.isFinite(graceEnd) && now.getTime() >= graceEnd) {
      return { ...base, legacy_cleanup_eligible: true, message: "\u5BBD\u9650\u671F\u5DF2\u8FC7\uFF0C\u53EF\u5B89\u5168\u6E05\u7406\u65E7\u7248\u6587\u4EF6" };
    }
    const kind = mig.from_layout;
    const indexRel = legacyIndexPath(kind);
    if (!indexRel) return base;
    const indexPath = joinPrefix(sourcePrefix, indexRel);
    const indexBytes = await adapter.getFile(indexPath);
    if (!indexBytes) return base;
    const hash = await sha256Hex(indexBytes);
    if (hash === mig.last_legacy_index_hash) return base;
    const legacyIndex = parseJsonBytes(indexBytes) ?? {};
    let merged = 0;
    const authRel = legacyAuthPath(kind);
    const authPath = authRel ? joinPrefix(sourcePrefix, authRel) : null;
    const auth = authPath ? normalizeAuth(await readJson(adapter, authPath)) : null;
    if (auth) {
      merged += Number(await delegate.mergeAuthSnapshot(auth)) || 0;
    }
    const shardPaths = await this.discoverLegacyShards(adapter, kind, legacyIndex, sourcePrefix);
    const res = await this.migrateShards(ctx, shardPaths, [], true);
    merged += res.merged;
    const existingIndex = await readJson(adapter, paths.indexManifest);
    const newAtts = { ...existingIndex?.attachments ?? {} };
    let moved = 0;
    let copied = 0;
    const entries = legacyIndex.attachments && typeof legacyIndex.attachments === "object" ? legacyIndex.attachments : {};
    for (const [attId, att] of Object.entries(entries)) {
      if (!att || typeof att.rel_path !== "string" || !att.rel_path || newAtts[attId]) continue;
      const mapped = this.mapAttachment(paths, sourcePrefix, attId, att);
      const r = await this.relocateFile(adapter, mapped.oldPath, mapped.newPath);
      if (r === "moved" || r === "in_place") moved++;
      else if (r === "copied") copied++;
      newAtts[attId] = mapped.entry;
    }
    if (moved + copied > 0 || !existingIndex) {
      const idx = existingIndex ?? {
        schema: "simple_sync_index_v2",
        app_id: appId,
        protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
        updated_at: isoNow(now),
        shards: [],
        shard_hashes: {},
        attachments: {}
      };
      idx.attachments = newAtts;
      idx.updated_at = isoNow(now);
      await writeJson(adapter, paths.indexManifest, idx);
    }
    const snapshot = new Set(mig.legacy_paths_snapshot.filter((p) => !isProtectedV2Path(p, paths)));
    for (const p of shardPaths) {
      if (!isProtectedV2Path(p, paths) && !snapshot.has(p) && await adapter.getFile(p)) snapshot.add(p);
    }
    const nextManifest = {
      ...manifest,
      updated_at: isoNow(now),
      migration: {
        ...mig,
        last_legacy_index_hash: hash,
        legacy_paths_snapshot: [...snapshot],
        migrated_attachments_moved: mig.migrated_attachments_moved + moved,
        migrated_attachments_copied: mig.migrated_attachments_copied + copied
      }
    };
    await writeJson(adapter, paths.manifest, nextManifest);
    await delegate.persistLocalState?.();
    return {
      ...base,
      grace_sweep_merged: merged,
      attachments_moved: nextManifest.migration.migrated_attachments_moved,
      attachments_copied: nextManifest.migration.migrated_attachments_copied,
      message: `\u5BBD\u9650\u671F\u5185\u635E\u53D6\u65E7\u7AEF\u65B0\u6570\u636E\u5E76\u5408\u5E76\uFF08${merged} \u6761\uFF09`
    };
  }
  // ============================================================
  // Phase 4 - safe cleanup
  // ============================================================
  async cleanupMigratedLegacyFiles(adapter, rawAppId, options = {}) {
    const appId = normalizeAppId(rawAppId);
    const paths = buildAppSyncPaths(appId);
    const now = options.now ?? this.nowFn();
    const manifest = await readJson(adapter, paths.manifest);
    const mig = manifest?.migration;
    if (!manifest || !isV2Manifest(manifest) || !mig || mig.from_layout === "none") {
      return { cleaned: false, deleted: [], reason: "not_migrated" };
    }
    if (mig.legacy_cleaned_at) return { cleaned: false, deleted: [], reason: "already_cleaned" };
    if (!mig.completed_at || await adapter.getFile(paths.migrationCheckpoint)) {
      return { cleaned: false, deleted: [], reason: "incomplete" };
    }
    const graceEnd = Date.parse(mig.grace_until);
    if (!options.force && Number.isFinite(graceEnd) && now.getTime() < graceEnd) {
      return { cleaned: false, deleted: [], reason: "grace_active" };
    }
    const deleted = [];
    for (const p of mig.legacy_paths_snapshot) {
      if (isProtectedV2Path(p, paths)) continue;
      try {
        await adapter.deleteFile(p);
        deleted.push(p);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    const next = {
      ...manifest,
      updated_at: isoNow(now),
      migration: { ...mig, legacy_cleaned_at: isoNow(now) }
    };
    await writeJson(adapter, paths.manifest, next);
    return { cleaned: true, deleted };
  }
};
var defaultMigrator = new SimpleSyncMigrator();
function detectLegacyLayout(adapter, appId) {
  return defaultMigrator.detectLegacyLayout(adapter, appId);
}
function readAuthWithLegacyFallback(adapter, appId) {
  return defaultMigrator.readAuthWithLegacyFallback(adapter, appId);
}
function ensureMigratedOrSweep(params) {
  return defaultMigrator.ensureMigratedOrSweep(params);
}
function cleanupMigratedLegacyFiles(adapter, appId, options) {
  return defaultMigrator.cleanupMigratedLegacyFiles(adapter, appId, options);
}

// packages/core/src/engine/index.ts
var emptyIndex = (appId, now) => ({
  schema: "simple_sync_index_v2",
  app_id: appId,
  protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
  updated_at: isoNow(now),
  shards: [],
  shard_hashes: {},
  attachments: {}
});
function isDelegate(v) {
  return !!v && typeof v === "object" && typeof v.exportAuthSnapshot === "function";
}
var SimpleSyncEngine = class {
  delegate;
  adapterFactory;
  migrator;
  nowFn;
  requireAuthForPush;
  allowUnauthenticatedPush;
  uploadThrottleMs;
  gcSupersededShards;
  syncInFlight = false;
  activePromise = null;
  constructor(delegateOrOptions, extra = {}) {
    const opts = isDelegate(delegateOrOptions) ? { ...extra, delegate: delegateOrOptions } : { ...extra, ...delegateOrOptions };
    this.delegate = opts.delegate;
    this.nowFn = opts.now ?? (() => /* @__PURE__ */ new Date());
    this.requireAuthForPush = Boolean(opts.requireAuthForPush);
    this.allowUnauthenticatedPush = Boolean(opts.allowUnauthenticatedPush);
    this.uploadThrottleMs = Math.max(0, Number(opts.uploadThrottleMs ?? 0));
    this.gcSupersededShards = opts.gcSupersededShards !== false;
    this.migrator = opts.migrator ?? new SimpleSyncMigrator({ now: this.nowFn });
    this.adapterFactory = opts.adapterFactory ?? ((t) => createCoreStorageAdapter(t, opts.fetchFn, { appId: this.delegate.appId }));
  }
  get isSyncing() {
    return this.syncInFlight;
  }
  // ============================================================
  // Public API
  // ============================================================
  /** Before login: dual-read the auth snapshot from every enabled target and merge into the delegate. */
  async pullAuthBeforeLogin(targets) {
    const out = { targets_checked: 0, merged: 0, errors: [] };
    for (const target of this.activeTargets(targets)) {
      out.targets_checked++;
      try {
        const effectiveTarget = normalizeTargetRootForApp(target, this.delegate.appId);
        const adapter = await this.adapterFactory(effectiveTarget);
        const read = await this.migrator.readAuthWithLegacyFallback(adapter, this.delegate.appId);
        if (read.snapshot) out.merged += Number(await this.delegate.mergeAuthSnapshot(read.snapshot)) || 0;
      } catch (e) {
        const err = this.toError(e, target);
        out.errors.push({ target_id: target.id, error_code: err.code, message: err.message });
      }
    }
    if (out.merged > 0) await this.delegate.persistLocalState?.();
    return out;
  }
  async syncSingleTarget(target, options = {}) {
    if (this.syncInFlight) {
      if (options.queueIfBusy && this.activePromise) {
        await this.activePromise.catch(() => void 0);
        return this.syncSingleTarget(target, { ...options, queueIfBusy: false });
      }
      return this.baseResult(target, {
        ok: false,
        skipped_unchanged: true,
        message: "\u540C\u6B65\u6B63\u5728\u8FDB\u884C\u4E2D\uFF0C\u5DF2\u8DF3\u8FC7\u672C\u6B21\u8BF7\u6C42"
      });
    }
    this.syncInFlight = true;
    const task = (async () => {
      try {
        const phase = options.phase ?? "full";
        const session = await this.openSession(target);
        if ("ok" in session) return session;
        if (phase !== "push") await this.runGuarded(session, () => this.pull(session, options));
        if (phase !== "pull" && !session.failed) await this.runGuarded(session, () => this.push(session, options));
        return this.finish(session);
      } finally {
        this.syncInFlight = false;
        this.activePromise = null;
      }
    })();
    this.activePromise = task;
    return task;
  }
  /** Phase A: serial Pull convergence per target. Phase B: concurrent Push, failures isolated. */
  async syncAll(targets, options = {}) {
    const startedAt = isoNow(this.nowFn());
    if (this.syncInFlight) {
      if (options.queueIfBusy && this.activePromise) {
        await this.activePromise.catch(() => void 0);
        return this.syncAll(targets, { ...options, queueIfBusy: false });
      }
      return { ok: false, started_at: startedAt, finished_at: isoNow(this.nowFn()), results: [], skipped_reason: "in_flight" };
    }
    const active = this.activeTargets(targets);
    if (active.length === 0) {
      return { ok: true, started_at: startedAt, finished_at: isoNow(this.nowFn()), results: [], skipped_reason: "no_targets" };
    }
    this.syncInFlight = true;
    const task = (async () => {
      try {
        const phase = options.phase ?? "full";
        const sessions = [];
        for (const target of active) {
          const session = await this.openSession(target);
          sessions.push(session);
          if ("ok" in session) continue;
          if (phase !== "push") await this.runGuarded(session, () => this.pull(session, options));
        }
        const results = await Promise.all(
          sessions.map(async (s) => {
            if ("ok" in s) return s;
            if (phase !== "pull" && !s.failed) await this.runGuarded(s, () => this.push(s, options));
            return this.finish(s);
          })
        );
        return {
          ok: results.every((r) => r.ok),
          started_at: startedAt,
          finished_at: isoNow(this.nowFn()),
          results
        };
      } finally {
        this.syncInFlight = false;
        this.activePromise = null;
      }
    })();
    this.activePromise = task;
    return task;
  }
  // ============================================================
  // Session plumbing
  // ============================================================
  activeTargets(targets) {
    return targets.filter((t) => t.enabled && t.include_in_sync_all !== false);
  }
  baseResult(target, patch = {}) {
    return {
      target_id: target.id,
      target_name: target.name,
      target_type: target.type,
      ok: true,
      pulled_records: 0,
      pushed_records: 0,
      uploaded_files: 0,
      downloaded_files: 0,
      skipped_unchanged: false,
      duration_ms: 0,
      message: "",
      ...patch
    };
  }
  toError(e, target) {
    if (e instanceof SyncError) return { code: e.code, message: e.message };
    const msg = e instanceof Error ? e.message : String(e);
    return { code: "UNKNOWN", message: `[${target.name}] ${msg}` };
  }
  async openSession(target) {
    const t0 = Date.now();
    try {
      const effectiveTarget = normalizeTargetRootForApp(target, this.delegate.appId);
      const adapter = await this.adapterFactory(effectiveTarget);
      const paths = buildAppSyncPaths(this.delegate.appId);
      const endpointNorm = normalizeTargetEndpoint(effectiveTarget) || `${effectiveTarget.type}:${effectiveTarget.id}`;
      const epHash = (await sha256Hex(endpointNorm)).slice(0, 12);
      const cacheScope = `${target.id}@${epHash}`;
      return {
        target,
        adapter,
        paths,
        cacheScope,
        result: this.baseResult(target),
        startedAt: t0,
        remoteAuthObserved: false,
        remoteAuthExists: false,
        remoteAuthHash: null,
        remoteAuthNotModified: false,
        failed: false
      };
    } catch (e) {
      const err = this.toError(e, target);
      return this.baseResult(target, {
        ok: false,
        error_code: err.code,
        message: err.message,
        duration_ms: Date.now() - t0
      });
    }
  }
  async runGuarded(session, fn) {
    try {
      await fn();
    } catch (e) {
      const err = this.toError(e, session.target);
      session.failed = true;
      session.result.ok = false;
      session.result.error_code = err.code;
      session.result.message = err.message;
      if (err.code === "RATE_LIMITED") session.result.rate_limited = true;
    }
  }
  finish(s) {
    const r = s.result;
    r.duration_ms = Date.now() - s.startedAt;
    if (s.migration) r.migration = s.migration;
    if (r.ok) {
      r.skipped_unchanged = r.pulled_records === 0 && r.pushed_records === 0 && r.uploaded_files === 0 && r.downloaded_files === 0 && !r.meta_updated;
      if (!r.message) {
        r.message = r.skipped_unchanged ? "\u5DF2\u662F\u6700\u65B0\uFF0C\u65E0\u9700\u540C\u6B65" : `\u540C\u6B65\u5B8C\u6210\uFF1A\u62C9\u53D6 ${r.pulled_records}\uFF0C\u63A8\u9001 ${r.pushed_records}\uFF0C\u4E0A\u4F20\u6587\u4EF6 ${r.uploaded_files}\uFF0C\u4E0B\u8F7D\u6587\u4EF6 ${r.downloaded_files}`;
      }
    }
    return r;
  }
  // ============================================================
  // State helpers
  // ============================================================
  async getState(key) {
    return await this.delegate.getSyncState(key) ?? null;
  }
  async readTracked(adapter, targetId, path, force) {
    if (adapter.getFileConditional) {
      const prev = force ? null : await this.getState(`etag:${targetId}:${path}`);
      const r = await adapter.getFileConditional(path, prev || void 0);
      if (r.notModified) return { data: null, unchanged: true };
      return { data: r.data, unchanged: false, etag: r.etag };
    }
    return { data: await adapter.getFile(path), unchanged: false };
  }
  async rememberEtag(targetId, path, etag) {
    if (etag) await this.delegate.setSyncState(`etag:${targetId}:${path}`, etag);
  }
  // ============================================================
  // Pull
  // ============================================================
  async pull(s, options) {
    const { adapter, paths, target, result, cacheScope } = s;
    const delegate = this.delegate;
    const force = Boolean(options.force);
    const now = this.nowFn();
    const remoteManifest = await readJson(adapter, paths.manifest);
    this.guardProtocol(remoteManifest, target);
    if (this.requireAuthForPush && !delegate.getCurrentUsername()) {
      if (target.direction !== "push_only") {
        const dual = await this.migrator.readAuthWithLegacyFallback(adapter, paths.appId);
        if (dual.snapshot && Array.isArray(dual.snapshot.members)) {
          result.pulled_records += Number(await delegate.mergeAuthSnapshot(dual.snapshot)) || 0;
        }
        if (result.pulled_records > 0) await delegate.persistLocalState?.();
      }
      return;
    }
    s.migration = await this.migrator.ensureMigratedOrSweep({
      adapter,
      delegate,
      appId: paths.appId,
      now,
      privacyMode: target.privacy_mode
    });
    if (s.migration.migrated || s.migration.grace_sweep_merged > 0) {
      result.pulled_records += s.migration.grace_sweep_merged;
      result.meta_updated = result.meta_updated || s.migration.migrated;
    }
    if (target.direction === "push_only") return;
    const authRead = await this.readTracked(adapter, cacheScope, paths.authMembers, force);
    s.remoteAuthObserved = true;
    if (authRead.data) {
      const snap = parseJsonBytes(authRead.data);
      if (snap && Array.isArray(snap.members)) {
        const remoteAuthCanon = await canonicalAuthSnapshotHash(snap);
        s.remoteAuthExists = true;
        s.remoteAuthHash = remoteAuthCanon;
        s.remoteAuthNotModified = false;
        result.pulled_records += Number(await delegate.mergeAuthSnapshot(snap)) || 0;
        await this.rememberEtag(cacheScope, paths.authMembers, authRead.etag);
        const exported = await delegate.exportAuthSnapshot();
        const localAuthCanon = await canonicalAuthSnapshotHash(exported);
        if (localAuthCanon === remoteAuthCanon) {
          await delegate.setSyncState(`pushed_auth:${cacheScope}`, localAuthCanon);
        }
      }
    } else if (authRead.unchanged) {
      s.remoteAuthExists = true;
      s.remoteAuthNotModified = true;
    } else {
      s.remoteAuthExists = false;
      s.remoteAuthHash = null;
      s.remoteAuthNotModified = false;
    }
    if (delegate.mergeAppSettings) {
      const r = await this.readTracked(adapter, cacheScope, paths.appSettings, force);
      const remote = parseJsonBytes(r.data);
      if (remote) {
        if (await delegate.mergeAppSettings(remote)) result.pulled_records += 1;
        await this.rememberEtag(cacheScope, paths.appSettings, r.etag);
        const exported = delegate.exportAppSettings ? await delegate.exportAppSettings() : null;
        if (exported && await stableHash(exported) === await stableHash(remote)) {
          await delegate.setSyncState(`pushed_settings:${cacheScope}`, await stableHash(exported));
        }
      }
    }
    const keys = delegate.getUnlockedKeys();
    if (delegate.mergeSecrets && keys) {
      const r = await this.readTracked(adapter, cacheScope, paths.secretsEnc, force);
      const env = parseJsonBytes(r.data);
      if (env && typeof env.iv === "string") {
        try {
          const remote = await decryptJsonWithKey(env, base64ToBytes(keys.umkB64));
          if (await delegate.mergeSecrets(remote)) result.pulled_records += 1;
          await this.rememberEtag(cacheScope, paths.secretsEnc, r.etag);
          const exported = delegate.exportSecrets ? await delegate.exportSecrets() : null;
          if (exported && await stableHash(exported, []) === await stableHash(remote, [])) {
            await delegate.setSyncState(`pushed_secrets:${cacheScope}`, await stableHash(exported, []));
          }
        } catch {
        }
      }
    }
    const indexRead = await this.readTracked(adapter, cacheScope, paths.indexManifest, force);
    const index = parseJsonBytes(indexRead.data);
    if (index && Array.isArray(index.shards)) {
      const ownName = paths.shardPath("x", delegate.deviceId).split("/").pop();
      const scopes = /* @__PURE__ */ new Map();
      for (const d of await delegate.listSyncScopes()) scopes.set(d.scopeId, d);
      for (const shardPath of index.shards) {
        if (shardPath.endsWith(`/${ownName}`)) continue;
        const remoteHash = index.shard_hashes?.[shardPath];
        const stateKey = `shard_hash:${cacheScope}:${shardPath}`;
        if (!force && remoteHash && await this.getState(stateKey) === remoteHash) continue;
        const r = await this.readTracked(adapter, cacheScope, shardPath, force);
        if (r.unchanged || !r.data) continue;
        const scopeHint = shardPath.split("/").slice(-2, -1)[0];
        const envHeader = readRemoteShardEnvelopeHeader(r.data);
        if (envHeader && delegate.onRemoteScopeEnvelope) {
          const acl = await delegate.onRemoteScopeEnvelope(envHeader);
          if (acl.changed) result.pulled_records += 1;
          if (acl.skipDecrypt) {
            await this.rememberEtag(cacheScope, shardPath, r.etag);
            if (remoteHash) await delegate.setSyncState(stateKey, remoteHash);
            continue;
          }
        }
        let scopeKey = resolveScopeKey(delegate, scopes.get(scopeHint));
        const curUserLower = delegate.getCurrentUsername()?.trim().toLowerCase() || "";
        let unwrappedKeyB64 = null;
        if (envHeader?.scope === "shared" && curUserLower && envHeader.key_envelopes?.[curUserLower] && keys?.privateKey) {
          try {
            unwrappedKeyB64 = await unwrapKeyWithRsaPrivate(envHeader.key_envelopes[curUserLower], keys.privateKey);
            scopeKey = unwrappedKeyB64;
          } catch {
          }
        }
        let shard;
        try {
          shard = await decodeShardFile(r.data, scopeKey);
        } catch {
          continue;
        }
        if (!shard) continue;
        if (unwrappedKeyB64 && delegate.onScopeSharedKeyUnwrapped) {
          await delegate.onScopeSharedKeyUnwrapped(shard.scope_id, unwrappedKeyB64, envHeader?.sharing_updated_at);
        }
        const merged = await delegate.mergeScopeShard(shard);
        result.pulled_records += Number(merged) || 0;
        await this.rememberEtag(cacheScope, shardPath, r.etag);
        await delegate.setSyncState(stateKey, remoteHash ?? shard.content_hash);
      }
      if (indexRead.etag) await this.rememberEtag(cacheScope, paths.indexManifest, indexRead.etag);
    }
    if (target.sync_attachments && index?.attachments && delegate.hasLocalAttachment && delegate.writeLocalAttachment) {
      for (const [attId, att] of Object.entries(index.attachments)) {
        if (await delegate.hasLocalAttachment(att.rel_path)) continue;
        let bytes = await adapter.getFile(paths.vaultPath(att.rel_path, att.encrypted));
        if (!bytes) continue;
        if (att.encrypted || isChunkedEncryptedBinary(bytes)) {
          if (!keys) continue;
          try {
            bytes = await decryptChunkedBinary(bytes, keys.umkB64);
          } catch {
            continue;
          }
        }
        const desc = { attId: att.att_id || attId, relPath: att.rel_path, sha256: att.sha256, size: att.size };
        await delegate.writeLocalAttachment(desc, bytes);
        result.downloaded_files++;
      }
    }
    if (result.pulled_records > 0 || result.downloaded_files > 0) await delegate.persistLocalState?.();
  }
  guardProtocol(manifest, target) {
    const isV2 = !!manifest && (manifest.schema === "simple_sync_manifest_v2" || typeof manifest.layout_version === "number" && manifest.layout_version >= SIMPLE_SYNC_LAYOUT_VERSION);
    if (isV2 && typeof manifest.min_compatible_client_protocol === "number" && manifest.min_compatible_client_protocol > SIMPLE_SYNC_PROTOCOL_VERSION) {
      throw new SyncError({
        code: "PROTOCOL_INCOMPATIBLE",
        message: `[${target.name}] \u4E91\u7AEF\u6570\u636E\u534F\u8BAE\u7248\u672C\u8F83\u65B0\uFF08\u9700\u8981\u5BA2\u6237\u7AEF\u534F\u8BAE \u2265 ${manifest.min_compatible_client_protocol}\uFF09\uFF0C\u8BF7\u5148\u5347\u7EA7\u672C\u5E94\u7528\u540E\u518D\u540C\u6B65`,
        targetName: target.name
      });
    }
  }
  // ============================================================
  // Push (dirty-only)
  // ============================================================
  async push(s, options) {
    const { adapter, paths, target, result, cacheScope } = s;
    const delegate = this.delegate;
    const force = Boolean(options.force);
    const now = this.nowFn();
    if (target.direction === "pull_only") return;
    const auth = await delegate.exportAuthSnapshot();
    const isUnauthenticated = !delegate.getCurrentUsername();
    if (this.requireAuthForPush && isUnauthenticated) return;
    const remoteManifest = await readJson(adapter, paths.manifest);
    this.guardProtocol(remoteManifest, target);
    const existingIndex = await readJson(adapter, paths.indexManifest);
    const index = existingIndex && Array.isArray(existingIndex.shards) ? { ...existingIndex, shard_hashes: { ...existingIndex.shard_hashes ?? {} }, attachments: { ...existingIndex.attachments ?? {} }, shards: [...existingIndex.shards] } : emptyIndex(paths.appId, now);
    let indexDirty = !existingIndex;
    let metaDirty = !remoteManifest;
    const keys = delegate.getUnlockedKeys();
    const e2ee = target.privacy_mode === "full_e2ee";
    let uploadOps = 0;
    const maybeThrottle = async () => {
      if (uploadOps > 0 && this.uploadThrottleMs > 0) {
        await new Promise((r) => setTimeout(r, this.uploadThrottleMs));
      }
      uploadOps++;
    };
    const canPushAuth = this.allowUnauthenticatedPush || !isUnauthenticated;
    if (canPushAuth && auth && Array.isArray(auth.members)) {
      const localAuthCanon = await canonicalAuthSnapshotHash(auth);
      const cachedAuth = await this.getState(`pushed_auth:${cacheScope}`);
      const remoteDiffers = s.remoteAuthObserved ? !s.remoteAuthExists || s.remoteAuthHash !== null && s.remoteAuthHash !== localAuthCanon || s.remoteAuthNotModified && cachedAuth !== localAuthCanon : false;
      if (force || remoteDiffers || cachedAuth !== localAuthCanon) {
        await maybeThrottle();
        await writeJson(adapter, paths.authMembers, { ...auth, schema: "simple_sync_auth_v2" });
        await delegate.setSyncState(`pushed_auth:${cacheScope}`, localAuthCanon);
        s.remoteAuthExists = true;
        s.remoteAuthHash = localAuthCanon;
        result.pushed_records += 1;
        metaDirty = true;
      }
    }
    if (delegate.exportAppSettings) {
      const settings = await delegate.exportAppSettings();
      if (settings) {
        const h = await stableHash(settings);
        if (force || await this.getState(`pushed_settings:${cacheScope}`) !== h) {
          await maybeThrottle();
          await writeJson(adapter, paths.appSettings, settings);
          await delegate.setSyncState(`pushed_settings:${cacheScope}`, h);
          result.pushed_records += 1;
          metaDirty = true;
        }
      }
    }
    if (delegate.exportSecrets && keys) {
      const secrets = await delegate.exportSecrets();
      if (secrets) {
        const h = await stableHash(secrets, []);
        if (force || await this.getState(`pushed_secrets:${cacheScope}`) !== h) {
          await maybeThrottle();
          const env = await encryptJsonWithKey(secrets, base64ToBytes(keys.umkB64));
          await writeJson(adapter, paths.secretsEnc, env);
          await delegate.setSyncState(`pushed_secrets:${cacheScope}`, h);
          result.pushed_records += 1;
          metaDirty = true;
        }
      }
    }
    const activeOwnShardPaths = /* @__PURE__ */ new Set();
    for (const desc of await delegate.listSyncScopes()) {
      const shard = await delegate.exportScopeShard(desc.scopeId);
      if (!shard) continue;
      const shardPath = paths.shardPath(shard.scope_id, shard.device_id);
      activeOwnShardPaths.add(shardPath);
      const stateKey = `pushed_hash:${cacheScope}:${desc.scopeId}`;
      const unchanged = !force && !desc.pendingPush && await this.getState(stateKey) === shard.content_hash && index.shard_hashes[shardPath] === shard.content_hash;
      if (unchanged) continue;
      let key = null;
      if (e2ee) {
        key = resolveScopeKey(delegate, desc);
        if (!key) {
          throw new SyncError({ code: "AUTH_FAILED", message: `[${target.name}] \u5168\u7AEF\u5230\u7AEF\u52A0\u5BC6\u6A21\u5F0F\u9700\u8981\u5148\u767B\u5F55\u89E3\u9501\u5BC6\u94A5`, targetName: target.name });
        }
      }
      let envelopeHeader;
      if (desc.ownerUsername || desc.visibility || desc.keyEnvelopes || desc.sharingUpdatedAt || desc.isArchived) {
        let keyEnvelopes = desc.keyEnvelopes;
        if (!keyEnvelopes && desc.visibility === "shared" && desc.sharedKeyB64 && desc.memberPublicKeys) {
          keyEnvelopes = {};
          for (const [u, pub] of Object.entries(desc.memberPublicKeys)) {
            if (!u || !pub) continue;
            keyEnvelopes[u.trim().toLowerCase()] = await wrapKeyWithRsaPublic(desc.sharedKeyB64, pub);
          }
        }
        envelopeHeader = {
          book_uuid: desc.scopeId,
          book_name: desc.name,
          scope: desc.visibility ?? "private",
          owner_username: desc.ownerUsername ?? delegate.getCurrentUsername() ?? "",
          updated_at: shard.updated_at,
          sharing_updated_at: desc.sharingUpdatedAt,
          book_updated_at: desc.updatedAt,
          is_archived: Boolean(desc.isArchived),
          ...keyEnvelopes ? { key_envelopes: keyEnvelopes } : {}
        };
      }
      await maybeThrottle();
      await writeBytes(adapter, shardPath, await encodeShardFile(shard, key, envelopeHeader), "application/json");
      if (!index.shards.includes(shardPath)) index.shards.push(shardPath);
      index.shard_hashes[shardPath] = shard.content_hash;
      await delegate.setSyncState(stateKey, shard.content_hash);
      if (desc.pendingPush && delegate.clearScopePendingPush) {
        await delegate.clearScopePendingPush(desc.scopeId);
      }
      indexDirty = true;
      metaDirty = true;
      result.pushed_records += 1;
    }
    if (this.gcSupersededShards) {
      const ownSuffix = `/${paths.shardPath("x", delegate.deviceId).split("/").pop()}`;
      const obsolete = index.shards.filter((p) => p.endsWith(ownSuffix) && !activeOwnShardPaths.has(p));
      for (const stalePath of obsolete) {
        try {
          await adapter.deleteFile(stalePath);
        } catch {
        }
        index.shards = index.shards.filter((p) => p !== stalePath);
        delete index.shard_hashes[stalePath];
        indexDirty = true;
        metaDirty = true;
      }
    }
    if (target.sync_attachments && delegate.listAttachments) {
      for (const att of await delegate.listAttachments()) {
        const prev = index.attachments[att.attId];
        const encrypted = e2ee;
        if (!force && prev && prev.sha256 === att.sha256 && prev.rel_path === att.relPath && prev.encrypted === encrypted) continue;
        const newPath = paths.vaultPath(att.relPath, encrypted);
        let handled = false;
        if (!force && prev && prev.sha256 === att.sha256 && prev.encrypted === encrypted && prev.rel_path !== att.relPath && adapter.moveFile) {
          const oldPath = paths.vaultPath(prev.rel_path, prev.encrypted);
          const dir = dirnameOf(newPath);
          if (dir) await adapter.ensureDir(dir);
          try {
            handled = await adapter.moveFile(oldPath, newPath);
          } catch (e) {
            if (e instanceof SyncError && (e.code === "RATE_LIMITED" || e.code === "NETWORK_ERROR")) throw e;
            handled = false;
          }
        }
        if (!handled) {
          const local = delegate.readLocalAttachment ? await delegate.readLocalAttachment(att.relPath) : null;
          if (!local) continue;
          let data = local;
          if (encrypted) {
            if (!keys) {
              throw new SyncError({ code: "AUTH_FAILED", message: `[${target.name}] \u9644\u4EF6\u52A0\u5BC6\u9700\u8981\u5148\u767B\u5F55\u89E3\u9501\u5BC6\u94A5`, targetName: target.name });
            }
            data = await encryptChunkedBinary(local, keys.umkB64);
          }
          await maybeThrottle();
          await writeBytes(adapter, newPath, data, "application/octet-stream");
          result.uploaded_files++;
        }
        const entry = {
          att_id: att.attId,
          rel_path: att.relPath,
          sha256: att.sha256,
          encrypted,
          size: att.size ?? 0,
          updated_at: isoNow(now)
        };
        index.attachments[att.attId] = entry;
        indexDirty = true;
        metaDirty = true;
      }
    }
    if (target.sync_snapshots && delegate.createCompressedSnapshot) {
      const day = isoNow(now).slice(0, 10);
      const stateKey = `snapshot_day:${cacheScope}`;
      if (force || await this.getState(stateKey) !== day) {
        const snap = await delegate.createCompressedSnapshot();
        if (snap) {
          let data = snap;
          if (e2ee) {
            if (!keys) {
              throw new SyncError({ code: "AUTH_FAILED", message: `[${target.name}] \u5FEB\u7167\u52A0\u5BC6\u9700\u8981\u5148\u767B\u5F55\u89E3\u9501\u5BC6\u94A5`, targetName: target.name });
            }
            data = await encryptChunkedBinary(snap, keys.umkB64);
          }
          await writeBytes(adapter, paths.snapshotPath(day, delegate.dbSchemaVersion ?? 1), data, "application/gzip");
          result.uploaded_files++;
          metaDirty = true;
        }
        await delegate.setSyncState(stateKey, day);
      }
    }
    if (!metaDirty && !indexDirty) return;
    if (indexDirty) {
      index.updated_at = isoNow(now);
      await writeJson(adapter, paths.indexManifest, index);
    }
    const isRemoteV2 = !!remoteManifest && (remoteManifest.schema === "simple_sync_manifest_v2" || typeof remoteManifest.layout_version === "number" && remoteManifest.layout_version >= SIMPLE_SYNC_LAYOUT_VERSION);
    const manifest = {
      schema: "simple_sync_manifest_v2",
      app_id: paths.appId,
      app_name: delegate.appName,
      app_version: delegate.appVersion,
      layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
      protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
      min_compatible_client_protocol: Math.max(
        isRemoteV2 ? remoteManifest?.min_compatible_client_protocol ?? 0 : 0,
        SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL
      ),
      db_schema_version: delegate.dbSchemaVersion,
      privacy_mode: target.privacy_mode,
      last_device_id: delegate.deviceId,
      updated_at: isoNow(now),
      ...remoteManifest?.migration ? { migration: remoteManifest.migration } : {}
    };
    await writeJson(adapter, paths.manifest, manifest);
    await updateRegistry(
      adapter,
      {
        app_id: paths.appId,
        app_name: delegate.appName,
        layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
        updated_at: isoNow(now),
        migrated_from: remoteManifest?.migration?.from_layout !== "none" ? remoteManifest?.migration?.from_layout : void 0
      },
      now
    );
    result.meta_updated = true;
  }
};

// packages/core/src/scheduler/index.ts
function attachBrowserLifecycleFlush(flushFn) {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return () => {
    };
  }
  const onVis = () => {
    if (document.visibilityState === "hidden") {
      void Promise.resolve(flushFn()).catch(() => void 0);
    }
  };
  const onPageHide = () => {
    void Promise.resolve(flushFn()).catch(() => void 0);
  };
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", onPageHide);
  return () => {
    document.removeEventListener("visibilitychange", onVis);
    window.removeEventListener("pagehide", onPageHide);
  };
}
var SyncScheduler = class {
  engine;
  getTargets;
  nowFn;
  onResult;
  policy;
  debounceTimer = null;
  loginTimer = null;
  pollTimer = null;
  syncing = false;
  cooldownUntil = 0;
  lastRunAt;
  lastResult;
  disposed = false;
  listeners = /* @__PURE__ */ new Set();
  constructor(options) {
    this.engine = options.engine;
    this.getTargets = options.getTargets;
    this.nowFn = options.now ?? (() => Date.now());
    this.onResult = options.onResult;
    this.policy = { ...DEFAULT_SYNC_POLICY, ...options.policy ?? {} };
  }
  updatePolicy(policy) {
    this.policy = { ...this.policy, ...policy };
    if (this.pollTimer) {
      this.stop();
      this.start();
    }
    this.emit();
  }
  getPolicy() {
    return { ...this.policy };
  }
  getState() {
    const remaining = Math.max(0, this.cooldownUntil - this.nowFn());
    return {
      isSyncing: this.syncing,
      pendingDebounce: this.debounceTimer !== null,
      cooldownUntil: remaining > 0 ? this.cooldownUntil : 0,
      cooldownRemainingSec: Math.ceil(remaining / 1e3),
      lastRunAt: this.lastRunAt,
      lastResult: this.lastResult
    };
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  /** Start periodic polling. A `poll_interval_seconds <= 0` disables periodic polling cleanly. */
  start() {
    if (this.disposed || this.pollTimer) return;
    if (!this.policy.auto_sync_enabled) return;
    const pollSec = Number(this.policy.poll_interval_seconds ?? 0);
    if (!Number.isFinite(pollSec) || pollSec <= 0) return;
    const ms = pollSec * 1e3;
    this.pollTimer = setInterval(() => {
      void this.runSync({ force: false, fullPull: false });
    }, ms);
  }
  stop() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }
  /** Local write happened: debounce then push. */
  notifyLocalChange() {
    if (this.disposed || !this.policy.auto_sync_enabled || !this.policy.push_on_change) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.emit();
      void this.runSync({ force: false });
    }, Math.max(0, this.policy.debounce_seconds) * 1e3);
    this.emit();
  }
  /** User logged in: pull shortly afterwards. */
  notifyLogin() {
    if (this.disposed || !this.policy.auto_sync_enabled || !this.policy.pull_on_login) return;
    if (this.loginTimer) clearTimeout(this.loginTimer);
    this.loginTimer = setTimeout(() => {
      this.loginTimer = null;
      void this.runSync({ force: false });
    }, Math.max(0, this.policy.login_pull_delay_ms ?? 300));
  }
  clearCooldown() {
    this.cooldownUntil = 0;
    this.emit();
  }
  /** Run a sync now. `force` bypasses & resets active cooldown (manual sync). */
  async syncNow(forceOrOptions = true) {
    const opts = typeof forceOrOptions === "boolean" ? { force: forceOrOptions } : { force: true, ...forceOrOptions };
    return this.runSync({
      force: opts.force !== false,
      fullPull: Boolean(opts.fullPull),
      queueIfBusy: Boolean(opts.queueIfBusy)
    });
  }
  dispose() {
    this.disposed = true;
    this.stop();
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.loginTimer) clearTimeout(this.loginTimer);
    this.debounceTimer = null;
    this.loginTimer = null;
    this.listeners.clear();
  }
  inFlightPromise = null;
  async runSync(opts) {
    const startedAt = new Date(this.nowFn()).toISOString();
    const skipped = (reason) => ({
      ok: true,
      started_at: startedAt,
      finished_at: startedAt,
      results: [],
      skipped_reason: reason,
      ...reason === "cooldown" ? { cooldown_until: this.cooldownUntil } : {}
    });
    if (this.disposed) return skipped("no_targets");
    if (this.syncing) {
      if (opts.queueIfBusy && this.inFlightPromise) {
        await this.inFlightPromise.catch(() => void 0);
        return this.runSync({ ...opts, queueIfBusy: false });
      }
      return skipped("in_flight");
    }
    if (!opts.force && this.nowFn() < this.cooldownUntil) return skipped("cooldown");
    if (opts.force && this.cooldownUntil > 0) {
      this.cooldownUntil = 0;
    }
    this.syncing = true;
    this.emit();
    const task = (async () => {
      try {
        const targets = await this.getTargets();
        if (!targets.some((t) => t.enabled !== false)) {
          const r = skipped("no_targets");
          this.lastResult = r;
          return r;
        }
        const result = await this.engine.syncAll(targets, {
          force: Boolean(opts.fullPull),
          queueIfBusy: Boolean(opts.queueIfBusy)
        });
        if (result.results.some((r) => r.rate_limited || r.error_code === "RATE_LIMITED")) {
          this.cooldownUntil = this.nowFn() + Math.max(0, this.policy.rate_limit_cooldown_seconds) * 1e3;
          result.cooldown_until = this.cooldownUntil;
        }
        this.lastRunAt = result.finished_at;
        this.lastResult = result;
        this.onResult?.(result);
        return result;
      } catch {
        const failed = { ok: false, started_at: startedAt, finished_at: new Date(this.nowFn()).toISOString(), results: [] };
        this.lastResult = failed;
        return failed;
      } finally {
        this.syncing = false;
        this.inFlightPromise = null;
        this.emit();
      }
    })();
    this.inFlightPromise = task;
    return task;
  }
  emit() {
    if (this.listeners.size === 0) return;
    const state = this.getState();
    for (const l of this.listeners) {
      try {
        l(state);
      } catch {
      }
    }
  }
};

exports.CHUNK_MAGIC_LEGACY_JIANKANG = CHUNK_MAGIC_LEGACY_JIANKANG;
exports.CHUNK_MAGIC_V2 = CHUNK_MAGIC_V2;
exports.CHUNK_SIZE_BYTES = CHUNK_SIZE_BYTES;
exports.DEFAULT_GRACE_PERIOD_DAYS = DEFAULT_GRACE_PERIOD_DAYS;
exports.DEFAULT_KDF_ITERATIONS = DEFAULT_KDF_ITERATIONS;
exports.DEFAULT_SYNC_POLICY = DEFAULT_SYNC_POLICY;
exports.LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL = LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL;
exports.LEGACY_JIANKANG_PATHS = LEGACY_JIANKANG_PATHS;
exports.LEGACY_JIANZHANG_PATHS = LEGACY_JIANZHANG_PATHS;
exports.MemoryStorageAdapter = MemoryStorageAdapter;
exports.PAIRING_MAX_SINGLE = PAIRING_MAX_SINGLE;
exports.PAIRING_MULTIPART_PREFIX = PAIRING_MULTIPART_PREFIX;
exports.PAIRING_PIN_ITERATIONS = PAIRING_PIN_ITERATIONS;
exports.PAIRING_PREFIX = PAIRING_PREFIX;
exports.PAIRING_SLICE_SIZE = PAIRING_SLICE_SIZE;
exports.PAIRING_URL_FRAGMENT = PAIRING_URL_FRAGMENT;
exports.REGISTRY_PATH = REGISTRY_PATH;
exports.S3CompatibleAdapter = S3CompatibleAdapter;
exports.SERVER_API_CHUNK_SIZE = SERVER_API_CHUNK_SIZE;
exports.SIMPLE_SYNC_KIT_VERSION = SIMPLE_SYNC_KIT_VERSION;
exports.SIMPLE_SYNC_LAYOUT_VERSION = SIMPLE_SYNC_LAYOUT_VERSION;
exports.SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL = SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL;
exports.SIMPLE_SYNC_PROTOCOL_VERSION = SIMPLE_SYNC_PROTOCOL_VERSION;
exports.SYNC_TARGET_PRESETS = SYNC_TARGET_PRESETS;
exports.ServerApiAdapter = ServerApiAdapter;
exports.SimpleSyncEngine = SimpleSyncEngine;
exports.SimpleSyncMigrator = SimpleSyncMigrator;
exports.SyncError = SyncError;
exports.SyncScheduler = SyncScheduler;
exports.WebDavAdapter = WebDavAdapter;
exports.applyDecodedPairingTargets = applyDecodedPairingTargets;
exports.assembleMultipartQrChunks = assembleMultipartQrChunks;
exports.attachBrowserLifecycleFlush = attachBrowserLifecycleFlush;
exports.base64ToBytes = base64ToBytes;
exports.buildAndroidAppIntentUrl = buildAndroidAppIntentUrl;
exports.buildAppSyncPaths = buildAppSyncPaths;
exports.buildLegacyJianzhangShardAad = buildLegacyJianzhangShardAad;
exports.buildLegacyJianzhangShardJsonAad = buildLegacyJianzhangShardJsonAad;
exports.buildTargetFromPreset = buildTargetFromPreset;
exports.bytesToBase64 = bytesToBase64;
exports.bytesToBase64Url = bytesToBase64Url;
exports.canonicalAuthSnapshotHash = canonicalAuthSnapshotHash;
exports.cleanupMigratedLegacyFiles = cleanupMigratedLegacyFiles;
exports.crc16 = crc16;
exports.createCoreStorageAdapter = createCoreStorageAdapter;
exports.createUserKeyBundle = createUserKeyBundle;
exports.decodePairingToken = decodePairingToken;
exports.decryptBytesAesGcm = decryptBytesAesGcm;
exports.decryptChunkedBinary = decryptChunkedBinary;
exports.decryptJsonWithKey = decryptJsonWithKey;
exports.decryptLegacyJianzhangShard = decryptLegacyJianzhangShard;
exports.deriveKeyBytesFromPassword = deriveKeyBytesFromPassword;
exports.detectLegacyLayout = detectLegacyLayout;
exports.encodePairingConfig = encodePairingConfig;
exports.encodeUrlPathSegments = encodeUrlPathSegments;
exports.encryptBytesAesGcm = encryptBytesAesGcm;
exports.encryptChunkedBinary = encryptChunkedBinary;
exports.encryptJsonWithKey = encryptJsonWithKey;
exports.encryptLegacyJianzhangShard = encryptLegacyJianzhangShard;
exports.ensureMigratedOrSweep = ensureMigratedOrSweep;
exports.extractQrConfigToken = extractQrConfigToken;
exports.fetchWithRateLimitRetry = fetchWithRateLimitRetry;
exports.filterPresetsByPlatform = filterPresetsByPlatform;
exports.findSyncTargetPreset = findSyncTargetPreset;
exports.formatEffectiveSyncDir = formatEffectiveSyncDir;
exports.formatHttpStorageError = formatHttpStorageError;
exports.generateUuid = generateUuid;
exports.getSyncPresetGroupLabel = getSyncPresetGroupLabel;
exports.getSyncProviderLabel = getSyncProviderLabel;
exports.getSyncTargetTypeLabel = getSyncTargetTypeLabel;
exports.hashPassword = hashPassword;
exports.importAesKeyFromRaw = importAesKeyFromRaw;
exports.isChunkedEncryptedBinary = isChunkedEncryptedBinary;
exports.isLegacyJianzhangShardEnvelope = isLegacyJianzhangShardEnvelope;
exports.isLegacyPasswordHash = isLegacyPasswordHash;
exports.isLocalDirSupportedOnPlatform = isLocalDirSupportedOnPlatform;
exports.isPinProtectedPairingToken = isPinProtectedPairingToken;
exports.isTargetConfigured = isTargetConfigured;
exports.legacyJianzhangMobileHash = legacyJianzhangMobileHash;
exports.nextMonotonicTimestamp = nextMonotonicTimestamp;
exports.normalizeAppId = normalizeAppId;
exports.normalizeRelPath = normalizeRelPath;
exports.normalizeTargetEndpoint = normalizeTargetEndpoint;
exports.normalizeTargetRootForApp = normalizeTargetRootForApp;
exports.normalizeWebDavBaseUrl = normalizeWebDavBaseUrl;
exports.parseMultipartQrChunk = parseMultipartQrChunk;
exports.parsePropfind = parsePropfind;
exports.randomBase64 = randomBase64;
exports.randomBytes = randomBytes;
exports.readAuthWithLegacyFallback = readAuthWithLegacyFallback;
exports.resolveActiveSyncTargets = resolveActiveSyncTargets;
exports.resolveBrowserWebDavUrl = resolveBrowserWebDavUrl;
exports.rewrapUmkWithNewPassword = rewrapUmkWithNewPassword;
exports.sanitizeErrorBody = sanitizeErrorBody;
exports.sanitizePathSegment = sanitizePathSegment;
exports.sha256Hex = sha256Hex;
exports.signSigV4 = signSigV4;
exports.summarizeSyncStatus = summarizeSyncStatus;
exports.toNetworkError = toNetworkError;
exports.unlockUserKeyBundle = unlockUserKeyBundle;
exports.unwrapKeyWithRsaPrivate = unwrapKeyWithRsaPrivate;
exports.utf8ToBase64 = utf8ToBase64;
exports.verifyPassword = verifyPassword;
exports.wrapKeyWithRsaPublic = wrapKeyWithRsaPublic;
exports.wrapQrChunkAsUniversalUrl = wrapQrChunkAsUniversalUrl;
