import * as react from 'react';
import { ReactNode } from 'react';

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
type PairingImportMode = 'overwrite_cloud' | 'merge';

type OverallSyncHealth = 'unconfigured' | 'idle' | 'ok' | 'cooldown' | 'error';

/**
 * Semantic CSS-variable theme for @simple-sync-kit/react-ui.
 *
 * Override any `--ssk-*` variable on `:root` (or any ancestor) to re-brand, e.g.
 *   :root { --ssk-accent: #e5484d; }
 */
declare const SIMPLE_SYNC_STYLE_ID = "ssk-react-ui-styles";
declare const SIMPLE_SYNC_THEME_CSS = "\n:where(:root) {\n  --ssk-accent: #2563eb;\n  --ssk-accent-hover: #1d4ed8;\n  --ssk-accent-fg: #ffffff;\n  --ssk-bg: #ffffff;\n  --ssk-surface: #ffffff;\n  --ssk-surface-muted: #f5f6f8;\n  --ssk-border: #e3e5ea;\n  --ssk-text: #14161a;\n  --ssk-text-muted: #6b7280;\n  --ssk-success: #16a34a;\n  --ssk-warning: #d97706;\n  --ssk-danger: #dc2626;\n  --ssk-radius: 10px;\n}\n@media (prefers-color-scheme: dark) {\n  :where(:root:not([data-ssk-theme=\"light\"])) {\n    --ssk-accent: #3b82f6;\n    --ssk-accent-hover: #60a5fa;\n    --ssk-bg: #111317;\n    --ssk-surface: #1a1d23;\n    --ssk-surface-muted: #23262e;\n    --ssk-border: #2e323b;\n    --ssk-text: #f2f3f5;\n    --ssk-text-muted: #9ca3af;\n  }\n}\n:where([data-ssk-theme=\"light\"]) {\n  --ssk-bg: #ffffff;\n  --ssk-surface: #ffffff;\n  --ssk-surface-muted: #f5f6f8;\n  --ssk-border: #e3e5ea;\n  --ssk-text: #14161a;\n  --ssk-text-muted: #6b7280;\n}\n[data-ssk-theme=\"dark\"] {\n  --ssk-accent: #3b82f6;\n  --ssk-accent-hover: #60a5fa;\n  --ssk-bg: #111317;\n  --ssk-surface: #1a1d23;\n  --ssk-surface-muted: #23262e;\n  --ssk-border: #2e323b;\n  --ssk-text: #f2f3f5;\n  --ssk-text-muted: #9ca3af;\n}\n\n.ssk-root, .ssk-root * { box-sizing: border-box; }\n.ssk-root {\n  color: var(--ssk-text);\n  font: 14px/1.5 -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"PingFang SC\", \"Microsoft YaHei\", sans-serif;\n  display: flex; flex-direction: column; gap: 16px;\n}\n.ssk-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }\n.ssk-title { margin: 0; font-size: 16px; font-weight: 600; }\n.ssk-subtitle { margin: 2px 0 0; color: var(--ssk-text-muted); font-size: 12px; }\n.ssk-section { background: var(--ssk-surface); border: 1px solid var(--ssk-border); border-radius: var(--ssk-radius); padding: 16px; display: flex; flex-direction: column; gap: 12px; }\n.ssk-section-title { margin: 0; font-size: 13px; font-weight: 600; }\n.ssk-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }\n.ssk-card { background: var(--ssk-surface); border: 1px solid var(--ssk-border); border-radius: var(--ssk-radius); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }\n.ssk-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }\n.ssk-card-name { font-weight: 600; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.ssk-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }\n.ssk-badge { display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: 999px; font-size: 12px; background: var(--ssk-surface-muted); color: var(--ssk-text-muted); border: 1px solid var(--ssk-border); }\n.ssk-badge[data-tone=\"success\"] { color: var(--ssk-success); border-color: currentColor; background: transparent; }\n.ssk-badge[data-tone=\"warning\"] { color: var(--ssk-warning); border-color: currentColor; background: transparent; }\n.ssk-badge[data-tone=\"danger\"] { color: var(--ssk-danger); border-color: currentColor; background: transparent; }\n.ssk-hint { color: var(--ssk-text-muted); font-size: 12px; margin: 0; }\n.ssk-error { color: var(--ssk-danger); font-size: 12px; margin: 0; }\n.ssk-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }\n.ssk-actions { display: flex; flex-wrap: wrap; gap: 8px; }\n.ssk-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }\n.ssk-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ssk-text-muted); }\n.ssk-input, .ssk-textarea, .ssk-select {\n  width: 100%; padding: 7px 10px; font: inherit; color: var(--ssk-text); background: var(--ssk-bg);\n  border: 1px solid var(--ssk-border); border-radius: calc(var(--ssk-radius) - 3px); outline: none;\n}\n.ssk-textarea { min-height: 84px; resize: vertical; }\n.ssk-input:focus-visible, .ssk-textarea:focus-visible, .ssk-select:focus-visible,\n.ssk-btn:focus-visible, .ssk-switch:focus-visible, .ssk-tab:focus-visible, .ssk-preset:focus-visible {\n  outline: 2px solid var(--ssk-accent); outline-offset: 2px;\n}\n.ssk-btn {\n  display: inline-flex; align-items: center; justify-content: center; gap: 6px; cursor: pointer;\n  padding: 6px 12px; font: inherit; font-weight: 500; color: var(--ssk-text); background: var(--ssk-surface);\n  border: 1px solid var(--ssk-border); border-radius: calc(var(--ssk-radius) - 2px);\n  transition: background .15s, border-color .15s;\n}\n.ssk-btn:hover:not(:disabled) { background: var(--ssk-surface-muted); }\n.ssk-btn:disabled { opacity: .55; cursor: not-allowed; }\n.ssk-btn[data-variant=\"primary\"] { background: var(--ssk-accent); border-color: var(--ssk-accent); color: var(--ssk-accent-fg); }\n.ssk-btn[data-variant=\"primary\"]:hover:not(:disabled) { background: var(--ssk-accent-hover); border-color: var(--ssk-accent-hover); }\n.ssk-btn[data-variant=\"ghost\"] { border-color: transparent; background: transparent; color: var(--ssk-text-muted); }\n.ssk-btn[data-variant=\"danger\"] { color: var(--ssk-danger); }\n.ssk-switch-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }\n.ssk-switch-label { display: flex; flex-direction: column; }\n.ssk-switch {\n  position: relative; flex: none; width: 36px; height: 20px; padding: 0; cursor: pointer;\n  border: none; border-radius: 999px; background: var(--ssk-border); transition: background .15s;\n}\n.ssk-switch::after {\n  content: \"\"; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;\n  background: #fff; transition: transform .15s;\n}\n.ssk-switch[aria-checked=\"true\"] { background: var(--ssk-accent); }\n.ssk-switch[aria-checked=\"true\"]::after { transform: translateX(16px); }\n.ssk-switch:disabled { opacity: .55; cursor: not-allowed; }\n.ssk-banner {\n  display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px;\n  background: var(--ssk-surface-muted); border: 1px solid var(--ssk-border); border-radius: var(--ssk-radius);\n  font-size: 13px; color: var(--ssk-text-muted);\n}\n.ssk-empty { text-align: center; padding: 28px 16px; color: var(--ssk-text-muted); border: 1px dashed var(--ssk-border); border-radius: var(--ssk-radius); }\n.ssk-overlay { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(0,0,0,.45); }\n.ssk-dialog {\n  width: 100%; max-width: 520px; max-height: 88vh; overflow: auto; color: var(--ssk-text); background: var(--ssk-surface);\n  border: 1px solid var(--ssk-border); border-radius: calc(var(--ssk-radius) + 4px); padding: 20px; display: flex; flex-direction: column; gap: 14px;\n  font: 14px/1.5 -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"PingFang SC\", \"Microsoft YaHei\", sans-serif;\n  box-shadow: 0 20px 50px rgba(0,0,0,.25);\n}\n.ssk-group-title { margin: 8px 0 6px; font-size: 12px; font-weight: 600; color: var(--ssk-text-muted); }\n.ssk-preset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }\n.ssk-preset {\n  text-align: left; cursor: pointer; padding: 8px 10px; font: inherit; color: var(--ssk-text); background: var(--ssk-bg);\n  border: 1px solid var(--ssk-border); border-radius: calc(var(--ssk-radius) - 2px);\n}\n.ssk-preset:hover { border-color: var(--ssk-accent); }\n.ssk-tabs { display: flex; gap: 4px; padding: 3px; background: var(--ssk-surface-muted); border-radius: calc(var(--ssk-radius) - 2px); }\n.ssk-tab { flex: 1; padding: 6px 10px; cursor: pointer; font: inherit; color: var(--ssk-text-muted); background: transparent; border: none; border-radius: calc(var(--ssk-radius) - 4px); }\n.ssk-tab[aria-selected=\"true\"] { color: var(--ssk-text); background: var(--ssk-surface); box-shadow: 0 1px 2px rgba(0,0,0,.12); }\n.ssk-qr { display: flex; flex-direction: column; align-items: center; gap: 8px; }\n.ssk-qr img { width: 240px; max-width: 100%; height: auto; background: #fff; border-radius: 8px; border: 1px solid var(--ssk-border); }\n.ssk-check { display: flex; align-items: center; gap: 8px; }\n.ssk-status-btn { position: relative; }\n.ssk-status-btn .ssk-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ssk-text-muted); }\n.ssk-status-btn[data-state=\"ok\"] .ssk-dot { background: var(--ssk-success); }\n.ssk-status-btn[data-state=\"error\"] .ssk-dot { background: var(--ssk-danger); }\n.ssk-status-btn[data-state=\"cooldown\"] .ssk-dot { background: var(--ssk-warning); }\n.ssk-status-btn[data-state=\"syncing\"] .ssk-dot { background: var(--ssk-accent); animation: ssk-pulse 1s ease-in-out infinite; }\n@keyframes ssk-pulse { 50% { opacity: .3; } }\n@media (prefers-reduced-motion: reduce) { .ssk-status-btn .ssk-dot { animation: none !important; } .ssk-switch, .ssk-switch::after, .ssk-btn { transition: none; } }\n";
/** Idempotently injects the default theme stylesheet into `document.head`. Safe in SSR (no-op). */
declare function injectSimpleSyncStyles(doc?: Document): HTMLStyleElement | null;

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

