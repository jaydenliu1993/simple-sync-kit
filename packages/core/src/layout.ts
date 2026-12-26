/**
 * simple-sync-kit — Unified Standard Directory Layout (layout_version = 2)
 * Enforces strict `<app_id>/` namespace isolation so multiple apps can safely share
 * the exact same WebDAV / S3 / local sync root directory without collisions.
 */

import type { SyncTargetConfig } from './types';

// ============================================================
// 1. Monotonic Millisecond LWW Clock
// ============================================================

let _lastTsMs = 0;

export function nextMonotonicTimestamp(): string {
  let now = Date.now();
  if (now <= _lastTsMs) now = _lastTsMs + 1;
  _lastTsMs = now;
  const d = new Date(now);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
  );
}

// ============================================================
// 2. Path Safety & Sanitization
// ============================================================

export function sanitizePathSegment(raw: string, maxLen = 48): string {
  const cleaned = (raw || 'unnamed')
    .trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .replace(/_+/g, '_');
  const safe = (cleaned || 'unnamed').slice(0, maxLen).replace(/^\.+|\.+$/g, '');
  const result = safe || 'unnamed';
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(result) ? `_${result}` : result;
}

export function normalizeAppId(appId: string): string {
  const clean = (appId || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!clean) {
    throw new Error('simple-sync-kit: appId must be a non-empty alphanumeric identifier');
  }
  return clean;
}

function safeDecodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

/**
 * Normalize a configured sync target's root path against `appId` so users can paste EITHER:
 *   - a shared multi-app universal root (e.g. `https://dav.jianguoyun.com/dav/软件同步/DAV` or `E:\Nutstore\软件同步`)
 *   - OR an app-specific folder ending with `/<appId>` (e.g. `.../DAV/SimpleWell` or `E:\Nutstore\软件同步\SimpleWell`)
 * and BOTH resolve cleanly to `<root>/<appId>/` with zero `<appId>/<appId>/` double-nesting.
 */
export function normalizeTargetRootForApp<
  T extends Pick<SyncTargetConfig, 'type' | 'webdav_url' | 'local_dir' | 's3_prefix'>,
>(target: T, rawAppId?: string): T {
  if (!rawAppId || !rawAppId.trim()) return target;
  const appId = normalizeAppId(rawAppId);
  const needle = appId.toLowerCase();

  if (target.type === 'webdav' && target.webdav_url) {
    const trimmed = target.webdav_url.trim().replace(/\/+$/, '');
    if (!trimmed) return target;
    try {
      const u = new URL(trimmed);
      const rawSegs = u.pathname.split('/').filter(Boolean);
      if (rawSegs.length > 0 && safeDecodeSegment(rawSegs[rawSegs.length - 1]).toLowerCase() === needle) {
        const parentSegs = rawSegs.slice(0, -1);
        const parentPath = parentSegs.length > 0 ? `/${parentSegs.join('/')}` : '';
        return { ...target, webdav_url: `${u.origin}${parentPath}` };
      }
    } catch {
      const stripped = trimmed.replace(new RegExp(`/${appId}$`, 'i'), '');
      if (stripped !== trimmed) return { ...target, webdav_url: stripped };
    }
    return target;
  }

  if (target.type === 'local_dir' && target.local_dir) {
    const trimmed = target.local_dir.trim();
    if (!trimmed) return target;
    const usesBackslash = trimmed.includes('\\') && !trimmed.includes('/');
    const sep = usesBackslash ? '\\' : '/';
    const cleaned = trimmed.replace(/[\\/]+$/, '');
    const parts = cleaned.split(/[\\/]/);
    if (parts.length >= 2 && parts[parts.length - 1].toLowerCase() === needle) {
      const parentParts = parts.slice(0, -1);
      let parent = parentParts.join(sep);
      // Preserve Windows drive root `E:\` or POSIX root `/`
      if (/^[A-Za-z]:$/.test(parent)) parent = `${parent}${sep}`;
      else if (!parent) parent = sep;
      return { ...target, local_dir: parent };
    }
    return target;
  }

  if (target.type === 's3' && target.s3_prefix) {
    const cleaned = target.s3_prefix
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '');
    if (!cleaned) return target;
    const parts = cleaned.split('/').filter(Boolean);
    if (parts.length > 0 && parts[parts.length - 1].toLowerCase() === needle) {
      return { ...target, s3_prefix: parts.slice(0, -1).join('/') };
    }
    return target;
  }

  return target;
}

/**
 * Format the effective `<root>/<appId>` data directory for UI preview.
 */
