import type {
  CreateAdapterOptions,
  FetchLike,
  ISyncStorageAdapter,
  SyncTargetConfig,
} from '@simple-sync-kit/core';
import { SyncError, createCoreStorageAdapter } from '@simple-sync-kit/core';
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
  if (target.type === 'local_dir') {
    const dir = target.local_dir?.trim();
    if (!dir) {
      throw new SyncError({
        code: 'INVALID_CONFIG',
        message: `${target.name ? `[${target.name}] ` : ''}Local directory path is not configured`,
        targetName: target.name,
      });
    }
    return new LocalDirAdapter(dir, { targetId: target.id, targetName: target.name });
  }
  const { directFetch, fetchFn, ...coreOptions } = options;
  const fetchImpl = fetchFn ?? createDirectChinaWebDavFetch(directFetch);
  return createCoreStorageAdapter(target, fetchImpl, coreOptions);
}
