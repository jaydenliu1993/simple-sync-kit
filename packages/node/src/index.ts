import type {
  CreateAdapterOptions,
  FetchLike,
  ISyncStorageAdapter,
  SyncTargetConfig,
} from '@simple-sync-kit/core';
import { SyncError, createCoreStorageAdapter, normalizeTargetRootForApp } from '@simple-sync-kit/core';
import { createDirectChinaWebDavFetch, type DirectChinaWebDavFetchOptions } from './directFetch';
import { LocalDirAdapter } from './localDirAdapter';

export { SIMPLE_SYNC_KIT_VERSION } from '@simple-sync-kit/core';
export * from './localDirAdapter';
export * from './directFetch';
export * from './snapshot';

export interface NodeStorageAdapterOptions extends CreateAdapterOptions {
  /** Options for the direct-China smart fetch (ignored when `fetchFn` is provided). */
  directFetch?: DirectChinaWebDavFetchOptions;
  /** Fully custom fetch; skips the smart direct-connect wrapper. */
  fetchFn?: FetchLike;
}

/** Create a storage adapter for desktop: local_dir natively, others via core with direct-China fetch. */
export function createNodeStorageAdapter(
  target: SyncTargetConfig,
  options: NodeStorageAdapterOptions = {},
): ISyncStorageAdapter {
  const effectiveTarget = options.appId ? normalizeTargetRootForApp(target, options.appId) : target;
  if (effectiveTarget.type === 'local_dir') {
    const dir = effectiveTarget.local_dir?.trim();
    if (!dir) {
      throw new SyncError({
        code: 'INVALID_CONFIG',
        message: `${effectiveTarget.name ? `[${effectiveTarget.name}] ` : ''}Local directory path is not configured`,
        targetName: effectiveTarget.name,
      });
    }
    return new LocalDirAdapter(dir, { targetId: effectiveTarget.id, targetName: effectiveTarget.name });
  }
  const { directFetch, fetchFn, ...coreOptions } = options;
  const fetchImpl = fetchFn ?? createDirectChinaWebDavFetch(directFetch);
  return createCoreStorageAdapter(effectiveTarget, fetchImpl, coreOptions);
}