interface SyncSettingsFeatures {
    /** Per-target attachment sync toggle (default true). */
    attachments?: boolean;
    /** Per-target privacy mode selector (default true). */
    privacyMode?: boolean;
    /** Allow `local_dir` targets on desktop (default true; always hidden on mobile). */
    localDir?: boolean;
    /** Auto-sync policy section (default true). */
    policy?: boolean;
}
interface SyncSettingsSlots {
    headerExtra?: ReactNode;
    targetFooter?: (target: SyncTargetConfig) => ReactNode;
    emptyState?: ReactNode;
}
interface SyncSettingsClassNames {
    root?: string;
    header?: string;
    card?: string;
    section?: string;
    button?: string;
}
interface SyncSettingsPanelProps extends UseSyncTargetsOptions {
    features?: SyncSettingsFeatures;
    slots?: SyncSettingsSlots;
    classNames?: SyncSettingsClassNames;
    /** Ids of targets where a migrated legacy directory can be cleaned up. The banner only shows when non-empty. */
    legacyTargetIds?: string[];
    /** Called after a legacy cleanup run finishes. */
    onLegacyCleaned?: (targetId: string, deleted: string[]) => void;
    /** Optional entry to the pairing dialog; rendered in the header only when provided. */
    onOpenPairing?: () => void;
    /** Optional single-target sync callback (shows per-card "同步" button when provided). */
    onSyncTarget?: (targetId: string) => void | Promise<unknown>;
    /** Optional full consistency verification callback (`全量校验`, bypasses ETag cache). */
    onFullVerify?: () => void | Promise<unknown>;
    /** Target editing save behavior: `'immediate'` updates live (cursor-safe via local buffer); `'draft'` holds local edits until clicking 保存. Default `'immediate'`. */
    editSaveMode?: 'immediate' | 'draft';
    /** Explicit color scheme override (`'light'` prevents OS dark-mode mismatch in light-only host apps). */
    theme?: 'light' | 'dark' | 'auto';
    title?: string;
    disableAutoStyles?: boolean;
}
declare function groupPresets(presets: readonly SyncTargetPreset[]): Array<{
    label: string;
    items: SyncTargetPreset[];
}>;
declare function SyncSettingsPanel(props: SyncSettingsPanelProps): react.JSX.Element;

