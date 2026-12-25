import type { SyncAllResult, SyncPolicyConfig, SyncSchedulerState, SyncTargetConfig } from '../types';
import { DEFAULT_SYNC_POLICY } from '../types';

export interface SyncSchedulerRunOptions {
  /** Bypass rate-limit cooldown and clear cooldown state on manual trigger (default true for `syncNow`). */
  force?: boolean;
  /** Bypass remote ETag / hash caches to perform a full consistency verification (`全量校验`). */
  fullPull?: boolean;
  /** When a sync is already running, queue right behind it instead of returning `in_flight`. */
  queueIfBusy?: boolean;
}

/** Minimal engine surface required by the scheduler (satisfied by SimpleSyncEngine). */
export interface SchedulerEngine {
  syncAll(
    targets: readonly SyncTargetConfig[],
    options?: { phase?: 'full' | 'pull' | 'push'; force?: boolean; queueIfBusy?: boolean },
  ): Promise<SyncAllResult>;
}

/**
 * Attach mobile/PWA lifecycle listeners (`visibilitychange` hidden + `pagehide`)
 * to flush pending local SQLite/IndexedDB state before the OS suspends the page.
 * Returns a cleanup disposer. Safe no-op in non-browser environments.
 */
export function attachBrowserLifecycleFlush(flushFn: () => void | Promise<void>): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return () => {};
  }
  const onVis = () => {
    if (document.visibilityState === 'hidden') {
      void Promise.resolve(flushFn()).catch(() => undefined);
    }
  };
  const onPageHide = () => {
    void Promise.resolve(flushFn()).catch(() => undefined);
  };
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('pagehide', onPageHide);
  return () => {
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('pagehide', onPageHide);
  };
}

export interface SyncSchedulerOptions {
  engine: SchedulerEngine;
  getTargets: () => readonly SyncTargetConfig[] | Promise<readonly SyncTargetConfig[]>;
  policy?: Partial<SyncPolicyConfig>;
  now?: () => number;
  onResult?: (result: SyncAllResult) => void;
}

export type SyncSchedulerListener = (state: SyncSchedulerState) => void;

export class SyncScheduler {
  private readonly engine: SchedulerEngine;
  private readonly getTargets: SyncSchedulerOptions['getTargets'];
  private readonly nowFn: () => number;
  private readonly onResult?: (r: SyncAllResult) => void;
  private policy: SyncPolicyConfig;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private loginTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private syncing = false;
  private cooldownUntil = 0;
  private lastRunAt?: string;
  private lastResult?: SyncAllResult;
  private disposed = false;
  private readonly listeners = new Set<SyncSchedulerListener>();

  constructor(options: SyncSchedulerOptions) {
    this.engine = options.engine;
    this.getTargets = options.getTargets;
    this.nowFn = options.now ?? (() => Date.now());
    this.onResult = options.onResult;
    this.policy = { ...DEFAULT_SYNC_POLICY, ...(options.policy ?? {}) };
  }

  updatePolicy(policy: Partial<SyncPolicyConfig>): void {
    this.policy = { ...this.policy, ...policy };
    if (this.pollTimer) {
      this.stop();
      this.start();
    }
    this.emit();
  }

  getPolicy(): SyncPolicyConfig {
    return { ...this.policy };
  }

  getState(): SyncSchedulerState {
    const remaining = Math.max(0, this.cooldownUntil - this.nowFn());
    return {
      isSyncing: this.syncing,
      pendingDebounce: this.debounceTimer !== null,
      cooldownUntil: remaining > 0 ? this.cooldownUntil : 0,
      cooldownRemainingSec: Math.ceil(remaining / 1000),
      lastRunAt: this.lastRunAt,
      lastResult: this.lastResult,
    };
  }

  subscribe(listener: SyncSchedulerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Start periodic polling. A `poll_interval_seconds <= 0` disables periodic polling cleanly. */
  start(): void {
    if (this.disposed || this.pollTimer) return;
    if (!this.policy.auto_sync_enabled) return;
    const pollSec = Number(this.policy.poll_interval_seconds ?? 0);
    if (!Number.isFinite(pollSec) || pollSec <= 0) return;
    const ms = pollSec * 1000;
    this.pollTimer = setInterval(() => {
      void this.runSync({ force: false, fullPull: false });
    }, ms);
  }

  stop(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  /** Local write happened: debounce then push. */
  notifyLocalChange(): void {
    if (this.disposed || !this.policy.auto_sync_enabled || !this.policy.push_on_change) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.emit();
      void this.runSync({ force: false });
    }, Math.max(0, this.policy.debounce_seconds) * 1000);
    this.emit();
  }

