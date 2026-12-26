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

interface CreateAdapterOptions {
    /** Optional appId used to normalize app-suffixed roots (avoiding `<appId>/<appId>/` double nesting) and scope WebDAV probes. */
    appId?: string;
    retry?: RateLimitRetryOptions;
    /** Optional clock provider for deterministic SigV4 tests. */
    now?: () => Date;
    /** Optional chunk size override (bytes) for ServerApiAdapter chunked upload tests. */
    serverChunkSize?: number;
}

interface DirectChinaWebDavFetchOptions {
    /** Prefer direct connection for domestic / LAN hosts (default true). */
    directBypassProxy?: boolean;
    /** Fetch that connects directly (default: Node native global fetch). */
    directFetch?: FetchLike;
    /** Fetch that may go through system proxy / VPN, e.g. Electron net.fetch (default: global fetch). */
    proxyFetch?: FetchLike;
}
/** True for domestic WebDAV hosts (jianguoyun.com) and loopback / private LAN addresses. */
declare function isDomesticDirectHost(url: string): boolean;
/**
 * Smart fetch for desktop: domestic/LAN hosts connect directly (bypassing system proxy/VPN),
 * with proxy fallback on network failure; proxied 502/503/504 on such hosts retry once directly.
 */
declare function createDirectChinaWebDavFetch(options?: DirectChinaWebDavFetchOptions): FetchLike;

interface LocalDirAdapterOptions {
    targetId?: string;
    targetName?: string;
}
/** Local directory storage adapter (Electron / Node desktop). */
declare class LocalDirAdapter implements ISyncStorageAdapter {
    readonly targetId: string;
    readonly targetType: SyncTargetType;
    private readonly rootDir;
    private readonly targetName?;
    constructor(rootDir: string, options?: LocalDirAdapterOptions);
    /** Resolve a relative path inside rootDir, rejecting any traversal outside it. */
    private resolveSafe;
    private toRel;
    testConnection(): Promise<StorageTestResult>;
    ensureDir(relDir: string): Promise<void>;
    getFile(relPath: string): Promise<Uint8Array | null>;
    getFileConditional(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult>;
    putFile(relPath: string, data: Uint8Array, _contentType?: string): Promise<{
        etag?: string;
    }>;
    deleteFile(relPath: string): Promise<void>;
    deleteDir(relDir: string): Promise<void>;
    moveFile(fromRelPath: string, toRelPath: string): Promise<boolean>;
    listFiles(relDir?: string): Promise<StorageListEntry[]>;
}

/** Gzip-compress bytes (used for sync snapshots). */
declare function compressGzip(data: Uint8Array): Uint8Array;
/** Decompress gzip bytes produced by {@link compressGzip}. */
declare function decompressGzip(data: Uint8Array): Uint8Array;

interface NodeStorageAdapterOptions extends CreateAdapterOptions {
    /** Options for the direct-China smart fetch (ignored when `fetchFn` is provided). */
    directFetch?: DirectChinaWebDavFetchOptions;
    /** Fully custom fetch; skips the smart direct-connect wrapper. */
    fetchFn?: FetchLike;
}
/** Create a storage adapter for desktop: local_dir natively, others via core with direct-China fetch. */
declare function createNodeStorageAdapter(target: SyncTargetConfig, options?: NodeStorageAdapterOptions): ISyncStorageAdapter;

export { LocalDirAdapter, SIMPLE_SYNC_KIT_VERSION, compressGzip, createDirectChinaWebDavFetch, createNodeStorageAdapter, decompressGzip, isDomesticDirectHost };
export type { DirectChinaWebDavFetchOptions, LocalDirAdapterOptions, NodeStorageAdapterOptions };
