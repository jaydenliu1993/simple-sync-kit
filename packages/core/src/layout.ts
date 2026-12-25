/**
 * simple-sync-kit — Unified Standard Directory Layout (layout_version = 2)
 * Enforces strict `<app_id>/` namespace isolation so multiple apps can safely share
 * the exact same WebDAV / S3 / local sync root directory without collisions.
 */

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
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!clean) {
    throw new Error('simple-sync-kit: appId must be a non-empty alphanumeric identifier');
  }
  return clean;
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