  /** User logged in: pull shortly afterwards. */
  notifyLogin(): void {
    if (this.disposed || !this.policy.auto_sync_enabled || !this.policy.pull_on_login) return;
    if (this.loginTimer) clearTimeout(this.loginTimer);
    this.loginTimer = setTimeout(() => {
      this.loginTimer = null;
      void this.runSync({ force: false });
    }, Math.max(0, this.policy.login_pull_delay_ms ?? 300));
  }

  clearCooldown(): void {
    this.cooldownUntil = 0;
    this.emit();
  }

  /** Run a sync now. `force` bypasses & resets active cooldown (manual sync). */
  async syncNow(forceOrOptions: boolean | SyncSchedulerRunOptions = true): Promise<SyncAllResult> {
    const opts: SyncSchedulerRunOptions =
      typeof forceOrOptions === 'boolean' ? { force: forceOrOptions } : { force: true, ...forceOrOptions };
    return this.runSync({
      force: opts.force !== false,
      fullPull: Boolean(opts.fullPull),
      queueIfBusy: Boolean(opts.queueIfBusy),
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.loginTimer) clearTimeout(this.loginTimer);
    this.debounceTimer = null;
    this.loginTimer = null;
    this.listeners.clear();
  }

  private inFlightPromise: Promise<SyncAllResult> | null = null;

  private async runSync(opts: { force: boolean; fullPull?: boolean; queueIfBusy?: boolean }): Promise<SyncAllResult> {
    const startedAt = new Date(this.nowFn()).toISOString();
    const skipped = (reason: NonNullable<SyncAllResult['skipped_reason']>): SyncAllResult => ({
      ok: true,
      started_at: startedAt,
      finished_at: startedAt,
      results: [],
      skipped_reason: reason,
      ...(reason === 'cooldown' ? { cooldown_until: this.cooldownUntil } : {}),
    });
    if (this.disposed) return skipped('no_targets');
    if (this.syncing) {
      if (opts.queueIfBusy && this.inFlightPromise) {
        await this.inFlightPromise.catch(() => undefined);
        return this.runSync({ ...opts, queueIfBusy: false });
      }
      return skipped('in_flight');
    }
    if (!opts.force && this.nowFn() < this.cooldownUntil) return skipped('cooldown');
    if (opts.force && this.cooldownUntil > 0) {
      // Manual sync explicitly clears stale rate-limit cooldown so user can retry immediately.
      this.cooldownUntil = 0;
    }

    this.syncing = true;
    this.emit();
    const task = (async (): Promise<SyncAllResult> => {
      try {
        const targets = await this.getTargets();
        if (!targets.some((t) => t.enabled !== false)) {
          const r = skipped('no_targets');
          this.lastResult = r;
          return r;
        }
        const result = await this.engine.syncAll(targets, {
          force: Boolean(opts.fullPull),
          queueIfBusy: Boolean(opts.queueIfBusy),
        });
        if (result.results.some((r) => r.rate_limited || r.error_code === 'RATE_LIMITED')) {
          this.cooldownUntil = this.nowFn() + Math.max(0, this.policy.rate_limit_cooldown_seconds) * 1000;
          result.cooldown_until = this.cooldownUntil;
        }
        this.lastRunAt = result.finished_at;
        this.lastResult = result;
        this.onResult?.(result);
        return result;
      } catch {
        const failed: SyncAllResult = { ok: false, started_at: startedAt, finished_at: new Date(this.nowFn()).toISOString(), results: [] };
        this.lastResult = failed;
        return failed;
      } finally {
        this.syncing = false;
        this.inFlightPromise = null;
        this.emit();
      }
    })();
    this.inFlightPromise = task;
    return task;
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const state = this.getState();
    for (const l of this.listeners) {
      try {
        l(state);
      } catch {
        /* listener errors must not break the scheduler */
      }
    }
  }
}
