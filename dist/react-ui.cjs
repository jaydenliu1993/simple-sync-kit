'use strict';

var core_cjs = require('./core.cjs');
var react = require('react');
var reactHeadless_cjs = require('./react-headless.cjs');
var jsxRuntime = require('react/jsx-runtime');

// packages/react-ui/src/index.ts

// packages/react-ui/src/styles.ts
var SIMPLE_SYNC_STYLE_ID = "ssk-react-ui-styles";
var SIMPLE_SYNC_THEME_CSS = `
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
function injectSimpleSyncStyles(doc) {
  const d = doc ?? (typeof document !== "undefined" ? document : void 0);
  if (!d || !d.head) return null;
  const existing = d.getElementById(SIMPLE_SYNC_STYLE_ID);
  if (existing) return existing;
  const el = d.createElement("style");
  el.id = SIMPLE_SYNC_STYLE_ID;
  el.textContent = SIMPLE_SYNC_THEME_CSS;
  if (d.head.firstChild) {
    d.head.insertBefore(el, d.head.firstChild);
  } else {
    d.head.appendChild(el);
  }
  return el;
}
function cx(...parts) {
  return parts.filter(Boolean).join(" ");
}
var DIRECTION_LABEL = {
  bidirectional: "\u53CC\u5411\u540C\u6B65",
  push_only: "\u4EC5\u4E0A\u4F20",
  pull_only: "\u4EC5\u4E0B\u8F7D"
};
function groupRank(p) {
  if (p.category === "webdav") return p.region === "domestic" ? 0 : p.region === "international" ? 1 : 2;
  if (p.category === "s3") return 3;
  if (p.category === "local_dir") return 5;
  return 4;
}
function groupPresets(presets) {
  const map = /* @__PURE__ */ new Map();
  for (const p of presets) {
    const label = core_cjs.getSyncPresetGroupLabel(p);
    const g = map.get(label) ?? { rank: groupRank(p), label, items: [] };
    g.items.push(p);
    map.set(label, g);
  }
  return [...map.values()].sort((a, b) => a.rank - b.rank).map(({ label, items }) => ({ label, items }));
}
function statusBadge(t) {
  if (t.last_status === "ok") return { tone: "success", text: "\u540C\u6B65\u6B63\u5E38" };
  if (t.last_status === "cooldown") return { tone: "warning", text: "\u9650\u6D41\u51B7\u5374" };
  if (t.last_status === "error") return { tone: "danger", text: "\u540C\u6B65\u5931\u8D25" };
  return { tone: "neutral", text: "\u5C1A\u672A\u540C\u6B65" };
}
function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
}
function Switch({ checked, onChange, label, description, disabled }) {
  return /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-switch-row", children: [
    /* @__PURE__ */ jsxRuntime.jsxs("span", { className: "ssk-switch-label", children: [
      /* @__PURE__ */ jsxRuntime.jsx("span", { children: label }),
      description ? /* @__PURE__ */ jsxRuntime.jsx("span", { className: "ssk-hint", children: description }) : null
    ] }),
    /* @__PURE__ */ jsxRuntime.jsx(
      "button",
      {
        type: "button",
        role: "switch",
        "aria-checked": checked,
        "aria-label": label,
        disabled,
        className: "ssk-switch",
        onClick: () => onChange(!checked)
      }
    )
  ] });
}
function formatEndpointSummary(t) {
  if (t.type === "webdav") {
    const u2 = t.webdav_url?.trim() || "\u672A\u586B\u5199\u5730\u5740";
    return t.webdav_user?.trim() ? `${u2} \xB7 ${t.webdav_user.trim()}` : u2;
  }
  if (t.type === "local_dir") {
    return t.local_dir?.trim() || "\u672A\u9009\u62E9\u672C\u5730\u76EE\u5F55";
  }
  if (t.type === "s3") {
    const ep = t.s3_endpoint?.trim() || "\u672A\u586B\u5199 Endpoint";
    return t.s3_bucket?.trim() ? `${ep} / ${t.s3_bucket.trim()}` : ep;
  }
  const u = t.server_url?.trim() || "\u672A\u586B\u5199\u670D\u52A1\u5668\u5730\u5740";
  return t.server_username?.trim() ? `${u} \xB7 @${t.server_username.trim()}` : u;
}
function Field(props) {
  const external = props.value ?? "";
  const [draft, setDraft] = react.useState(external);
  const focusedRef = react.useRef(false);
  const lastEmittedRef = react.useRef(external);
  react.useEffect(() => {
    if (!focusedRef.current || external !== lastEmittedRef.current) {
      if (!focusedRef.current) {
        setDraft(external);
        lastEmittedRef.current = external;
      }
    }
  }, [external]);
  return /* @__PURE__ */ jsxRuntime.jsxs("label", { className: "ssk-field", children: [
    props.label,
    /* @__PURE__ */ jsxRuntime.jsx(
      "input",
      {
        className: "ssk-input",
        type: props.type ?? "text",
        value: draft,
        placeholder: props.placeholder,
        autoComplete: "off",
        spellCheck: false,
        onFocus: () => {
          focusedRef.current = true;
        },
        onBlur: () => {
          focusedRef.current = false;
          if (draft !== external) {
            setDraft(external);
          }
        },
        onChange: (e) => {
          const next = e.target.value;
          setDraft(next);
          lastEmittedRef.current = next;
          props.onChange(next);
        }
      }
    )
  ] });
}
function TargetFields({ target, onPatch }) {
  switch (target.type) {
    case "webdav":
      return /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-fields", children: [
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "WebDAV \u5730\u5740", value: target.webdav_url, onChange: (v) => onPatch({ webdav_url: v }) }),
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "\u7528\u6237\u540D", value: target.webdav_user, onChange: (v) => onPatch({ webdav_user: v }) }),
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "\u5BC6\u7801 / \u5E94\u7528\u4E13\u7528\u5BC6\u7801", type: "password", value: target.webdav_pass, onChange: (v) => onPatch({ webdav_pass: v }) })
      ] });
    case "s3":
      return /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-fields", children: [
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "Endpoint", value: target.s3_endpoint, onChange: (v) => onPatch({ s3_endpoint: v }) }),
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "Region", value: target.s3_region, onChange: (v) => onPatch({ s3_region: v }) }),
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "Bucket", value: target.s3_bucket, onChange: (v) => onPatch({ s3_bucket: v }) }),
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "\u8DEF\u5F84\u524D\u7F00", value: target.s3_prefix, onChange: (v) => onPatch({ s3_prefix: v }) }),
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "Access Key", value: target.s3_access_key, onChange: (v) => onPatch({ s3_access_key: v }) }),
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "Secret Key", type: "password", value: target.s3_secret_key, onChange: (v) => onPatch({ s3_secret_key: v }) })
      ] });
    case "local_dir":
      return /* @__PURE__ */ jsxRuntime.jsx("div", { className: "ssk-fields", children: /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "\u672C\u5730\u76EE\u5F55", value: target.local_dir, onChange: (v) => onPatch({ local_dir: v }) }) });
    default:
      return /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-fields", children: [
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "\u670D\u52A1\u5668\u5730\u5740", value: target.server_url, onChange: (v) => onPatch({ server_url: v }) }),
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "\u7528\u6237\u540D", value: target.server_username, onChange: (v) => onPatch({ server_username: v }) }),
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "Token", type: "password", value: target.server_token, onChange: (v) => onPatch({ server_token: v }) })
      ] });
  }
}
function TargetCard({ target, appId, hook, features, editSaveMode, onSyncTarget, classNames, footer }) {
  const [open, setOpen] = react.useState(false);
  const [draft, setDraft] = react.useState(target);
  const [syncingOne, setSyncingOne] = react.useState(false);
  react.useEffect(() => {
    if (!open) setDraft(target);
  }, [target, open]);
  const activeTarget = editSaveMode === "draft" && open ? draft : target;
  const applyPatch = (patch) => {
    if (editSaveMode === "draft") {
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
      local_dir: draft.local_dir?.trim()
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
  const configured = core_cjs.isTargetConfigured(target);
  const last = formatTime(target.last_synced_at);
  const showAttachments = features.attachments;
  const showPrivacy = features.privacyMode;
  const effectiveDir = appId ? core_cjs.formatEffectiveSyncDir(activeTarget, appId) : "";
  return /* @__PURE__ */ jsxRuntime.jsxs("li", { className: cx("ssk-card", classNames?.card), "data-target-id": target.id, children: [
    /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-card-head", children: [
      /* @__PURE__ */ jsxRuntime.jsxs("div", { style: { minWidth: 0 }, children: [
        /* @__PURE__ */ jsxRuntime.jsx("p", { className: "ssk-card-name", children: target.name }),
        /* @__PURE__ */ jsxRuntime.jsx("p", { className: "ssk-hint", style: { margin: "2px 0 2px", wordBreak: "break-all" }, children: formatEndpointSummary(target) }),
        effectiveDir ? /* @__PURE__ */ jsxRuntime.jsxs("p", { className: "ssk-hint", style: { margin: "0 0 4px", wordBreak: "break-all", opacity: 0.85 }, children: [
          "\u6570\u636E\u76EE\u5F55\uFF1A",
          effectiveDir
        ] }) : null,
        /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-meta", children: [
          /* @__PURE__ */ jsxRuntime.jsx("span", { className: "ssk-badge", children: core_cjs.getSyncTargetTypeLabel(target.type) }),
          target.provider && target.provider !== "custom" ? /* @__PURE__ */ jsxRuntime.jsx("span", { className: "ssk-badge", children: core_cjs.getSyncProviderLabel(target.provider) }) : null,
          /* @__PURE__ */ jsxRuntime.jsx("span", { className: "ssk-badge", children: DIRECTION_LABEL[target.direction] }),
          /* @__PURE__ */ jsxRuntime.jsx("span", { className: "ssk-badge", "data-tone": badge.tone, children: badge.text }),
          !configured ? /* @__PURE__ */ jsxRuntime.jsx("span", { className: "ssk-badge", "data-tone": "warning", children: "\u914D\u7F6E\u672A\u5B8C\u6574" }) : null
        ] })
      ] }),
      /* @__PURE__ */ jsxRuntime.jsx(
        "button",
        {
          type: "button",
          role: "switch",
          "aria-checked": target.enabled,
          "aria-label": `\u542F\u7528 ${target.name}`,
          className: "ssk-switch",
          onClick: () => hook.toggleTarget(target.id, !target.enabled)
        }
      )
    ] }),
    result ? /* @__PURE__ */ jsxRuntime.jsx("p", { className: result.ok ? "ssk-hint" : "ssk-error", role: "status", children: result.ok ? `\u8FDE\u63A5\u6210\u529F \xB7 ${result.latency_ms} ms` : `\u8FDE\u63A5\u5931\u8D25\uFF1A${result.message}` }) : null,
    last || target.last_message ? /* @__PURE__ */ jsxRuntime.jsxs("p", { className: "ssk-hint", children: [
      last ? `\u4E0A\u6B21\u540C\u6B65\uFF1A${last}` : "",
      last && target.last_message ? " \xB7 " : "",
      target.last_message ?? ""
    ] }) : null,
    /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-actions", children: [
      /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: cx("ssk-btn", classNames?.button), disabled: testing, onClick: () => void hook.testTargetConnection(activeTarget), children: testing ? "\u6D4B\u8BD5\u4E2D\u2026" : "\u6D4B\u8BD5\u8FDE\u63A5" }),
      onSyncTarget ? /* @__PURE__ */ jsxRuntime.jsx(
        "button",
        {
          type: "button",
          className: cx("ssk-btn", classNames?.button),
          disabled: syncingOne || !configured,
          onClick: async () => {
            setSyncingOne(true);
            try {
              await onSyncTarget(target.id);
            } finally {
              setSyncingOne(false);
            }
          },
          children: syncingOne ? "\u540C\u6B65\u4E2D\u2026" : "\u7ACB\u5373\u540C\u6B65"
        }
      ) : null,
      /* @__PURE__ */ jsxRuntime.jsx(
        "button",
        {
          type: "button",
          className: cx("ssk-btn", classNames?.button),
          "data-variant": "ghost",
          "aria-expanded": open,
          onClick: () => {
            if (!open) setDraft(target);
            setOpen((v) => !v);
          },
          children: open ? "\u6536\u8D77" : "\u7F16\u8F91"
        }
      ),
      /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: cx("ssk-btn", classNames?.button), "data-variant": "danger", onClick: () => hook.removeTarget(target.id), children: "\u5220\u9664" })
    ] }),
    open ? /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-fields", style: { display: "flex", flexDirection: "column", gap: 12 }, children: [
      /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-fields", children: [
        /* @__PURE__ */ jsxRuntime.jsx(Field, { label: "\u540D\u79F0", value: activeTarget.name, onChange: (v) => applyPatch({ name: v }) }),
        /* @__PURE__ */ jsxRuntime.jsxs("label", { className: "ssk-field", children: [
          "\u540C\u6B65\u65B9\u5411",
          /* @__PURE__ */ jsxRuntime.jsx(
            "select",
            {
              className: "ssk-select",
              value: activeTarget.direction,
              onChange: (e) => applyPatch({ direction: e.target.value }),
              children: Object.keys(DIRECTION_LABEL).map((d) => /* @__PURE__ */ jsxRuntime.jsx("option", { value: d, children: DIRECTION_LABEL[d] }, d))
            }
          )
        ] })
      ] }),
      /* @__PURE__ */ jsxRuntime.jsx(TargetFields, { target: activeTarget, onPatch: applyPatch }),
      showAttachments ? /* @__PURE__ */ jsxRuntime.jsx(
        Switch,
        {
          label: "\u540C\u6B65\u9644\u4EF6",
          description: "\u56FE\u7247\u4E0E\u6587\u4EF6\u5C06\u4E00\u5E76\u540C\u6B65\uFF0C\u5360\u7528\u66F4\u591A\u7A7A\u95F4",
          checked: activeTarget.sync_attachments,
          onChange: (v) => applyPatch({ sync_attachments: v })
        }
      ) : null,
      showPrivacy ? /* @__PURE__ */ jsxRuntime.jsx(
        Switch,
        {
          label: "\u5B8C\u5168\u7AEF\u5230\u7AEF\u52A0\u5BC6",
          description: "\u5173\u95ED\u65F6\u4EC5\u52A0\u5BC6\u8BA4\u8BC1\u4FE1\u606F\uFF0C\u6570\u636E\u4FDD\u6301\u53EF\u8BFB\u4EE5\u4FBF\u5728\u7F51\u76D8\u4E2D\u67E5\u770B",
          checked: activeTarget.privacy_mode === "full_e2ee",
          onChange: (v) => applyPatch({ privacy_mode: v ? "full_e2ee" : "plain_vault_enc_auth" })
        }
      ) : null,
      /* @__PURE__ */ jsxRuntime.jsx(
        Switch,
        {
          label: "\u5305\u542B\u5728\u201C\u5168\u90E8\u540C\u6B65\u201D\u4E2D",
          checked: activeTarget.include_in_sync_all,
          onChange: (v) => applyPatch({ include_in_sync_all: v })
        }
      ),
      editSaveMode === "draft" ? /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-actions", children: [
        /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: cx("ssk-btn", classNames?.button), "data-variant": "primary", onClick: saveDraft, children: "\u4FDD\u5B58\u66F4\u6539" }),
        /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: cx("ssk-btn", classNames?.button), "data-variant": "ghost", onClick: cancelDraft, children: "\u53D6\u6D88" })
      ] }) : null
    ] }) : null,
    footer
  ] });
}
function PresetDialog(props) {
  const groups = react.useMemo(() => groupPresets(props.presets), [props.presets]);
  react.useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") props.onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [props.onClose]);
  const themeAttr = props.theme && props.theme !== "auto" ? props.theme : void 0;
  return /* @__PURE__ */ jsxRuntime.jsx("div", { className: "ssk-overlay", "data-ssk-theme": themeAttr, onMouseDown: (e) => {
    if (e.target === e.currentTarget) props.onClose();
  }, children: /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-dialog ssk-root", "data-ssk-theme": themeAttr, role: "dialog", "aria-modal": "true", "aria-labelledby": "ssk-preset-title", children: [
    /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-row", children: [
      /* @__PURE__ */ jsxRuntime.jsx("h3", { className: "ssk-title", id: "ssk-preset-title", children: "\u9009\u62E9\u540C\u6B65\u670D\u52A1" }),
      /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: "ssk-btn", "data-variant": "ghost", "aria-label": "\u5173\u95ED", onClick: props.onClose, children: "\u2715" })
    ] }),
    groups.map((g) => /* @__PURE__ */ jsxRuntime.jsxs("section", { "aria-label": g.label, children: [
      /* @__PURE__ */ jsxRuntime.jsx("h4", { className: "ssk-group-title", children: g.label }),
      /* @__PURE__ */ jsxRuntime.jsx("div", { className: "ssk-preset-grid", children: g.items.map((p) => /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: "ssk-preset", title: p.hint, onClick: () => props.onPick(p.key), children: p.label }, p.key)) })
    ] }, g.label))
  ] }) });
}
function SyncSettingsPanel(props) {
  const {
    features: featureProps,
    slots,
    classNames,
    legacyTargetIds,
    onLegacyCleaned,
    onOpenPairing,
    onSyncTarget,
    onFullVerify,
    editSaveMode = "immediate",
    theme,
    title = "\u6570\u636E\u540C\u6B65",
    disableAutoStyles,
    ...hookOptions
  } = props;
  const features = {
    attachments: featureProps?.attachments ?? true,
    privacyMode: featureProps?.privacyMode ?? true,
    localDir: featureProps?.localDir ?? true,
    policy: featureProps?.policy ?? true
  };
  const hook = reactHeadless_cjs.useSyncTargets(hookOptions);
  const [pickerOpen, setPickerOpen] = react.useState(false);
  const [cleaning, setCleaning] = react.useState(false);
  react.useEffect(() => {
    if (!disableAutoStyles) injectSimpleSyncStyles();
  }, [disableAutoStyles]);
  const platform = hookOptions.platform ?? "desktop";
  const localAllowed = features.localDir && core_cjs.isLocalDirSupportedOnPlatform(platform);
  const presets = react.useMemo(
    () => localAllowed ? hook.presets : hook.presets.filter((p) => p.type !== "local_dir"),
    [hook.presets, localAllowed]
  );
  const visibleTargets = react.useMemo(
    () => localAllowed ? hook.targets : hook.targets.filter((t) => t.type !== "local_dir"),
    [hook.targets, localAllowed]
  );
  const legacyTargets = react.useMemo(
    () => visibleTargets.filter((t) => legacyTargetIds?.includes(t.id)),
    [visibleTargets, legacyTargetIds]
  );
  const policy = hook.policy;
  const setPolicy = (patch) => hook.updatePolicy(patch);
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
  const themeAttr = theme && theme !== "auto" ? theme : void 0;
  return /* @__PURE__ */ jsxRuntime.jsxs("div", { className: cx("ssk-root", classNames?.root), "data-ssk-theme": themeAttr, children: [
    /* @__PURE__ */ jsxRuntime.jsxs("div", { className: cx("ssk-header", classNames?.header), children: [
      /* @__PURE__ */ jsxRuntime.jsxs("div", { children: [
        /* @__PURE__ */ jsxRuntime.jsx("h2", { className: "ssk-title", children: title }),
        /* @__PURE__ */ jsxRuntime.jsx("p", { className: "ssk-subtitle", children: "\u6570\u636E\u5148\u5728\u672C\u5730\u4FDD\u5B58\uFF0C\u518D\u540C\u6B65\u5230\u4F60\u81EA\u5DF1\u7684\u7F51\u76D8\u6216\u670D\u52A1\u5668\u3002" })
      ] }),
      /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-actions", children: [
        slots?.headerExtra,
        onFullVerify ? /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: cx("ssk-btn", classNames?.button), "data-variant": "ghost", onClick: () => void onFullVerify(), children: "\u5168\u91CF\u6821\u9A8C" }) : null,
        onOpenPairing ? /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: cx("ssk-btn", classNames?.button), onClick: onOpenPairing, children: "\u8BBE\u5907\u914D\u5BF9" }) : null,
        /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: cx("ssk-btn", classNames?.button), "data-variant": "primary", onClick: () => setPickerOpen(true), children: "\u6DFB\u52A0\u540C\u6B65\u76EE\u6807" })
      ] })
    ] }),
    legacyTargets.length > 0 ? /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-banner", role: "status", children: [
      /* @__PURE__ */ jsxRuntime.jsx("span", { children: "\u68C0\u6D4B\u5230\u5DF2\u8FC1\u79FB\u7684\u65E7\u7248\u540C\u6B65\u76EE\u5F55\uFF0C\u53EF\u5B89\u5168\u6E05\u7406\u4EE5\u91CA\u653E\u7A7A\u95F4\u3002" }),
      /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: cx("ssk-btn", classNames?.button), disabled: cleaning, onClick: () => void runCleanup(), children: cleaning ? "\u6E05\u7406\u4E2D\u2026" : "\u6E05\u7406\u65E7\u76EE\u5F55" })
    ] }) : null,
    visibleTargets.length === 0 ? slots?.emptyState ?? /* @__PURE__ */ jsxRuntime.jsx("div", { className: "ssk-empty", children: "\u8FD8\u6CA1\u6709\u540C\u6B65\u76EE\u6807\u3002\u6DFB\u52A0\u4E00\u4E2A\u7F51\u76D8\u6216\u670D\u52A1\u5668\u5373\u53EF\u5F00\u59CB\u3002" }) : /* @__PURE__ */ jsxRuntime.jsx("ul", { className: "ssk-list", "aria-label": "\u540C\u6B65\u76EE\u6807", children: visibleTargets.map((t) => /* @__PURE__ */ jsxRuntime.jsx(
      TargetCard,
      {
        target: t,
        appId: hookOptions.appId,
        hook,
        features,
        editSaveMode,
        onSyncTarget,
        classNames,
        footer: slots?.targetFooter?.(t)
      },
      t.id
    )) }),
    features.policy ? /* @__PURE__ */ jsxRuntime.jsxs("section", { className: cx("ssk-section", classNames?.section), "aria-labelledby": "ssk-policy-title", children: [
      /* @__PURE__ */ jsxRuntime.jsx("h3", { className: "ssk-section-title", id: "ssk-policy-title", children: "\u81EA\u52A8\u540C\u6B65" }),
      /* @__PURE__ */ jsxRuntime.jsx(Switch, { label: "\u542F\u7528\u81EA\u52A8\u540C\u6B65", checked: policy.auto_sync_enabled, onChange: (v) => setPolicy({ auto_sync_enabled: v }) }),
      policy.auto_sync_enabled ? /* @__PURE__ */ jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [
        /* @__PURE__ */ jsxRuntime.jsx(
          Switch,
          {
            label: "\u53D8\u66F4\u540E\u81EA\u52A8\u63A8\u9001",
            description: `\u505C\u6B62\u7F16\u8F91 ${policy.debounce_seconds} \u79D2\u540E\u4E0A\u4F20`,
            checked: policy.push_on_change,
            onChange: (v) => setPolicy({ push_on_change: v })
          }
        ),
        policy.push_on_change ? /* @__PURE__ */ jsxRuntime.jsxs("label", { className: "ssk-field", children: [
          "\u9632\u6296\u5EF6\u8FDF\uFF08\u79D2\uFF09",
          /* @__PURE__ */ jsxRuntime.jsx(
            "input",
            {
              className: "ssk-input",
              type: "number",
              min: 1,
              max: 300,
              value: policy.debounce_seconds,
              onChange: (e) => setPolicy({ debounce_seconds: Math.max(1, Number(e.target.value) || 1) })
            }
          )
        ] }) : null,
        /* @__PURE__ */ jsxRuntime.jsx(Switch, { label: "\u767B\u5F55\u65F6\u62C9\u53D6\u6700\u65B0\u6570\u636E", checked: policy.pull_on_login, onChange: (v) => setPolicy({ pull_on_login: v }) }),
        /* @__PURE__ */ jsxRuntime.jsxs("label", { className: "ssk-field", children: [
          "\u5B9A\u65F6\u8F6E\u8BE2\u95F4\u9694\uFF08\u79D2\uFF0C0 \u4E3A\u5173\u95ED\uFF09",
          /* @__PURE__ */ jsxRuntime.jsx(
            "input",
            {
              className: "ssk-input",
              type: "number",
              min: 0,
              value: policy.poll_interval_seconds,
              onChange: (e) => setPolicy({ poll_interval_seconds: Math.max(0, Number(e.target.value) || 0) })
            }
          )
        ] }),
        /* @__PURE__ */ jsxRuntime.jsx(
          Switch,
          {
            label: "\u56FD\u5185 WebDAV \u76F4\u8FDE",
            description: "\u7ED5\u8FC7\u4EE3\u7406\u76F4\u63A5\u8BBF\u95EE\u56FD\u5185\u7F51\u76D8\uFF0C\u901F\u5EA6\u66F4\u5FEB",
            checked: policy.direct_china_webdav,
            onChange: (v) => setPolicy({ direct_china_webdav: v })
          }
        )
      ] }) : null
    ] }) : null,
    pickerOpen ? /* @__PURE__ */ jsxRuntime.jsx(
      PresetDialog,
      {
        presets,
        theme,
        onClose: () => setPickerOpen(false),
        onPick: (key) => {
          hook.addTargetFromPreset(key);
          setPickerOpen(false);
        }
      }
    ) : null
  ] });
}
function DevicePairModal(props) {
  const { open, onClose, defaultTab = "export", universalBaseUrl, theme, className, disableAutoStyles, ...pairingOptions } = props;
  const pairing = reactHeadless_cjs.useDevicePairing(pairingOptions);
  const [tab, setTab] = react.useState(defaultTab);
  const [text, setText] = react.useState("");
  const [importPin, setImportPin] = react.useState("");
  const [mode, setMode] = react.useState("overwrite_cloud");
  const [copied, setCopied] = react.useState(false);
  const fileRef = react.useRef(null);
  const { setUniversalBaseUrl, resetExport, resetImport } = pairing;
  react.useEffect(() => {
    if (!disableAutoStyles) injectSimpleSyncStyles();
  }, [disableAutoStyles]);
  react.useEffect(() => {
    if (universalBaseUrl !== void 0) setUniversalBaseUrl(universalBaseUrl);
  }, [universalBaseUrl, setUniversalBaseUrl]);
  react.useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  react.useEffect(() => {
    if (open) return;
    resetExport();
    resetImport();
    setText("");
    setImportPin("");
    setCopied(false);
  }, [open, resetExport, resetImport]);
  if (!open) return null;
  const exportable = pairingOptions.targets.filter((t) => t.type !== "local_dir");
  const selected = new Set(pairing.selectedTargetIds);
  const toggleTarget = (id) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    pairing.setSelectedTargetIds([...next]);
  };
  const copyLink = async () => {
    const chosen = pairingOptions.targets.filter((t) => selected.has(t.id));
    const enc = await core_cjs.encodePairingConfig({
      appId: pairingOptions.appId,
      targets: chosen,
      policy: pairingOptions.policy,
      extras: pairingOptions.extras,
      pin: pairing.pin.trim() || void 0,
      excludeLocalDir: true,
      universalBaseUrl: pairing.universalBaseUrl.trim() || void 0
    });
    await navigator.clipboard.writeText(enc.qrContents.join("\n"));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  const preview = pairing.decodedPreview;
  const progress = pairing.progress;
  const themeAttr = theme && theme !== "auto" ? theme : void 0;
  return /* @__PURE__ */ jsxRuntime.jsx("div", { className: "ssk-overlay", "data-ssk-theme": themeAttr, onMouseDown: (e) => {
    if (e.target === e.currentTarget) onClose();
  }, children: /* @__PURE__ */ jsxRuntime.jsxs("div", { className: cx("ssk-dialog", "ssk-root", className), "data-ssk-theme": themeAttr, role: "dialog", "aria-modal": "true", "aria-labelledby": "ssk-pair-title", children: [
    /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-row", children: [
      /* @__PURE__ */ jsxRuntime.jsx("h3", { className: "ssk-title", id: "ssk-pair-title", children: "\u8BBE\u5907\u914D\u5BF9" }),
      /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: "ssk-btn", "data-variant": "ghost", "aria-label": "\u5173\u95ED", onClick: onClose, children: "\u2715" })
    ] }),
    /* @__PURE__ */ jsxRuntime.jsx("div", { className: "ssk-tabs", role: "tablist", "aria-label": "\u914D\u5BF9\u65B9\u5F0F", children: ["export", "import"].map((t) => /* @__PURE__ */ jsxRuntime.jsx(
      "button",
      {
        type: "button",
        role: "tab",
        id: `ssk-tab-${t}`,
        "aria-selected": tab === t,
        "aria-controls": `ssk-panel-${t}`,
        className: "ssk-tab",
        onClick: () => setTab(t),
        children: t === "export" ? "\u5BFC\u51FA\u914D\u5BF9\u7801" : "\u626B\u7801\u5BFC\u5165"
      },
      t
    )) }),
    tab === "export" ? /* @__PURE__ */ jsxRuntime.jsxs("div", { role: "tabpanel", id: "ssk-panel-export", "aria-labelledby": "ssk-tab-export", style: { display: "flex", flexDirection: "column", gap: 12 }, children: [
      exportable.length === 0 ? /* @__PURE__ */ jsxRuntime.jsx("p", { className: "ssk-hint", children: "\u6682\u65E0\u53EF\u5BFC\u51FA\u7684\u540C\u6B65\u76EE\u6807\u3002" }) : /* @__PURE__ */ jsxRuntime.jsxs("fieldset", { style: { border: 0, margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 }, children: [
        /* @__PURE__ */ jsxRuntime.jsx("legend", { className: "ssk-hint", children: "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u76EE\u6807" }),
        exportable.map((t) => /* @__PURE__ */ jsxRuntime.jsxs("label", { className: "ssk-check", children: [
          /* @__PURE__ */ jsxRuntime.jsx("input", { type: "checkbox", checked: selected.has(t.id), onChange: () => toggleTarget(t.id) }),
          /* @__PURE__ */ jsxRuntime.jsx("span", { children: t.name })
        ] }, t.id))
      ] }),
      /* @__PURE__ */ jsxRuntime.jsxs("label", { className: "ssk-field", children: [
        "PIN \u4FDD\u62A4\uFF08\u53EF\u9009\uFF0C4\u20138 \u4F4D\u6570\u5B57\uFF09",
        /* @__PURE__ */ jsxRuntime.jsx(
          "input",
          {
            className: "ssk-input",
            inputMode: "numeric",
            autoComplete: "off",
            maxLength: 8,
            value: pairing.pin,
            onChange: (e) => pairing.setPin(e.target.value.replace(/\D/g, ""))
          }
        )
      ] }),
      /* @__PURE__ */ jsxRuntime.jsx("div", { className: "ssk-actions", children: /* @__PURE__ */ jsxRuntime.jsx(
        "button",
        {
          type: "button",
          className: "ssk-btn",
          "data-variant": "primary",
          disabled: pairing.isGenerating || pairing.selectedTargetIds.length === 0,
          onClick: () => void pairing.generate(),
          children: pairing.isGenerating ? "\u751F\u6210\u4E2D\u2026" : "\u751F\u6210\u914D\u5BF9\u7801"
        }
      ) }),
      pairing.exportError ? /* @__PURE__ */ jsxRuntime.jsx("p", { className: "ssk-error", role: "alert", children: pairing.exportError }) : null,
      pairing.qrImages.length > 0 ? /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-qr", children: [
        /* @__PURE__ */ jsxRuntime.jsx(
          "img",
          {
            src: pairing.qrImages[pairing.activeSliceIndex],
            alt: `\u914D\u5BF9\u4E8C\u7EF4\u7801 ${pairing.activeSliceIndex + 1} / ${pairing.totalSlices}`
          }
        ),
        pairing.totalSlices > 1 ? /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-actions", role: "group", "aria-label": "\u4E8C\u7EF4\u7801\u5206\u7247\u7FFB\u9875", children: [
          /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: "ssk-btn", disabled: pairing.activeSliceIndex === 0, onClick: () => pairing.setActiveSliceIndex(pairing.activeSliceIndex - 1), children: "\u4E0A\u4E00\u5F20" }),
          /* @__PURE__ */ jsxRuntime.jsxs("span", { className: "ssk-hint", "aria-live": "polite", children: [
            pairing.activeSliceIndex + 1,
            " / ",
            pairing.totalSlices
          ] }),
          /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: "ssk-btn", disabled: pairing.activeSliceIndex >= pairing.totalSlices - 1, onClick: () => pairing.setActiveSliceIndex(pairing.activeSliceIndex + 1), children: "\u4E0B\u4E00\u5F20" })
        ] }) : null,
        /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: "ssk-btn", onClick: () => void copyLink(), children: copied ? "\u5DF2\u590D\u5236" : "\u590D\u5236\u901A\u7528 #sync= \u7F51\u5740" }),
        pairing.excludedLocalDirCount > 0 ? /* @__PURE__ */ jsxRuntime.jsxs("p", { className: "ssk-hint", role: "note", children: [
          "\u5DF2\u81EA\u52A8\u8DF3\u8FC7 ",
          pairing.excludedLocalDirCount,
          " \u4E2A\u684C\u9762\u672C\u5730\u76EE\u5F55\uFF08\u4EC5\u9650\u672C\u673A\uFF09\u3002"
        ] }) : null
      ] }) : null
    ] }) : /* @__PURE__ */ jsxRuntime.jsxs("div", { role: "tabpanel", id: "ssk-panel-import", "aria-labelledby": "ssk-tab-import", style: { display: "flex", flexDirection: "column", gap: 12 }, children: [
      /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-actions", children: [
        /* @__PURE__ */ jsxRuntime.jsx("button", { type: "button", className: "ssk-btn", "data-variant": "primary", onClick: () => fileRef.current?.click(), children: "\u626B\u7801 / \u9009\u62E9\u4E8C\u7EF4\u7801\u56FE\u7247" }),
        /* @__PURE__ */ jsxRuntime.jsx(
          "input",
          {
            ref: fileRef,
            type: "file",
            accept: "image/*",
            capture: "environment",
            hidden: true,
            onChange: (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void pairing.decodeImageFile(f, importPin || void 0);
            }
          }
        )
      ] }),
      /* @__PURE__ */ jsxRuntime.jsxs("label", { className: "ssk-field", children: [
        "\u6216\u7C98\u8D34\u914D\u5BF9\u7801 / \u94FE\u63A5",
        /* @__PURE__ */ jsxRuntime.jsx("textarea", { className: "ssk-textarea", value: text, spellCheck: false, onChange: (e) => setText(e.target.value) })
      ] }),
      pairing.needPin ? /* @__PURE__ */ jsxRuntime.jsxs("label", { className: "ssk-field", children: [
        "\u8BE5\u914D\u5BF9\u7801\u53D7 PIN \u4FDD\u62A4\uFF0C\u8BF7\u8F93\u5165 PIN",
        /* @__PURE__ */ jsxRuntime.jsx("input", { className: "ssk-input", inputMode: "numeric", autoComplete: "off", maxLength: 8, value: importPin, onChange: (e) => setImportPin(e.target.value.replace(/\D/g, "")) })
      ] }) : null,
      /* @__PURE__ */ jsxRuntime.jsx("div", { className: "ssk-actions", children: /* @__PURE__ */ jsxRuntime.jsx(
        "button",
        {
          type: "button",
          className: "ssk-btn",
          disabled: !text.trim() && !pairing.needPin,
          onClick: () => void pairing.decodeTextInput(text, importPin || void 0),
          children: "\u8BC6\u522B"
        }
      ) }),
      progress ? /* @__PURE__ */ jsxRuntime.jsxs("p", { className: "ssk-hint", "aria-live": "polite", children: [
        "\u5DF2\u6536\u96C6 ",
        progress.received,
        " / ",
        progress.total,
        " \u5F20\u5206\u7247"
      ] }) : null,
      pairing.importError ? /* @__PURE__ */ jsxRuntime.jsx("p", { className: "ssk-error", role: "alert", children: pairing.importError }) : null,
      preview ? /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "ssk-section", children: [
        /* @__PURE__ */ jsxRuntime.jsxs("h4", { className: "ssk-section-title", children: [
          "\u5C06\u5BFC\u5165 ",
          preview.targets.length,
          " \u4E2A\u540C\u6B65\u76EE\u6807"
        ] }),
        /* @__PURE__ */ jsxRuntime.jsx("ul", { className: "ssk-list", children: preview.targets.map((t) => {
          const overwrite = pairingOptions.targets.some((l) => l.id === t.id);
          return /* @__PURE__ */ jsxRuntime.jsxs("li", { className: "ssk-row", children: [
            /* @__PURE__ */ jsxRuntime.jsx("span", { children: t.name }),
            /* @__PURE__ */ jsxRuntime.jsx("span", { className: "ssk-badge", "data-tone": overwrite ? "warning" : "success", children: overwrite ? "\u8986\u76D6\u73B0\u6709" : "\u65B0\u589E" })
          ] }, t.id);
        }) }),
        /* @__PURE__ */ jsxRuntime.jsxs("label", { className: "ssk-field", children: [
          "\u5BFC\u5165\u65B9\u5F0F",
          /* @__PURE__ */ jsxRuntime.jsxs("select", { className: "ssk-select", value: mode, onChange: (e) => setMode(e.target.value), children: [
            /* @__PURE__ */ jsxRuntime.jsx("option", { value: "overwrite_cloud", children: "\u4EE5\u914D\u5BF9\u7801\u4E3A\u51C6\uFF08\u8986\u76D6\u540C\u540D\u76EE\u6807\uFF09" }),
            /* @__PURE__ */ jsxRuntime.jsx("option", { value: "merge", children: "\u5408\u5E76\uFF08\u4FDD\u7559\u672C\u673A\u5DF2\u6709\u76EE\u6807\uFF09" })
          ] })
        ] }),
        /* @__PURE__ */ jsxRuntime.jsx("div", { className: "ssk-actions", children: /* @__PURE__ */ jsxRuntime.jsx(
          "button",
          {
            type: "button",
            className: "ssk-btn",
            "data-variant": "primary",
            onClick: async () => {
              const merged = await pairing.applyImported(mode);
              if (merged) onClose();
            },
            children: "\u786E\u8BA4\u5BFC\u5165"
          }
        ) })
      ] }) : null
    ] })
  ] }) });
}
function formatCooldown(totalSec) {
  const s = Math.max(0, Math.ceil(Number.isFinite(totalSec) ? totalSec : 0));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}
function SyncStatusButton(props) {
  const { isSyncing, cooldownRemainingSec = 0, health = "idle", showLabel = true, onClick, className, icon, disableAutoStyles } = props;
  react.useEffect(() => {
    if (!disableAutoStyles) injectSimpleSyncStyles();
  }, [disableAutoStyles]);
  const cooling = cooldownRemainingSec > 0;
  const state = isSyncing ? "syncing" : cooling ? "cooldown" : health === "error" ? "error" : health === "ok" ? "ok" : "idle";
  const label = isSyncing ? "\u540C\u6B65\u4E2D\u2026" : cooling ? `\u9650\u6D41\u51B7\u5374 ${formatCooldown(cooldownRemainingSec)}` : state === "error" ? "\u540C\u6B65\u5931\u8D25" : health === "unconfigured" ? "\u672A\u914D\u7F6E\u540C\u6B65" : "\u540C\u6B65";
  return /* @__PURE__ */ jsxRuntime.jsxs(
    "button",
    {
      type: "button",
      className: cx("ssk-btn", "ssk-status-btn", className),
      "data-state": state,
      "data-variant": "ghost",
      disabled: isSyncing || cooling,
      "aria-busy": isSyncing ? true : void 0,
      "aria-label": label,
      title: label,
      onClick,
      children: [
        icon ?? /* @__PURE__ */ jsxRuntime.jsx("span", { className: "ssk-dot", "aria-hidden": "true" }),
        showLabel ? /* @__PURE__ */ jsxRuntime.jsx("span", { "aria-live": "polite", children: label }) : /* @__PURE__ */ jsxRuntime.jsx("span", { "aria-live": "polite", style: { position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }, children: label })
      ]
    }
  );
}

Object.defineProperty(exports, "SIMPLE_SYNC_KIT_VERSION", {
  enumerable: true,
  get: function () { return core_cjs.SIMPLE_SYNC_KIT_VERSION; }
});
exports.DevicePairModal = DevicePairModal;
exports.SIMPLE_SYNC_STYLE_ID = SIMPLE_SYNC_STYLE_ID;
exports.SIMPLE_SYNC_THEME_CSS = SIMPLE_SYNC_THEME_CSS;
exports.SyncSettingsPanel = SyncSettingsPanel;
exports.SyncStatusButton = SyncStatusButton;
exports.formatCooldown = formatCooldown;
exports.groupPresets = groupPresets;
exports.injectSimpleSyncStyles = injectSimpleSyncStyles;
