/**
 * Shared low-level helpers for the migrator and the sync engine (platform-agnostic).
 */
import { base64ToBytes, decryptJsonWithKey, encryptJsonWithKey, sha256Hex } from '../crypto';
import {
  SyncError,
  type AesGcmEnvelope,
  type ISyncAppDelegate,
  type ISyncStorageAdapter,
  type RemoteRegistryAppEntry,
  type RemoteRegistryFile,
  type RemoteScopeEnvelopeHeader,
  type SyncScopeDescriptor,
  type SyncScopeShard,
} from '../types';
import { REGISTRY_PATH } from '../layout';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utf8Encode(s: string): Uint8Array {
  return textEncoder.encode(s);
}

export function utf8Decode(b: Uint8Array): string {
  return textDecoder.decode(b);
}

export function dirnameOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx > 0 ? path.slice(0, idx) : '';
}

export function parseJsonBytes<T = unknown>(bytes: Uint8Array | null): T | null {
  if (!bytes) return null;
  try {
    return JSON.parse(utf8Decode(bytes)) as T;
  } catch {
    return null;
  }
}

export async function readJson<T = unknown>(adapter: ISyncStorageAdapter, path: string): Promise<T | null> {
  return parseJsonBytes<T>(await adapter.getFile(path));
}

export async function writeBytes(
  adapter: ISyncStorageAdapter,
  path: string,
  data: Uint8Array,
  contentType = 'application/octet-stream',
): Promise<void> {
  const dir = dirnameOf(path);
  if (dir) await adapter.ensureDir(dir);
  await adapter.putFile(path, data, contentType);
}

export async function writeJson(adapter: ISyncStorageAdapter, path: string, value: unknown): Promise<void> {
  await writeBytes(adapter, path, utf8Encode(JSON.stringify(value, null, 2)), 'application/json');
}

export function isPropagatedError(e: unknown): boolean {
  return (
    e instanceof SyncError &&
    (e.code === 'RATE_LIMITED' ||
      e.code === 'NETWORK_ERROR' ||
      e.code === 'AUTH_FAILED' ||
      e.code === 'FORBIDDEN' ||
      e.code === 'QUOTA_EXCEEDED' ||
      e.code === 'PROTOCOL_INCOMPATIBLE')
  );
}

/** Stable content hash of a JSON-ish value (sorted keys), ignoring volatile timestamp keys at the top level. */
export async function stableHash(value: unknown, ignoreKeys: readonly string[] = ['updated_at']): Promise<string> {
  const canon = (v: unknown, top: boolean): unknown => {
    if (Array.isArray(v)) return v.map((x) => canon(x, false));
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        if (top && ignoreKeys.includes(k)) continue;
        out[k] = canon((v as Record<string, unknown>)[k], false);
      }
      return out;
    }
    return v;
  };
  return sha256Hex(JSON.stringify(canon(value, true)));
}

export function isoNow(d: Date): string {
  return d.toISOString();
}

// ------------------------------------------------------------
// Registry (`.simple-sync/registry.json`) - preserves other apps' entries
// ------------------------------------------------------------

export async function updateRegistry(
  adapter: ISyncStorageAdapter,
  entry: RemoteRegistryAppEntry,
  now: Date,
  options: { removeAppIds?: readonly string[] } = {},
): Promise<void> {
  try {
    const existing = await readJson<RemoteRegistryFile>(adapter, REGISTRY_PATH);
    const apps =
      existing && existing.apps && typeof existing.apps === 'object' ? { ...existing.apps } : ({} as Record<string, RemoteRegistryAppEntry>);
    for (const stale of options.removeAppIds ?? []) {
      if (stale && stale !== entry.app_id) delete apps[stale];
    }
    const prev = apps[entry.app_id];
    apps[entry.app_id] = { ...prev, ...entry, migrated_from: entry.migrated_from ?? prev?.migrated_from };
    if (apps[entry.app_id].migrated_from === undefined) delete apps[entry.app_id].migrated_from;
    const next: RemoteRegistryFile = { schema: 'simple_sync_registry_v1', updated_at: isoNow(now), apps };
    await writeJson(adapter, REGISTRY_PATH, next);
  } catch (e) {
    // Some restricted WebDAV servers disallow writing `.simple-sync/` at a read-only parent root (e.g. bare `/dav/`).
    // Treat FORBIDDEN/NOT_FOUND on the optional multi-app registry as non-fatal; propagate auth/network/rate-limit errors.
    if (e instanceof SyncError && (e.code === 'FORBIDDEN' || e.code === 'NOT_FOUND')) {
      return;
    }
    throw e;
  }
}

// ------------------------------------------------------------
// Shard file codec (layout v2: `<app_id>/shards/<scope>/dev_<device>.ssync.json`)
// ------------------------------------------------------------

export interface RemoteShardFile {
  schema: 'simple_sync_shard_v2';
  scope_id: string;
  device_id: string;
  content_hash: string;
  updated_at: string;
  encrypted: boolean;
  envelope_header?: RemoteScopeEnvelopeHeader;
  payload?: unknown;
  enc?: AesGcmEnvelope;
  meta?: Record<string, unknown>;
}

export async function encodeShardFile(
  shard: SyncScopeShard,
  keyB64: string | null,
  envelopeHeader?: RemoteScopeEnvelopeHeader,
): Promise<Uint8Array> {
  const file: RemoteShardFile = {
    schema: 'simple_sync_shard_v2',
    scope_id: shard.scope_id,
    device_id: shard.device_id,
    content_hash: shard.content_hash,
    updated_at: shard.updated_at,
    encrypted: keyB64 !== null,
    ...(envelopeHeader ? { envelope_header: envelopeHeader } : {}),
    meta: shard.meta,
  };
  if (keyB64 !== null) file.enc = await encryptJsonWithKey(shard.payload, base64ToBytes(keyB64));
  else file.payload = shard.payload;
  return utf8Encode(JSON.stringify(file));
}

export function readRemoteShardEnvelopeHeader(bytes: Uint8Array): RemoteScopeEnvelopeHeader | null {
  const file = parseJsonBytes<RemoteShardFile>(bytes);
  if (!file || file.schema !== 'simple_sync_shard_v2') return null;
  return file.envelope_header ?? null;
}

/** Returns null if the file is not a valid v2 shard; throws if encrypted and no key / wrong key. */
export async function decodeShardFile(bytes: Uint8Array, keyB64: string | null): Promise<SyncScopeShard | null> {
  const file = parseJsonBytes<RemoteShardFile>(bytes);
  if (!file || file.schema !== 'simple_sync_shard_v2' || typeof file.scope_id !== 'string') return null;
  let payload: unknown = file.payload;
  if (file.enc) {
    if (!keyB64) throw new Error('shard is encrypted but no key is available');
    payload = await decryptJsonWithKey(file.enc, base64ToBytes(keyB64));
  }
  return {
    scope_id: file.scope_id,
    device_id: file.device_id,
    content_hash: file.content_hash,
    updated_at: file.updated_at,
    payload,
    meta: file.meta,
  };
}

export function resolveScopeKey(delegate: ISyncAppDelegate, desc?: SyncScopeDescriptor): string | null {
  return desc?.sharedKeyB64 ?? delegate.getUnlockedKeys()?.umkB64 ?? null;
}
