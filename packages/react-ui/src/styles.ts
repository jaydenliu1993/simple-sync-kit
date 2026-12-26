/**
 * Semantic CSS-variable theme for @simple-sync-kit/react-ui.
 *
 * Override any `--ssk-*` variable on `:root` (or any ancestor) to re-brand, e.g.
 *   :root { --ssk-accent: #e5484d; }
 */
export const SIMPLE_SYNC_STYLE_ID = 'ssk-react-ui-styles';

export const SIMPLE_SYNC_THEME_CSS = `
:where(:root) {
  --ssk-accent: #2563eb;
  --ssk-accent-hover: #1d4ed8;
  --ssk-accent-fg: #ffffff;
  --ssk-bg: #ffffff;
  --ssk-surface: #ffffff;
  --ssk-surface-muted: #f5f6f8;
  --ssk-border: #e3e5ea;
  --ssk-text: #14161a;
  --ssk-text-muted: #6b7280;
  --ssk-success: #16a34a;
  --ssk-warning: #d97706;
  --ssk-danger: #dc2626;
  --ssk-radius: 10px;
}
@media (prefers-color-scheme: dark) {
  :where(:root:not([data-ssk-theme="light"])) {
    --ssk-accent: #3b82f6;
    --ssk-accent-hover: #60a5fa;
    --ssk-bg: #111317;
    --ssk-surface: #1a1d23;
    --ssk-surface-muted: #23262e;
    --ssk-border: #2e323b;
    --ssk-text: #f2f3f5;
    --ssk-text-muted: #9ca3af;
  }
}
:where([data-ssk-theme="light"]) {
  --ssk-bg: #ffffff;
  --ssk-surface: #ffffff;
  --ssk-surface-muted: #f5f6f8;
  --ssk-border: #e3e5ea;
  --ssk-text: #14161a;
  --ssk-text-muted: #6b7280;
}
[data-ssk-theme="dark"] {
  --ssk-accent: #3b82f6;
  --ssk-accent-hover: #60a5fa;
  --ssk-bg: #111317;
  --ssk-surface: #1a1d23;
  --ssk-surface-muted: #23262e;
  --ssk-border: #2e323b;
  --ssk-text: #f2f3f5;
  --ssk-text-muted: #9ca3af;
}

.ssk-root, .ssk-root * { box-sizing: border-box; }
.ssk-root {
  color: var(--ssk-text);
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  display: flex; flex-direction: column; gap: 16px;
}
.ssk-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.ssk-title { margin: 0; font-size: 16px; font-weight: 600; }
.ssk-subtitle { margin: 2px 0 0; color: var(--ssk-text-muted); font-size: 12px; }
.ssk-section { background: var(--ssk-surface); border: 1px solid var(--ssk-border); border-radius: var(--ssk-radius); padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.ssk-section-title { margin: 0; font-size: 13px; font-weight: 600; }
.ssk-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.ssk-card { background: var(--ssk-surface); border: 1px solid var(--ssk-border); border-radius: var(--ssk-radius); padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
.ssk-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.ssk-card-name { font-weight: 600; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ssk-meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.ssk-badge { display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: 999px; font-size: 12px; background: var(--ssk-surface-muted); color: var(--ssk-text-muted); border: 1px solid var(--ssk-border); }
.ssk-badge[data-tone="success"] { color: var(--ssk-success); border-color: currentColor; background: transparent; }
.ssk-badge[data-tone="warning"] { color: var(--ssk-warning); border-color: currentColor; background: transparent; }
.ssk-badge[data-tone="danger"] { color: var(--ssk-danger); border-color: currentColor; background: transparent; }
.ssk-hint { color: var(--ssk-text-muted); font-size: 12px; margin: 0; }
.ssk-error { color: var(--ssk-danger); font-size: 12px; margin: 0; }
.ssk-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.ssk-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.ssk-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; }
.ssk-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ssk-text-muted); }
.ssk-input, .ssk-textarea, .ssk-select {
  width: 100%; padding: 7px 10px; font: inherit; color: var(--ssk-text); background: var(--ssk-bg);
  border: 1px solid var(--ssk-border); border-radius: calc(var(--ssk-radius) - 3px); outline: none;
}
.ssk-textarea { min-height: 84px; resize: vertical; }
.ssk-input:focus-visible, .ssk-textarea:focus-visible, .ssk-select:focus-visible,
.ssk-btn:focus-visible, .ssk-switch:focus-visible, .ssk-tab:focus-visible, .ssk-preset:focus-visible {
  outline: 2px solid var(--ssk-accent); outline-offset: 2px;
}
.ssk-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; cursor: pointer;
  padding: 6px 12px; font: inherit; font-weight: 500; color: var(--ssk-text); background: var(--ssk-surface);
  border: 1px solid var(--ssk-border); border-radius: calc(var(--ssk-radius) - 2px);
  transition: background .15s, border-color .15s;
}
.ssk-btn:hover:not(:disabled) { background: var(--ssk-surface-muted); }
.ssk-btn:disabled { opacity: .55; cursor: not-allowed; }
.ssk-btn[data-variant="primary"] { background: var(--ssk-accent); border-color: var(--ssk-accent); color: var(--ssk-accent-fg); }
.ssk-btn[data-variant="primary"]:hover:not(:disabled) { background: var(--ssk-accent-hover); border-color: var(--ssk-accent-hover); }
.ssk-btn[data-variant="ghost"] { border-color: transparent; background: transparent; color: var(--ssk-text-muted); }
.ssk-btn[data-variant="danger"] { color: var(--ssk-danger); }
.ssk-switch-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.ssk-switch-label { display: flex; flex-direction: column; }
.ssk-switch {
  position: relative; flex: none; width: 36px; height: 20px; padding: 0; cursor: pointer;
  border: none; border-radius: 999px; background: var(--ssk-border); transition: background .15s;
}
.ssk-switch::after {
  content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
  background: #fff; transition: transform .15s;
}
.ssk-switch[aria-checked="true"] { background: var(--ssk-accent); }
.ssk-switch[aria-checked="true"]::after { transform: translateX(16px); }
.ssk-switch:disabled { opacity: .55; cursor: not-allowed; }
.ssk-banner {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px;
  background: var(--ssk-surface-muted); border: 1px solid var(--ssk-border); border-radius: var(--ssk-radius);
  font-size: 13px; color: var(--ssk-text-muted);
}
.ssk-empty { text-align: center; padding: 28px 16px; color: var(--ssk-text-muted); border: 1px dashed var(--ssk-border); border-radius: var(--ssk-radius); }
.ssk-overlay { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(0,0,0,.45); }
.ssk-dialog {
  width: 100%; max-width: 520px; max-height: 88vh; overflow: auto; color: var(--ssk-text); background: var(--ssk-surface);
  border: 1px solid var(--ssk-border); border-radius: calc(var(--ssk-radius) + 4px); padding: 20px; display: flex; flex-direction: column; gap: 14px;
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  box-shadow: 0 20px 50px rgba(0,0,0,.25);
}
.ssk-group-title { margin: 8px 0 6px; font-size: 12px; font-weight: 600; color: var(--ssk-text-muted); }
.ssk-preset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.ssk-preset {
  text-align: left; cursor: pointer; padding: 8px 10px; font: inherit; color: var(--ssk-text); background: var(--ssk-bg);
  border: 1px solid var(--ssk-border); border-radius: calc(var(--ssk-radius) - 2px);
}
.ssk-preset:hover { border-color: var(--ssk-accent); }
.ssk-tabs { display: flex; gap: 4px; padding: 3px; background: var(--ssk-surface-muted); border-radius: calc(var(--ssk-radius) - 2px); }
.ssk-tab { flex: 1; padding: 6px 10px; cursor: pointer; font: inherit; color: var(--ssk-text-muted); background: transparent; border: none; border-radius: calc(var(--ssk-radius) - 4px); }
.ssk-tab[aria-selected="true"] { color: var(--ssk-text); background: var(--ssk-surface); box-shadow: 0 1px 2px rgba(0,0,0,.12); }
.ssk-qr { display: flex; flex-direction: column; align-items: center; gap: 8px; }
.ssk-qr img { width: 240px; max-width: 100%; height: auto; background: #fff; border-radius: 8px; border: 1px solid var(--ssk-border); }
.ssk-check { display: flex; align-items: center; gap: 8px; }
.ssk-status-btn { position: relative; }
.ssk-status-btn .ssk-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ssk-text-muted); }
.ssk-status-btn[data-state="ok"] .ssk-dot { background: var(--ssk-success); }
.ssk-status-btn[data-state="error"] .ssk-dot { background: var(--ssk-danger); }
.ssk-status-btn[data-state="cooldown"] .ssk-dot { background: var(--ssk-warning); }
.ssk-status-btn[data-state="syncing"] .ssk-dot { background: var(--ssk-accent); animation: ssk-pulse 1s ease-in-out infinite; }
@keyframes ssk-pulse { 50% { opacity: .3; } }
@media (prefers-reduced-motion: reduce) { .ssk-status-btn .ssk-dot { animation: none !important; } .ssk-switch, .ssk-switch::after, .ssk-btn { transition: none; } }
`;

/** Idempotently injects the default theme stylesheet into `document.head`. Safe in SSR (no-op). */
export function injectSimpleSyncStyles(doc?: Document): HTMLStyleElement | null {
  const d = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!d || !d.head) return null;
  const existing = d.getElementById(SIMPLE_SYNC_STYLE_ID);
  if (existing) return existing as HTMLStyleElement;
  const el = d.createElement('style');
  el.id = SIMPLE_SYNC_STYLE_ID;
  el.textContent = SIMPLE_SYNC_THEME_CSS;
  // Insert at the start of <head> so host app CSS overrides naturally take precedence without specificity wars
  if (d.head.firstChild) {
    d.head.insertBefore(el, d.head.firstChild);
  } else {
    d.head.appendChild(el);
  }
  return el;
}

/** Joins truthy class names. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}
