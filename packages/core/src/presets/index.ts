import { normalizeAppId } from '../layout';
import {
  SyncError,
  type SyncTargetConfig,
  type SyncTargetPreset,
  type SyncTargetProvider,
  type SyncTargetType,
} from '../types';

/**
 * Runtime platform identifier used to filter desktop-only `local_dir` sync targets on mobile / web.
 */
export type SyncPlatform =
  | 'desktop'
  | 'mobile'
  | 'web'
  | 'windows'
  | 'electron'
  | 'node'
  | 'ios'
  | 'android';

/**
 * 26+ categorized presets covering domestic WebDAV, international WebDAV, self-hosted WebDAV,
 * S3-compatible object storage, local/mounted cloud folders, and self-hosted sync servers.
 */
export const SYNC_TARGET_PRESETS: readonly SyncTargetPreset[] = [
  // ── 1. 国内 WebDAV (4) ──────────────────────────────────────
  {
    key: 'webdav_jianguoyun',
    region: 'domestic',
    category: 'webdav',
    type: 'webdav',
    label: '坚果云 WebDAV',
    defaultName: '坚果云 WebDAV',
    provider: 'jianguoyun',
    webdav_url: 'https://dav.jianguoyun.com/dav/SimpleSync',
    hint: '填写多应用通用的同步根目录即可（如 https://dav.jianguoyun.com/dav/软件同步/DAV），软件会自动在其中按应用名（如 SimpleWell / SimpleLedger）独立建目录隔离；密码请使用坚果云第三方应用专用密码。',
  },
  {
    key: 'webdav_alist',
    region: 'domestic',
    category: 'webdav',
    type: 'webdav',
    label: 'Alist / OpenList WebDAV',
    defaultName: 'Alist WebDAV',
    provider: 'alist',
    webdav_url: 'http://127.0.0.1:5244/dav/SimpleSync',
    hint: '通过 Alist / OpenList 聚合挂载百度、阿里、夸克、天翼等网盘，地址路径通常以 /dav/ 开头并需开启用户 WebDAV 写入权限。',
  },
  {
    key: 'webdav_123pan',
    region: 'domestic',
    category: 'webdav',
    type: 'webdav',
    label: '123云盘 WebDAV',
    defaultName: '123云盘 WebDAV',
    provider: '123pan',
    webdav_url: 'https://webdav.123pan.cn/webdav/SimpleSync',
    hint: '请在 123云盘「设置 → WebDAV 管理」开启服务并复制专属账号与应用密码，支持大附件高速直传。',
  },
  {
    key: 'webdav_pikpak',
    region: 'domestic',
    category: 'webdav',
    type: 'webdav',
    label: 'PikPak WebDAV',
    defaultName: 'PikPak WebDAV',
    provider: 'pikpak',
    webdav_url: 'https://dav.mypikpak.com/SimpleSync',
    hint: '请在 PikPak 设置中启用 WebDAV 功能并使用系统生成的 WebDAV 专用用户名与密码。',
  },

  // ── 2. 海外 WebDAV (5) ──────────────────────────────────────
  {
    key: 'webdav_teracloud',
    region: 'international',
    category: 'webdav',
    type: 'webdav',
    label: 'InfiniCLOUD (TeraCLOUD)',
    defaultName: 'InfiniCLOUD WebDAV',
    provider: 'teracloud',
    webdav_url: 'https://aki.teracloud.jp/dav/SimpleSync',
    hint: '请将节点域名（如 aki / yama / nagi）替换为您的 InfiniCLOUD My Page 中显示的专属 WebDAV Connection URL，并使用 Apps Password。',
  },
  {
    key: 'webdav_koofr',
    region: 'international',
    category: 'webdav',
    type: 'webdav',
    label: 'Koofr WebDAV',
    defaultName: 'Koofr WebDAV',
    provider: 'koofr',
    webdav_url: 'https://app.koofr.net/dav/Koofr/SimpleSync',
    hint: '请在 Koofr「Preferences → Password → App Passwords」中创建应用专用密码，账号填写注册邮箱。',
  },
  {
    key: 'webdav_pcloud',
    region: 'international',
    category: 'webdav',
    type: 'webdav',
    label: 'pCloud WebDAV',
    defaultName: 'pCloud WebDAV',
    provider: 'pcloud',
    webdav_url: 'https://webdav.pcloud.com/SimpleSync',
    hint: '欧洲区账号请将域名切换为 https://ewebdav.pcloud.com/SimpleSync；若开启了双重验证，请先关闭或使用支持 Basic Auth 的凭据。',
  },
  {
    key: 'webdav_box',
    region: 'international',
    category: 'webdav',
    type: 'webdav',
    label: 'Box WebDAV',
    defaultName: 'Box WebDAV',
    provider: 'box',
    webdav_url: 'https://dav.box.com/dav/SimpleSync',
    hint: '使用 Box 邮箱与密码（若启用 2FA 或 SSO，需在 Box 安全设置中配置外部密码）。',
  },
  {
    key: 'webdav_yandex',
    region: 'international',
    category: 'webdav',
    type: 'webdav',
    label: 'Yandex Disk WebDAV',
    defaultName: 'Yandex Disk',
    provider: 'yandex',
    webdav_url: 'https://webdav.yandex.com/SimpleSync',
    hint: '请在 Yandex ID「Security → App passwords → Files (WebDAV)」生成独立应用密码。',
  },

  // ── 3. 自建 WebDAV (3) ──────────────────────────────────────
  {
    key: 'webdav_nextcloud',
    region: 'self_hosted',
    category: 'webdav',
    type: 'webdav',
    label: 'Nextcloud / ownCloud',
    defaultName: 'Nextcloud WebDAV',
    provider: 'nextcloud',
    webdav_url: 'https://cloud.example.com/remote.php/dav/files/admin/SimpleSync',
    hint: '请将地址中的域名与用户名（admin）替换为您的实际账号，并在 Nextcloud「个人设置 → 安全」中创建应用密码。',
  },
  {
    key: 'webdav_nas',
    region: 'self_hosted',
    category: 'webdav',
    type: 'webdav',
    label: '群晖 / 飞牛 fnOS / 绿联 NAS',
    defaultName: 'NAS WebDAV',
    provider: 'nas',
    webdav_url: 'http://192.168.1.100:5005/SimpleSync',
    hint: '支持群晖 DSM WebDAV Server（默认 5005 / HTTPS 5006）、飞牛 fnOS、绿联、威联通、极空间等自建 NAS WebDAV 服务。',
  },
  {
    key: 'webdav_custom',
    region: 'self_hosted',
    category: 'webdav',
    type: 'webdav',
    label: '自定义 WebDAV',
    defaultName: '自定义 WebDAV',
    provider: 'custom',
    webdav_url: '',
    hint: '填写任意兼容标准 RFC 4918 WebDAV 协议的服务器地址（如 Caddy / Nginx / Apache / Rclone serve webdav），移动端连接公网需使用 HTTPS。',
  },

  // ── 4. S3 对象存储 (5: R2 / OSS / COS / MinIO / AWS S3) ─────
  {
    key: 's3_r2',
    region: 'international',
    category: 's3',
    type: 's3',
    label: 'Cloudflare R2',
    defaultName: 'Cloudflare R2',
    provider: 'r2',
    s3_endpoint: '',
    s3_region: 'auto',
    s3_force_path_style: true,
    hint: '免下行流量费。Endpoint 填写 https://<AccountID>.r2.cloudflarestorage.com，在 R2 API Tokens 创建 Object Read & Write 令牌，并为存储桶配置 CORS（暴露 ETag）。',
  },
  {
    key: 's3_oss',
    region: 'domestic',
    category: 's3',
    type: 's3',
    label: '阿里云 OSS',
    defaultName: '阿里云 OSS',
    provider: 'oss',
    s3_endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
    s3_region: 'cn-hangzhou',
    s3_force_path_style: false,
    hint: '请根据 Bucket 所在地域修改 Endpoint 与 Region（如 oss-cn-shanghai.aliyuncs.com），建议使用仅授权该 Bucket 读写的 RAM 子账号密钥。',
  },
  {
    key: 's3_cos',
    region: 'domestic',
    category: 's3',
    type: 's3',
    label: '腾讯云 COS',
    defaultName: '腾讯云 COS',
    provider: 'cos',
    s3_endpoint: 'https://cos.ap-guangzhou.myqcloud.com',
    s3_region: 'ap-guangzhou',
    s3_force_path_style: false,
    hint: 'Bucket 名称需包含 APPID 后缀（例如 my-sync-1250000000），Endpoint 与 Region 请与存储桶所属地域保持一致。',
  },
  {
    key: 's3_minio',
    region: 'self_hosted',
    category: 's3',
    type: 's3',
    label: 'MinIO 自建对象存储',
    defaultName: 'MinIO S3',
    provider: 'minio',
    s3_endpoint: 'http://127.0.0.1:9000',
    s3_region: 'us-east-1',
    s3_force_path_style: true,
    hint: '适用于局域网或云服务器自建 MinIO / Garage / SeaweedFS S3 网关，默认启用 Path-Style 路径寻址模式。',
  },
  {
    key: 's3_aws',
    region: 'international',
    category: 's3',
    type: 's3',
    label: 'AWS S3 / 通用 S3 兼容',
    defaultName: 'AWS S3',
    provider: 's3',
    s3_endpoint: 'https://s3.us-east-1.amazonaws.com',
    s3_region: 'us-east-1',
    s3_force_path_style: false,
    hint: '适用于 Amazon S3、Backblaze B2、Wasabi、DigitalOcean Spaces 等标准 AWS Signature V4 兼容对象存储。',
  },

  // ── 5. 本地网盘目录（仅桌面端） (9) ─────────────────────────
  {
    key: 'local_jianguoyun',
    region: 'domestic',
    category: 'local_dir',
    type: 'local_dir',
    label: '坚果云本地同步目录',
    defaultName: '坚果云本地目录',
    provider: 'jianguoyun',
    hint: '仅桌面端可用：选择电脑上坚果云客户端已挂载的本地同步文件夹（零 API 限流，由坚果云客户端后台同步）。',
  },
  {
    key: 'local_baidu',
    region: 'domestic',
    category: 'local_dir',
    type: 'local_dir',
    label: '百度网盘同步空间',
    defaultName: '百度网盘本地目录',
    provider: 'baidu',
    hint: '仅桌面端可用：选择百度网盘 PC 客户端开启「同步空间」后的本地目录，实现免接口配置自动备份。',
  },
  {
    key: 'local_quark',
    region: 'domestic',
    category: 'local_dir',
    type: 'local_dir',
    label: '夸克网盘同步目录',
    defaultName: '夸克网盘本地目录',
    provider: 'quark',
    hint: '仅桌面端可用：选择夸克网盘桌面客户端设置的本地自动备份或同步文件夹。',
  },
  {
    key: 'local_onedrive',
    region: 'international',
    category: 'local_dir',
    type: 'local_dir',
    label: 'OneDrive 本地同步目录',
    defaultName: 'OneDrive 本地目录',
    provider: 'onedrive',
    hint: '仅桌面端可用：选择 Windows 内置 OneDrive 文件夹下的子目录（如 C:\\Users\\用户名\\OneDrive\\SimpleSync），建议对该目录勾选「始终保留在此设备上」。',
  },
  {
    key: 'local_icloud',
    region: 'international',
    category: 'local_dir',
    type: 'local_dir',
    label: 'iCloud Drive 本地目录',
    defaultName: 'iCloud Drive 目录',
    provider: 'icloud',
    hint: '仅桌面端可用：选择 iCloud 云盘桌面客户端同步目录，便于在多台桌面设备间免配服务器同步。',
  },
  {
    key: 'local_gdrive',
    region: 'international',
    category: 'local_dir',
    type: 'local_dir',
    label: 'Google Drive 本地目录',
    defaultName: 'Google Drive 目录',
    provider: 'gdrive',
    hint: '仅桌面端可用：选择 Google Drive for Desktop 镜像或流式挂载盘下的同步文件夹。',
  },
  {
    key: 'local_dropbox',
    region: 'international',
    category: 'local_dir',
    type: 'local_dir',
    label: 'Dropbox 本地同步目录',
    defaultName: 'Dropbox 本地目录',
    provider: 'dropbox',
    hint: '仅桌面端可用：选择 Dropbox 桌面客户端本地同步文件夹下的子目录，建议设为本地离线可用。',
  },
  {
    key: 'local_nas_smb',
    region: 'self_hosted',
    category: 'local_dir',
    type: 'local_dir',
    label: '局域网 NAS / SMB 挂载盘',
    defaultName: 'NAS SMB 挂载目录',
    provider: 'nas',
    hint: '仅桌面端可用：选择已映射为本地盘符（如 Z:\\SimpleSync）或 UNC 网络路径（\\\\NAS\\Share\\SimpleSync）的局域网共享目录。',
  },
  {
    key: 'local_custom',
    region: 'self_hosted',
    category: 'local_dir',
    type: 'local_dir',
    label: '自定义本地目录 / 移动硬盘',
    defaultName: '本地备份目录',
    provider: 'custom',
    hint: '仅桌面端可用：选择本机任意磁盘目录、加密盘（VeraCrypt / BitLocker）、Syncthing 文件夹或外接移动固态硬盘进行离线多副本容灾。',
  },

  // ── 6. 自建同步服务器 (2) ───────────────────────────────────
  {
    key: 'server_https',
    region: 'self_hosted',
    category: 'server_api',
    type: 'server_api',
    label: '自建同步服务（公网 HTTPS）',
    defaultName: '自建同步服务器',
    provider: 'custom',
    server_url: 'https://sync.example.com',
    hint: '连接部署在云服务器或反向代理后的 SimpleSync Server API（支持 Bearer Token 鉴权、4MB 大附件分块续传与服务端原子移动）。',
  },
  {
    key: 'server_lan_docker',
    region: 'self_hosted',
    category: 'server_api',
    type: 'server_api',
    label: '自建同步服务（局域网 Docker）',
    defaultName: '局域网 Docker 同步服务',
    provider: 'nas',
    server_url: 'http://192.168.1.100:8787',
    hint: '连接家庭或办公局域网 NAS / 软路由 Docker 容器运行的 SimpleSync Server API，内网千兆高速同步零公网流量。',
  },
];

