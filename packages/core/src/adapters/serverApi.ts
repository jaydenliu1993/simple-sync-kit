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

export const SERVER_API_CHUNK_SIZE = 4 * 1024 * 1024;

interface PendingChunkSession {
  uploadId: string;
  nextChunkIndex: number;
  totalChunks: number;
}

function fingerprintBytes(data: Uint8Array): string {
  const len = data.byteLength;
  if (len === 0) return '0:0';
  const head = data[0];
  const mid = data[len >> 1];
  const tail = data[len - 1];
  return `${len}:${head}-${mid}-${tail}`;
}

function generateUploadId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint8Array(8);
    crypto.getRandomValues(buf);
    let hex = '';
    for (let i = 0; i < buf.length; i++) {
      hex += buf[i].toString(16).padStart(2, '0');
    }
    return `${Date.now().toString(36)}_${hex}`;
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export class ServerApiAdapter implements ISyncStorageAdapter {
  readonly targetId: string;
  readonly targetType = 'server_api' as const;
  private readonly name: string;
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly pendingSessions = new Map<string, PendingChunkSession>();

  constructor(
    target: SyncTargetConfig,
    private readonly fetchFn: FetchLike,
    private readonly retry: RateLimitRetryOptions = {},
    private readonly chunkSize: number = SERVER_API_CHUNK_SIZE,
  ) {
    this.targetId = target.id;
    this.name = target.name;
    this.baseUrl = (target.server_url || '').trim().replace(/\/+$/, '');
    this.token = (target.server_token || '').trim();
  }

  private async req(
    path: string,
    init: RequestInit & { headers?: Record<string, string> } = {},
    actionLabel = '请求',
  ): Promise<Response> {
    if (!this.baseUrl) {
      throw new SyncError({
        code: 'INVALID_CONFIG',
        message: `${this.name ? `[${this.name}] ` : ''}自建同步服务器地址未配置`,
        targetName: this.name,
      });
    }
    const headers: Record<string, string> = { ...(init.headers || {}) };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    try {
      return await fetchWithRateLimitRetry(
        this.fetchFn,
        `${this.baseUrl}${path}`,
        { ...init, headers, credentials: 'omit' },
        this.retry,
      );
    } catch (e) {
      throw toNetworkError(e, actionLabel, this.name);
    }
  }

  private fileUrl(rel: string, endpoint = '/v1/files'): string {
    return `${endpoint}?path=${encodeURIComponent(normalizeRelPath(rel))}`;
  }

  async testConnection(): Promise<StorageTestResult> {
    const start = Date.now();
    try {
      const resp = await this.req('/v1/health', { method: 'GET' }, '健康检查');
      if (!resp.ok) {
        throw await formatHttpStorageError(resp, '健康检查', this.name);
      }
      return {
        ok: true,
        latency_ms: Math.max(0, Date.now() - start),
        message: '自建同步服务器连接成功',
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

  async ensureDir(_relDir: string): Promise<void> {
    /* Server creates parent directories automatically on file write */
  }

  async getFile(relPath: string): Promise<Uint8Array | null> {
    const res = await this.getFileConditional(relPath);
    return res.data;
  }

  async getFileConditional(relPath: string, ifNoneMatch?: string): Promise<StorageReadResult> {
    const headers: Record<string, string> = {};
    if (ifNoneMatch) {
      headers['If-None-Match'] = ifNoneMatch;
    }
    const resp = await this.req(this.fileUrl(relPath), { method: 'GET', headers }, '读取文件');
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
    return {
      data: new Uint8Array(await resp.arrayBuffer()),
      etag: resp.headers?.get?.('ETag') || undefined,
    };
  }

  async putFile(
    relPath: string,
    data: Uint8Array,
    contentType = 'application/octet-stream',
  ): Promise<{ etag?: string }> {
    const clean = normalizeRelPath(relPath);
    if (data.byteLength <= this.chunkSize) {
      const resp = await this.req(
        this.fileUrl(clean),
        {
          method: 'PUT',
          headers: { 'Content-Type': contentType },
          body: data as BodyInit,
        },
        '写入文件',
      );
      if (!resp.ok) {
        throw await formatHttpStorageError(resp, '写入文件', this.name);
      }
      return { etag: resp.headers?.get?.('ETag') || undefined };
    }

    const total = Math.ceil(data.byteLength / this.chunkSize);
    const sessionKey = `${clean}::${fingerprintBytes(data)}`;
    let session = this.pendingSessions.get(sessionKey);
    if (!session || session.totalChunks !== total) {
      session = {
        uploadId: generateUploadId(),
        nextChunkIndex: 0,
        totalChunks: total,
      };
      this.pendingSessions.set(sessionKey, session);
    }

    let etag: string | undefined;
    for (let i = session.nextChunkIndex; i < total; i++) {
      const startOffset = i * this.chunkSize;
      const endOffset = Math.min(data.byteLength, (i + 1) * this.chunkSize);
      const part = data.subarray(startOffset, endOffset);
      const chunkUrl =
        `${this.fileUrl(clean, '/v1/files/chunk')}` +
        `&upload_id=${encodeURIComponent(session.uploadId)}` +
        `&index=${i}&total=${total}`;
      const resp = await this.req(
        chunkUrl,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Upload-Content-Type': contentType,
            'X-Chunk-Index': String(i),
            'X-Chunk-Total': String(total),
            'X-Total-Size': String(data.byteLength),
          },
          body: part as BodyInit,
        },
        `分块上传(${i + 1}/${total})`,
      );
      if (!resp.ok) {
        if (resp.status === 404 || resp.status === 410 || resp.status === 400) {
          this.pendingSessions.delete(sessionKey);
        }
        throw await formatHttpStorageError(resp, `分块上传(${i + 1}/${total})`, this.name);
      }
      session.nextChunkIndex = i + 1;
      if (i === total - 1) {
        etag = resp.headers?.get?.('ETag') || undefined;
        if (!etag && resp.headers?.get?.('Content-Type')?.includes('application/json')) {
          try {
            const payload = (await resp.json()) as { etag?: string };
            if (payload?.etag) etag = payload.etag;
          } catch {
            /* ignore optional JSON body */
          }
        }
      }
    }
    this.pendingSessions.delete(sessionKey);
    return { etag };
  }

  async deleteFile(relPath: string): Promise<void> {
    const resp = await this.req(this.fileUrl(relPath), { method: 'DELETE' }, '删除文件');
    if (!resp.ok && resp.status !== 404) {
      throw await formatHttpStorageError(resp, '删除文件', this.name);
    }
  }

  async moveFile(fromRelPath: string, toRelPath: string): Promise<boolean> {
    const from = normalizeRelPath(fromRelPath);
    const to = normalizeRelPath(toRelPath);
    if (from === to) return true;
    const resp = await this.req(
      '/v1/files/move',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to }),
      },
      '移动文件',
    );
    if (resp.ok) return true;
    if (resp.status === 404 || resp.status === 405 || resp.status === 501) {
      return false;
    }
    throw await formatHttpStorageError(resp, '移动文件', this.name);
  }

  async listFiles(relDir = ''): Promise<StorageListEntry[]> {
    const clean = normalizeRelPath(relDir);
    const resp = await this.req(
      `/v1/files?list=1&path=${encodeURIComponent(clean)}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      '列出目录',
    );
    if (resp.status === 404) return [];
    if (!resp.ok) {
      throw await formatHttpStorageError(resp, '列出目录', this.name);
    }
    const json = (await resp.json()) as { files?: StorageListEntry[] } | StorageListEntry[];
    return Array.isArray(json) ? json : json.files || [];
  }
}
