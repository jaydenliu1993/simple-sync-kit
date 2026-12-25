import { useCallback, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_SYNC_POLICY,
  SimpleSyncMigrator,
  SyncError,
  buildTargetFromPreset,
  createCoreStorageAdapter,
  filterPresetsByPlatform,
  type CleanupResult,
  type FetchLike,
  type ISyncStorageAdapter,
  type StorageTestResult,
  type SyncPolicyConfig,
  type SyncTargetConfig,
  type SyncTargetPreset,
} from '@simple-sync-kit/core';

export interface SyncTargetsSnapshot {
  targets: SyncTargetConfig[];
  policy: SyncPolicyConfig;
}

export interface UseSyncTargetsOptions {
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

export interface UseSyncTargetsResult {
  targets: SyncTargetConfig[];
  policy: SyncPolicyConfig;
  presets: SyncTargetPreset[];
  testingTargetId: string | null;
  testResults: Record<string, StorageTestResult>;
  addTargetFromPreset: (presetKey: string, appId?: string) => SyncTargetConfig;
  addCustomTarget: (target: SyncTargetConfig) => SyncTargetConfig;
  updateTarget: (id: string, patch: Partial<SyncTargetConfig>) => void;
  removeTarget: (id: string) => void;
  toggleTarget: (id: string, enabled: boolean) => void;
  updatePolicy: (patch: Partial<SyncPolicyConfig>) => void;
  testTargetConnection: (target: SyncTargetConfig) => Promise<StorageTestResult>;
  cleanupLegacyLayout: (target: SyncTargetConfig, force?: boolean) => Promise<CleanupResult>;
}

function toFailure(e: unknown): StorageTestResult {
  if (e instanceof SyncError) {
    return { ok: false, latency_ms: 0, message: e.message, status: e.status, error_code: e.code };
  }
  return { ok: false, latency_ms: 0, message: e instanceof Error ? e.message : String(e), error_code: 'UNKNOWN' };
}

export function useSyncTargets(options: UseSyncTargetsOptions = {}): UseSyncTargetsResult {
  const { appId, platform = 'desktop', onChange, adapterFactory, fetchFn } = options;
  const targetsControlled = options.targets !== undefined;
  const policyControlled = options.policy !== undefined;

  const [innerTargets, setInnerTargets] = useState<SyncTargetConfig[]>(() => options.defaultTargets ?? []);
  const [innerPolicy, setInnerPolicy] = useState<SyncPolicyConfig>(() => ({
    ...DEFAULT_SYNC_POLICY,
    ...(options.defaultPolicy ?? {}),
  }));
  // Synchronous optimistic mirror for controlled mode so async host persistence (Electron IPC / IndexedDB)
  // NEVER stalls controlled inputs or jumps cursor position on keystrokes.
  const [optimisticTargets, setOptimisticTargets] = useState<{ baseRef: SyncTargetConfig[] | undefined; value: SyncTargetConfig[] } | null>(null);
  const [optimisticPolicy, setOptimisticPolicy] = useState<{ baseRef: SyncPolicyConfig | undefined; value: SyncPolicyConfig } | null>(null);
  const [testingTargetId, setTestingTargetId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, StorageTestResult>>({});

  const targets = targetsControlled
    ? optimisticTargets && optimisticTargets.baseRef === options.targets
      ? optimisticTargets.value
      : (options.targets as SyncTargetConfig[])
    : innerTargets;
  const policy = policyControlled
    ? optimisticPolicy && optimisticPolicy.baseRef === options.policy
      ? optimisticPolicy.value
      : (options.policy as SyncPolicyConfig)
    : innerPolicy;

  // Always-latest mirrors so several mutations in the same tick compose correctly.
  const targetsRef = useRef(targets);
  const policyRef = useRef(policy);
  const controlledTargetsPropRef = useRef(options.targets);
  const controlledPolicyPropRef = useRef(options.policy);
  targetsRef.current = targets;
  policyRef.current = policy;
  controlledTargetsPropRef.current = options.targets;
  controlledPolicyPropRef.current = options.policy;
  const latest = useRef({ onChange, adapterFactory, fetchFn, appId });
  latest.current = { onChange, adapterFactory, fetchFn, appId };

  const commitTargets = useCallback(
    (next: SyncTargetConfig[]) => {
      targetsRef.current = next;
      if (targetsControlled) {
        setOptimisticTargets({ baseRef: controlledTargetsPropRef.current, value: next });
      } else {
        setInnerTargets(next);
      }
      latest.current.onChange?.({ targets: next, policy: policyRef.current });
    },
    [targetsControlled],
  );

  const commitPolicy = useCallback(
    (next: SyncPolicyConfig) => {
      policyRef.current = next;
      if (policyControlled) {
        setOptimisticPolicy({ baseRef: controlledPolicyPropRef.current, value: next });
      } else {
        setInnerPolicy(next);
      }
      latest.current.onChange?.({ targets: targetsRef.current, policy: next });
    },
    [policyControlled],
  );

  const presets = useMemo(() => filterPresetsByPlatform(platform), [platform]);

  const addCustomTarget = useCallback(
    (target: SyncTargetConfig) => {
      const next = { ...target };
      commitTargets([...targetsRef.current, next]);
      return next;
    },
    [commitTargets],
  );

  const addTargetFromPreset = useCallback(
    (presetKey: string, overrideAppId?: string) => {
      const built = buildTargetFromPreset(presetKey, overrideAppId ?? latest.current.appId);
      commitTargets([...targetsRef.current, built]);
      return built;
    },
    [commitTargets],
  );

  const updateTarget = useCallback(
    (id: string, patch: Partial<SyncTargetConfig>) => {
      commitTargets(targetsRef.current.map((t) => (t.id === id ? { ...t, ...patch, id: t.id } : t)));
    },
    [commitTargets],
  );

  const removeTarget = useCallback(
    (id: string) => {
      commitTargets(targetsRef.current.filter((t) => t.id !== id));
      setTestResults((prev) => {
        if (!(id in prev)) return prev;
        const { [id]: _removed, ...rest } = prev;
        return rest;
      });
    },
    [commitTargets],
  );

  const toggleTarget = useCallback(
    (id: string, enabled: boolean) => {
      commitTargets(targetsRef.current.map((t) => (t.id === id ? { ...t, enabled } : t)));
    },
    [commitTargets],
  );

  const updatePolicy = useCallback(
    (patch: Partial<SyncPolicyConfig>) => {
      commitPolicy({ ...policyRef.current, ...patch });
    },
    [commitPolicy],
  );

  const resolveAdapter = useCallback(async (target: SyncTargetConfig): Promise<ISyncStorageAdapter> => {
    const { adapterFactory: factory, fetchFn: f } = latest.current;
    return factory ? factory(target) : createCoreStorageAdapter(target, f);
  }, []);

  const testTargetConnection = useCallback(
    async (target: SyncTargetConfig): Promise<StorageTestResult> => {
      setTestingTargetId(target.id);
      let result: StorageTestResult;
      try {
        const adapter = await resolveAdapter(target);
        result = await adapter.testConnection();
      } catch (e) {
        result = toFailure(e);
      }
      setTestResults((prev) => ({ ...prev, [target.id]: result }));
      setTestingTargetId((cur) => (cur === target.id ? null : cur));
      return result;
    },
    [resolveAdapter],
  );

  const cleanupLegacyLayout = useCallback(
    async (target: SyncTargetConfig, force = false): Promise<CleanupResult> => {
      const id = latest.current.appId;
      if (!id) {
        throw new SyncError({ code: 'INVALID_CONFIG', message: 'appId is required to clean up legacy layout', targetName: target.name });
      }
      const adapter = await resolveAdapter(target);
      return new SimpleSyncMigrator().cleanupMigratedLegacyFiles(adapter, id, { force });
    },
    [resolveAdapter],
  );

  return {
    targets,
    policy,
    presets,
    testingTargetId,
    testResults,
    addTargetFromPreset,
    addCustomTarget,
    updateTarget,
    removeTarget,
    toggleTarget,
    updatePolicy,
    testTargetConnection,
    cleanupLegacyLayout,
  };
}