function randomShortId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  return Math.random().toString(36).slice(2, 10);
}

/** Look up a preset by exact `key` or fallback `provider` identifier. */
export function findSyncTargetPreset(keyOrProvider: string): SyncTargetPreset | undefined {
  const needle = String(keyOrProvider || '').trim().toLowerCase();
  if (!needle) return undefined;
  return (
    SYNC_TARGET_PRESETS.find((p) => p.key.toLowerCase() === needle) ??
    SYNC_TARGET_PRESETS.find((p) => p.provider.toLowerCase() === needle)
  );
}

/** Whether `local_dir` targets are supported on the given runtime platform. */
export function isLocalDirSupportedOnPlatform(platform: SyncPlatform = 'desktop'): boolean {
  switch (platform) {
    case 'desktop':
    case 'windows':
    case 'electron':
    case 'node':
      return true;
    case 'mobile':
    case 'web':
    case 'ios':
    case 'android':
      return false;
    default:
      return true;
  }
}

/** Filter presets by runtime platform (automatically hiding desktop-only `local_dir` on mobile / web). */
export function filterPresetsByPlatform(
  platform: SyncPlatform = 'desktop',
  presets: readonly SyncTargetPreset[] = SYNC_TARGET_PRESETS,
): SyncTargetPreset[] {
  const allowLocal = isLocalDirSupportedOnPlatform(platform);
  return allowLocal ? [...presets] : presets.filter((p) => p.type !== 'local_dir');
}

