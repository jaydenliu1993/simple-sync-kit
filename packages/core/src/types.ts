/**
 * simple-sync-kit — Frozen SSOT Cross-Platform Contracts
 * Shared across @simple-sync-kit/core, node, worker, react-headless, and react-ui.
 * Zero Node.js or platform-specific dependencies.
 */

export const SIMPLE_SYNC_KIT_VERSION = '1.1.0';
export const SIMPLE_SYNC_LAYOUT_VERSION = 2;
export const SIMPLE_SYNC_PROTOCOL_VERSION = 2;
export const SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL = 2;

// ============================================================
// 1. Storage Target & Policy Types
// ============================================================

export type SyncTargetType = 'webdav' | 's3' | 'server_api' | 'local_dir';

export type SyncTargetProvider =
  | 'jianguoyun'
  | 'alist'
  | '123pan'
  | 'pikpak'
  | 'teracloud'
  | 'koofr'
  | 'pcloud'
  | 'box'
  | 'yandex'
  | 'nextcloud'
  | 'nas'
  | 'baidu'
  | 'quark'
  | 'onedrive'
  | 'icloud'
  | 'gdrive'
  | 'dropbox'
  | 'r2'
  | 'oss'
  | 'cos'
  | 'minio'
  | 's3'
  | 'custom';

export type SyncDirection = 'bidirectional' | 'push_only' | 'pull_only';

export type SyncPrivacyMode = 'plain_vault_enc_auth' | 'full_e2ee';

export interface SyncTargetConfig {
  id: string;
  name: string;
  type: SyncTargetType;
  provider?: SyncTargetProvider;
  enabled: boolean;
  include_in_sync_all: boolean;
  direction: SyncDirection;
  privacy_mode: SyncPrivacyMode;
  sync_attachments: boolean;
  sync_snapshots?: boolean;

  // WebDAV fields
  webdav_url?: string;
  webdav_user?: string;
  webdav_pass?: string;

  // S3-compatible fields (OSS / COS / R2 / MinIO / AWS S3)
  s3_endpoint?: string;
  s3_region?: string;
  s3_bucket?: string;
  s3_prefix?: string;
  s3_access_key?: string;
  s3_secret_key?: string;
  s3_force_path_style?: boolean;

  // Self-hosted Server API fields
  server_url?: string;
  server_username?: string;
  server_token?: string;

  // Desktop-only local/mounted sync folder
  local_dir?: string;

  // Volatile runtime telemetry (stripped from config hashes & QR exports)
  last_synced_at?: string;
  last_status?: 'ok' | 'error' | 'cooldown';
  last_message?: string;
}

export interface SyncPolicyConfig {
  auto_sync_enabled: boolean;
  push_on_change: boolean;
  debounce_seconds: number;
  pull_on_login: boolean;
  login_pull_delay_ms?: number;
  poll_interval_seconds: number;
  direct_china_webdav: boolean;
  rate_limit_cooldown_seconds: number;
}

export const DEFAULT_SYNC_POLICY: SyncPolicyConfig = {
  auto_sync_enabled: true,
  push_on_change: true,
  debounce_seconds: 3,
  pull_on_login: true,
  login_pull_delay_ms: 300,
  poll_interval_seconds: 180,
  direct_china_webdav: true,
  rate_limit_cooldown_seconds: 600,
};

export interface SyncTargetPreset {
  key: string;
  region: 'domestic' | 'international' | 'self_hosted';
  category: 'webdav' | 's3' | 'local_dir' | 'server_api';
  type: SyncTargetType;
  label: string;
  defaultName: string;
  provider: SyncTargetProvider;
  webdav_url?: string;
  s3_endpoint?: string;
  s3_region?: string;
  s3_force_path_style?: boolean;
  server_url?: string;
  hint: string;
}

// ============================================================
// 2. Storage Adapter Interface & Error Diagnostics
// ============================================================

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type SyncErrorCode =
  | 'AUTH_FAILED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'PROTOCOL_INCOMPATIBLE'
  | 'NETWORK_ERROR'
  | 'NOT_FOUND'
  | 'INVALID_CONFIG'
  | 'UNKNOWN';

export class SyncError extends Error {
  public readonly code: SyncErrorCode;
  public readonly status?: number;
  public readonly retryable: boolean;
  public readonly detail?: string;
  public readonly targetName?: string;

