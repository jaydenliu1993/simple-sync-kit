import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  formatEffectiveSyncDir,
  getSyncPresetGroupLabel,
  getSyncProviderLabel,
  getSyncTargetTypeLabel,
  isLocalDirSupportedOnPlatform,
  isTargetConfigured,
  type SyncDirection,
  type SyncPolicyConfig,
  type SyncTargetConfig,
  type SyncTargetPreset,
} from '@simple-sync-kit/core';
import { useSyncTargets, type UseSyncTargetsOptions, type UseSyncTargetsResult } from '@simple-sync-kit/react-headless';
import { cx, injectSimpleSyncStyles } from './styles';

export interface SyncSettingsFeatures {
  /** Per-target attachment sync toggle (default true). */
  attachments?: boolean;
  /** Per-target privacy mode selector (default true). */
  privacyMode?: boolean;
  /** Allow `local_dir` targets on desktop (default true; always hidden on mobile). */
  localDir?: boolean;
  /** Auto-sync policy section (default true). */
  policy?: boolean;
}

export interface SyncSettingsSlots {
  headerExtra?: ReactNode;
  targetFooter?: (target: SyncTargetConfig) => ReactNode;
  emptyState?: ReactNode;
}

export interface SyncSettingsClassNames {
  root?: string;
  header?: string;
  card?: string;
  section?: string;
  button?: string;
}

export interface SyncSettingsPanelProps extends UseSyncTargetsOptions {
  features?: SyncSettingsFeatures;
  slots?: SyncSettingsSlots;
  classNames?: SyncSettingsClassNames;
  /** Ids of targets where a migrated legacy directory can be cleaned up. The banner only shows when non-empty. */
  legacyTargetIds?: string[];
  /** Called after a legacy cleanup run finishes. */
  onLegacyCleaned?: (targetId: string, deleted: string[]) => void;
  /** Optional entry to the pairing dialog; rendered in the header only when provided. */
  onOpenPairing?: () => void;
  /** Optional single-target sync callback (shows per-card "同步" button when provided). */
  onSyncTarget?: (targetId: string) => void | Promise<unknown>;
  /** Optional full consistency verification callback (`全量校验`, bypasses ETag cache). */
  onFullVerify?: () => void | Promise<unknown>;
  /** Target editing save behavior: `'immediate'` updates live (cursor-safe via local buffer); `'draft'` holds local edits until clicking 保存. Default `'immediate'`. */
  editSaveMode?: 'immediate' | 'draft';
  /** Explicit color scheme override (`'light'` prevents OS dark-mode mismatch in light-only host apps). */
  theme?: 'light' | 'dark' | 'auto';
  title?: string;
  disableAutoStyles?: boolean;
}

const DIRECTION_LABEL: Record<SyncDirection, string> = {
  bidirectional: '双向同步',
  push_only: '仅上传',
  pull_only: '仅下载',
};

function groupRank(p: SyncTargetPreset): number {
  if (p.category === 'webdav') return p.region === 'domestic' ? 0 : p.region === 'international' ? 1 : 2;
  if (p.category === 's3') return 3;
  if (p.category === 'local_dir') return 5;
  return 4;
}

export function groupPresets(presets: readonly SyncTargetPreset[]): Array<{ label: string; items: SyncTargetPreset[] }> {
  const map = new Map<string, { rank: number; label: string; items: SyncTargetPreset[] }>();
  for (const p of presets) {
    const label = getSyncPresetGroupLabel(p);
    const g = map.get(label) ?? { rank: groupRank(p), label, items: [] };
    g.items.push(p);
    map.set(label, g);
  }
  return [...map.values()].sort((a, b) => a.rank - b.rank).map(({ label, items }) => ({ label, items }));
}

function statusBadge(t: SyncTargetConfig): { tone: string; text: string } {
  if (t.last_status === 'ok') return { tone: 'success', text: '同步正常' };
  if (t.last_status === 'cooldown') return { tone: 'warning', text: '限流冷却' };
  if (t.last_status === 'error') return { tone: 'danger', text: '同步失败' };
  return { tone: 'neutral', text: '尚未同步' };
}

function formatTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}