/** Human-readable category group title for UI preset pickers. */
export function getSyncPresetGroupLabel(preset: Pick<SyncTargetPreset, 'region' | 'category'>): string {
  if (preset.category === 'webdav') {
    if (preset.region === 'domestic') return '国内 WebDAV';
    if (preset.region === 'international') return '海外 WebDAV';
    return '自建 WebDAV';
  }
  if (preset.category === 's3') return 'S3 对象存储';
  if (preset.category === 'local_dir') return '本地网盘目录';
  return '自建服务器';
}

function expandAppTemplate(raw: string | undefined, safeAppId?: string): string {
  if (!raw) return '';
  const replacement = safeAppId || 'SimpleSync';
  return raw.replace(/\{app_id\}|\{appId\}/g, replacement);
}

/**
 * Construct a fresh `SyncTargetConfig` from a `SyncTargetPreset` (or preset key string).
 * Supports optional `appId` to namespace the target ID and expand `{app_id}` template placeholders if present.
 */
export function buildTargetFromPreset(
  preset: SyncTargetPreset | string,
  appId?: string,
): SyncTargetConfig {
  const resolved = typeof preset === 'string' ? findSyncTargetPreset(preset) : preset;
  if (!resolved) {
    throw new SyncError({
      code: 'INVALID_CONFIG',
      message: `未找到同步预设：${String(preset)}`,
    });
  }

  const safeAppId = appId && appId.trim() ? normalizeAppId(appId) : undefined;
  const idPrefix = safeAppId ? `${safeAppId}_${resolved.key}` : resolved.key;
  const id = `${idPrefix}_${randomShortId()}`;

  const base: SyncTargetConfig = {
    id,
    name: expandAppTemplate(resolved.defaultName, safeAppId) || resolved.defaultName,
    type: resolved.type,
    provider: resolved.provider,
    enabled: true,
    include_in_sync_all: true,
    direction: 'bidirectional',
    privacy_mode: 'plain_vault_enc_auth',
    sync_attachments: true,
    sync_snapshots: true,
  };

  switch (resolved.type) {
    case 'webdav':
      return {
        ...base,
        webdav_url: expandAppTemplate(resolved.webdav_url, safeAppId),
        webdav_user: '',
        webdav_pass: '',
      };
    case 's3':
      return {
        ...base,
        s3_endpoint: expandAppTemplate(resolved.s3_endpoint, safeAppId),
        s3_region: resolved.s3_region ?? 'auto',
        s3_bucket: '',
        s3_prefix: '',
        s3_access_key: '',
        s3_secret_key: '',
        s3_force_path_style: resolved.s3_force_path_style ?? false,
      };
    case 'server_api':
      return {
        ...base,
        server_url: expandAppTemplate(resolved.server_url, safeAppId),
        server_username: '',
        server_token: '',
      };
    case 'local_dir':
      return {
        ...base,
        local_dir: '',
      };
  }
}

