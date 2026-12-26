import { normalizeAppId, normalizeTargetRootForApp } from '../layout';
import { SyncError, type FetchLike, type ISyncStorageAdapter, type SyncTargetConfig } from '../types';
import type { RateLimitRetryOptions } from './errors';
import { WebDavAdapter } from './webdav';
import { S3CompatibleAdapter } from './s3';
import { ServerApiAdapter } from './serverApi';

export * from './errors';
export * from './webdav';
export * from './s3';
export * from './serverApi';
export * from './memory';

export interface CreateAdapterOptions {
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
export function createCoreStorageAdapter(
  target: SyncTargetConfig,
  fetchFn?: FetchLike,
  options: CreateAdapterOptions = {},
): ISyncStorageAdapter {
  const resolvedFetch: FetchLike | undefined =
    fetchFn ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);
  if (!resolvedFetch) {
    throw new SyncError({
      code: 'INVALID_CONFIG',
      message: `${target.name ? `[${target.name}] ` : ''}未提供可用的 fetch 实现`,
      targetName: target.name,
    });
  }

  const effectiveTarget = options.appId ? normalizeTargetRootForApp(target, options.appId) : target;
  const probeDir = options.appId ? normalizeAppId(options.appId) : '';

  switch (effectiveTarget.type) {
    case 'webdav':
      return new WebDavAdapter(effectiveTarget, resolvedFetch, options.retry, undefined, probeDir);
    case 's3':
      return new S3CompatibleAdapter(effectiveTarget, resolvedFetch, options.retry, options.now);
    case 'server_api':
      return new ServerApiAdapter(effectiveTarget, resolvedFetch, options.retry, options.serverChunkSize);
    default:
      throw new SyncError({
        code: 'INVALID_CONFIG',
        message: `${effectiveTarget.name ? `[${effectiveTarget.name}] ` : ''}核心层不支持的存储类型：${effectiveTarget.type}（本地目录请使用 @simple-sync-kit/node 适配器）`,
        targetName: effectiveTarget.name,
      });
  }
}