  constructor(params: {
    code: SyncErrorCode;
    message: string;
    status?: number;
    retryable?: boolean;
    detail?: string;
    targetName?: string;
  }) {
    super(params.message);
    this.name = 'SyncError';
    this.code = params.code;
    this.status = params.status;
    this.retryable = Boolean(params.retryable);
    this.detail = params.detail;
    this.targetName = params.targetName;
  }
}

export interface StorageTestResult {
  ok: boolean;
  latency_ms: number;
  message: string;
  status?: number;
  error_code?: SyncErrorCode;
}

export interface StorageReadResult {
  data: Uint8Array | null;
  etag?: string;
  notModified?: boolean;
}

export interface StorageListEntry {
  path: string;
  isDir: boolean;
  etag?: string;
  size?: number;
  lastModified?: string;
}

export interface ISyncStorageAdapter {
  readonly targetId: string;
  readonly targetType: SyncTargetType;
  testConnection(): Promise<StorageTestResult>;
  ensureDir(relDir: string): Promise<void>;
  getFile(relPath: string): Promise<Uint8Array | null>;
  getFileConditional?(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult>;
  putFile(relPath: string, data: Uint8Array, contentType?: string): Promise<{ etag?: string } | void>;
  deleteFile(relPath: string): Promise<void>;
  /** Optional safe empty-directory removal used to tidy superseded migration directories. */
  deleteDir?(relDir: string, options?: { verifiedNoFiles?: boolean }): Promise<void>;
  moveFile?(fromRelPath: string, toRelPath: string): Promise<boolean>;
  listFiles?(relDir?: string): Promise<StorageListEntry[]>;
}

// ============================================================
// 3. Crypto & Envelope Types
// ============================================================

export interface AesGcmEnvelope {
  v: 1;
  alg: 'AES-256-GCM';
  iv: string;
  ct: string;
}

export interface UserKeyBundle {
  kdf_salt: string;
  wrapped_umk: string;
  public_key: string;
  wrapped_private_key: string;
  kdf_iterations?: number;
}

export interface UnlockedUserKeys {
  umkB64: string;
  umkKey: CryptoKey;
  privateKey?: CryptoKey;
  publicKeyB64?: string;
}

export interface LegacyJianzhangShardEnvelope {
  format: 'jianzhang_e2ee_shard_v3' | 'jianzhang_e2ee_shard_v4';
  ledger_uuid: string;
  ledger_name: string;
  device_id: string;
  scope: 'private' | 'shared';
  owner_username: string;
  content_hash: string;
  updated_at: string;
  sharing_updated_at?: string;
  ledger_updated_at?: string;
  is_archived?: number;
  key_envelopes?: Record<string, string>;
  iv: string;
  data: string;
}

// ============================================================
// 4. Unified Layout v2 Manifests & Migration Types
// ============================================================

export type LegacyLayoutKind = 'jianzhang' | 'jiankang' | 'v2_rename' | 'none';

export interface RemoteRegistryAppEntry {
  app_id: string;
  app_name?: string;
  layout_version: number;
  updated_at: string;
  migrated_from?: LegacyLayoutKind;
}

export interface RemoteRegistryFile {
  schema: 'simple_sync_registry_v1';
  updated_at: string;
  apps: Record<string, RemoteRegistryAppEntry>;
}

export interface MigrationRecord {
  from_layout: LegacyLayoutKind;
  /** Relative prefix where legacy files resided (`''` for root, or `<app_id>` for in-place). */
  legacy_source_prefix?: string;
  started_at: string;
  completed_at: string;
  grace_until: string;
  legacy_cleaned_at?: string;
  migrated_shards: number;
  migrated_attachments_moved: number;
  migrated_attachments_copied: number;
  legacy_paths_snapshot: string[];
  last_legacy_index_hash?: string;
}

export interface RemoteAppManifest {
  schema: 'simple_sync_manifest_v2';
  app_id: string;
  app_name: string;
  app_version: string;
  layout_version: number;
  protocol_version: number;
  min_compatible_client_protocol: number;
  db_schema_version?: number;
  privacy_mode: SyncPrivacyMode;
  last_device_id: string;
  updated_at: string;
  migration?: MigrationRecord;
}

export interface SyncAttachmentIndexEntry {
  att_id: string;
  rel_path: string;
  sha256: string;
  encrypted: boolean;
  size: number;
  updated_at?: string;
}

export interface RemoteIndexManifest {
  schema: 'simple_sync_index_v2';
  app_id: string;
  protocol_version: number;
  updated_at: string;
  shards: string[];
  shard_hashes: Record<string, string>;
  attachments: Record<string, SyncAttachmentIndexEntry>;
}

export interface MigrationCheckpoint {
  schema: 'simple_sync_migration_checkpoint_v1';
  app_id: string;
  from_layout: LegacyLayoutKind;
  source_prefix?: string;
  started_at: string;
  updated_at: string;
  auth_migrated: boolean;
  settings_migrated: boolean;
  migrated_legacy_shards: string[];
  migrated_attachment_ids: string[];
  moved_count: number;
  copied_count: number;
  legacy_paths_discovered: string[];
}

export interface MigrationReport {
  detected: LegacyLayoutKind;
  migrated: boolean;
  resumed: boolean;
  grace_sweep_merged: number;
  migrated_shards: number;
  attachments_moved: number;
  attachments_copied: number;
  legacy_cleanup_eligible: boolean;
  legacy_cleaned: boolean;
  grace_until?: string;
  message: string;
}

// ============================================================
// 5. Application Decoupling Delegate (ISyncAppDelegate)
// ============================================================

export interface AuthSnapshot {
  schema?: string;
  updated_at: string;
  members: Array<Record<string, unknown>>;
  deleted_members?: Array<Record<string, unknown>>;
}

export interface SyncScopeDescriptor {
  scopeId: string;
  name?: string;
  visibility?: 'private' | 'shared';
  ownerUsername?: string;
  sharingUpdatedAt?: string;
  updatedAt?: string;
  isArchived?: number;
  sharedKeyB64?: string;
  memberPublicKeys?: Record<string, string>;
  /** Pre-wrapped RSA-OAEP shared key envelopes keyed by lowercase username (produced by simple-account-kit). */
  keyEnvelopes?: Record<string, string>;
  /** Forces one-shot upload even after ownership transfer or archival when local role downgraded. */
  pendingPush?: boolean;
}

export interface RemoteScopeEnvelopeHeader {
  book_uuid: string;
  book_name?: string;
  scope: 'private' | 'shared';
  owner_username: string;
  updated_at?: string;
  sharing_updated_at?: string;
  book_updated_at?: string;
  is_archived?: boolean;
  key_envelopes?: Record<string, string>;
}

export interface SyncScopeShard {
  scope_id: string;
  device_id: string;
  content_hash: string;
  updated_at: string;
  payload: unknown;
  /** Optional raw envelope metadata for E2EE shared scopes */
  meta?: Record<string, unknown>;
}

export interface SyncAttachmentDescriptor {
  attId: string;
  /** Relative path under `<app_id>/vaults/...` (e.g. `profile_123/visits/2026/.../invoice.pdf`) */
  relPath: string;
  sha256: string;
  size?: number;
}

export interface ISyncAppDelegate {
  readonly appId: string;
  readonly appName: string;
  readonly appVersion: string;
  readonly deviceId: string;
  readonly dbSchemaVersion?: number;