function Switch({ checked, onChange, label, description, disabled }: SwitchProps) {
  return (
    <div className="ssk-switch-row">
      <span className="ssk-switch-label">
        <span>{label}</span>
        {description ? <span className="ssk-hint">{description}</span> : null}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        className="ssk-switch"
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}

function formatEndpointSummary(t: SyncTargetConfig): string {
  if (t.type === 'webdav') {
    const u = t.webdav_url?.trim() || '未填写地址';
    return t.webdav_user?.trim() ? `${u} · ${t.webdav_user.trim()}` : u;
  }
  if (t.type === 'local_dir') {
    return t.local_dir?.trim() || '未选择本地目录';
  }
  if (t.type === 's3') {
    const ep = t.s3_endpoint?.trim() || '未填写 Endpoint';
    return t.s3_bucket?.trim() ? `${ep} / ${t.s3_bucket.trim()}` : ep;
  }
  const u = t.server_url?.trim() || '未填写服务器地址';
  return t.server_username?.trim() ? `${u} · @${t.server_username.trim()}` : u;
}

/**
 * Cursor-safe text input that maintains a synchronous local draft while focused,
 * preventing focus loss and cursor jumps to the end when host apps persist via async IPC / IndexedDB.
 */
function Field(props: { label: string; value: string | undefined; onChange: (v: string) => void; type?: string; placeholder?: string }) {
  const external = props.value ?? '';
  const [draft, setDraft] = useState(external);
  const focusedRef = useRef(false);
  const lastEmittedRef = useRef(external);

  useEffect(() => {
    if (!focusedRef.current || external !== lastEmittedRef.current) {
      // Only overwrite local draft if not actively typing, OR if an external action (preset/QR/reset) replaced the value
      if (!focusedRef.current) {
        setDraft(external);
        lastEmittedRef.current = external;
      }
    }
  }, [external]);

  return (
    <label className="ssk-field">
      {props.label}
      <input
        className="ssk-input"
        type={props.type ?? 'text'}
        value={draft}
        placeholder={props.placeholder}
        autoComplete="off"
        spellCheck={false}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onBlur={() => {
          focusedRef.current = false;
          if (draft !== external) {
            setDraft(external);
          }
        }}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          lastEmittedRef.current = next;
          props.onChange(next);
        }}
      />
    </label>
  );
}

function TargetFields({ target, onPatch }: { target: SyncTargetConfig; onPatch: (p: Partial<SyncTargetConfig>) => void }) {
  switch (target.type) {
    case 'webdav':
      return (
        <div className="ssk-fields">
          <Field label="WebDAV 地址" value={target.webdav_url} onChange={(v) => onPatch({ webdav_url: v })} />
          <Field label="用户名" value={target.webdav_user} onChange={(v) => onPatch({ webdav_user: v })} />
          <Field label="密码 / 应用专用密码" type="password" value={target.webdav_pass} onChange={(v) => onPatch({ webdav_pass: v })} />
        </div>
      );
    case 's3':
      return (
        <div className="ssk-fields">
          <Field label="Endpoint" value={target.s3_endpoint} onChange={(v) => onPatch({ s3_endpoint: v })} />
          <Field label="Region" value={target.s3_region} onChange={(v) => onPatch({ s3_region: v })} />
          <Field label="Bucket" value={target.s3_bucket} onChange={(v) => onPatch({ s3_bucket: v })} />
          <Field label="路径前缀" value={target.s3_prefix} onChange={(v) => onPatch({ s3_prefix: v })} />
          <Field label="Access Key" value={target.s3_access_key} onChange={(v) => onPatch({ s3_access_key: v })} />
          <Field label="Secret Key" type="password" value={target.s3_secret_key} onChange={(v) => onPatch({ s3_secret_key: v })} />
        </div>
      );
    case 'local_dir':
      return (
        <div className="ssk-fields">
          <Field label="本地目录" value={target.local_dir} onChange={(v) => onPatch({ local_dir: v })} />
        </div>
      );
    default:
      return (
        <div className="ssk-fields">
          <Field label="服务器地址" value={target.server_url} onChange={(v) => onPatch({ server_url: v })} />
          <Field label="用户名" value={target.server_username} onChange={(v) => onPatch({ server_username: v })} />
          <Field label="Token" type="password" value={target.server_token} onChange={(v) => onPatch({ server_token: v })} />
        </div>
      );
  }
}

interface TargetCardProps {
  target: SyncTargetConfig;
  appId?: string;
  hook: UseSyncTargetsResult;
  features: Required<SyncSettingsFeatures>;
  editSaveMode: 'immediate' | 'draft';
  onSyncTarget?: (targetId: string) => void | Promise<unknown>;
  classNames?: SyncSettingsClassNames;
  footer?: ReactNode;
}

