/**
 * simple-sync-kit - unified QR / link pairing protocol (SMPCFG1) with full legacy decoding.
 * Pure WebCrypto + pako; no platform-specific APIs.
 */
import { deflateRaw, inflate, inflateRaw } from 'pako';
import {
  SyncError,
  type PairingDecodeResult,
  type PairingEncodeOptions,
  type PairingEncodeResult,
  type PairingImportMode,
  type PairingPayload,
  type SyncTargetConfig,
} from '../types';
import { base64ToBytes, bytesToBase64Url, randomBytes } from '../crypto';

export const PAIRING_PREFIX = 'SMPCFG1:';
export const PAIRING_MULTIPART_PREFIX = 'SMPCFG1P:';
export const PAIRING_URL_FRAGMENT = '#sync=';
export const PAIRING_MAX_SINGLE = 520;
export const PAIRING_SLICE_SIZE = 420;
export const PAIRING_PIN_ITERATIONS = 20000;

const enc = new TextEncoder();
const dec = new TextDecoder();

function bs(u: Uint8Array): BufferSource {
  return u as unknown as BufferSource;
}

function invalid(message: string): SyncError {
  return new SyncError({ code: 'INVALID_CONFIG', message });
}

// ============================================================
// Helpers
// ============================================================

export function crc16(text: string): string {
  let crc = 0xffff;
  for (const b of enc.encode(text)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).padStart(4, '0');
}

async function derivePinKey(pin: string, salt: Uint8Array, usage: KeyUsage): Promise<CryptoKey> {
  const s = globalThis.crypto.subtle;
  const base = await s.importKey('raw', bs(enc.encode(pin.trim())), 'PBKDF2', false, ['deriveKey']);
  return s.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: bs(salt), iterations: PAIRING_PIN_ITERATIONS },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

/** Compact PIN envelope: base64url(salt) . base64url(iv) . base64url(ct) */
async function pinEncrypt(plain: Uint8Array, pin: string): Promise<string> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await derivePinKey(pin, salt, 'encrypt');
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: bs(iv) }, key, bs(plain)));
  return `${bytesToBase64Url(salt)}.${bytesToBase64Url(iv)}.${bytesToBase64Url(ct)}`;
}

async function pinDecrypt(saltB64: string, ivB64: string, ctB64: string, pin: string): Promise<Uint8Array> {
  try {
    const key = await derivePinKey(pin, base64ToBytes(saltB64), 'decrypt');
    return new Uint8Array(
      await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: bs(base64ToBytes(ivB64)) }, key, bs(base64ToBytes(ctB64))),
    );
  } catch {
    throw new SyncError({ code: 'AUTH_FAILED', message: 'Incorrect pairing PIN' });
  }
}

function stripVolatile(t: SyncTargetConfig): SyncTargetConfig {
  const { last_synced_at: _a, last_status: _b, last_message: _c, ...rest } = t;
  return rest as SyncTargetConfig;
}

// ============================================================
// Encode
// ============================================================

export async function encodePairingConfig(options: PairingEncodeOptions): Promise<PairingEncodeResult> {
  const excludeLocal = options.excludeLocalDir !== false;
  const all = options.targets || [];
  const targets = all.filter((t) => !(excludeLocal && t.type === 'local_dir')).map(stripVolatile);
  const payload: PairingPayload = { v: 1, targets };
  if (options.appId) payload.app_id = options.appId;
  if (options.policy) payload.policy = options.policy;
  if (options.extras) payload.extras = options.extras;

  const compressed = deflateRaw(enc.encode(JSON.stringify(payload)), { level: 9 });
  const pin = (options.pin || '').trim();
  const body = pin ? `1:${await pinEncrypt(compressed, pin)}` : `0:${bytesToBase64Url(compressed)}`;
  const fullToken = `${PAIRING_PREFIX}${body}`;

  const chunks: string[] = [];
  if (fullToken.length <= PAIRING_MAX_SINGLE) {
    chunks.push(fullToken);
  } else {
    const n = Math.ceil(fullToken.length / PAIRING_SLICE_SIZE);
    for (let i = 0; i < n; i++) {
      const part = fullToken.slice(i * PAIRING_SLICE_SIZE, (i + 1) * PAIRING_SLICE_SIZE);
      chunks.push(`${PAIRING_MULTIPART_PREFIX}${i + 1}/${n}:${crc16(part)}:${part}`);
    }
  }
  const qrContents = options.universalBaseUrl
    ? chunks.map((c) => wrapQrChunkAsUniversalUrl(c, options.universalBaseUrl as string))
    : chunks.slice();

  return {
    fullToken,
    chunks,
    qrContents,
    pinProtected: Boolean(pin),
    excludedLocalDirCount: all.length - targets.length,
    includedTargetCount: targets.length,
  };
}

