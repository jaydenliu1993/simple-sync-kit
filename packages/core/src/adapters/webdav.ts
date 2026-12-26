import { normalizeRelPath } from '../layout';
import {
  SyncError,
  type FetchLike,
  type ISyncStorageAdapter,
  type StorageListEntry,
  type StorageReadResult,
  type StorageTestResult,
  type SyncTargetConfig,
} from '../types';
import {
  fetchWithRateLimitRetry,
  formatHttpStorageError,
  toNetworkError,
  type RateLimitRetryOptions,
} from './errors';

const PROPFIND_ALLPROP_XML =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>';

/**
 * Trim whitespace, strip trailing slashes, and percent-encode any non-ASCII path segments
 * so every derived URL (and HTTP `Destination` header in WebDAV MOVE) is guaranteed pure-ASCII ByteString safe.
 */
export function normalizeWebDavBaseUrl(url: string): string {
  const trimmed = String(url || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const encodedPath = u.pathname
      .split('/')
      .map((seg) => {
        if (!seg) return '';
        try {
          return encodeURIComponent(decodeURIComponent(seg));
        } catch {
          return encodeURIComponent(seg);
        }
      })
      .join('/');
    return `${u.origin}${encodedPath}`.replace(/\/+$/, '');
  } catch {
    return trimmed;
  }
}

export interface BrowserWebDavProxyOptions {
  /** Override detection of whether we are running inside a pure HTTPS browser/PWA (not Electron/Capacitor). */
  isPureBrowserPwa?: boolean;
  /** Override current browser origin (e.g. `https://app.example.com`). */
  origin?: string;
  /** Upstream WebDAV hostnames proxied via same-origin `/dav/*` Worker (default: `['dav.jianguoyun.com']`). */
  proxiedHosts?: readonly string[];
}

function detectPureBrowserPwa(): { active: boolean; origin: string } {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { active: false, origin: '' };
  }
  if (/Electron/i.test(navigator.userAgent)) return { active: false, origin: '' };
  if ((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) {
    return { active: false, origin: '' };
  }
  if (window.location?.protocol !== 'https:') return { active: false, origin: '' };
  return { active: true, origin: window.location.origin };
}

/**
 * In pure browser / iOS Safari HTTPS PWA, transparently route Nutstore WebDAV
 * (`https://dav.jianguoyun.com/dav/*`) through the same-origin Cloudflare Worker `/dav/*` proxy
 * so scanning desktop QR configs works with zero manual edits and zero CORS errors.
 */
export function resolveBrowserWebDavUrl(rawUrl: string, options: BrowserWebDavProxyOptions = {}): string {
  const trimmed = normalizeWebDavBaseUrl(rawUrl);
  if (!trimmed) return trimmed;
  const detected = detectPureBrowserPwa();
  const active = options.isPureBrowserPwa ?? detected.active;
  const origin = (options.origin ?? detected.origin).replace(/\/+$/, '');
  if (!active || !origin) return trimmed;

  const hosts = (options.proxiedHosts ?? ['dav.jianguoyun.com']).map((h) => h.toLowerCase());
  try {
    const u = new URL(trimmed);
    if (hosts.includes(u.hostname.toLowerCase()) && u.pathname.startsWith('/dav/')) {
      const encodedPath = u.pathname
        .split('/')
        .map((seg) => {
          if (!seg) return '';
          try {
            return encodeURIComponent(decodeURIComponent(seg));
          } catch {
            return encodeURIComponent(seg);
          }
        })
        .join('/');
      return `${origin}${encodedPath}`.replace(/\/+$/, '');
    }
  } catch {
    // leave malformed URL untouched
  }
  return trimmed;
}

