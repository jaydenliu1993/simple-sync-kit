import { useEffect, useRef, useState } from 'react';
import { encodePairingConfig, type PairingImportMode } from '@simple-sync-kit/core';
import { useDevicePairing, type UseDevicePairingOptions } from '@simple-sync-kit/react-headless';
import { cx, injectSimpleSyncStyles } from './styles';

export interface DevicePairModalProps extends UseDevicePairingOptions {
  open: boolean;
  onClose: () => void;
  /** Initial tab (default `export`). */
  defaultTab?: 'export' | 'import';
  /** Base URL used to build the universal `#sync=` link (e.g. `https://app.example.com/`). */
  universalBaseUrl?: string;
  theme?: 'light' | 'dark' | 'auto';
  className?: string;
  disableAutoStyles?: boolean;
}

type Tab = 'export' | 'import';

export function DevicePairModal(props: DevicePairModalProps) {
  const { open, onClose, defaultTab = 'export', universalBaseUrl, theme, className, disableAutoStyles, ...pairingOptions } = props;
  const pairing = useDevicePairing(pairingOptions);
  const [tab, setTab] = useState<Tab>(defaultTab);
  const [text, setText] = useState('');
  const [importPin, setImportPin] = useState('');
  const [mode, setMode] = useState<PairingImportMode>('overwrite_cloud');
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const { setUniversalBaseUrl, resetExport, resetImport } = pairing;

  useEffect(() => {
    if (!disableAutoStyles) injectSimpleSyncStyles();
  }, [disableAutoStyles]);

  useEffect(() => {
    if (universalBaseUrl !== undefined) setUniversalBaseUrl(universalBaseUrl);
  }, [universalBaseUrl, setUniversalBaseUrl]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open) return;
    resetExport();
    resetImport();
    setText('');
    setImportPin('');
    setCopied(false);
  }, [open, resetExport, resetImport]);

  if (!open) return null;

  const exportable = pairingOptions.targets.filter((t) => t.type !== 'local_dir');
  const selected = new Set(pairing.selectedTargetIds);
  const toggleTarget = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    pairing.setSelectedTargetIds([...next]);
  };

  const copyLink = async () => {
    const chosen = pairingOptions.targets.filter((t) => selected.has(t.id));
    const enc = await encodePairingConfig({
      appId: pairingOptions.appId,
      targets: chosen,
      policy: pairingOptions.policy,
      extras: pairingOptions.extras,
      pin: pairing.pin.trim() || undefined,
      excludeLocalDir: true,
      universalBaseUrl: pairing.universalBaseUrl.trim() || undefined,
    });
    await navigator.clipboard.writeText(enc.qrContents.join('\n'));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const preview = pairing.decodedPreview;
  const progress = pairing.progress;

  const themeAttr = theme && theme !== 'auto' ? theme : undefined;

  return (
    <div className="ssk-overlay" data-ssk-theme={themeAttr} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={cx('ssk-dialog', 'ssk-root', className)} data-ssk-theme={themeAttr} role="dialog" aria-modal="true" aria-labelledby="ssk-pair-title">
        <div className="ssk-row">
          <h3 className="ssk-title" id="ssk-pair-title">设备配对</h3>
          <button type="button" className="ssk-btn" data-variant="ghost" aria-label="关闭" onClick={onClose}>✕</button>
        </div>

        <div className="ssk-tabs" role="tablist" aria-label="配对方式">
          {(['export', 'import'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              id={`ssk-tab-${t}`}
              aria-selected={tab === t}
              aria-controls={`ssk-panel-${t}`}
              className="ssk-tab"
              onClick={() => setTab(t)}
            >
              {t === 'export' ? '导出配对码' : '扫码导入'}
            </button>
          ))}
        </div>

        {tab === 'export' ? (
          <div role="tabpanel" id="ssk-panel-export" aria-labelledby="ssk-tab-export" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {exportable.length === 0 ? (
              <p className="ssk-hint">暂无可导出的同步目标。</p>
            ) : (
              <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <legend className="ssk-hint">选择要导出的目标</legend>
                {exportable.map((t) => (
                  <label key={t.id} className="ssk-check">
                    <input type="checkbox" checked={selected.has(t.id)} onChange={() => toggleTarget(t.id)} />
                    <span>{t.name}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <label className="ssk-field">
              PIN 保护（可选，4–8 位数字）
              <input
                className="ssk-input"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={pairing.pin}
                onChange={(e) => pairing.setPin(e.target.value.replace(/\D/g, ''))}
              />
            </label>
            <div className="ssk-actions">
              <button
                type="button"
                className="ssk-btn"
                data-variant="primary"
                disabled={pairing.isGenerating || pairing.selectedTargetIds.length === 0}
                onClick={() => void pairing.generate()}
              >
                {pairing.isGenerating ? '生成中…' : '生成配对码'}
              </button>
            </div>
            {pairing.exportError ? <p className="ssk-error" role="alert">{pairing.exportError}</p> : null}

            {pairing.qrImages.length > 0 ? (
              <div className="ssk-qr">
                <img
                  src={pairing.qrImages[pairing.activeSliceIndex]}
                  alt={`配对二维码 ${pairing.activeSliceIndex + 1} / ${pairing.totalSlices}`}
                />
                {pairing.totalSlices > 1 ? (
                  <div className="ssk-actions" role="group" aria-label="二维码分片翻页">
                    <button type="button" className="ssk-btn" disabled={pairing.activeSliceIndex === 0} onClick={() => pairing.setActiveSliceIndex(pairing.activeSliceIndex - 1)}>上一张</button>
                    <span className="ssk-hint" aria-live="polite">{pairing.activeSliceIndex + 1} / {pairing.totalSlices}</span>
                    <button type="button" className="ssk-btn" disabled={pairing.activeSliceIndex >= pairing.totalSlices - 1} onClick={() => pairing.setActiveSliceIndex(pairing.activeSliceIndex + 1)}>下一张</button>
                  </div>
                ) : null}
                <button type="button" className="ssk-btn" onClick={() => void copyLink()}>
                  {copied ? '已复制' : '复制通用 #sync= 网址'}
                </button>
                {pairing.excludedLocalDirCount > 0 ? (
                  <p className="ssk-hint" role="note">已自动跳过 {pairing.excludedLocalDirCount} 个桌面本地目录（仅限本机）。</p>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div role="tabpanel" id="ssk-panel-import" aria-labelledby="ssk-tab-import" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="ssk-actions">
              <button type="button" className="ssk-btn" data-variant="primary" onClick={() => fileRef.current?.click()}>
                扫码 / 选择二维码图片
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                capture="environment"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void pairing.decodeImageFile(f, importPin || undefined);
                }}
              />
            </div>
            <label className="ssk-field">
              或粘贴配对码 / 链接
              <textarea className="ssk-textarea" value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} />
            </label>
            {pairing.needPin ? (
              <label className="ssk-field">
                该配对码受 PIN 保护，请输入 PIN
                <input className="ssk-input" inputMode="numeric" autoComplete="off" maxLength={8} value={importPin} onChange={(e) => setImportPin(e.target.value.replace(/\D/g, ''))} />
              </label>
            ) : null}
            <div className="ssk-actions">
              <button
                type="button"
                className="ssk-btn"
                disabled={!text.trim() && !pairing.needPin}
                onClick={() => void pairing.decodeTextInput(text, importPin || undefined)}
              >
                识别
              </button>
            </div>
            {progress ? <p className="ssk-hint" aria-live="polite">已收集 {progress.received} / {progress.total} 张分片</p> : null}
            {pairing.importError ? <p className="ssk-error" role="alert">{pairing.importError}</p> : null}

            {preview ? (
              <div className="ssk-section">
                <h4 className="ssk-section-title">将导入 {preview.targets.length} 个同步目标</h4>
                <ul className="ssk-list">
                  {preview.targets.map((t) => {
                    const overwrite = pairingOptions.targets.some((l) => l.id === t.id);
                    return (
                      <li key={t.id} className="ssk-row">
                        <span>{t.name}</span>
                        <span className="ssk-badge" data-tone={overwrite ? 'warning' : 'success'}>{overwrite ? '覆盖现有' : '新增'}</span>
                      </li>
                    );
                  })}
                </ul>
                <label className="ssk-field">
                  导入方式
                  <select className="ssk-select" value={mode} onChange={(e) => setMode(e.target.value as PairingImportMode)}>
                    <option value="overwrite_cloud">以配对码为准（覆盖同名目标）</option>
                    <option value="merge">合并（保留本机已有目标）</option>
                  </select>
                </label>
                <div className="ssk-actions">
                  <button
                    type="button"
                    className="ssk-btn"
                    data-variant="primary"
                    onClick={async () => {
                      const merged = await pairing.applyImported(mode);
                      if (merged) onClose();
                    }}
                  >
                    确认导入
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