export function wrapQrChunkAsUniversalUrl(chunk: string, baseUrl: string): string {
  const base = baseUrl.trim().replace(/#.*$/, '');
  return `${base}${PAIRING_URL_FRAGMENT}${encodeURIComponent(chunk)}`;
}

const TOKEN_RE = /(?:SMPCFG1P?|JKCFG1P?|JZCFG[23]):[^\s"'<>]+/i;

/** Extracts a raw pairing token/chunk from a universal URL, Android intent URL or plain text. */
export function extractQrConfigToken(content: string): string | null {
  const text = (content || '').trim();
  if (!text) return null;
  const frag = /#(?:sync|jkcfg)=([^\s&]+)/i.exec(text);
  if (frag) {
    let v = frag[1];
    try {
      v = decodeURIComponent(v);
    } catch {
      /* keep raw */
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

export function buildAndroidAppIntentUrl(chunk: string, packageName: string, scheme = 'simplesync'): string {
  return `intent://pair#Intent;scheme=${scheme};package=${packageName};S.token=${encodeURIComponent(chunk)};end`;
}

// ============================================================
// Multipart & PIN detection
// ============================================================

export interface MultipartQrChunk {
  prefix: 'SMPCFG1P' | 'JKCFG1P';
  index: number; // 1-based
  total: number;
  crc: string;
  part: string;
}

export function parseMultipartQrChunk(raw: string): MultipartQrChunk | null {
  const m = /^(SMPCFG1P|JKCFG1P):(\d+)\/(\d+):([0-9a-f]{4}):([\s\S]+)$/i.exec((raw || '').trim());
  if (!m) return null;
  const index = Number(m[2]);
  const total = Number(m[3]);
  if (!(index >= 1 && total >= 1 && index <= total)) return null;
  const part = m[5];
  if (crc16(part) !== m[4].toLowerCase()) return null;
  return { prefix: m[1].toUpperCase() as MultipartQrChunk['prefix'], index, total, crc: m[4].toLowerCase(), part };
}

/** Reassembles scanned multipart chunks (any order) into the full token, or null if incomplete. */
export function assembleMultipartQrChunks(rawChunks: string[]): string | null {
  const parsed = rawChunks.map(parseMultipartQrChunk);
  if (parsed.length === 0 || parsed.some((p) => !p)) return null;
  const list = parsed as MultipartQrChunk[];
  const total = list[0].total;
  const byIndex = new Map<number, string>();
  for (const p of list) {
    if (p.total !== total) return null;
    byIndex.set(p.index, p.part);
  }
  if (byIndex.size !== total) return null;
  let out = '';
  for (let i = 1; i <= total; i++) out += byIndex.get(i) as string;
  return out;
}

export function isPinProtectedPairingToken(token: string): boolean {
  return /^(?:SMPCFG1|JKCFG1):1:/i.test((token || '').trim());
}

// ============================================================
// Decode (SMPCFG1 + legacy JKCFG1 / JZCFG3 / JZCFG2)
// ============================================================

function tryInflate(bytes: Uint8Array): Uint8Array | null {
  for (const fn of [inflateRaw, inflate]) {
    try {
      return fn(bytes);
    } catch {
      /* try next */
    }
  }
  return null;
}

function bytesToPayloadJson(bytes: Uint8Array): unknown {
  const inflated = tryInflate(bytes);
  const text = dec.decode(inflated ?? bytes).replace(/^\uFEFF/, '');
  try {
    return JSON.parse(text);
  } catch {
    throw invalid('Pairing token payload is corrupted');
  }
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Converts any (modern or legacy) decoded JSON payload into a normalized target list. */
function normalizeTargets(p: Record<string, unknown>): SyncTargetConfig[] {
  const base = {
    enabled: true,
    include_in_sync_all: true,
    direction: 'bidirectional' as const,
    privacy_mode: 'plain_vault_enc_auth' as const,
    sync_attachments: true,
  };
  const list: unknown[] = Array.isArray(p.targets)
    ? (p.targets as unknown[])
    : Array.isArray(p.sync_targets)
      ? (p.sync_targets as unknown[])
      : [];
  const out: SyncTargetConfig[] = [];
  for (const item of list) {
    const r = asRecord(item);
    if (!r) continue;
    const type = (str(r.type) as SyncTargetConfig['type'] | undefined) ?? (r.s3_bucket ? 's3' : r.server_url ? 'server_api' : 'webdav');
    out.push({
      ...base,
      ...(r as unknown as Partial<SyncTargetConfig>),
      id: str(r.id) ?? `t_${bytesToBase64Url(randomBytes(6))}`,
      name: str(r.name) ?? type,
      type,
    });
  }
  if (out.length === 0) {
    const w = asRecord(p.webdav);
    const url = str(p.webdav_url) ?? str(p.url) ?? str(w?.url);
    if (url) {
      out.push({
        ...base,
        id: str(p.id) ?? `t_${bytesToBase64Url(randomBytes(6))}`,
        name: str(p.name) ?? 'WebDAV',
        type: 'webdav',
        webdav_url: url,
        webdav_user: str(p.webdav_user) ?? str(p.user) ?? str(p.username) ?? str(w?.user) ?? str(w?.username),
        webdav_pass: str(p.webdav_pass) ?? str(p.pass) ?? str(p.password) ?? str(w?.pass) ?? str(w?.password),
      });
    }
  }
  return out.filter((t) => t.type !== undefined);
}

function toResult(protocol: PairingDecodeResult['protocol'], json: unknown): PairingDecodeResult {
  const p = asRecord(json);
  if (!p) throw invalid('Pairing token payload is not an object');
  const result: PairingDecodeResult = { protocol, targets: normalizeTargets(p) };
  const appId = str(p.app_id) ?? str(p.appId);
  if (appId) result.appId = appId;
  const policy = asRecord(p.policy);
  if (policy) result.policy = policy as PairingDecodeResult['policy'];
  const extras = asRecord(p.extras);
  if (extras) result.extras = extras;
  return result;
}

function requirePin(pin: string | undefined): string {
  const v = (pin || '').trim();
  if (!v) throw new SyncError({ code: 'AUTH_FAILED', message: 'This pairing code is PIN protected' });
  return v;
}

/** Splits a PIN envelope body: compact `salt.iv.ct`, or legacy JSON / base64url(JSON) wrapped. */
function parsePinEnvelope(body: string): [string, string, string] {
  const compact = body.split('.');
  if (compact.length === 3 && compact.every(Boolean)) return [compact[0], compact[1], compact[2]];
  let obj: Record<string, unknown> | undefined;
  try {
    obj = asRecord(JSON.parse(body));
  } catch {
    try {
      obj = asRecord(JSON.parse(dec.decode(base64ToBytes(body))));
    } catch {
      /* fallthrough */
    }
  }
  const salt = str(obj?.salt) ?? str(obj?.s);
  const iv = str(obj?.iv) ?? str(obj?.i);
  const ct = str(obj?.ct) ?? str(obj?.data) ?? str(obj?.c) ?? str(obj?.d);
  if (!salt || !iv || !ct) throw invalid('Malformed PIN-protected pairing token');
  return [salt, iv, ct];
}

async function decodeFlagged(rest: string, pin: string | undefined): Promise<unknown> {
  // rest = "<0|1>:<body>"
  const m = /^([01]):([\s\S]*)$/.exec(rest);
  if (!m) throw invalid('Malformed pairing token');
  if (m[1] === '1') {
    const [s, i, c] = parsePinEnvelope(m[2]);
    return bytesToPayloadJson(await pinDecrypt(s, i, c, requirePin(pin)));
  }
  return bytesToPayloadJson(base64ToBytes(m[2]));
}

export async function decodePairingToken(rawToken: string, pin?: string): Promise<PairingDecodeResult> {
  const extracted = extractQrConfigToken(rawToken) ?? (rawToken || '').trim();
  const token = extracted.replace(/\s+/g, '');
  const multi = parseMultipartQrChunk(token);
  if (multi) {
    if (multi.total !== 1) throw invalid('Incomplete multipart pairing code: assemble all chunks first');
    return decodePairingToken(multi.part, pin);
  }
  const m = /^(SMPCFG1|JKCFG1|JZCFG3|JZCFG2):([\s\S]*)$/i.exec(token);
  if (!m) throw invalid('Unrecognized pairing token');
  const protocol = m[1].toUpperCase() as PairingDecodeResult['protocol'];
  const rest = m[2];
  if (protocol === 'SMPCFG1' || protocol === 'JKCFG1') {
    return toResult(protocol, await decodeFlagged(rest, pin));
  }
  // JZCFG3 / JZCFG2: base64(url) of (deflated) JSON; tolerate an optional "0:" / "1:" flag.
  if (/^1:/.test(rest)) return toResult(protocol, await decodeFlagged(rest, pin));
  return toResult(protocol, bytesToPayloadJson(base64ToBytes(rest.replace(/^0:/, ''))));
}

// ============================================================
// Merge
// ============================================================

function endpointKey(t: SyncTargetConfig): string {
  const norm = (s?: string) => (s || '').trim().toLowerCase().replace(/\/+$/, '');
  switch (t.type) {
    case 'webdav':
      return `webdav|${norm(t.webdav_url)}`;
    case 's3':
      return `s3|${norm(t.s3_endpoint)}|${norm(t.s3_bucket)}|${norm(t.s3_prefix)}`;
    case 'server_api':
      return `server_api|${norm(t.server_url)}`;
    default:
      return `${t.type}|${norm(t.local_dir)}`;
  }
}

export function applyDecodedPairingTargets(
  existingTargets: SyncTargetConfig[],
  incomingTargets: SyncTargetConfig[],
  mode: PairingImportMode = 'overwrite_cloud',
): SyncTargetConfig[] {
  if (mode === 'overwrite_cloud') {
    const keptLocal = existingTargets.filter((t) => t.type === 'local_dir');
    const cloud = incomingTargets.filter((t) => t.type !== 'local_dir');
    return [...cloud.map((t) => ({ ...t })), ...keptLocal];
  }
  const result = existingTargets.map((t) => ({ ...t }));
  for (const inc of incomingTargets) {
    const key = endpointKey(inc);
    const idx = result.findIndex((e) => e.id === inc.id || endpointKey(e) === key);
    if (idx >= 0) result[idx] = { ...inc, local_dir: inc.local_dir ?? result[idx].local_dir };
    else result.push({ ...inc });
  }
  // Collapse any residual duplicates by id / endpoint (first occurrence wins).
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  return result.filter((t) => {
    const k = endpointKey(t);
    if (seenIds.has(t.id) || seenKeys.has(k)) return false;
    seenIds.add(t.id);
    seenKeys.add(k);
    return true;
  });
}