export function formatEffectiveSyncDir(
  target: Pick<SyncTargetConfig, 'type' | 'webdav_url' | 'local_dir' | 's3_endpoint' | 's3_bucket' | 's3_prefix' | 'server_url'>,
  rawAppId?: string,
): string {
  if (!rawAppId || !rawAppId.trim()) return '';
  const appId = normalizeAppId(rawAppId);
  const norm = normalizeTargetRootForApp(target, appId);

  if (norm.type === 'webdav') {
    const raw = (norm.webdav_url || '').trim().replace(/\/+$/, '');
    if (!raw) return '';
    try {
      const u = new URL(raw);
      const decodedPath = u.pathname
        .split('/')
        .map((seg) => (seg ? safeDecodeSegment(seg) : ''))
        .join('/')
        .replace(/\/+$/, '');
      return `${u.origin}${decodedPath}/${appId}`;
    } catch {
      return `${raw}/${appId}`;
    }
  }

  if (norm.type === 'local_dir') {
    const raw = (norm.local_dir || '').trim();
    if (!raw) return '';
    const sep = raw.includes('\\') && !raw.includes('/') ? '\\' : '/';
    const base = raw.replace(/[\\/]+$/, '');
    if (/^[A-Za-z]:$/.test(base)) return `${base}${sep}${appId}`;
    return `${base}${sep}${appId}`;
  }

  if (norm.type === 's3') {
    const bucket = (norm.s3_bucket || '').trim();
    const prefix = (norm.s3_prefix || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!bucket) return '';
    return prefix ? `${bucket}/${prefix}/${appId}` : `${bucket}/${appId}`;
  }

  if (norm.type === 'server_api') {
    const raw = (norm.server_url || '').trim().replace(/\/+$/, '');
    return raw ? `${raw} · ${appId}/` : '';
  }

  return '';
}

export function normalizeRelPath(relPath: string): string {
  const parts = (relPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.');
  for (const seg of parts) {
    if (seg === '..') {
      throw new Error(`Illegal path traversal segment in sync path: ${relPath}`);
    }
  }
  return parts.join('/');
}

// ============================================================
// 3. Unified Standard Layout v2 Path Builders
// ============================================================

export interface AppSyncPaths {
  readonly appId: string;
  readonly registry: string;
  readonly root: string;
  readonly manifest: string;
  readonly authMembers: string;
  readonly appSettings: string;
  readonly secretsEnc: string;
  readonly indexManifest: string;
  readonly migrationCheckpoint: string;
  readonly shardsDir: string;
  readonly vaultsDir: string;
  readonly snapshotsDir: string;
  shardPath(scopeUuid: string, deviceId: string): string;
  vaultPath(relAttachmentPath: string, encrypted?: boolean): string;
  snapshotPath(timestampSlug: string, schemaVersion?: number): string;
}

export const REGISTRY_PATH = '.simple-sync/registry.json';

export function buildAppSyncPaths(rawAppId: string): AppSyncPaths {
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
    shardPath(scopeUuid: string, deviceId: string): string {
      const safeScope = sanitizePathSegment(scopeUuid, 64);
      const safeDev = sanitizePathSegment(deviceId, 40);
      return `${appId}/shards/${safeScope}/dev_${safeDev}.ssync.json`;
    },
    vaultPath(relAttachmentPath: string, encrypted = false): string {
      const clean = normalizeRelPath(relAttachmentPath).replace(/^vaults\//i, '');
      const base = `${appId}/vaults/${clean}`;
      return encrypted && !base.endsWith('.ssenc') ? `${base}.ssenc` : base;
    },
    snapshotPath(timestampSlug: string, schemaVersion = 1): string {
      const safeTs = sanitizePathSegment(timestampSlug, 32);
      const month = /^\d{4}-\d{2}/.test(safeTs) ? safeTs.slice(0, 7) : 'archive';
      return `${appId}/snapshots/${month}/${appId}_${safeTs}_v${schemaVersion}.sqlite.gz`;
    },
  };
}

// ============================================================
// 4. Legacy Layout Path Constants (for Automatic Seamless Migration)
// ============================================================

export const LEGACY_JIANZHANG_PATHS = {
  authMembers: 'members_auth.jzauth.json',
  indexManifest: 'sync_manifest.jzindex.json',
  shardSuffixes: ['.jzsync.json', '.jzshare.json'] as const,
};

export const LEGACY_JIANKANG_PATHS = {
  manifest: 'manifest.json',
  authMembers: 'config/auth_members.jya.json',
  appSettings: 'config/app_settings.json',
  syncTargetsEnc: 'config/sync_targets.enc.json',
  recognitionProvidersEnc: 'config/recognition_providers.enc.json',
  indexManifest: 'database/index_manifest.json',
  vaultsPrefix: 'vaults/',
  snapshotsPrefix: 'database/snapshots/',
};
