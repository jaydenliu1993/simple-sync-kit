import { useEffect, type ReactNode } from 'react';
import { type OverallSyncHealth } from '@simple-sync-kit/core';
import { cx, injectSimpleSyncStyles } from './styles';

export interface SyncStatusButtonProps {
  isSyncing?: boolean;
  /** Remaining rate-limit cooldown in seconds. */
  cooldownRemainingSec?: number;
  /** Aggregate health, e.g. from `summarizeSyncStatus().overallStatus`. */
  health?: OverallSyncHealth;
  /** Show the text label next to the indicator (default true). Set false for icon-only sidebars. */
  showLabel?: boolean;
  onClick?: () => void;
  className?: string;
  /** Custom icon replacing the default status dot. */
  icon?: ReactNode;
  /** Skip automatic style injection when the host ships its own CSS. */
  disableAutoStyles?: boolean;
}

/** Formats seconds as MM:SS. */
export function formatCooldown(totalSec: number): string {
  const s = Math.max(0, Math.ceil(Number.isFinite(totalSec) ? totalSec : 0));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function SyncStatusButton(props: SyncStatusButtonProps) {
  const { isSyncing, cooldownRemainingSec = 0, health = 'idle', showLabel = true, onClick, className, icon, disableAutoStyles } = props;
  useEffect(() => {
    if (!disableAutoStyles) injectSimpleSyncStyles();
  }, [disableAutoStyles]);

  const cooling = cooldownRemainingSec > 0;
  const state = isSyncing ? 'syncing' : cooling ? 'cooldown' : health === 'error' ? 'error' : health === 'ok' ? 'ok' : 'idle';
  const label = isSyncing
    ? '同步中…'
    : cooling
      ? `限流冷却 ${formatCooldown(cooldownRemainingSec)}`
      : state === 'error'
        ? '同步失败'
        : health === 'unconfigured'
          ? '未配置同步'
          : '同步';

  return (
    <button
      type="button"
      className={cx('ssk-btn', 'ssk-status-btn', className)}
      data-state={state}
      data-variant="ghost"
      disabled={isSyncing || cooling}
      aria-busy={isSyncing ? true : undefined}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {icon ?? <span className="ssk-dot" aria-hidden="true" />}
      {showLabel ? <span aria-live="polite">{label}</span> : <span aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{label}</span>}
    </button>
  );
}