  /** Current authenticated user identity (null before login) */
  getCurrentUsername(): string | null;

  /** Current unlocked keys for E2EE / secrets encryption (null before login or if unlocked keys unavailable) */
  getUnlockedKeys(): UnlockedUserKeys | null;

  /** Local KV storage for sync hashes, ETags, cooldown timestamps, and snapshot markers */
  getSyncState(key: string): string | null | Promise<string | null>;
  setSyncState(key: string, value: string): void | Promise<void>;

  /** Auth snapshot (invoked before login AND during pull/push) */
  exportAuthSnapshot(): AuthSnapshot | Promise<AuthSnapshot>;
  mergeAuthSnapshot(remote: AuthSnapshot): number | Promise<number>;

  /** Business scopes & shards */
  listSyncScopes(): SyncScopeDescriptor[] | Promise<SyncScopeDescriptor[]>;
  exportScopeShard(scopeId: string): SyncScopeShard | null | Promise<SyncScopeShard | null>;
  mergeScopeShard(shard: SyncScopeShard): number | Promise<number>;

  /** Optional non-sensitive app settings (categories, rules, custom catalog) */
  exportAppSettings?(): Record<string, unknown> | null | Promise<Record<string, unknown> | null>;
  mergeAppSettings?(remote: Record<string, unknown>): boolean | Promise<boolean>;

  /** Optional encrypted secrets bundle (sync targets, AI API keys) */
  exportSecrets?(): Record<string, unknown> | null | Promise<Record<string, unknown> | null>;
  mergeSecrets?(remote: Record<string, unknown>): boolean | Promise<boolean>;

