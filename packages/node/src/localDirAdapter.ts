import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import {
  SyncError,
  type ISyncStorageAdapter,
  type StorageListEntry,
  type StorageReadResult,
  type StorageTestResult,
  type SyncTargetType,
} from '@simple-sync-kit/core';

export interface LocalDirAdapterOptions {
  targetId?: string;
  targetName?: string;
}

function toSyncError(e: unknown, action: string, targetName?: string): SyncError {
  if (e instanceof SyncError) return e;
  const err = e as NodeJS.ErrnoException;
  const code = err?.code;
  if (code === 'ENOENT') {
    return new SyncError({ code: 'NOT_FOUND', message: `${action}：路径不存在`, targetName });
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new SyncError({ code: 'FORBIDDEN', message: `${action}：没有访问权限`, detail: code, targetName });
  }
  if (code === 'ENOSPC') {
    return new SyncError({ code: 'QUOTA_EXCEEDED', message: `${action}：磁盘空间不足`, detail: code, targetName });
  }
  return new SyncError({
    code: 'UNKNOWN',
    message: `${action}：${err?.message ?? String(e)}`,
    detail: code,
    targetName,
  });
}

function etagOf(st: Stats): string {
  return `W/"${st.size}-${Math.floor(st.mtimeMs)}"`;
}

/** Local directory storage adapter (Electron / Node desktop). */
export class LocalDirAdapter implements ISyncStorageAdapter {
  readonly targetId: string;
  readonly targetType: SyncTargetType = 'local_dir';
  private readonly rootDir: string;
  private readonly targetName?: string;

  constructor(rootDir: string, options: LocalDirAdapterOptions = {}) {
    if (!rootDir || !rootDir.trim()) {
      throw new SyncError({ code: 'INVALID_CONFIG', message: '本地目录路径不能为空', targetName: options.targetName });
    }
    this.rootDir = path.resolve(rootDir.trim());
    this.targetId = options.targetId ?? 'local_dir';
    this.targetName = options.targetName;
  }

  /** Resolve a relative path inside rootDir, rejecting any traversal outside it. */
  private resolveSafe(relPath: string): string {
    const normalized = (relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
    const abs = path.resolve(this.rootDir, normalized);
    const rel = path.relative(this.rootDir, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new SyncError({
        code: 'INVALID_CONFIG',
        message: `非法路径（越出同步根目录）：${relPath}`,
        targetName: this.targetName,
      });
    }
    return abs;
  }

  private toRel(abs: string): string {
    return path.relative(this.rootDir, abs).split(path.sep).join('/');
  }

  async testConnection(): Promise<StorageTestResult> {
    const start = Date.now();
    try {
      if (!existsSync(this.rootDir) || !statSync(this.rootDir).isDirectory()) {
        return { ok: false, latency_ms: Date.now() - start, message: '本地目录不存在', error_code: 'NOT_FOUND' };
      }
      const probe = path.join(this.rootDir, `.tmp_probe_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      writeFileSync(probe, 'ok');
      const back = readFileSync(probe, 'utf8');
      unlinkSync(probe);
      if (back !== 'ok') {
        return { ok: false, latency_ms: Date.now() - start, message: '本地目录读写校验失败', error_code: 'UNKNOWN' };
      }
      return { ok: true, latency_ms: Date.now() - start, message: '本地目录连接正常' };
    } catch (e) {
      const err = toSyncError(e, '本地目录测试', this.targetName);
      return { ok: false, latency_ms: Date.now() - start, message: err.message, error_code: err.code };
    }
  }

  async ensureDir(relDir: string): Promise<void> {
    try {
      mkdirSync(this.resolveSafe(relDir), { recursive: true });
    } catch (e) {
      throw toSyncError(e, '创建目录失败', this.targetName);
    }
  }

  async getFile(relPath: string): Promise<Uint8Array | null> {
    const abs = this.resolveSafe(relPath);
    try {
      const buf = readFileSync(abs);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'EISDIR') return null;
      throw toSyncError(e, '读取文件失败', this.targetName);
    }
  }

  async getFileConditional(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult> {
    const abs = this.resolveSafe(relPath);
    try {
      const st = statSync(abs);
      if (!st.isFile()) return { data: null };
      const etag = etagOf(st);
      if (ifNoneMatch && ifNoneMatch === etag) {
        return { data: null, etag, notModified: true };
      }
      const buf = readFileSync(abs);
      return { data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), etag };
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { data: null };
      throw toSyncError(e, '读取文件失败', this.targetName);
    }
  }

  async putFile(relPath: string, data: Uint8Array, _contentType?: string): Promise<{ etag?: string }> {
    const abs = this.resolveSafe(relPath);
    const tmp = path.join(path.dirname(abs), `.tmp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
    try {
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(tmp, data);
      renameSync(tmp, abs);
      return { etag: etagOf(statSync(abs)) };
    } catch (e) {
      try {
        if (existsSync(tmp)) unlinkSync(tmp);
      } catch {
        /* ignore cleanup failure */
      }
      throw toSyncError(e, '写入文件失败', this.targetName);
    }
  }

  async deleteFile(relPath: string): Promise<void> {
    const abs = this.resolveSafe(relPath);
    try {
      unlinkSync(abs);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw toSyncError(e, '删除文件失败', this.targetName);
    }
  }

  async deleteDir(relDir: string): Promise<void> {
    const abs = this.resolveSafe(relDir);
    if (abs === this.rootDir) return;
    try {
      rmdirSync(abs);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST') return;
      throw toSyncError(e, '删除空目录失败', this.targetName);
    }
  }

  async moveFile(fromRelPath: string, toRelPath: string): Promise<boolean> {
    const from = this.resolveSafe(fromRelPath);
    const to = this.resolveSafe(toRelPath);
    if (!existsSync(from)) return false;
    try {
      mkdirSync(path.dirname(to), { recursive: true });
      renameSync(from, to);
      return true;
    } catch (e) {
      throw toSyncError(e, '移动文件失败', this.targetName);
    }
  }

  async listFiles(relDir = ''): Promise<StorageListEntry[]> {
    const start = this.resolveSafe(relDir);
    const out: StorageListEntry[] = [];
    const walk = (dir: string): void => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return;
        throw toSyncError(e, '列出目录失败', this.targetName);
      }
      for (const ent of entries) {
        if (ent.name.startsWith('.tmp_')) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          out.push({ path: this.toRel(full), isDir: true });
          walk(full);
        } else if (ent.isFile()) {
          const st = statSync(full);
          out.push({
            path: this.toRel(full),
            isDir: false,
            etag: etagOf(st),
            size: st.size,
            lastModified: st.mtime.toISOString(),
          });
        }
      }
    };
    walk(start);
    return out;
  }
}