/** Safely normalize and percent-encode each segment of a relative sync path. */
export function encodeUrlPathSegments(path: string): string {
  const clean = normalizeRelPath(path);
  if (!clean) return '';
  return clean
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/** UTF-8 safe Base64 encoder built on standard TextEncoder + btoa (zero Node Buffer dependency). */
export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export class WebDavAdapter implements ISyncStorageAdapter {
  readonly targetId: string;
  readonly targetType = 'webdav' as const;
  private readonly baseUrl: string;
  private readonly authHeader?: string;
  private readonly name: string;
  private readonly probeDir: string;
  private readonly knownDirs = new Set<string>();

  constructor(
    target: SyncTargetConfig,
    private readonly fetchFn: FetchLike,
    private readonly retry: RateLimitRetryOptions = {},
    proxyOptions?: BrowserWebDavProxyOptions | false,
    probeDir = '',
  ) {
    this.targetId = target.id;
    this.name = target.name;
    this.probeDir = normalizeRelPath(probeDir);
    const rawUrl = target.webdav_url || '';
    this.baseUrl =
      proxyOptions === false
        ? normalizeWebDavBaseUrl(rawUrl)
        : resolveBrowserWebDavUrl(rawUrl, proxyOptions ?? {});
    const user = (target.webdav_user || '').trim();
    const pass = (target.webdav_pass || '').trim();
    if (user || pass) {
      this.authHeader = `Basic ${utf8ToBase64(`${user}:${pass}`)}`;
    }
  }

  private url(rel: string, trailingSlash = false): string {
    const enc = encodeUrlPathSegments(rel);
    const full = enc ? `${this.baseUrl}/${enc}` : this.baseUrl;
    const result = trailingSlash && !full.endsWith('/') ? `${full}/` : full;
    // Guarantee pure-ASCII ByteString even for non-standard relative/custom base URLs
    return /[^\x00-\x7f]/.test(result) ? encodeURI(result) : result;
  }

  private async req(
    rel: string,
    method: string,
    headers: Record<string, string> = {},
    body?: BodyInit,
    trailingSlash = false,
  ): Promise<Response> {
    if (!this.baseUrl) {
      throw new SyncError({
        code: 'INVALID_CONFIG',
        message: `${this.name ? `[${this.name}] ` : ''}WebDAV 服务地址未配置`,
        targetName: this.name,
      });
    }
    const mergedHeaders: Record<string, string> = { ...headers };
    if (this.authHeader) {
      mergedHeaders['Authorization'] = this.authHeader;
    }
    const init: RequestInit = {
      method,
      headers: mergedHeaders,
      credentials: 'omit',
      body,
    };
    try {
      return await fetchWithRateLimitRetry(this.fetchFn, this.url(rel, trailingSlash), init, this.retry);
    } catch (e) {
      throw toNetworkError(e, method, this.name);
    }
  }

  async testConnection(): Promise<StorageTestResult> {
    const start = Date.now();
    const probeName = `.simple-sync-probe-${Date.now().toString(36)}.tmp`;
    const probe = this.probeDir ? `${this.probeDir}/${probeName}` : probeName;
    let autoCreatedDir = false;
    try {
      let put = await this.req(probe, 'PUT', { 'Content-Type': 'text/plain' }, new TextEncoder().encode('ok'));
      if (put.status === 404 || put.status === 409) {
        if (this.probeDir) {
          await this.ensureDir(this.probeDir);
          autoCreatedDir = true;
          put = await this.req(probe, 'PUT', { 'Content-Type': 'text/plain' }, new TextEncoder().encode('ok'));
        } else {
          const mk = await this.req('', 'MKCOL', {}, undefined, true);
          if (mk.ok || mk.status === 201 || mk.status === 405) {
            autoCreatedDir = true;
            put = await this.req(probe, 'PUT', { 'Content-Type': 'text/plain' }, new TextEncoder().encode('ok'));
          }
        }
      }
      if (!put.ok) {
        throw await formatHttpStorageError(put, '写入测试', this.name);
      }
      const del = await this.req(probe, 'DELETE');
      if (!del.ok && del.status !== 404) {
        throw await formatHttpStorageError(del, '删除测试', this.name);
      }
      return {
        ok: true,
        latency_ms: Math.max(0, Date.now() - start),
        message: autoCreatedDir
          ? '连接成功，已自动创建同步子目录并验证读写权限正常'
          : '连接成功，WebDAV 读写权限正常',
      };
    } catch (e) {
      const err = e instanceof SyncError ? e : toNetworkError(e, '连接测试', this.name);
      return {
        ok: false,
        latency_ms: Math.max(0, Date.now() - start),
        message: err.message,
        status: err.status,
        error_code: err.code,
      };
    }
  }

  async ensureDir(relDir: string): Promise<void> {
    const clean = normalizeRelPath(relDir);
    if (!clean) return;
    const parts = clean.split('/');
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (this.knownDirs.has(cur)) continue;
      const resp = await this.req(cur, 'MKCOL', {}, undefined, true);
      // 201 Created / 200 OK = created; 405 Method Not Allowed / 301 / 302 = collection already exists
      if (resp.ok || resp.status === 405 || resp.status === 301 || resp.status === 302) {
        this.knownDirs.add(cur);
        continue;
      }
      throw await formatHttpStorageError(resp, '创建目录', this.name);
    }
  }

  async getFile(relPath: string): Promise<Uint8Array | null> {
    const res = await this.getFileConditional(relPath);
    return res.data;
  }

  async getFileConditional(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult> {
    const clean = normalizeRelPath(relPath);
    const headers: Record<string, string> = {};
    if (ifNoneMatch) {
      headers['If-None-Match'] = ifNoneMatch;
    }
    const resp = await this.req(clean, 'GET', headers);
    if (resp.status === 304) {
      return {
        data: null,
        notModified: true,
        etag: resp.headers?.get?.('ETag') || ifNoneMatch,
      };
    }
    if (resp.status === 404) {
      return { data: null };
    }
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, '读取文件', this.name);
    }
    const data = new Uint8Array(await resp.arrayBuffer());
    return {
      data,
      etag: resp.headers?.get?.('ETag') || undefined,
    };
  }

  async putFile(
    relPath: string,
    data: Uint8Array,
    contentType = 'application/octet-stream',
  ): Promise<{ etag?: string }> {
    const clean = normalizeRelPath(relPath);
    const idx = clean.lastIndexOf('/');
    if (idx > 0) {
      await this.ensureDir(clean.slice(0, idx));
    }
    let resp = await this.req(clean, 'PUT', { 'Content-Type': contentType }, data as BodyInit);
    if (resp.status === 404 || resp.status === 409) {
      const mk = await this.req('', 'MKCOL', {}, undefined, true);
      if (mk.ok || mk.status === 201 || mk.status === 405) {
        if (idx > 0) await this.ensureDir(clean.slice(0, idx));
        resp = await this.req(clean, 'PUT', { 'Content-Type': contentType }, data as BodyInit);
      }
    }
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, '写入文件', this.name);
    }
    return { etag: resp.headers?.get?.('ETag') || undefined };
  }

  async deleteFile(relPath: string): Promise<void> {
    const clean = normalizeRelPath(relPath);
    const resp = await this.req(clean, 'DELETE');
    if (!resp.ok && resp.status !== 404) {
      throw await formatHttpStorageError(resp, '删除文件', this.name);
    }
  }

  async deleteDir(relDir: string, options?: { verifiedNoFiles?: boolean }): Promise<void> {
    const dir = normalizeRelPath(relDir);
    if (!dir) return;
    // RFC 4918 DELETE on a collection is recursive, so require either an explicit empty check or caller-verified 0 files.
    if (!options?.verifiedNoFiles) {
      const entries = await this.listFiles(dir);
      if (entries.length > 0) return;
    }
    const resp = await this.req(dir, 'DELETE', {}, undefined, true);
    if (resp.ok || resp.status === 404 || resp.status === 405 || resp.status === 409) {
      this.knownDirs.delete(dir);
      for (const known of [...this.knownDirs]) {
        if (known.startsWith(`${dir}/`)) this.knownDirs.delete(known);
      }
      return;
    }
    throw await formatHttpStorageError(resp, '删除空目录', this.name);
  }

  async moveFile(fromRelPath: string, toRelPath: string): Promise<boolean> {
    const from = normalizeRelPath(fromRelPath);
    const to = normalizeRelPath(toRelPath);
    if (from === to) return true;
    const idx = to.lastIndexOf('/');
    if (idx > 0) {
      await this.ensureDir(to.slice(0, idx));
    }
    const resp = await this.req(from, 'MOVE', {
      Destination: this.url(to),
      Overwrite: 'T',
    });
    if (resp.ok) return true;
    if (resp.status === 404 || resp.status === 405 || resp.status === 501 || resp.status === 502) {
      return false;
    }
    throw await formatHttpStorageError(resp, '移动文件', this.name);
  }

  async listFiles(relDir = ''): Promise<StorageListEntry[]> {
    const dir = normalizeRelPath(relDir);
    const resp = await this.req(
      dir,
      'PROPFIND',
      { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      PROPFIND_ALLPROP_XML,
      true,
    );
    if (resp.status === 404) return [];
    if (!resp.ok && resp.status !== 207) {
      throw await formatHttpStorageError(resp, '列出目录', this.name);
    }
    const xml = await resp.text();
    return parsePropfind(xml, this.baseUrl, dir);
  }
}