function normalizeHttpEndpoint(raw: string, ensureHttps = false): string {
  let trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (ensureHttps && !/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('/')) {
    trimmed = `https://${trimmed}`;
  }
  try {
    const u = new URL(trimmed);
    const cleanPath = u.pathname.replace(/\/+$/, '');
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${cleanPath}`;
  } catch {
    return trimmed;
  }
}

/**
 * Produce a canonical normalized endpoint key for target comparison, deduplication, and UI display.
 */
export function normalizeTargetEndpoint(
  target: Pick<
    SyncTargetConfig,
    'type' | 'webdav_url' | 's3_endpoint' | 's3_bucket' | 's3_prefix' | 'server_url' | 'local_dir'
  >,
): string {
  switch (target.type) {
    case 'webdav':
      return normalizeHttpEndpoint(target.webdav_url || '');
    case 's3': {
      const ep = normalizeHttpEndpoint(target.s3_endpoint || '', true);
      const bucket = String(target.s3_bucket || '').trim();
      const prefix = String(target.s3_prefix || '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\/+|\/+$/g, '');
      if (!ep && !bucket) return '';
      const base = bucket ? `${ep}/${bucket}` : ep;
      return prefix ? `${base}/${prefix}` : base;
    }
    case 'server_api':
      return normalizeHttpEndpoint(target.server_url || '');
    case 'local_dir': {
      const raw = String(target.local_dir || '').trim();
      if (!raw) return '';
      let norm = raw.replace(/\\/g, '/').replace(/\/+$/, '');
      if (/^[A-Za-z]:$/.test(norm)) {
        norm = norm.toLowerCase();
      } else if (/^[A-Za-z]:\//.test(norm)) {
        norm = norm[0].toLowerCase() + norm.slice(1);
      }
      return norm || '/';
    }
    default:
      return '';
  }
}

function hasUnfilledPlaceholder(value: string): boolean {
  return /<[a-z0-9_-]+>/i.test(value);
}

/**
 * Check whether a `SyncTargetConfig` has all required connection & credential fields populated.
 */
export function isTargetConfigured(target: SyncTargetConfig): boolean {
  if (!target || !target.type) return false;
  switch (target.type) {
    case 'webdav': {
      const url = (target.webdav_url || '').trim();
      const user = (target.webdav_user || '').trim();
      const pass = (target.webdav_pass || '').trim();
      return Boolean(url && !hasUnfilledPlaceholder(url) && user && pass);
    }
    case 's3': {
      const ep = (target.s3_endpoint || '').trim();
      const bucket = (target.s3_bucket || '').trim();
      const ak = (target.s3_access_key || '').trim();
      const sk = (target.s3_secret_key || '').trim();
      return Boolean(ep && !hasUnfilledPlaceholder(ep) && bucket && ak && sk);
    }
    case 'server_api': {
      const url = (target.server_url || '').trim();
      const token = (target.server_token || '').trim();
      return Boolean(url && !hasUnfilledPlaceholder(url) && token);
    }
    case 'local_dir': {
      const dir = (target.local_dir || '').trim();
      return Boolean(dir);
    }
    default:
      return false;
  }
}

/**
 * Resolve runnable sync targets for the current platform.
 * - Filters out desktop-only `local_dir` targets on mobile / web platforms.
 * - When `specificTargetId` is omitted (batch / scheduled Sync All): returns enabled, configured targets with `include_in_sync_all !== false`.
 * - When `specificTargetId` is provided (single-target sync): returns that specific target if enabled, configured, and platform-compatible.
 */
export function resolveActiveSyncTargets(
  targets: readonly SyncTargetConfig[],
  platform: SyncPlatform = 'desktop',
  specificTargetId?: string,
): SyncTargetConfig[] {
  const allowLocal = isLocalDirSupportedOnPlatform(platform);
  return targets.filter((t) => {
    if (!allowLocal && t.type === 'local_dir') return false;
    if (!t.enabled || !isTargetConfigured(t)) return false;
    if (specificTargetId !== undefined) {
      return t.id === specificTargetId;
    }
    return t.include_in_sync_all !== false;
  });
}

export type OverallSyncHealth = 'unconfigured' | 'idle' | 'ok' | 'cooldown' | 'error';

export interface SyncStatusSummary {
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
export function summarizeSyncStatus(
  targets: readonly SyncTargetConfig[],
  platform: SyncPlatform = 'desktop',
): SyncStatusSummary {
  const allowLocal = isLocalDirSupportedOnPlatform(platform);
  let hiddenLocalDirCount = 0;
  const platformTargets: SyncTargetConfig[] = [];

  for (const t of targets) {
    if (!allowLocal && t.type === 'local_dir') {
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
  let lastSyncedAt: string | undefined;
  let lastErrorMessage: string | undefined;

  for (const t of configuredTargets) {
    if (t.last_status === 'ok') okCount++;
    else if (t.last_status === 'error') {
      errorCount++;
      if (!lastErrorMessage && t.last_message) lastErrorMessage = t.last_message;
    } else if (t.last_status === 'cooldown') {
      cooldownCount++;
      if (!lastErrorMessage && t.last_message) lastErrorMessage = t.last_message;
    }
    if (t.last_synced_at && (!lastSyncedAt || t.last_synced_at > lastSyncedAt)) {
      lastSyncedAt = t.last_synced_at;
    }
  }

  let overallStatus: OverallSyncHealth;
  let label: string;

  if (configuredTargets.length === 0) {
    overallStatus = 'unconfigured';
    label = '未配置同步目标';
  } else if (errorCount > 0) {
    overallStatus = 'error';
    label =
      errorCount === configuredTargets.length
        ? '同步异常'
        : `部分目标异常（${errorCount}/${configuredTargets.length}）`;
  } else if (cooldownCount > 0) {
    overallStatus = 'cooldown';
    label = '限流冷却中';
  } else if (okCount > 0) {
    overallStatus = 'ok';
    label = `已同步（${configuredTargets.length} 个目标）`;
  } else {
    overallStatus = 'idle';
    label = `待同步（${configuredTargets.length} 个目标）`;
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
    lastErrorMessage,
  };
}

/** Localized human-readable label for a `SyncTargetType`. */
export function getSyncTargetTypeLabel(type: SyncTargetType): string {
  switch (type) {
    case 'webdav':
      return 'WebDAV 云盘';
    case 's3':
      return 'S3 对象存储';
    case 'server_api':
      return '自建同步服务';
    case 'local_dir':
      return '本地同步目录';
    default:
      return String(type);
  }
}

/** Localized human-readable label for a `SyncTargetProvider`. */
export function getSyncProviderLabel(provider?: SyncTargetProvider): string {
  switch (provider) {
    case 'jianguoyun':
      return '坚果云';
    case 'alist':
      return 'Alist / OpenList';
    case '123pan':
      return '123云盘';
    case 'pikpak':
      return 'PikPak';
    case 'teracloud':
      return 'InfiniCLOUD';
    case 'koofr':
      return 'Koofr';
    case 'pcloud':
      return 'pCloud';
    case 'box':
      return 'Box';
    case 'yandex':
      return 'Yandex Disk';
    case 'nextcloud':
      return 'Nextcloud';
    case 'nas':
      return '群晖 / 飞牛 NAS';
    case 'baidu':
      return '百度网盘';
    case 'quark':
      return '夸克网盘';
    case 'onedrive':
      return 'OneDrive';
    case 'icloud':
      return 'iCloud Drive';
    case 'gdrive':
      return 'Google Drive';
    case 'dropbox':
      return 'Dropbox';
    case 'r2':
      return 'Cloudflare R2';
    case 'oss':
      return '阿里云 OSS';
    case 'cos':
      return '腾讯云 COS';
    case 'minio':
      return 'MinIO';
    case 's3':
      return 'AWS S3';
    case 'custom':
    default:
      return '自定义';
  }
}
