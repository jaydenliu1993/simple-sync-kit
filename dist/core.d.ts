/**
 * simple-sync-kit — Frozen SSOT Cross-Platform Contracts
 * Shared across @simple-sync-kit/core, node, worker, react-headless, and react-ui.
 * Zero Node.js or platform-specific dependencies.
 */
declare const SIMPLE_SYNC_KIT_VERSION = "1.1.1";
declare const SIMPLE_SYNC_LAYOUT_VERSION = 2;
declare const SIMPLE_SYNC_PROTOCOL_VERSION = 2;
declare const SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL = 2;
type SyncTargetType = 'webdav' | 's3' | 'server_api' | 'local_dir';
type SyncTargetProvider = 'jianguoyun' | 'alist' | '123pan' | 'pikpak' | 'teracloud' | 'koofr' | 'pcloud' | 'box' | 'yandex' | 'nextcloud' | 'nas' | 'baidu' | 'quark' | 'onedrive' | 'icloud' | 'gdrive' | 'dropbox' | 'r2' | 'oss' | 'cos' | 'minio' | 's3' | 'custom';
type SyncDirection = 'bidirectional' | 'push_only' | 'pull_only';
type SyncPrivacyMode = 'plain_vault_enc_auth' | 'full_e2ee';
interface SyncTargetConfig {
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
    webdav_url?: string;
    webdav_user?: string;
    webdav_pass?: string;
    s3_endpoint?: string;
    s3_region?: string;
    s3_bucket?: string;
    s3_prefix?: string;
    s3_access_key?: string;
    s3_secret_key?: string;
    s3_force_path_style?: boolean;
    server_url?: string;
    server_username?: string;
    server_token?: string;
    local_dir?: string;
    last_synced_at?: string;
    last_status?: 'ok' | 'error' | 'cooldown';
    last_message?: string;
}
interface SyncPolicyConfig {
    auto_sync_enabled: boolean;
    push_on_change: boolean;
    debounce_seconds: number;
    pull_on_login: boolean;
    login_pull_delay_ms?: number;
    poll_interval_seconds: number;
    direct_china_webdav: boolean;
    rate_limit_cooldown_seconds: number;
}
declare const DEFAULT_SYNC_POLICY: SyncPolicyConfig;
interface SyncTargetPreset {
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
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
type SyncErrorCode = 'AUTH_FAILED' | 'FORBIDDEN' | 'RATE_LIMITED' | 'QUOTA_EXCEEDED' | 'PROTOCOL_INCOMPATIBLE' | 'NETWORK_ERROR' | 'NOT_FOUND' | 'INVALID_CONFIG' | 'UNKNOWN';
declare class SyncError extends Error {
    readonly code: SyncErrorCode;
    readonly status?: number;
    readonly retryable: boolean;
    readonly detail?: string;
    readonly targetName?: string;
    constructor(params: {
        code: SyncErrorCode;
        message: string;
        status?: number;
        retryable?: boolean;
        detail?: string;
        targetName?: string;
    });
}
interface StorageTestResult {
    ok: boolean;
    latency_ms: number;
    message: string;
    status?: number;
    error_code?: SyncErrorCode;
}
interface StorageReadResult {
    data: Uint8Array | null;
    etag?: string;
    notModified?: boolean;
}
interface StorageListEntry {
    path: string;
    isDir: boolean;
    etag?: string;
    size?: number;
    lastModified?: string;
}
interface ISyncStorageAdapter {
    readonly targetId: string;
    readonly targetType: SyncTargetType;
    testConnection(): Promise<StorageTestResult>;
    ensureDir(relDir: string): Promise<void>;
    getFile(relPath: string): Promise<Uint8Array | null>;
    getFileConditional?(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult>;
    putFile(relPath: string, data: Uint8Array, contentType?: string): Promise<{
        etag?: string;
    } | void>;
    deleteFile(relPath: string): Promise<void>;
    /** Optional safe empty-directory removal used to tidy superseded migration directories. */
    deleteDir?(relDir: string, options?: {
        verifiedNoFiles?: boolean;
    }): Promise<void>;
    moveFile?(fromRelPath: string, toRelPath: string): Promise<boolean>;
    listFiles?(relDir?: string): Promise<StorageListEntry[]>;
}
interface AesGcmEnvelope {
    v: 1;
    alg: 'AES-256-GCM';
    iv: string;
    ct: string;
}
interface UserKeyBundle {
    kdf_salt: string;
    wrapped_umk: string;
    public_key: string;
    wrapped_private_key: string;
    kdf_iterations?: number;
}
interface UnlockedUserKeys {
    umkB64: string;
    umkKey: CryptoKey;
    privateKey?: CryptoKey;
    publicKeyB64?: string;
}
interface LegacyJianzhangShardEnvelope {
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
type LegacyLayoutKind = 'jianzhang' | 'jiankang' | 'v2_rename' | 'none';
interface RemoteRegistryAppEntry {
    app_id: string;
    app_name?: string;
    layout_version: number;
    updated_at: string;
    migrated_from?: LegacyLayoutKind;
}
interface RemoteRegistryFile {
    schema: 'simple_sync_registry_v1';
    updated_at: string;
    apps: Record<string, RemoteRegistryAppEntry>;
}
interface MigrationRecord {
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
interface RemoteAppManifest {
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
interface SyncAttachmentIndexEntry {
    att_id: string;
    rel_path: string;
    sha256: string;
    encrypted: boolean;
    size: number;
    updated_at?: string;
}
interface RemoteIndexManifest {
    schema: 'simple_sync_index_v2';
    app_id: string;
    protocol_version: number;
    updated_at: string;
    shards: string[];
    shard_hashes: Record<string, string>;
    attachments: Record<string, SyncAttachmentIndexEntry>;
}
interface MigrationCheckpoint {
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
interface MigrationReport {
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
interface AuthSnapshot {
    schema?: string;
    updated_at: string;
    members: Array<Record<string, unknown>>;
    deleted_members?: Array<Record<string, unknown>>;
}
interface SyncScopeDescriptor {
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
interface RemoteScopeEnvelopeHeader {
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
interface SyncScopeShard {
    scope_id: string;
    device_id: string;
    content_hash: string;
    updated_at: string;
    payload: unknown;
    /** Optional raw envelope metadata for E2EE shared scopes */
    meta?: Record<string, unknown>;
}
interface SyncAttachmentDescriptor {
    attId: string;
    /** Relative path under `<app_id>/vaults/...` (e.g. `profile_123/visits/2026/.../invoice.pdf`) */
    relPath: string;
    sha256: string;
    size?: number;
}
interface ISyncAppDelegate {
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
    onRemoteScopeEnvelope?(header: RemoteScopeEnvelopeHeader): {
        changed: boolean;
        skipDecrypt: boolean;
        revokedBookUuid?: string;
    } | Promise<{
        changed: boolean;
        skipDecrypt: boolean;
        revokedBookUuid?: string;
    }>;
    /** Optional callback invoked when a shared scope key is unwrapped from a remote RSA-OAEP envelope. */
    onScopeSharedKeyUnwrapped?(scopeId: string, sharedKeyB64: string, sharingUpdatedAt?: string): boolean | void | Promise<boolean | void>;
    /** Optional callback invoked after a `pendingPush` scope shard has been uploaded cleanly. */
    clearScopePendingPush?(scopeId: string): void | Promise<void>;
}
interface SyncTargetRunResult {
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
interface SyncAllResult {
    ok: boolean;
    started_at: string;
    finished_at: string;
    results: SyncTargetRunResult[];
    skipped_reason?: 'in_flight' | 'cooldown' | 'no_targets';
    cooldown_until?: number;
}
interface SyncSchedulerState {
    isSyncing: boolean;
    pendingDebounce: boolean;
    cooldownUntil: number;
    cooldownRemainingSec: number;
    lastRunAt?: string;
    lastResult?: SyncAllResult;
}
type PairingImportMode = 'overwrite_cloud' | 'merge';
interface PairingPayload {
    v: 1;
    app_id?: string;
    targets?: SyncTargetConfig[];
    policy?: Partial<SyncPolicyConfig>;
    /** App-specific extra config (e.g. AI vision providers) transparently carried across devices */
    extras?: Record<string, unknown>;
}
interface PairingEncodeOptions {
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
interface PairingEncodeResult {
    fullToken: string;
    chunks: string[];
    qrContents: string[];
    pinProtected: boolean;
    excludedLocalDirCount: number;
    includedTargetCount: number;
}
interface PairingDecodeResult {
    protocol: 'SMPCFG1' | 'JKCFG1' | 'JZCFG3' | 'JZCFG2';
    appId?: string;
    targets: SyncTargetConfig[];
    policy?: Partial<SyncPolicyConfig>;
    extras?: Record<string, unknown>;
}

/**
 * simple-sync-kit — Unified Standard Directory Layout (layout_version = 2)
 * Enforces strict `<app_id>/` namespace isolation so multiple apps can safely share
 * the exact same WebDAV / S3 / local sync root directory without collisions.
 */

declare function nextMonotonicTimestamp(): string;
declare function sanitizePathSegment(raw: string, maxLen?: number): string;
declare function normalizeAppId(appId: string): string;
/**
 * Normalize a configured sync target's root path against `appId` so users can paste EITHER:
 *   - a shared multi-app universal root (e.g. `https://dav.jianguoyun.com/dav/软件同步/DAV` or `E:\Nutstore\软件同步`)
 *   - OR an app-specific folder ending with `/<appId>` (e.g. `.../DAV/SimpleWell` or `E:\Nutstore\软件同步\SimpleWell`)
 * and BOTH resolve cleanly to `<root>/<appId>/` with zero `<appId>/<appId>/` double-nesting.
 */
declare function normalizeTargetRootForApp<T extends Pick<SyncTargetConfig, 'type' | 'webdav_url' | 'local_dir' | 's3_prefix'>>(target: T, rawAppId?: string): T;
/**
 * Format the effective `<root>/<appId>` data directory for UI preview.
 */
declare function formatEffectiveSyncDir(target: Pick<SyncTargetConfig, 'type' | 'webdav_url' | 'local_dir' | 's3_endpoint' | 's3_bucket' | 's3_prefix' | 'server_url'>, rawAppId?: string): string;
declare function normalizeRelPath(relPath: string): string;
interface AppSyncPaths {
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
declare const REGISTRY_PATH = ".simple-sync/registry.json";
declare function buildAppSyncPaths(rawAppId: string): AppSyncPaths;
declare const LEGACY_JIANZHANG_PATHS: {
    authMembers: string;
    indexManifest: string;
    shardSuffixes: readonly [".jzsync.json", ".jzshare.json"];
};
declare const LEGACY_JIANKANG_PATHS: {
    manifest: string;
    authMembers: string;
    appSettings: string;
    syncTargetsEnc: string;
    recognitionProvidersEnc: string;
    indexManifest: string;
    vaultsPrefix: string;
    snapshotsPrefix: string;
};

/**
 * simple-sync-kit - platform-agnostic crypto layer (100% WebCrypto, zero Node.js dependencies).
 */

declare const DEFAULT_KDF_ITERATIONS = 100000;
declare const CHUNK_SIZE_BYTES: number;
declare const CHUNK_MAGIC_V2 = "SSE1";
declare const CHUNK_MAGIC_LEGACY_JIANKANG = "JKE1";
declare function bytesToBase64(bytes: Uint8Array): string;
declare function base64ToBytes(b64: string): Uint8Array;
declare function bytesToBase64Url(bytes: Uint8Array): string;
declare function randomBytes(length: number): Uint8Array;
declare function randomBase64(length?: number): string;
declare function generateUuid(): string;
declare function sha256Hex(data: string | Uint8Array): Promise<string>;
declare function deriveKeyBytesFromPassword(password: string, saltB64: string, iterations?: number): Promise<Uint8Array>;
/** Returns `pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>`. */
declare function hashPassword(password: string, existingSaltB64?: string, iterations?: number): Promise<string>;
/** Legacy jianzhang weak mobile hash (read-only verification so old accounts can log in and auto-upgrade). */
declare function legacyJianzhangMobileHash(password: string): string;
declare function isLegacyPasswordHash(storedHash: string): boolean;
/**
 * Constant-time password verification transparently supporting:
 * - Standard simple-sync-kit / jiankang format: `pbkdf2_sha256$<iter>$<saltB64>$<hashB64>`
 * - Legacy jianzhang unified format: `pbkdf2$<iter>$<saltB64>$<hashB64>`
 * - Legacy jianzhang mobile weak hash: `msha:<hex>` (caller should re-hash on successful login)
 */
declare function verifyPassword(password: string, storedHash: string): Promise<boolean>;
/**
 * Canonical deterministic hash of an AuthSnapshot (sorted by lowercase username/member_uuid,
 * excluding device-local volatile fields such as `id`, `is_default`, `created_at`, top-level `updated_at`).
 * Enables reliable remote-vs-local self-healing comparison without churn across devices.
 */
declare function canonicalAuthSnapshotHash(snapshot: {
    members?: Array<Record<string, unknown>>;
    deleted_members?: Array<Record<string, unknown>>;
}): Promise<string>;
declare function importAesKeyFromRaw(rawKeyBytes: Uint8Array, usages?: KeyUsage[]): Promise<CryptoKey>;
declare function encryptBytesAesGcm(plain: Uint8Array, rawKeyBytes: Uint8Array, aad?: Uint8Array): Promise<AesGcmEnvelope>;
declare function decryptBytesAesGcm(env: AesGcmEnvelope, rawKeyBytes: Uint8Array, aad?: Uint8Array): Promise<Uint8Array>;
declare function encryptJsonWithKey(value: unknown, rawKeyBytes: Uint8Array, aad?: Uint8Array): Promise<AesGcmEnvelope>;
declare function decryptJsonWithKey<T = unknown>(env: AesGcmEnvelope, rawKeyBytes: Uint8Array, aad?: Uint8Array): Promise<T>;
declare function encryptChunkedBinary(plain: Uint8Array, keyB64: string): Promise<Uint8Array>;
declare function isChunkedEncryptedBinary(encoded: Uint8Array): boolean;
/** Transparently decrypts both `SSE1` and legacy `JKE1` (.jkenc) containers. */
declare function decryptChunkedBinary(encoded: Uint8Array, keyB64: string): Promise<Uint8Array>;
declare function createUserKeyBundle(password: string, iterations?: number): Promise<UserKeyBundle>;
declare function unlockUserKeyBundle(password: string, bundle: UserKeyBundle): Promise<UnlockedUserKeys>;
/** Re-wraps the existing UMK under a KEK derived from a new password (public/private keys stay valid). */
declare function rewrapUmkWithNewPassword(umkB64: string, newPassword: string, iterations?: number): Promise<Pick<UserKeyBundle, 'kdf_salt' | 'kdf_iterations' | 'wrapped_umk'>>;
declare function wrapKeyWithRsaPublic(rawKeyB64: string, publicKeyB64: string): Promise<string>;
/** Returns the unwrapped raw key as base64. Accepts an unlocked CryptoKey or base64 PKCS#8. */
declare function unwrapKeyWithRsaPrivate(wrappedB64: string, privateKey: CryptoKey | string): Promise<string>;
declare function isLegacyJianzhangShardEnvelope(value: unknown): value is LegacyJianzhangShardEnvelope;
type LegacyShardMeta = Omit<LegacyJianzhangShardEnvelope, 'iv' | 'data' | 'format'>;
/** AAD binding a v4 shard ciphertext to its identifying metadata (SDK pipe-delimited variant). */
declare function buildLegacyJianzhangShardAad(meta: Pick<LegacyJianzhangShardEnvelope, 'ledger_uuid' | 'device_id' | 'scope' | 'owner_username' | 'content_hash'>): Uint8Array;
/** Canonical production SimpleLedger v1.3–v1.4 JSON-array AAD binding outer headers & key_envelopes keys. */
declare function buildLegacyJianzhangShardJsonAad(header: Pick<LegacyJianzhangShardEnvelope, 'format' | 'ledger_uuid' | 'scope' | 'owner_username' | 'sharing_updated_at' | 'ledger_updated_at' | 'is_archived' | 'key_envelopes'>): Uint8Array;
declare function encryptLegacyJianzhangShard(payload: unknown, rawKeyBytes: Uint8Array, meta: LegacyShardMeta, format?: LegacyJianzhangShardEnvelope['format']): Promise<LegacyJianzhangShardEnvelope>;
declare function decryptLegacyJianzhangShard<T = unknown>(envelope: LegacyJianzhangShardEnvelope, rawKeyBytes: Uint8Array): Promise<T>;

declare const PAIRING_PREFIX = "SMPCFG1:";
declare const PAIRING_MULTIPART_PREFIX = "SMPCFG1P:";
declare const PAIRING_URL_FRAGMENT = "#sync=";
declare const PAIRING_MAX_SINGLE = 520;
declare const PAIRING_SLICE_SIZE = 420;
declare const PAIRING_PIN_ITERATIONS = 20000;
declare function crc16(text: string): string;
declare function encodePairingConfig(options: PairingEncodeOptions): Promise<PairingEncodeResult>;
declare function wrapQrChunkAsUniversalUrl(chunk: string, baseUrl: string): string;
/** Extracts a raw pairing token/chunk from a universal URL, Android intent URL or plain text. */
declare function extractQrConfigToken(content: string): string | null;
declare function buildAndroidAppIntentUrl(chunk: string, packageName: string, scheme?: string): string;
interface MultipartQrChunk {
    prefix: 'SMPCFG1P' | 'JKCFG1P';
    index: number;
    total: number;
    crc: string;
    part: string;
}
declare function parseMultipartQrChunk(raw: string): MultipartQrChunk | null;
/** Reassembles scanned multipart chunks (any order) into the full token, or null if incomplete. */
declare function assembleMultipartQrChunks(rawChunks: string[]): string | null;
declare function isPinProtectedPairingToken(token: string): boolean;
declare function decodePairingToken(rawToken: string, pin?: string): Promise<PairingDecodeResult>;
declare function applyDecodedPairingTargets(existingTargets: SyncTargetConfig[], incomingTargets: SyncTargetConfig[], mode?: PairingImportMode): SyncTargetConfig[];

/**
 * Strip HTML/style/script/comments/tags, redact credentials, collapse whitespace, and truncate.
 */
declare function sanitizeErrorBody(raw: string, maxLen?: number): string;
/**
 * Parse an HTTP error response body (stripping HTML/style/script/tags, truncated to 160 chars)
 * and construct a structured SyncError with localized troubleshooting diagnostics.
 */
declare function formatHttpStorageError(resp: Response, actionLabel: string, targetName?: string): Promise<SyncError>;
interface RateLimitRetryOptions {
    /** Explicit delay schedule (ms) per retry. When provided, length determines max retries (e.g. [0, 0] for zero-wait tests). */
    retryDelaysMs?: number[];
    /** Maximum number of retries when retryDelaysMs is not explicitly provided (default: 2). */
    maxRetries?: number;
    /** Base exponential backoff delay in ms when retryDelaysMs is omitted (default: 1000). */
    baseDelayMs?: number;
    /** Maximum backoff delay cap in ms when honoring Retry-After headers (default: 15000). */
    maxRetryDelayMs?: number;
    /** HTTP status codes eligible for retry (default: [429, 503]). */
    retryStatuses?: number[];
    /** Custom sleep implementation for deterministic tests. */
    sleep?: (ms: number) => Promise<void>;
}
/**
 * Fetch wrapper that automatically retries 429 / 503 responses using exponential backoff + jitter.
 * Defaults to at most 2 retries and supports custom `retryDelaysMs` (such as `[0, 0]`) for zero-wait unit tests.
 */
declare function fetchWithRateLimitRetry(fetchFn: FetchLike, url: string, init?: RequestInit, options?: RateLimitRetryOptions): Promise<Response>;
/** Wrap network-level failures (fetch throwing) into a structured retryable SyncError. */
declare function toNetworkError(e: unknown, actionLabel: string, targetName?: string): SyncError;

/**
 * Trim whitespace, strip trailing slashes, and percent-encode any non-ASCII path segments
 * so every derived URL (and HTTP `Destination` header in WebDAV MOVE) is guaranteed pure-ASCII ByteString safe.
 */
declare function normalizeWebDavBaseUrl(url: string): string;
interface BrowserWebDavProxyOptions {
    /** Override detection of whether we are running inside a pure HTTPS browser/PWA (not Electron/Capacitor). */
    isPureBrowserPwa?: boolean;
    /** Override current browser origin (e.g. `https://app.example.com`). */
    origin?: string;
    /** Upstream WebDAV hostnames proxied via same-origin `/dav/*` Worker (default: `['dav.jianguoyun.com']`). */
    proxiedHosts?: readonly string[];
}
/**
 * In pure browser / iOS Safari HTTPS PWA, transparently route Nutstore WebDAV
 * (`https://dav.jianguoyun.com/dav/*`) through the same-origin Cloudflare Worker `/dav/*` proxy
 * so scanning desktop QR configs works with zero manual edits and zero CORS errors.
 */
declare function resolveBrowserWebDavUrl(rawUrl: string, options?: BrowserWebDavProxyOptions): string;
/** Safely normalize and percent-encode each segment of a relative sync path. */
declare function encodeUrlPathSegments(path: string): string;
/** UTF-8 safe Base64 encoder built on standard TextEncoder + btoa (zero Node Buffer dependency). */
declare function utf8ToBase64(text: string): string;
declare class WebDavAdapter implements ISyncStorageAdapter {
    private readonly fetchFn;
    private readonly retry;
    readonly targetId: string;
    readonly targetType: "webdav";
    private readonly baseUrl;
    private readonly authHeader?;
    private readonly name;
    private readonly probeDir;
    private readonly knownDirs;
    constructor(target: SyncTargetConfig, fetchFn: FetchLike, retry?: RateLimitRetryOptions, proxyOptions?: BrowserWebDavProxyOptions | false, probeDir?: string);
    private url;
    private req;
    testConnection(): Promise<StorageTestResult>;
    ensureDir(relDir: string): Promise<void>;
    getFile(relPath: string): Promise<Uint8Array | null>;
    getFileConditional(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult>;
    putFile(relPath: string, data: Uint8Array, contentType?: string): Promise<{
        etag?: string;
    }>;
    deleteFile(relPath: string): Promise<void>;
    deleteDir(relDir: string, options?: {
        verifiedNoFiles?: boolean;
    }): Promise<void>;
    moveFile(fromRelPath: string, toRelPath: string): Promise<boolean>;
    listFiles(relDir?: string): Promise<StorageListEntry[]>;
}
/** Lightweight platform-agnostic WebDAV PROPFIND (Depth: 1) XML parser. */
declare function parsePropfind(xml: string, baseUrl: string, relDir?: string): StorageListEntry[];

interface SigV4Input {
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
declare function signSigV4(input: SigV4Input): Promise<Record<string, string>>;
declare class S3CompatibleAdapter implements ISyncStorageAdapter {
    private readonly fetchFn;
    private readonly retry;
    private readonly nowFn;
    readonly targetId: string;
    readonly targetType: "s3";
    private readonly name;
    private readonly endpoint;
    private readonly region;
    private readonly bucket;
    private readonly prefix;
    private readonly accessKey;
    private readonly secretKey;
    private readonly pathStyle;
    private moveSupported;
    constructor(target: SyncTargetConfig, fetchFn: FetchLike, retry?: RateLimitRetryOptions, nowFn?: () => Date);
    private assertConfigured;
    private key;
    private buildUrl;
    private send;
    testConnection(): Promise<StorageTestResult>;
    /** S3 object storage has a flat key namespace and does not require directory pre-creation. */
    ensureDir(_relDir: string): Promise<void>;
    getFile(relPath: string): Promise<Uint8Array | null>;
    getFileConditional(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult>;
    putFile(relPath: string, data: Uint8Array, contentType?: string): Promise<{
        etag?: string;
    }>;
    deleteFile(relPath: string): Promise<void>;
    moveFile(fromRelPath: string, toRelPath: string): Promise<boolean>;
    listFiles(relDir?: string): Promise<StorageListEntry[]>;
}

declare const SERVER_API_CHUNK_SIZE: number;
declare class ServerApiAdapter implements ISyncStorageAdapter {
    private readonly fetchFn;
    private readonly retry;
    private readonly chunkSize;
    readonly targetId: string;
    readonly targetType: "server_api";
    private readonly name;
    private readonly baseUrl;
    private readonly token;
    private readonly pendingSessions;
    constructor(target: SyncTargetConfig, fetchFn: FetchLike, retry?: RateLimitRetryOptions, chunkSize?: number);
    private req;
    private fileUrl;
    testConnection(): Promise<StorageTestResult>;
    ensureDir(_relDir: string): Promise<void>;
    getFile(relPath: string): Promise<Uint8Array | null>;
    getFileConditional(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult>;
    putFile(relPath: string, data: Uint8Array, contentType?: string): Promise<{
        etag?: string;
    }>;
    deleteFile(relPath: string): Promise<void>;
    moveFile(fromRelPath: string, toRelPath: string): Promise<boolean>;
    listFiles(relDir?: string): Promise<StorageListEntry[]>;
}

type MemoryFaultKind = 401 | 403 | 404 | 429 | 503 | 507 | 'network';
type MemoryFaultOp = 'put' | 'get' | 'delete' | 'move' | 'list' | 'ensureDir' | 'test' | '*';
interface MemoryFault {
    kind: MemoryFaultKind;
    /** Operation to fail: put/get/delete/move/list/ensureDir/test or '*' (default). */
    op?: MemoryFaultOp;
    /** Number of times to fail; default 1. Use Infinity for persistent fault. */
    times?: number;
    /** Only fail when normalized relPath starts with this prefix. */
    pathPrefix?: string;
    /** Skip this many matching calls before failing (simulates mid-sync network cut or rate limit). */
    after?: number;
}
interface MemoryStats {
    puts: number;
    gets: number;
    deletes: number;
    moves: number;
    lists: number;
    ensureDirs: number;
    tests: number;
    notModified: number;
}
interface MemoryEntry {
    data: Uint8Array;
    etag: string;
    contentType?: string;
    lastModified: string;
}
/**
 * Full in-memory ISyncStorageAdapter implementation for deterministic automated testing.
 * Supports ETag / If-None-Match 304, configurable server-side MOVE support, directory listing,
 * operation counters (`stats`), and fault injection (`injectFault`) for 401/403/429/503/507 and mid-sync network drops.
 */
declare class MemoryStorageAdapter implements ISyncStorageAdapter {
    readonly targetId: string;
    readonly targetType: SyncTargetType;
    readonly files: Map<string, MemoryEntry>;
    readonly dirs: Set<string>;
    readonly stats: MemoryStats;
    supportsMove: boolean;
    private faults;
    private counter;
    constructor(targetId?: string, options?: {
        supportsMove?: boolean;
        targetType?: SyncTargetType;
    });
    injectFault(fault: MemoryFault): void;
    clearFaults(): void;
    resetStats(): void;
    private registerParentDirs;
    private checkFault;
    private nextEtag;
    testConnection(): Promise<StorageTestResult>;
    ensureDir(relDir: string): Promise<void>;
    getFile(relPath: string): Promise<Uint8Array | null>;
    getFileConditional(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult>;
    putFile(relPath: string, data: Uint8Array, contentType?: string): Promise<{
        etag?: string;
    }>;
    deleteFile(relPath: string): Promise<void>;
    deleteDir(relDir: string, options?: {
        verifiedNoFiles?: boolean;
    }): Promise<void>;
    moveFile(fromRelPath: string, toRelPath: string): Promise<boolean>;
    listFiles(relDir?: string): Promise<StorageListEntry[]>;
    hasFile(relPath: string): boolean;
    listAllFilePaths(): string[];
    seedText(relPath: string, content: string): void;
    seedJson(relPath: string, value: unknown): void;
    readTextDirect(relPath: string): string | null;
    readJsonDirect<T = unknown>(relPath: string): T | null;
}

interface CreateAdapterOptions {
    /** Optional appId used to normalize app-suffixed roots (avoiding `<appId>/<appId>/` double nesting) and scope WebDAV probes. */
    appId?: string;
    retry?: RateLimitRetryOptions;
    /** Optional clock provider for deterministic SigV4 tests. */
    now?: () => Date;
    /** Optional chunk size override (bytes) for ServerApiAdapter chunked upload tests. */
    serverChunkSize?: number;
}
/**
 * Create a platform-agnostic storage adapter for WebDAV, S3-compatible object storage, or self-hosted Server API.
 * Desktop-only `local_dir` targets are handled by `@simple-sync-kit/node`.
 */
declare function createCoreStorageAdapter(target: SyncTargetConfig, fetchFn?: FetchLike, options?: CreateAdapterOptions): ISyncStorageAdapter;

/**
 * Runtime platform identifier used to filter desktop-only `local_dir` sync targets on mobile / web.
 */
type SyncPlatform = 'desktop' | 'mobile' | 'web' | 'windows' | 'electron' | 'node' | 'ios' | 'android';
/**
 * 26+ categorized presets covering domestic WebDAV, international WebDAV, self-hosted WebDAV,
 * S3-compatible object storage, local/mounted cloud folders, and self-hosted sync servers.
 */
declare const SYNC_TARGET_PRESETS: readonly SyncTargetPreset[];
/** Look up a preset by exact `key` or fallback `provider` identifier. */
declare function findSyncTargetPreset(keyOrProvider: string): SyncTargetPreset | undefined;
/** Whether `local_dir` targets are supported on the given runtime platform. */
declare function isLocalDirSupportedOnPlatform(platform?: SyncPlatform): boolean;
/** Filter presets by runtime platform (automatically hiding desktop-only `local_dir` on mobile / web). */
declare function filterPresetsByPlatform(platform?: SyncPlatform, presets?: readonly SyncTargetPreset[]): SyncTargetPreset[];
/** Human-readable category group title for UI preset pickers. */
declare function getSyncPresetGroupLabel(preset: Pick<SyncTargetPreset, 'region' | 'category'>): string;
/**
 * Construct a fresh `SyncTargetConfig` from a `SyncTargetPreset` (or preset key string).
 * Supports optional `appId` to namespace the target ID and expand `{app_id}` template placeholders if present.
 */
declare function buildTargetFromPreset(preset: SyncTargetPreset | string, appId?: string): SyncTargetConfig;
/**
 * Produce a canonical normalized endpoint key for target comparison, deduplication, and UI display.
 */
declare function normalizeTargetEndpoint(target: Pick<SyncTargetConfig, 'type' | 'webdav_url' | 's3_endpoint' | 's3_bucket' | 's3_prefix' | 'server_url' | 'local_dir'>): string;
/**
 * Check whether a `SyncTargetConfig` has all required connection & credential fields populated.
 */
declare function isTargetConfigured(target: SyncTargetConfig): boolean;
/**
 * Resolve runnable sync targets for the current platform.
 * - Filters out desktop-only `local_dir` targets on mobile / web platforms.
 * - When `specificTargetId` is omitted (batch / scheduled Sync All): returns enabled, configured targets with `include_in_sync_all !== false`.
 * - When `specificTargetId` is provided (single-target sync): returns that specific target if enabled, configured, and platform-compatible.
 */
declare function resolveActiveSyncTargets(targets: readonly SyncTargetConfig[], platform?: SyncPlatform, specificTargetId?: string): SyncTargetConfig[];
type OverallSyncHealth = 'unconfigured' | 'idle' | 'ok' | 'cooldown' | 'error';
interface SyncStatusSummary {
    overallStatus: OverallSyncHealth;
    label: string;
    totalCount: number;
    enabledCount: number;
    configuredCount: number;
    activeCount: number;
    okCount: number;
    errorCount: number;
    cooldownCount: number;
    hiddenLocalDirCount: number;
    lastSyncedAt?: string;
    lastErrorMessage?: string;
}
/**
 * Summarize multi-target sync health, counts, and latest telemetry for the given platform.
 */
declare function summarizeSyncStatus(targets: readonly SyncTargetConfig[], platform?: SyncPlatform): SyncStatusSummary;
/** Localized human-readable label for a `SyncTargetType`. */
declare function getSyncTargetTypeLabel(type: SyncTargetType): string;
/** Localized human-readable label for a `SyncTargetProvider`. */
declare function getSyncProviderLabel(provider?: SyncTargetProvider): string;

declare const DEFAULT_GRACE_PERIOD_DAYS = 14;
declare const LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL = 99;
interface LegacyDetection {
    /** True when `<app_id>/manifest.json` exists with layout_version >= 2. */
    migrated: boolean;
    /** Legacy layout kind found (`'jiankang'`, `'jianzhang'`, `'v2_rename'`, or `'none'`). When `migrated`, this is the recorded origin. */
    kind: LegacyLayoutKind;
    /** Relative directory prefix where legacy / transitional files were found (`''`, `<appId>`, `<appId>/jiankang`, `jiankang`, etc.). */
    source_prefix?: string;
    manifest: RemoteAppManifest | null;
    /** Legacy probe files that currently exist. */
    legacy_paths: string[];
}
interface AuthReadResult {
    snapshot: AuthSnapshot | null;
    source: 'v2' | LegacyLayoutKind;
    path?: string;
}
interface MigrationParams {
    adapter: ISyncStorageAdapter;
    delegate: ISyncAppDelegate;
    appId?: string;
    now?: Date;
    /** Privacy mode used when writing new-layout shards. Default plain_vault_enc_auth. */
    privacyMode?: SyncPrivacyMode;
    graceDays?: number;
}
interface CleanupOptions {
    force?: boolean;
    now?: Date;
}
interface CleanupResult {
    cleaned: boolean;
    deleted: string[];
    reason?: 'not_migrated' | 'already_cleaned' | 'grace_active' | 'incomplete';
}
interface SimpleSyncMigratorOptions {
    now?: () => Date;
    graceDays?: number;
}
declare class SimpleSyncMigrator {
    private readonly nowFn;
    private readonly graceDays;
    constructor(options?: SimpleSyncMigratorOptions);
    detectLegacyLayout(adapter: ISyncStorageAdapter, rawAppId: string): Promise<LegacyDetection>;
    /** Prefer `<app_id>/config/auth_members.enc.json`; fall back through transitional v2 and legacy v1 paths. */
    readAuthWithLegacyFallback(adapter: ISyncStorageAdapter, rawAppId: string): Promise<AuthReadResult>;
    ensureMigratedOrSweep(params: MigrationParams): Promise<MigrationReport>;
    private runV2NamespaceMigration;
    private runMigration;
    private discoverLegacyShards;
    /**
     * Decrypt + merge legacy shards. Returns merged record count.
     * `onlyChanged` (grace sweep) skips shards whose bytes hash equals the stored state hash.
     */
    private migrateShards;
    private looksLikeScopeShard;
    private decodeLegacyShard;
    private needUnlock;
    private migrateAttachments;
    private mapAttachment;
    /** Move preferred; copy fallback; in-place zero-op when `from === to`. */
    private relocateFile;
    private relocateSubtreeBestEffort;
    private pruneEmptyDirTree;
    private writeNewLayoutIndex;
    private bumpLegacyJiankangManifest;
    /**
     * One-shot self-healing tidy after migration is already finalized:
     * cleans any stale `migration_checkpoint.json` (from concurrent device runs) and any empty transitional
     * alias directory shell (e.g. `SimpleWell/jiankang/` left behind if a prior WebDAV cleanup hit rate limits).
     * Cached via `tidy_v2_rename:<targetId>:<appId>` so steady-state syncs incur 0 extra HTTP requests.
     */
    private tidyLeftoverMigrationArtifacts;
    private sweepGracePeriod;
    cleanupMigratedLegacyFiles(adapter: ISyncStorageAdapter, rawAppId: string, options?: CleanupOptions): Promise<CleanupResult>;
}
declare function detectLegacyLayout(adapter: ISyncStorageAdapter, appId: string): Promise<LegacyDetection>;
declare function readAuthWithLegacyFallback(adapter: ISyncStorageAdapter, appId: string): Promise<AuthReadResult>;
declare function ensureMigratedOrSweep(params: MigrationParams): Promise<MigrationReport>;
declare function cleanupMigratedLegacyFiles(adapter: ISyncStorageAdapter, appId: string, options?: CleanupOptions): Promise<CleanupResult>;

type SyncPhase = 'full' | 'pull' | 'push';
interface SyncRunOptions {
    /** Restrict to Pull or Push only. Default `full`. */
    phase?: SyncPhase;
    /** Bypass hash/ETag gates (re-pull every shard, re-push everything). */
    force?: boolean;
    /** When another sync is already in flight, queue behind it instead of immediately skipping. */
    queueIfBusy?: boolean;
}
interface SimpleSyncEngineOptions {
    delegate: ISyncAppDelegate;
    adapterFactory?: (target: SyncTargetConfig) => ISyncStorageAdapter | Promise<ISyncStorageAdapter>;
    fetchFn?: FetchLike;
    migrator?: SimpleSyncMigrator;
    now?: () => Date;
    /** Strictly block all pushes whenever `delegate.getCurrentUsername()` is null, even if `auth.members` is empty. */
    requireAuthForPush?: boolean;
    /** Allow pushing even when `delegate.getCurrentUsername()` is null and `auth.members` is non-empty (default `false` to prevent unauthenticated fresh devices from overwriting cloud accounts). */
    allowUnauthenticatedPush?: boolean;
    /** Optional delay (ms) between consecutive shard/attachment PUTs to soften WebDAV rate limits (default `0`). */
    uploadThrottleMs?: number;
    /** Automatically delete obsolete own-device shards no longer listed by `listSyncScopes()` (default `true`). */
    gcSupersededShards?: boolean;
}
interface PullAuthResult {
    targets_checked: number;
    merged: number;
    errors: Array<{
        target_id: string;
        error_code: SyncErrorCode;
        message: string;
    }>;
}
declare class SimpleSyncEngine {
    private readonly delegate;
    private readonly adapterFactory;
    private readonly migrator;
    private readonly nowFn;
    private readonly requireAuthForPush;
    private readonly allowUnauthenticatedPush;
    private readonly uploadThrottleMs;
    private readonly gcSupersededShards;
    private syncInFlight;
    private activePromise;
    constructor(delegateOrOptions: ISyncAppDelegate | SimpleSyncEngineOptions, extra?: Partial<SimpleSyncEngineOptions>);
    get isSyncing(): boolean;
    /** Before login: dual-read the auth snapshot from every enabled target and merge into the delegate. */
    pullAuthBeforeLogin(targets: readonly SyncTargetConfig[]): Promise<PullAuthResult>;
    syncSingleTarget(target: SyncTargetConfig, options?: SyncRunOptions): Promise<SyncTargetRunResult>;
    /** Phase A: serial Pull convergence per target. Phase B: concurrent Push, failures isolated. */
    syncAll(targets: readonly SyncTargetConfig[], options?: SyncRunOptions): Promise<SyncAllResult>;
    private activeTargets;
    private baseResult;
    private toError;
    private openSession;
    private runGuarded;
    private finish;
    private getState;
    private readTracked;
    private rememberEtag;
    private pull;
    private guardProtocol;
    private push;
}

interface SyncSchedulerRunOptions {
    /** Bypass rate-limit cooldown and clear cooldown state on manual trigger (default true for `syncNow`). */
    force?: boolean;
    /** Bypass remote ETag / hash caches to perform a full consistency verification (`全量校验`). */
    fullPull?: boolean;
    /** When a sync is already running, queue right behind it instead of returning `in_flight`. */
    queueIfBusy?: boolean;
}
/** Minimal engine surface required by the scheduler (satisfied by SimpleSyncEngine). */
interface SchedulerEngine {
    syncAll(targets: readonly SyncTargetConfig[], options?: {
        phase?: 'full' | 'pull' | 'push';
        force?: boolean;
        queueIfBusy?: boolean;
    }): Promise<SyncAllResult>;
}
/**
 * Attach mobile/PWA lifecycle listeners (`visibilitychange` hidden + `pagehide`)
 * to flush pending local SQLite/IndexedDB state before the OS suspends the page.
 * Returns a cleanup disposer. Safe no-op in non-browser environments.
 */
declare function attachBrowserLifecycleFlush(flushFn: () => void | Promise<void>): () => void;
interface SyncSchedulerOptions {
    engine: SchedulerEngine;
    getTargets: () => readonly SyncTargetConfig[] | Promise<readonly SyncTargetConfig[]>;
    policy?: Partial<SyncPolicyConfig>;
    now?: () => number;
    onResult?: (result: SyncAllResult) => void;
}
type SyncSchedulerListener = (state: SyncSchedulerState) => void;
declare class SyncScheduler {
    private readonly engine;
    private readonly getTargets;
    private readonly nowFn;
    private readonly onResult?;
    private policy;
    private debounceTimer;
    private loginTimer;
    private pollTimer;
    private syncing;
    private cooldownUntil;
    private lastRunAt?;
    private lastResult?;
    private disposed;
    private readonly listeners;
    constructor(options: SyncSchedulerOptions);
    updatePolicy(policy: Partial<SyncPolicyConfig>): void;
    getPolicy(): SyncPolicyConfig;
    getState(): SyncSchedulerState;
    subscribe(listener: SyncSchedulerListener): () => void;
    /** Start periodic polling. A `poll_interval_seconds <= 0` disables periodic polling cleanly. */
    start(): void;
    stop(): void;
    /** Local write happened: debounce then push. */
    notifyLocalChange(): void;
    /** User logged in: pull shortly afterwards. */
    notifyLogin(): void;
    clearCooldown(): void;
    /** Run a sync now. `force` bypasses & resets active cooldown (manual sync). */
    syncNow(forceOrOptions?: boolean | SyncSchedulerRunOptions): Promise<SyncAllResult>;
    dispose(): void;
    private inFlightPromise;
    private runSync;
    private emit;
}

export { CHUNK_MAGIC_LEGACY_JIANKANG, CHUNK_MAGIC_V2, CHUNK_SIZE_BYTES, DEFAULT_GRACE_PERIOD_DAYS, DEFAULT_KDF_ITERATIONS, DEFAULT_SYNC_POLICY, LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL, LEGACY_JIANKANG_PATHS, LEGACY_JIANZHANG_PATHS, MemoryStorageAdapter, PAIRING_MAX_SINGLE, PAIRING_MULTIPART_PREFIX, PAIRING_PIN_ITERATIONS, PAIRING_PREFIX, PAIRING_SLICE_SIZE, PAIRING_URL_FRAGMENT, REGISTRY_PATH, S3CompatibleAdapter, SERVER_API_CHUNK_SIZE, SIMPLE_SYNC_KIT_VERSION, SIMPLE_SYNC_LAYOUT_VERSION, SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL, SIMPLE_SYNC_PROTOCOL_VERSION, SYNC_TARGET_PRESETS, ServerApiAdapter, SimpleSyncEngine, SimpleSyncMigrator, SyncError, SyncScheduler, WebDavAdapter, applyDecodedPairingTargets, assembleMultipartQrChunks, attachBrowserLifecycleFlush, base64ToBytes, buildAndroidAppIntentUrl, buildAppSyncPaths, buildLegacyJianzhangShardAad, buildLegacyJianzhangShardJsonAad, buildTargetFromPreset, bytesToBase64, bytesToBase64Url, canonicalAuthSnapshotHash, cleanupMigratedLegacyFiles, crc16, createCoreStorageAdapter, createUserKeyBundle, decodePairingToken, decryptBytesAesGcm, decryptChunkedBinary, decryptJsonWithKey, decryptLegacyJianzhangShard, deriveKeyBytesFromPassword, detectLegacyLayout, encodePairingConfig, encodeUrlPathSegments, encryptBytesAesGcm, encryptChunkedBinary, encryptJsonWithKey, encryptLegacyJianzhangShard, ensureMigratedOrSweep, extractQrConfigToken, fetchWithRateLimitRetry, filterPresetsByPlatform, findSyncTargetPreset, formatEffectiveSyncDir, formatHttpStorageError, generateUuid, getSyncPresetGroupLabel, getSyncProviderLabel, getSyncTargetTypeLabel, hashPassword, importAesKeyFromRaw, isChunkedEncryptedBinary, isLegacyJianzhangShardEnvelope, isLegacyPasswordHash, isLocalDirSupportedOnPlatform, isPinProtectedPairingToken, isTargetConfigured, legacyJianzhangMobileHash, nextMonotonicTimestamp, normalizeAppId, normalizeRelPath, normalizeTargetEndpoint, normalizeTargetRootForApp, normalizeWebDavBaseUrl, parseMultipartQrChunk, parsePropfind, randomBase64, randomBytes, readAuthWithLegacyFallback, resolveActiveSyncTargets, resolveBrowserWebDavUrl, rewrapUmkWithNewPassword, sanitizeErrorBody, sanitizePathSegment, sha256Hex, signSigV4, summarizeSyncStatus, toNetworkError, unlockUserKeyBundle, unwrapKeyWithRsaPrivate, utf8ToBase64, verifyPassword, wrapKeyWithRsaPublic, wrapQrChunkAsUniversalUrl };
export type { AesGcmEnvelope, AppSyncPaths, AuthReadResult, AuthSnapshot, BrowserWebDavProxyOptions, CleanupOptions, CleanupResult, CreateAdapterOptions, FetchLike, ISyncAppDelegate, ISyncStorageAdapter, LegacyDetection, LegacyJianzhangShardEnvelope, LegacyLayoutKind, MemoryFault, MemoryFaultKind, MemoryFaultOp, MemoryStats, MigrationCheckpoint, MigrationParams, MigrationRecord, MigrationReport, MultipartQrChunk, OverallSyncHealth, PairingDecodeResult, PairingEncodeOptions, PairingEncodeResult, PairingImportMode, PairingPayload, PullAuthResult, RateLimitRetryOptions, RemoteAppManifest, RemoteIndexManifest, RemoteRegistryAppEntry, RemoteRegistryFile, RemoteScopeEnvelopeHeader, SchedulerEngine, SigV4Input, SimpleSyncEngineOptions, SimpleSyncMigratorOptions, StorageListEntry, StorageReadResult, StorageTestResult, SyncAllResult, SyncAttachmentDescriptor, SyncAttachmentIndexEntry, SyncDirection, SyncErrorCode, SyncPhase, SyncPlatform, SyncPolicyConfig, SyncPrivacyMode, SyncRunOptions, SyncSchedulerListener, SyncSchedulerOptions, SyncSchedulerRunOptions, SyncSchedulerState, SyncScopeDescriptor, SyncScopeShard, SyncStatusSummary, SyncTargetConfig, SyncTargetPreset, SyncTargetProvider, SyncTargetRunResult, SyncTargetType, UnlockedUserKeys, UserKeyBundle };
