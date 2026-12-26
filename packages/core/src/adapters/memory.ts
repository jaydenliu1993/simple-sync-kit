import { normalizeRelPath } from '../layout';
import {
  SyncError,
  type ISyncStorageAdapter,
  type StorageListEntry,
  type StorageReadResult,
  type StorageTestResult,
  type SyncErrorCode,
  type SyncTargetType,
} from '../types';

export type MemoryFaultKind = 401 | 403 | 404 | 429 | 503 | 507 | 'network';

export type MemoryFaultOp = 'put' | 'get' | 'delete' | 'move' | 'list' | 'ensureDir' | 'test' | '*';

export interface MemoryFault {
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

export interface MemoryStats {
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

const FAULT_META: Record<Exclude<MemoryFaultKind, 'network'>, { code: SyncErrorCode; retryable: boolean; msg: string }> =
  {
    401: { code: 'AUTH_FAILED', retryable: false, msg: '认证失败' },
    403: { code: 'FORBIDDEN', retryable: false, msg: '无访问权限' },
    404: { code: 'NOT_FOUND', retryable: false, msg: '目标路径不存在' },
    429: { code: 'RATE_LIMITED', retryable: true, msg: '请求过于频繁触发限流' },
    503: { code: 'RATE_LIMITED', retryable: true, msg: '服务暂时不可用或触发限流' },
    507: { code: 'QUOTA_EXCEEDED', retryable: false, msg: '云端存储空间配额不足' },
  };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Full in-memory ISyncStorageAdapter implementation for deterministic automated testing.
 * Supports ETag / If-None-Match 304, configurable server-side MOVE support, directory listing,
 * operation counters (`stats`), and fault injection (`injectFault`) for 401/403/429/503/507 and mid-sync network drops.
 */
export class MemoryStorageAdapter implements ISyncStorageAdapter {
  readonly targetType: SyncTargetType;
  readonly files = new Map<string, MemoryEntry>();
  readonly dirs = new Set<string>();
  readonly stats: MemoryStats = {
    puts: 0,
    gets: 0,
    deletes: 0,
    moves: 0,
    lists: 0,
    ensureDirs: 0,
    tests: 0,
    notModified: 0,
  };
  supportsMove: boolean;
  private faults: Array<MemoryFault & { remaining: number; skip: number }> = [];
  private counter = 0;

  constructor(
    public readonly targetId: string = 'memory',
    options: { supportsMove?: boolean; targetType?: SyncTargetType } = {},
  ) {
    this.supportsMove = options.supportsMove ?? true;
    this.targetType = options.targetType ?? 'webdav';
  }

  injectFault(fault: MemoryFault): void {
    this.faults.push({
      ...fault,
      remaining: fault.times ?? 1,
      skip: fault.after ?? 0,
    });
  }

  clearFaults(): void {
    this.faults = [];
  }

  resetStats(): void {
    for (const k of Object.keys(this.stats) as Array<keyof MemoryStats>) {
      this.stats[k] = 0;
    }
  }

  private registerParentDirs(cleanRelPath: string): void {
    const idx = cleanRelPath.lastIndexOf('/');
    if (idx <= 0) return;
    let cur = '';
    for (const part of cleanRelPath.slice(0, idx).split('/')) {
      cur = cur ? `${cur}/${part}` : part;
      this.dirs.add(cur);
    }
  }

  private checkFault(op: Exclude<MemoryFaultOp, '*'>, rel = ''): void {
    const normRel = rel ? normalizeRelPath(rel) : '';
    for (const f of this.faults) {
      if (f.remaining <= 0) continue;
      if (f.op && f.op !== '*' && f.op !== op) continue;
      if (f.pathPrefix !== undefined) {
        const normPrefix = normalizeRelPath(f.pathPrefix);
        if (!normRel.startsWith(normPrefix)) continue;
      }
      if (f.skip > 0) {
        f.skip--;
        continue;
      }
      f.remaining--;
      if (f.kind === 'network') {
        throw new SyncError({
          code: 'NETWORK_ERROR',
          message: `[${this.targetId}] 网络连接中断`,
          retryable: true,
          targetName: this.targetId,
        });
      }
      const meta = FAULT_META[f.kind];
      throw new SyncError({
        code: meta.code,
        message: `[${this.targetId}] ${meta.msg}（HTTP ${f.kind}）`,
        status: f.kind,
        retryable: meta.retryable,
        targetName: this.targetId,
      });
    }
  }

  private nextEtag(): string {
    return `"mem-${++this.counter}"`;
  }

  async testConnection(): Promise<StorageTestResult> {
    this.stats.tests++;
    try {
      this.checkFault('test');
      return { ok: true, latency_ms: 0, message: '内存存储连接正常' };
    } catch (e) {
      const err = e as SyncError;
      return {
        ok: false,
        latency_ms: 0,
        message: err.message,
        status: err.status,
        error_code: err.code,
      };
    }
  }