function pickTag(block: string, tag: string): string | undefined {
  const m = block.match(new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, 'i'));
  return m ? m[1].trim() : undefined;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function extractBasePath(baseUrl: string): string {
  try {
    return safeDecode(new URL(baseUrl).pathname).replace(/\/+$/, '');
  } catch {
    if (baseUrl.startsWith('/')) {
      return safeDecode(baseUrl.split(/[?#]/)[0]).replace(/\/+$/, '');
    }
    return '';
  }
}

/** Lightweight platform-agnostic WebDAV PROPFIND (Depth: 1) XML parser. */
export function parsePropfind(xml: string, baseUrl: string, relDir = ''): StorageListEntry[] {
  const out: StorageListEntry[] = [];
  const basePath = extractBasePath(baseUrl);
  const self = normalizeRelPath(relDir);
  const responseRe = /<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi;

  interface RawPropItem {
    decodedPath: string;
    hadTrailingSlash: boolean;
    block: string;
  }
  const rawItems: RawPropItem[] = [];
  let match: RegExpExecArray | null;
  while ((match = responseRe.exec(xml)) !== null) {
    const block = match[1];
    const hrefRaw = pickTag(block, 'href');
    if (!hrefRaw) continue;
    let pathname = hrefRaw.replace(/&amp;/g, '&').trim();
    if (/^https?:\/\//i.test(pathname)) {
      try {
        pathname = new URL(pathname).pathname;
      } catch {
        /* keep raw */
      }
    }
    const decoded = safeDecode(pathname);
    rawItems.push({
      decodedPath: decoded,
      hadTrailingSlash: /\/$/.test(decoded) && decoded !== '/',
      block,
    });
  }

  // Fallback root prefix detection when upstream behind a path-rewriting proxy returns its own DAV root path
  let effectiveBase = basePath;
  if (rawItems.length > 0) {
    const matchesConfiguredBase =
      Boolean(basePath) &&
      rawItems.some(
        ({ decodedPath }) =>
          decodedPath === basePath ||
          decodedPath === `${basePath}/` ||
          decodedPath.startsWith(`${basePath}/`),
      );
    if (!matchesConfiguredBase && rawItems[0]) {
      const firstClean = rawItems[0].decodedPath.replace(/\/+$/, '');
      if (self && firstClean.endsWith(`/${self}`)) {
        const candidate = firstClean.slice(0, firstClean.length - self.length - 1);
        if (rawItems.every((it) => it.decodedPath === candidate || it.decodedPath.startsWith(`${candidate}/`))) {
          effectiveBase = candidate;
        }
      } else if (!self && firstClean && rawItems.every((it) => it.decodedPath === firstClean || it.decodedPath.startsWith(`${firstClean}/`))) {
        effectiveBase = firstClean;
      }
    }
  }

  const seen = new Set<string>();
  for (const item of rawItems) {
    let rel = item.decodedPath;
    if (effectiveBase) {
      if (rel === effectiveBase || rel === `${effectiveBase}/`) {
        rel = '';
      } else if (rel.startsWith(`${effectiveBase}/`)) {
        rel = rel.slice(effectiveBase.length + 1);
      }
    }
    let path: string;
    try {
      path = normalizeRelPath(rel);
    } catch {
      continue;
    }
    if (!path || path === self || seen.has(path)) continue;
    seen.add(path);

    const resourceType = pickTag(item.block, 'resourcetype');
    const isDir =
      /<(?:[\w-]+:)?collection\b/i.test(resourceType ?? item.block) || item.hadTrailingSlash;
    const etag = pickTag(item.block, 'getetag')?.replace(/&quot;/g, '"');
    const sizeStr = pickTag(item.block, 'getcontentlength');
    out.push({
      path,
      isDir,
      etag: etag || undefined,
      size: sizeStr && /^\d+$/.test(sizeStr) ? Number(sizeStr) : undefined,
      lastModified: pickTag(item.block, 'getlastmodified') || undefined,
    });
  }
  return out;
}
