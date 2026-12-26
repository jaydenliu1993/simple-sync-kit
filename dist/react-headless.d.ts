/**
 * simple-sync-kit — Frozen SSOT Cross-Platform Contracts
 * Shared across @simple-sync-kit/core, node, worker, react-headless, and react-ui.
 * Zero Node.js or platform-specific dependencies.
 */
declare const SIMPLE_SYNC_KIT_VERSION = "1.1.0";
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
interface UnlockedUserKeys {
    umkB64: string;
    umkKey: CryptoKey;
    privateKey?: CryptoKey;
    publicKeyB64?: string;
}
type LegacyLayoutKind = 'jianzhang' | 'jiankang' | 'v2_rename' | 'none';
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
interface PairingDecodeResult {
    protocol: 'SMPCFG1' | 'JKCFG1' | 'JZCFG3' | 'JZCFG2';
    appId?: string;
    targets: SyncTargetConfig[];
    policy?: Partial<SyncPolicyConfig>;
    extras?: Record<string, unknown>;
}

interface CleanupResult {
    cleaned: boolean;
    deleted: string[];
    reason?: 'not_migrated' | 'already_cleaned' | 'grace_active' | 'incomplete';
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

interface SyncTargetsSnapshot {
    targets: SyncTargetConfig[];
    policy: SyncPolicyConfig;
}
interface UseSyncTargetsOptions {
    /** App identifier used for namespacing preset ids and legacy cleanup. */
    appId?: string;
    /** Runtime platform; `mobile` automatically hides desktop-only `local_dir` presets. Default `desktop`. */
    platform?: 'desktop' | 'mobile';
    /** Controlled targets. When provided, the hook never keeps its own copy. */
    targets?: SyncTargetConfig[];
    /** Uncontrolled initial targets. */
    defaultTargets?: SyncTargetConfig[];
    /** Controlled policy. */
    policy?: SyncPolicyConfig;
    /** Uncontrolled initial policy. */
    defaultPolicy?: Partial<SyncPolicyConfig>;
    /** Persistence callback invoked after every mutation with the next full snapshot. */
    onChange?: (next: SyncTargetsSnapshot) => void;
    /** Custom adapter factory (e.g. node `local_dir` adapter or proxied fetch). */
    adapterFactory?: (target: SyncTargetConfig) => ISyncStorageAdapter | Promise<ISyncStorageAdapter>;
    fetchFn?: FetchLike;
}
interface UseSyncTargetsResult {
    targets: SyncTargetConfig[];
    policy: SyncPolicyConfig;
    presets: SyncTargetPreset[];
    testingTargetId: string | null;
    testResults: Record<string, StorageTestResult>;
    addTargetFromPreset: (presetKey: string, appId?: string) => SyncTargetConfig;
    addCustomTarget: (target: SyncTargetConfig) => SyncTargetConfig;
    updateTarget: (id: string, patch: Partial<SyncTargetConfig>) => void;
    removeTarget: (id: string) => void;
    toggleTarget: (id: string, enabled: boolean) => void;
    updatePolicy: (patch: Partial<SyncPolicyConfig>) => void;
    testTargetConnection: (target: SyncTargetConfig) => Promise<StorageTestResult>;
    cleanupLegacyLayout: (target: SyncTargetConfig, force?: boolean) => Promise<CleanupResult>;
}
declare function useSyncTargets(options?: UseSyncTargetsOptions): UseSyncTargetsResult;

interface UseSyncRunnerOptions {
    delegate: ISyncAppDelegate;
    targets: readonly SyncTargetConfig[];
    policy?: Partial<SyncPolicyConfig>;
    adapterFactory?: (target: SyncTargetConfig) => ISyncStorageAdapter | Promise<ISyncStorageAdapter>;
    fetchFn?: FetchLike;
    /** Start periodic polling automatically (default true). */
    autoStart?: boolean;
    onResult?: (result: SyncAllResult) => void;
}
interface UseSyncRunnerResult {
    state: SyncSchedulerState;
    isSyncing: boolean;
    cooldownRemainingSec: number;
    lastResult: SyncAllResult | undefined;
    migrationReports: Record<string, MigrationReport>;
    syncAll: (force?: boolean) => Promise<SyncAllResult>;
    fullVerify: () => Promise<SyncAllResult>;
    syncTarget: (targetId: string, options?: {
        fullPull?: boolean;
        queueIfBusy?: boolean;
    }) => Promise<SyncTargetRunResult | undefined>;
    pullAuthBeforeLogin: () => Promise<PullAuthResult>;
    notifyLocalChange: () => void;
    clearCooldown: () => void;
}
declare function useSyncRunner(options: UseSyncRunnerOptions): UseSyncRunnerResult;

interface PairingApplyPayload {
    targets: SyncTargetConfig[];
    policy?: Partial<SyncPolicyConfig>;
    extras?: Record<string, unknown>;
    appId?: string;
    mode: PairingImportMode;
}
interface UseDevicePairingOptions {
    appId?: string;
    /** Current local targets (export source, and base for merge/overwrite on import). */
    targets: SyncTargetConfig[];
    policy?: Partial<SyncPolicyConfig>;
    extras?: Record<string, unknown>;
    /** Called by `applyImported` with the final persisted configuration. */
    onApply?: (payload: PairingApplyPayload) => void | Promise<void>;
    /** Override image -> text QR decoding (defaults to browser Canvas + jsQR). */
    decodeImageData?: (file: Blob) => Promise<string | null>;
    /** QR image width in px (default 640). */
    qrWidth?: number;
}
interface ImportProgress {
    protocol?: 'SMPCFG1P' | 'JKCFG1P';
    received: number;
    total: number;
}
type ImportStatus = 'idle' | 'collecting' | 'need_pin' | 'decoded' | 'error';
interface UseDevicePairingResult {
    selectedTargetIds: string[];
    setSelectedTargetIds: (ids: string[]) => void;
    pin: string;
    setPin: (pin: string) => void;
    universalBaseUrl: string;
    setUniversalBaseUrl: (url: string) => void;
    generate: () => Promise<string[]>;
    qrImages: string[];
    activeSliceIndex: number;
    totalSlices: number;
    setActiveSliceIndex: (index: number) => void;
    excludedLocalDirCount: number;
    exportError: string | null;
    isGenerating: boolean;
    resetExport: () => void;
    importStatus: ImportStatus;
    decodeTextInput: (rawText: string, pin?: string) => Promise<PairingDecodeResult | null>;
    decodeImageFile: (file: Blob, pin?: string) => Promise<PairingDecodeResult | null>;
    progress: ImportProgress | null;
    needPin: boolean;
    decodedPreview: PairingDecodeResult | null;
    importError: string | null;
    applyImported: (mode?: PairingImportMode) => Promise<SyncTargetConfig[] | null>;
    resetImport: () => void;
}
/** Browser Canvas + jsQR decoder. */
declare function decodeQrFromImageBlob(file: Blob): Promise<string | null>;
declare function useDevicePairing(options: UseDevicePairingOptions): UseDevicePairingResult;

export { SIMPLE_SYNC_KIT_VERSION, decodeQrFromImageBlob, useDevicePairing, useSyncRunner, useSyncTargets };
export type { ImportProgress, ImportStatus, PairingApplyPayload, SyncTargetsSnapshot, UseDevicePairingOptions, UseDevicePairingResult, UseSyncRunnerOptions, UseSyncRunnerResult, UseSyncTargetsOptions, UseSyncTargetsResult };