  /** Optional binary attachments vault (e.g. medical PDFs & photos) */
  listAttachments?(): SyncAttachmentDescriptor[] | Promise<SyncAttachmentDescriptor[]>;
  hasLocalAttachment?(relPath: string): boolean | Promise<boolean>;
  readLocalAttachment?(relPath: string): Uint8Array | null | Promise<Uint8Array | null>;
  writeLocalAttachment?(att: SyncAttachmentDescriptor, bytes: Uint8Array): void | Promise<void>;

  /** Optional daily compressed SQLite backup snapshot */
  createCompressedSnapshot?(): Uint8Array | null | Promise<Uint8Array | null>;

  /** Optional legacy shard converter called during seamless auto-migration */
  mergeLegacyShard?(params: {
    fromLayout: LegacyLayoutKind;
    legacyPath: string;
    rawPayload: unknown;
    unwrappedSharedKeyB64?: string;
  }): number | Promise<number>;

  /** Optional hook called after local DB updates so host can flush SQLite to disk/IndexedDB */
  persistLocalState?(): void | Promise<void>;

  /** Optional outer-envelope ACL hook (pairs with simple-account-kit `evaluateRemoteBookEnvelope`) called BEFORE shard decryption. */
  onRemoteScopeEnvelope?(
    header: RemoteScopeEnvelopeHeader,
  ): { changed: boolean; skipDecrypt: boolean; revokedBookUuid?: string } | Promise<{ changed: boolean; skipDecrypt: boolean; revokedBookUuid?: string }>;

  /** Optional callback invoked when a shared scope key is unwrapped from a remote RSA-OAEP envelope. */
  onScopeSharedKeyUnwrapped?(scopeId: string, sharedKeyB64: string, sharingUpdatedAt?: string): boolean | void | Promise<boolean | void>;

  /** Optional callback invoked after a `pendingPush` scope shard has been uploaded cleanly. */
  clearScopePendingPush?(scopeId: string): void | Promise<void>;
}

// ============================================================
// 6. Engine, Scheduler & Pairing Types
// ============================================================

export interface SyncTargetRunResult {
  target_id: string;
  target_name: string;
  target_type: SyncTargetType;
  ok: boolean;
  pulled_records: number;
  pushed_records: number;
  uploaded_files: number;
  downloaded_files: number;
  skipped_unchanged: boolean;
  duration_ms: number;
  message: string;
  meta_updated?: boolean;
  error_code?: SyncErrorCode;
  rate_limited?: boolean;
  migration?: MigrationReport;
}

export interface SyncAllResult {
  ok: boolean;
  started_at: string;
  finished_at: string;
  results: SyncTargetRunResult[];
  skipped_reason?: 'in_flight' | 'cooldown' | 'no_targets';
  cooldown_until?: number;
}

export interface SyncSchedulerState {
  isSyncing: boolean;
  pendingDebounce: boolean;
  cooldownUntil: number;
  cooldownRemainingSec: number;
  lastRunAt?: string;
  lastResult?: SyncAllResult;
}

export type PairingImportMode = 'overwrite_cloud' | 'merge';

export interface PairingPayload {
  v: 1;
  app_id?: string;
  targets?: SyncTargetConfig[];
  policy?: Partial<SyncPolicyConfig>;
  /** App-specific extra config (e.g. AI vision providers) transparently carried across devices */
  extras?: Record<string, unknown>;
}

export interface PairingEncodeOptions {
  appId?: string;
  targets: SyncTargetConfig[];
  policy?: Partial<SyncPolicyConfig>;
  extras?: Record<string, unknown>;
  pin?: string;
  /** Exclude desktop-only local_dir targets automatically (default true) */
  excludeLocalDir?: boolean;
  /** Wrap each chunk as universal HTTPS #sync= URL when baseUrl is provided */
  universalBaseUrl?: string;
}

export interface PairingEncodeResult {
  fullToken: string;
  chunks: string[];
  qrContents: string[];
  pinProtected: boolean;
  excludedLocalDirCount: number;
  includedTargetCount: number;
}

export interface PairingDecodeResult {
  protocol: 'SMPCFG1' | 'JKCFG1' | 'JZCFG3' | 'JZCFG2';
  appId?: string;
  targets: SyncTargetConfig[];
  policy?: Partial<SyncPolicyConfig>;
  extras?: Record<string, unknown>;
}