interface DevicePairModalProps extends UseDevicePairingOptions {
    open: boolean;
    onClose: () => void;
    /** Initial tab (default `export`). */
    defaultTab?: 'export' | 'import';
    /** Base URL used to build the universal `#sync=` link (e.g. `https://app.example.com/`). */
    universalBaseUrl?: string;
    theme?: 'light' | 'dark' | 'auto';
    className?: string;
    disableAutoStyles?: boolean;
}
declare function DevicePairModal(props: DevicePairModalProps): react.JSX.Element | null;

interface SyncStatusButtonProps {
    isSyncing?: boolean;
    /** Remaining rate-limit cooldown in seconds. */
    cooldownRemainingSec?: number;
    /** Aggregate health, e.g. from `summarizeSyncStatus().overallStatus`. */
    health?: OverallSyncHealth;
    /** Show the text label next to the indicator (default true). Set false for icon-only sidebars. */
    showLabel?: boolean;
    onClick?: () => void;
    className?: string;
    /** Custom icon replacing the default status dot. */
    icon?: ReactNode;
    /** Skip automatic style injection when the host ships its own CSS. */
    disableAutoStyles?: boolean;
}
/** Formats seconds as MM:SS. */
declare function formatCooldown(totalSec: number): string;
declare function SyncStatusButton(props: SyncStatusButtonProps): react.JSX.Element;

export { DevicePairModal, SIMPLE_SYNC_KIT_VERSION, SIMPLE_SYNC_STYLE_ID, SIMPLE_SYNC_THEME_CSS, SyncSettingsPanel, SyncStatusButton, formatCooldown, groupPresets, injectSimpleSyncStyles };
export type { DevicePairModalProps, SyncSettingsClassNames, SyncSettingsFeatures, SyncSettingsPanelProps, SyncSettingsSlots, SyncStatusButtonProps };
