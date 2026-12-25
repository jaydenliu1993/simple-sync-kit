import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  SimpleSyncEngine,
  createCoreStorageAdapter,
  SyncScheduler,
  type FetchLike,
  type ISyncAppDelegate,
  type ISyncStorageAdapter,
  type MigrationReport,
  type PullAuthResult,
  type SyncAllResult,
  type SyncPolicyConfig,
  type SyncSchedulerState,
  type SyncTargetConfig,
  type SyncTargetRunResult,
} from '@simple-sync-kit/core';

export interface UseSyncRunnerOptions {
  delegate: ISyncAppDelegate;
  targets: readonly SyncTargetConfig[];
  policy?: Partial<SyncPolicyConfig>;
  adapterFactory?: (target: SyncTargetConfig) => ISyncStorageAdapter | Promise<ISyncStorageAdapter>;
  fetchFn?: FetchLike;
  /** Start periodic polling automatically (default true). */
  autoStart?: boolean;
  onResult?: (result: SyncAllResult) => void;
}

export interface UseSyncRunnerResult {
  state: SyncSchedulerState;
  isSyncing: boolean;
  cooldownRemainingSec: number;
  lastResult: SyncAllResult | undefined;
  migrationReports: Record<string, MigrationReport>;
  syncAll: (force?: boolean) => Promise<SyncAllResult>;
  fullVerify: () => Promise<SyncAllResult>;
  syncTarget: (targetId: string, options?: { fullPull?: boolean; queueIfBusy?: boolean }) => Promise<SyncTargetRunResult | undefined>;
  pullAuthBeforeLogin: () => Promise<PullAuthResult>;
  notifyLocalChange: () => void;
  clearCooldown: () => void;
}

const IDLE_STATE: SyncSchedulerState = {
  isSyncing: false,
  pendingDebounce: false,
  cooldownUntil: 0,
  cooldownRemainingSec: 0,
};

export function useSyncRunner(options: UseSyncRunnerOptions): UseSyncRunnerResult {
  const { delegate, autoStart = true } = options;
  const targetsRef = useRef(options.targets);
  targetsRef.current = options.targets;
  const onResultRef = useRef(options.onResult);
  onResultRef.current = options.onResult;
  const factoryRef = useRef(options.adapterFactory);
  factoryRef.current = options.adapterFactory;
  const policyRef = useRef(options.policy);
  policyRef.current = options.policy;

  const [state, setState] = useState<SyncSchedulerState>(IDLE_STATE);
  const [, setTick] = useState(0);
  const [migrationReports, setMigrationReports] = useState<Record<string, MigrationReport>>({});
  const [singleResult, setSingleResult] = useState<SyncAllResult | undefined>(undefined);

  const collectMigrations = useCallback((results: readonly SyncTargetRunResult[]) => {
    const found = results.filter((r) => r.migration);
    if (found.length === 0) return;
    setMigrationReports((prev) => {
      const next = { ...prev };
      for (const r of found) next[r.target_id] = r.migration as MigrationReport;
      return next;
    });
  }, []);

  const engine = useMemo(
    () =>
      new SimpleSyncEngine({
        delegate,
        fetchFn: options.fetchFn,
        adapterFactory: (t) => (factoryRef.current ? factoryRef.current(t) : defaultFactory(t, options.fetchFn)),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [delegate, options.fetchFn],
  );

  const scheduler = useMemo(
    () =>
      new SyncScheduler({
        engine,
        getTargets: () => targetsRef.current,
        policy: policyRef.current,
        onResult: (r) => {
          collectMigrations(r.results);
          onResultRef.current?.(r);
        },
      }),
    [engine, collectMigrations],
  );

  useEffect(() => {
    setState(scheduler.getState());
    const unsub = scheduler.subscribe(setState);
    if (autoStart) scheduler.start();
    return () => {
      unsub();
      // Under React StrictMode effects re-run on the same instance, so only stop timers here.
      scheduler.stop();
    };
  }, [scheduler, autoStart]);
  const policyKey = JSON.stringify(options.policy ?? {});
  useEffect(() => {
    scheduler.updatePolicy(policyRef.current ?? {});
  }, [scheduler, policyKey]);

  // 1-second ticker only while a cooldown is active.
  const cooldownUntil = state.cooldownUntil;
  useEffect(() => {
    if (!(cooldownUntil > Date.now())) return;
    const timer = setInterval(() => {
      setTick((n) => n + 1);
      if (Date.now() >= cooldownUntil) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownUntil]);

  const cooldownRemainingSec = cooldownUntil > 0 ? Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000)) : 0;

  const syncAll = useCallback(
    async (force = true) => scheduler.syncNow({ force, fullPull: false, queueIfBusy: force }),
    [scheduler],
  );

  const fullVerify = useCallback(
    async () => scheduler.syncNow({ force: true, fullPull: true, queueIfBusy: true }),
    [scheduler],
  );

  const syncTarget = useCallback(
    async (targetId: string, opts?: { fullPull?: boolean; queueIfBusy?: boolean }) => {
      const target = targetsRef.current.find((t) => t.id === targetId);
      if (!target) return undefined;
      scheduler.clearCooldown();
      const result = await engine.syncSingleTarget(target, {
        force: Boolean(opts?.fullPull),
        queueIfBusy: opts?.queueIfBusy !== false,
      });
      collectMigrations([result]);
      const at = new Date().toISOString();
      setSingleResult({ ok: result.ok, started_at: at, finished_at: at, results: [result] });
      return result;
    },
    [engine, scheduler, collectMigrations],
  );

  const pullAuthBeforeLogin = useCallback(() => engine.pullAuthBeforeLogin(targetsRef.current), [engine]);
  const notifyLocalChange = useCallback(() => scheduler.notifyLocalChange(), [scheduler]);
  const clearCooldown = useCallback(() => {
    scheduler.clearCooldown();
    setTick((n) => n + 1);
  }, [scheduler]);

  const lastResult = pickLatest(state.lastResult, singleResult);

  return {
    state: { ...state, cooldownRemainingSec },
    isSyncing: state.isSyncing,
    cooldownRemainingSec,
    lastResult,
    migrationReports,
    syncAll,
    fullVerify,
    syncTarget,
    pullAuthBeforeLogin,
    notifyLocalChange,
    clearCooldown,
  };
}

function pickLatest(a?: SyncAllResult, b?: SyncAllResult): SyncAllResult | undefined {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b.finished_at) > Date.parse(a.finished_at) ? b : a;
}

function defaultFactory(target: SyncTargetConfig, fetchFn?: FetchLike): ISyncStorageAdapter {
  return createCoreStorageAdapter(target, fetchFn);
}