function TargetCard({ target, appId, hook, features, editSaveMode, onSyncTarget, classNames, footer }: TargetCardProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<SyncTargetConfig>(target);
  const [syncingOne, setSyncingOne] = useState(false);

  useEffect(() => {
    if (!open) setDraft(target);
  }, [target, open]);

  const activeTarget = editSaveMode === 'draft' && open ? draft : target;
  const applyPatch = (patch: Partial<SyncTargetConfig>) => {
    if (editSaveMode === 'draft') {
      setDraft((prev) => ({ ...prev, ...patch }));
    } else {
      hook.updateTarget(target.id, patch);
    }
  };
  const saveDraft = () => {
    hook.updateTarget(target.id, {
      ...draft,
      name: draft.name.trim() || target.name,
      webdav_url: draft.webdav_url?.trim(),
      webdav_user: draft.webdav_user?.trim(),
      s3_endpoint: draft.s3_endpoint?.trim(),
      s3_bucket: draft.s3_bucket?.trim(),
      s3_region: draft.s3_region?.trim(),
      server_url: draft.server_url?.trim(),
      local_dir: draft.local_dir?.trim(),
    });
    setOpen(false);
  };
  const cancelDraft = () => {
    setDraft(target);
    setOpen(false);
  };

  const result = hook.testResults[target.id];
  const testing = hook.testingTargetId === target.id;
  const badge = statusBadge(target);
  const configured = isTargetConfigured(target);
  const last = formatTime(target.last_synced_at);
  const showAttachments = features.attachments;
  const showPrivacy = features.privacyMode;
  const effectiveDir = appId ? formatEffectiveSyncDir(activeTarget, appId) : '';

  return (
    <li className={cx('ssk-card', classNames?.card)} data-target-id={target.id}>
      <div className="ssk-card-head">
        <div style={{ minWidth: 0 }}>
          <p className="ssk-card-name">{target.name}</p>
          <p className="ssk-hint" style={{ margin: '2px 0 2px', wordBreak: 'break-all' }}>
            {formatEndpointSummary(target)}
          </p>
          {effectiveDir ? (
            <p className="ssk-hint" style={{ margin: '0 0 4px', wordBreak: 'break-all', opacity: 0.85 }}>
              数据目录：{effectiveDir}
            </p>
          ) : null}
          <div className="ssk-meta">
            <span className="ssk-badge">{getSyncTargetTypeLabel(target.type)}</span>
            {target.provider && target.provider !== 'custom' ? <span className="ssk-badge">{getSyncProviderLabel(target.provider)}</span> : null}
            <span className="ssk-badge">{DIRECTION_LABEL[target.direction]}</span>
            <span className="ssk-badge" data-tone={badge.tone}>{badge.text}</span>
            {!configured ? <span className="ssk-badge" data-tone="warning">配置未完整</span> : null}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={target.enabled}
          aria-label={`启用 ${target.name}`}
          className="ssk-switch"
          onClick={() => hook.toggleTarget(target.id, !target.enabled)}
        />
      </div>

      {result ? (
        <p className={result.ok ? 'ssk-hint' : 'ssk-error'} role="status">
          {result.ok ? `连接成功 · ${result.latency_ms} ms` : `连接失败：${result.message}`}
        </p>
      ) : null}
      {last || target.last_message ? (
        <p className="ssk-hint">
          {last ? `上次同步：${last}` : ''}
          {last && target.last_message ? ' · ' : ''}
          {target.last_message ?? ''}
        </p>
      ) : null}

      <div className="ssk-actions">
        <button type="button" className={cx('ssk-btn', classNames?.button)} disabled={testing} onClick={() => void hook.testTargetConnection(activeTarget)}>
          {testing ? '测试中…' : '测试连接'}
        </button>
        {onSyncTarget ? (
          <button
            type="button"
            className={cx('ssk-btn', classNames?.button)}
            disabled={syncingOne || !configured}
            onClick={async () => {
              setSyncingOne(true);
              try {
                await onSyncTarget(target.id);
              } finally {
                setSyncingOne(false);
              }
            }}
          >
            {syncingOne ? '同步中…' : '立即同步'}
          </button>
        ) : null}
        <button
          type="button"
          className={cx('ssk-btn', classNames?.button)}
          data-variant="ghost"
          aria-expanded={open}
          onClick={() => {
            if (!open) setDraft(target);
            setOpen((v) => !v);
          }}
        >
          {open ? '收起' : '编辑'}
        </button>
        <button type="button" className={cx('ssk-btn', classNames?.button)} data-variant="danger" onClick={() => hook.removeTarget(target.id)}>
          删除
        </button>
      </div>

      {open ? (
        <div className="ssk-fields" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="ssk-fields">
            <Field label="名称" value={activeTarget.name} onChange={(v) => applyPatch({ name: v })} />
            <label className="ssk-field">
              同步方向
              <select
                className="ssk-select"
                value={activeTarget.direction}
                onChange={(e) => applyPatch({ direction: e.target.value as SyncDirection })}
              >
                {(Object.keys(DIRECTION_LABEL) as SyncDirection[]).map((d) => (
                  <option key={d} value={d}>{DIRECTION_LABEL[d]}</option>
                ))}
              </select>
            </label>
          </div>
          <TargetFields target={activeTarget} onPatch={applyPatch} />
          {showAttachments ? (
            <Switch
              label="同步附件"
              description="图片与文件将一并同步，占用更多空间"
              checked={activeTarget.sync_attachments}
              onChange={(v) => applyPatch({ sync_attachments: v })}
            />
          ) : null}
          {showPrivacy ? (
            <Switch
              label="完全端到端加密"
              description="关闭时仅加密认证信息，数据保持可读以便在网盘中查看"
              checked={activeTarget.privacy_mode === 'full_e2ee'}
              onChange={(v) => applyPatch({ privacy_mode: v ? 'full_e2ee' : 'plain_vault_enc_auth' })}
            />
          ) : null}
          <Switch
            label="包含在“全部同步”中"
            checked={activeTarget.include_in_sync_all}
            onChange={(v) => applyPatch({ include_in_sync_all: v })}
          />
          {editSaveMode === 'draft' ? (
            <div className="ssk-actions">
              <button type="button" className={cx('ssk-btn', classNames?.button)} data-variant="primary" onClick={saveDraft}>
                保存更改
              </button>
              <button type="button" className={cx('ssk-btn', classNames?.button)} data-variant="ghost" onClick={cancelDraft}>
                取消
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {footer}
    </li>
  );
}

function PresetDialog(props: {
  presets: SyncTargetPreset[];
  theme?: 'light' | 'dark' | 'auto';
  onPick: (key: string) => void;
  onClose: () => void;
}) {
  const groups = useMemo(() => groupPresets(props.presets), [props.presets]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [props.onClose]);

  const themeAttr = props.theme && props.theme !== 'auto' ? props.theme : undefined;
  return (
    <div className="ssk-overlay" data-ssk-theme={themeAttr} onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="ssk-dialog ssk-root" data-ssk-theme={themeAttr} role="dialog" aria-modal="true" aria-labelledby="ssk-preset-title">
        <div className="ssk-row">
          <h3 className="ssk-title" id="ssk-preset-title">选择同步服务</h3>
          <button type="button" className="ssk-btn" data-variant="ghost" aria-label="关闭" onClick={props.onClose}>✕</button>
        </div>
        {groups.map((g) => (
          <section key={g.label} aria-label={g.label}>
            <h4 className="ssk-group-title">{g.label}</h4>
            <div className="ssk-preset-grid">
              {g.items.map((p) => (
                <button key={p.key} type="button" className="ssk-preset" title={p.hint} onClick={() => props.onPick(p.key)}>
                  {p.label}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

export function SyncSettingsPanel(props: SyncSettingsPanelProps) {
  const {
    features: featureProps,
    slots,
    classNames,
    legacyTargetIds,
    onLegacyCleaned,
    onOpenPairing,
    onSyncTarget,
    onFullVerify,
    editSaveMode = 'immediate',
    theme,
    title = '数据同步',
    disableAutoStyles,
    ...hookOptions
  } = props;
  const features: Required<SyncSettingsFeatures> = {
    attachments: featureProps?.attachments ?? true,
    privacyMode: featureProps?.privacyMode ?? true,
    localDir: featureProps?.localDir ?? true,
    policy: featureProps?.policy ?? true,
  };
  const hook = useSyncTargets(hookOptions);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    if (!disableAutoStyles) injectSimpleSyncStyles();
  }, [disableAutoStyles]);

  const platform = hookOptions.platform ?? 'desktop';
  const localAllowed = features.localDir && isLocalDirSupportedOnPlatform(platform);
  const presets = useMemo(
    () => (localAllowed ? hook.presets : hook.presets.filter((p) => p.type !== 'local_dir')),
    [hook.presets, localAllowed],
  );
  const visibleTargets = useMemo(
    () => (localAllowed ? hook.targets : hook.targets.filter((t) => t.type !== 'local_dir')),
    [hook.targets, localAllowed],
  );
  const legacyTargets = useMemo(
    () => visibleTargets.filter((t) => legacyTargetIds?.includes(t.id)),
    [visibleTargets, legacyTargetIds],
  );

  const policy = hook.policy;
  const setPolicy = (patch: Partial<SyncPolicyConfig>) => hook.updatePolicy(patch);

  const runCleanup = async () => {
    setCleaning(true);
    try {
      for (const t of legacyTargets) {
        const r = await hook.cleanupLegacyLayout(t);
        if (r.cleaned) onLegacyCleaned?.(t.id, r.deleted);
      }
    } finally {
      setCleaning(false);
    }
  };

  const themeAttr = theme && theme !== 'auto' ? theme : undefined;

  return (
    <div className={cx('ssk-root', classNames?.root)} data-ssk-theme={themeAttr}>
      <div className={cx('ssk-header', classNames?.header)}>
        <div>
          <h2 className="ssk-title">{title}</h2>
          <p className="ssk-subtitle">数据先在本地保存，再同步到你自己的网盘或服务器。</p>
        </div>
        <div className="ssk-actions">
          {slots?.headerExtra}
          {onFullVerify ? (
            <button type="button" className={cx('ssk-btn', classNames?.button)} data-variant="ghost" onClick={() => void onFullVerify()}>全量校验</button>
          ) : null}
          {onOpenPairing ? (
            <button type="button" className={cx('ssk-btn', classNames?.button)} onClick={onOpenPairing}>设备配对</button>
          ) : null}
          <button type="button" className={cx('ssk-btn', classNames?.button)} data-variant="primary" onClick={() => setPickerOpen(true)}>
            添加同步目标
          </button>
        </div>
      </div>

      {legacyTargets.length > 0 ? (
        <div className="ssk-banner" role="status">
          <span>检测到已迁移的旧版同步目录，可安全清理以释放空间。</span>
          <button type="button" className={cx('ssk-btn', classNames?.button)} disabled={cleaning} onClick={() => void runCleanup()}>
            {cleaning ? '清理中…' : '清理旧目录'}
          </button>
        </div>
      ) : null}

      {visibleTargets.length === 0 ? (
        slots?.emptyState ?? <div className="ssk-empty">还没有同步目标。添加一个网盘或服务器即可开始。</div>
      ) : (
        <ul className="ssk-list" aria-label="同步目标">
          {visibleTargets.map((t) => (
            <TargetCard
              key={t.id}
              target={t}
              appId={hookOptions.appId}
              hook={hook}
              features={features}
              editSaveMode={editSaveMode}
              onSyncTarget={onSyncTarget}
              classNames={classNames}
              footer={slots?.targetFooter?.(t)}
            />
          ))}
        </ul>
      )}

      {features.policy ? (
        <section className={cx('ssk-section', classNames?.section)} aria-labelledby="ssk-policy-title">
          <h3 className="ssk-section-title" id="ssk-policy-title">自动同步</h3>
          <Switch label="启用自动同步" checked={policy.auto_sync_enabled} onChange={(v) => setPolicy({ auto_sync_enabled: v })} />
          {policy.auto_sync_enabled ? (
            <>
              <Switch
                label="变更后自动推送"
                description={`停止编辑 ${policy.debounce_seconds} 秒后上传`}
                checked={policy.push_on_change}
                onChange={(v) => setPolicy({ push_on_change: v })}
              />
              {policy.push_on_change ? (
                <label className="ssk-field">
                  防抖延迟（秒）
                  <input
                    className="ssk-input"
                    type="number"
                    min={1}
                    max={300}
                    value={policy.debounce_seconds}
                    onChange={(e) => setPolicy({ debounce_seconds: Math.max(1, Number(e.target.value) || 1) })}
                  />
                </label>
              ) : null}
              <Switch label="登录时拉取最新数据" checked={policy.pull_on_login} onChange={(v) => setPolicy({ pull_on_login: v })} />
              <label className="ssk-field">
                定时轮询间隔（秒，0 为关闭）
                <input
                  className="ssk-input"
                  type="number"
                  min={0}
                  value={policy.poll_interval_seconds}
                  onChange={(e) => setPolicy({ poll_interval_seconds: Math.max(0, Number(e.target.value) || 0) })}
                />
              </label>
              <Switch
                label="国内 WebDAV 直连"
                description="绕过代理直接访问国内网盘，速度更快"
                checked={policy.direct_china_webdav}
                onChange={(v) => setPolicy({ direct_china_webdav: v })}
              />
            </>
          ) : null}
        </section>
      ) : null}

      {pickerOpen ? (
        <PresetDialog
          presets={presets}
          theme={theme}
          onClose={() => setPickerOpen(false)}
          onPick={(key) => {
            hook.addTargetFromPreset(key);
            setPickerOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}