  async ensureDir(relDir: string): Promise<void> {
    this.stats.ensureDirs++;
    const clean = normalizeRelPath(relDir);
    this.checkFault('ensureDir', clean);
    let cur = '';
    for (const part of clean.split('/').filter(Boolean)) {
      cur = cur ? `${cur}/${part}` : part;
      this.dirs.add(cur);
    }
  }

  async getFile(relPath: string): Promise<Uint8Array | null> {
    const res = await this.getFileConditional(relPath);
    return res.data;
  }

  async getFileConditional(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult> {
    this.stats.gets++;
    const clean = normalizeRelPath(relPath);
    this.checkFault('get', clean);
    const entry = this.files.get(clean);
    if (!entry) return { data: null };
    if (ifNoneMatch && ifNoneMatch === entry.etag) {
      this.stats.notModified++;
      return { data: null, notModified: true, etag: entry.etag };
    }
    return { data: entry.data.slice(), etag: entry.etag };
  }

  async putFile(relPath: string, data: Uint8Array, contentType?: string): Promise<{ etag?: string }> {
    this.stats.puts++;
    const clean = normalizeRelPath(relPath);
    this.checkFault('put', clean);
    this.registerParentDirs(clean);
    const etag = this.nextEtag();
    this.files.set(clean, {
      data: data.slice(),
      etag,
      contentType,
      lastModified: new Date().toUTCString(),
    });
    return { etag };
  }

  async deleteFile(relPath: string): Promise<void> {
    this.stats.deletes++;
    const clean = normalizeRelPath(relPath);
    this.checkFault('delete', clean);
    this.files.delete(clean);
  }

  async deleteDir(relDir: string, options?: { verifiedNoFiles?: boolean }): Promise<void> {
    const dir = normalizeRelPath(relDir);
    if (!dir) return;
    const prefix = `${dir}/`;
    for (const f of this.files.keys()) {
      if (f.startsWith(prefix)) return;
    }
    if (options?.verifiedNoFiles) {
      for (const d of [...this.dirs]) {
        if (d === dir || d.startsWith(prefix)) this.dirs.delete(d);
      }
      return;
    }
    for (const d of this.dirs) {
      if (d !== dir && d.startsWith(prefix)) return;
    }
    this.dirs.delete(dir);
  }

  async moveFile(fromRelPath: string, toRelPath: string): Promise<boolean> {
    const from = normalizeRelPath(fromRelPath);
    const to = normalizeRelPath(toRelPath);
    this.checkFault('move', from);
    if (!this.supportsMove) return false;
    const entry = this.files.get(from);
    if (!entry) return false;
    this.stats.moves++;
    if (from === to) return true;
    this.registerParentDirs(to);
    this.files.delete(from);
    this.files.set(to, {
      ...entry,
      etag: this.nextEtag(),
      lastModified: new Date().toUTCString(),
    });
    return true;
  }

  async listFiles(relDir = ''): Promise<StorageListEntry[]> {
    this.stats.lists++;
    const dir = normalizeRelPath(relDir);
    this.checkFault('list', dir);
    const prefix = dir ? `${dir}/` : '';
    const out = new Map<string, StorageListEntry>();

    for (const [p, entry] of this.files) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (!rest) continue;
      const slashIdx = rest.indexOf('/');
      if (slashIdx < 0) {
        out.set(p, {
          path: p,
          isDir: false,
          etag: entry.etag,
          size: entry.data.byteLength,
          lastModified: entry.lastModified,
        });
      } else {
        const subDir = prefix + rest.slice(0, slashIdx);
        if (!out.has(subDir)) {
          out.set(subDir, { path: subDir, isDir: true });
        }
      }
    }

    for (const d of this.dirs) {
      if (!d.startsWith(prefix) || d === dir) continue;
      const rest = d.slice(prefix.length);
      if (rest && !rest.includes('/') && !out.has(d)) {
        out.set(d, { path: d, isDir: true });
      }
    }

    return [...out.values()];
  }

  // Convenience helpers for clean test setup and assertions (do not affect stats unless via adapter methods)
  hasFile(relPath: string): boolean {
    return this.files.has(normalizeRelPath(relPath));
  }

  listAllFilePaths(): string[] {
    return [...this.files.keys()].sort();
  }

  seedText(relPath: string, content: string): void {
    const clean = normalizeRelPath(relPath);
    this.registerParentDirs(clean);
    this.files.set(clean, {
      data: textEncoder.encode(content),
      etag: this.nextEtag(),
      contentType: 'text/plain; charset=utf-8',
      lastModified: new Date().toUTCString(),
    });
  }

  seedJson(relPath: string, value: unknown): void {
    this.seedText(relPath, JSON.stringify(value, null, 2));
  }

  readTextDirect(relPath: string): string | null {
    const entry = this.files.get(normalizeRelPath(relPath));
    return entry ? textDecoder.decode(entry.data) : null;
  }

  readJsonDirect<T = unknown>(relPath: string): T | null {
    const raw = this.readTextDirect(relPath);
    return raw !== null ? (JSON.parse(raw) as T) : null;
  }
}
