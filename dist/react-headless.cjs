'use strict';

var core_cjs = require('./core.cjs');
var react = require('react');
var jsQR = require('jsqr');
var QRCode = require('qrcode');

function _interopDefault (e) { return e && e.__esModule ? e : { default: e }; }

var jsQR__default = /*#__PURE__*/_interopDefault(jsQR);
var QRCode__default = /*#__PURE__*/_interopDefault(QRCode);

// packages/react-headless/src/index.ts
function toFailure(e) {
  if (e instanceof core_cjs.SyncError) {
    return { ok: false, latency_ms: 0, message: e.message, status: e.status, error_code: e.code };
  }
  return { ok: false, latency_ms: 0, message: e instanceof Error ? e.message : String(e), error_code: "UNKNOWN" };
}
function useSyncTargets(options = {}) {
  const { appId, platform = "desktop", onChange, adapterFactory, fetchFn } = options;
  const targetsControlled = options.targets !== void 0;
  const policyControlled = options.policy !== void 0;
  const [innerTargets, setInnerTargets] = react.useState(() => options.defaultTargets ?? []);
  const [innerPolicy, setInnerPolicy] = react.useState(() => ({
    ...core_cjs.DEFAULT_SYNC_POLICY,
    ...options.defaultPolicy ?? {}
  }));
  const [optimisticTargets, setOptimisticTargets] = react.useState(null);
  const [optimisticPolicy, setOptimisticPolicy] = react.useState(null);
  const [testingTargetId, setTestingTargetId] = react.useState(null);
  const [testResults, setTestResults] = react.useState({});
  const targets = targetsControlled ? optimisticTargets && optimisticTargets.baseRef === options.targets ? optimisticTargets.value : options.targets : innerTargets;
  const policy = policyControlled ? optimisticPolicy && optimisticPolicy.baseRef === options.policy ? optimisticPolicy.value : options.policy : innerPolicy;
  const targetsRef = react.useRef(targets);
  const policyRef = react.useRef(policy);
  const controlledTargetsPropRef = react.useRef(options.targets);
  const controlledPolicyPropRef = react.useRef(options.policy);
  targetsRef.current = targets;
  policyRef.current = policy;
  controlledTargetsPropRef.current = options.targets;
  controlledPolicyPropRef.current = options.policy;
  const latest = react.useRef({ onChange, adapterFactory, fetchFn, appId });
  latest.current = { onChange, adapterFactory, fetchFn, appId };
  const commitTargets = react.useCallback(
    (next) => {
      targetsRef.current = next;
      if (targetsControlled) {
        setOptimisticTargets({ baseRef: controlledTargetsPropRef.current, value: next });
      } else {
        setInnerTargets(next);
      }
      latest.current.onChange?.({ targets: next, policy: policyRef.current });
    },
    [targetsControlled]
  );
  const commitPolicy = react.useCallback(
    (next) => {
      policyRef.current = next;
      if (policyControlled) {
        setOptimisticPolicy({ baseRef: controlledPolicyPropRef.current, value: next });
      } else {
        setInnerPolicy(next);
      }
      latest.current.onChange?.({ targets: targetsRef.current, policy: next });
    },
    [policyControlled]
  );
  const presets = react.useMemo(() => core_cjs.filterPresetsByPlatform(platform), [platform]);
  const addCustomTarget = react.useCallback(
    (target) => {
      const next = { ...target };
      commitTargets([...targetsRef.current, next]);
      return next;
    },
    [commitTargets]
  );
  const addTargetFromPreset = react.useCallback(
    (presetKey, overrideAppId) => {
      const built = core_cjs.buildTargetFromPreset(presetKey, overrideAppId ?? latest.current.appId);
      commitTargets([...targetsRef.current, built]);
      return built;
    },
    [commitTargets]
  );
  const updateTarget = react.useCallback(
    (id, patch) => {
      commitTargets(targetsRef.current.map((t) => t.id === id ? { ...t, ...patch, id: t.id } : t));
    },
    [commitTargets]
  );
  const removeTarget = react.useCallback(
    (id) => {
      commitTargets(targetsRef.current.filter((t) => t.id !== id));
      setTestResults((prev) => {
        if (!(id in prev)) return prev;
        const { [id]: _removed, ...rest } = prev;
        return rest;
      });
    },
    [commitTargets]
  );
  const toggleTarget = react.useCallback(
    (id, enabled) => {
      commitTargets(targetsRef.current.map((t) => t.id === id ? { ...t, enabled } : t));
    },
    [commitTargets]
  );
  const updatePolicy = react.useCallback(
    (patch) => {
      commitPolicy({ ...policyRef.current, ...patch });
    },
    [commitPolicy]
  );
  const resolveAdapter = react.useCallback(async (target) => {
    const { adapterFactory: factory, fetchFn: f } = latest.current;
    return factory ? factory(target) : core_cjs.createCoreStorageAdapter(target, f);
  }, []);
  const testTargetConnection = react.useCallback(
    async (target) => {
      setTestingTargetId(target.id);
      let result;
      try {
        const adapter = await resolveAdapter(target);
        result = await adapter.testConnection();
      } catch (e) {
        result = toFailure(e);
      }
      setTestResults((prev) => ({ ...prev, [target.id]: result }));
      setTestingTargetId((cur) => cur === target.id ? null : cur);
      return result;
    },
    [resolveAdapter]
  );
  const cleanupLegacyLayout = react.useCallback(
    async (target, force = false) => {
      const id = latest.current.appId;
      if (!id) {
        throw new core_cjs.SyncError({ code: "INVALID_CONFIG", message: "appId is required to clean up legacy layout", targetName: target.name });
      }
      const adapter = await resolveAdapter(target);
      return new core_cjs.SimpleSyncMigrator().cleanupMigratedLegacyFiles(adapter, id, { force });
    },
    [resolveAdapter]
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
    cleanupLegacyLayout
  };
}
var IDLE_STATE = {
  isSyncing: false,
  pendingDebounce: false,
  cooldownUntil: 0,
  cooldownRemainingSec: 0
};
function useSyncRunner(options) {
  const { delegate, autoStart = true } = options;
  const targetsRef = react.useRef(options.targets);
  targetsRef.current = options.targets;
  const onResultRef = react.useRef(options.onResult);
  onResultRef.current = options.onResult;
  const factoryRef = react.useRef(options.adapterFactory);
  factoryRef.current = options.adapterFactory;
  const policyRef = react.useRef(options.policy);
  policyRef.current = options.policy;
  const [state, setState] = react.useState(IDLE_STATE);
  const [, setTick] = react.useState(0);
  const [migrationReports, setMigrationReports] = react.useState({});
  const [singleResult, setSingleResult] = react.useState(void 0);
  const collectMigrations = react.useCallback((results) => {
    const found = results.filter((r) => r.migration);
    if (found.length === 0) return;
    setMigrationReports((prev) => {
      const next = { ...prev };
      for (const r of found) next[r.target_id] = r.migration;
      return next;
    });
  }, []);
  const engine = react.useMemo(
    () => new core_cjs.SimpleSyncEngine({
      delegate,
      fetchFn: options.fetchFn,
      adapterFactory: (t) => factoryRef.current ? factoryRef.current(t) : defaultFactory(t, options.fetchFn)
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [delegate, options.fetchFn]
  );
  const scheduler = react.useMemo(
    () => new core_cjs.SyncScheduler({
      engine,
      getTargets: () => targetsRef.current,
      policy: policyRef.current,
      onResult: (r) => {
        collectMigrations(r.results);
        onResultRef.current?.(r);
      }
    }),
    [engine, collectMigrations]
  );
  react.useEffect(() => {
    setState(scheduler.getState());
    const unsub = scheduler.subscribe(setState);
    if (autoStart) scheduler.start();
    return () => {
      unsub();
      scheduler.stop();
    };
  }, [scheduler, autoStart]);
  const policyKey = JSON.stringify(options.policy ?? {});
  react.useEffect(() => {
    scheduler.updatePolicy(policyRef.current ?? {});
  }, [scheduler, policyKey]);
  const cooldownUntil = state.cooldownUntil;
  react.useEffect(() => {
    if (!(cooldownUntil > Date.now())) return;
    const timer = setInterval(() => {
      setTick((n) => n + 1);
      if (Date.now() >= cooldownUntil) clearInterval(timer);
    }, 1e3);
    return () => clearInterval(timer);
  }, [cooldownUntil]);
  const cooldownRemainingSec = cooldownUntil > 0 ? Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1e3)) : 0;
  const syncAll = react.useCallback(
    async (force = true) => scheduler.syncNow({ force, fullPull: false, queueIfBusy: force }),
    [scheduler]
  );
  const fullVerify = react.useCallback(
    async () => scheduler.syncNow({ force: true, fullPull: true, queueIfBusy: true }),
    [scheduler]
  );
  const syncTarget = react.useCallback(
    async (targetId, opts) => {
      const target = targetsRef.current.find((t) => t.id === targetId);
      if (!target) return void 0;
      scheduler.clearCooldown();
      const result = await engine.syncSingleTarget(target, {
        force: Boolean(opts?.fullPull),
        queueIfBusy: opts?.queueIfBusy !== false
      });
      collectMigrations([result]);
      const at = (/* @__PURE__ */ new Date()).toISOString();
      setSingleResult({ ok: result.ok, started_at: at, finished_at: at, results: [result] });
      return result;
    },
    [engine, scheduler, collectMigrations]
  );
  const pullAuthBeforeLogin = react.useCallback(() => engine.pullAuthBeforeLogin(targetsRef.current), [engine]);
  const notifyLocalChange = react.useCallback(() => scheduler.notifyLocalChange(), [scheduler]);
  const clearCooldown = react.useCallback(() => {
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
    clearCooldown
  };
}
function pickLatest(a, b) {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b.finished_at) > Date.parse(a.finished_at) ? b : a;
}
function defaultFactory(target, fetchFn) {
  return core_cjs.createCoreStorageAdapter(target, fetchFn);
}
var PIN_RE = /^\d{4,8}$/;
function errMsg(e) {
  return e instanceof Error ? e.message : String(e);
}
async function decodeQrFromImageBlob(file) {
  let width;
  let height;
  let source;
  let cleanup = () => {
  };
  if (typeof createImageBitmap === "function") {
    const bmp = await createImageBitmap(file);
    width = bmp.width;
    height = bmp.height;
    source = bmp;
    cleanup = () => bmp.close?.();
  } else {
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Failed to load image"));
      img.src = url;
    });
    width = img.naturalWidth;
    height = img.naturalHeight;
    source = img;
    cleanup = () => URL.revokeObjectURL(url);
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    ctx.drawImage(source, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height);
    const code = jsQR__default.default(data.data, data.width, data.height, { inversionAttempts: "attemptBoth" });
    return code?.data ?? null;
  } finally {
    cleanup();
  }
}
function useDevicePairing(options) {
  const opts = react.useRef(options);
  opts.current = options;
  const [selectedTargetIds, setSelectedTargetIds] = react.useState(
    () => options.targets.filter((t) => t.type !== "local_dir").map((t) => t.id)
  );
  const [pin, setPin] = react.useState("");
  const [universalBaseUrl, setUniversalBaseUrl] = react.useState("");
  const [qrImages, setQrImages] = react.useState([]);
  const [activeSliceIndex, setActiveSliceIndexState] = react.useState(0);
  const [excludedLocalDirCount, setExcludedLocalDirCount] = react.useState(0);
  const [exportError, setExportError] = react.useState(null);
  const [isGenerating, setIsGenerating] = react.useState(false);
  const setActiveSliceIndex = react.useCallback((index) => {
    setActiveSliceIndexState((prev) => {
      const total = Math.max(1, qrCountRef.current);
      const n = Number.isFinite(index) ? Math.trunc(index) : prev;
      return Math.min(total - 1, Math.max(0, n));
    });
  }, []);
  const qrCountRef = react.useRef(0);
  const generate = react.useCallback(async () => {
    const o = opts.current;
    setExportError(null);
    const trimmedPin = pin.trim();
    if (trimmedPin && !PIN_RE.test(trimmedPin)) {
      const msg = "PIN must be 4-8 digits";
      setExportError(msg);
      return [];
    }
    const chosen = o.targets.filter((t) => selectedTargetIds.includes(t.id));
    if (chosen.length === 0) {
      setExportError("No target selected");
      return [];
    }
    setIsGenerating(true);
    try {
      const base = universalBaseUrl.trim();
      const enc = await core_cjs.encodePairingConfig({
        appId: o.appId,
        targets: chosen,
        policy: o.policy,
        extras: o.extras,
        pin: trimmedPin || void 0,
        excludeLocalDir: true,
        universalBaseUrl: base || void 0
      });
      const images = await Promise.all(
        enc.qrContents.map(
          (content) => QRCode__default.default.toDataURL(content, {
            errorCorrectionLevel: "L",
            margin: 2,
            width: o.qrWidth ?? 640,
            color: { dark: "#000000", light: "#ffffff" }
          })
        )
      );
      qrCountRef.current = images.length;
      setQrImages(images);
      setActiveSliceIndexState(0);
      setExcludedLocalDirCount(enc.excludedLocalDirCount);
      return images;
    } catch (e) {
      setExportError(errMsg(e));
      return [];
    } finally {
      setIsGenerating(false);
    }
  }, [pin, selectedTargetIds, universalBaseUrl]);
  const resetExport = react.useCallback(() => {
    qrCountRef.current = 0;
    setQrImages([]);
    setActiveSliceIndexState(0);
    setExcludedLocalDirCount(0);
    setExportError(null);
  }, []);
  const [importStatus, setImportStatus] = react.useState("idle");
  const [progress, setProgress] = react.useState(null);
  const [needPin, setNeedPin] = react.useState(false);
  const [decodedPreview, setDecodedPreview] = react.useState(null);
  const [importError, setImportError] = react.useState(null);
  const chunksRef = react.useRef(/* @__PURE__ */ new Map());
  const chunkTotalRef = react.useRef(0);
  const pendingTokenRef = react.useRef(null);
  const resetImport = react.useCallback(() => {
    chunksRef.current = /* @__PURE__ */ new Map();
    chunkTotalRef.current = 0;
    pendingTokenRef.current = null;
    setImportStatus("idle");
    setProgress(null);
    setNeedPin(false);
    setDecodedPreview(null);
    setImportError(null);
  }, []);
  const finishToken = react.useCallback(async (token, importPin) => {
    const trimmed = importPin?.trim();
    if (core_cjs.isPinProtectedPairingToken(token) && !trimmed) {
      pendingTokenRef.current = token;
      setNeedPin(true);
      setImportStatus("need_pin");
      setImportError(null);
      return null;
    }
    try {
      const decoded = await core_cjs.decodePairingToken(token, trimmed || void 0);
      pendingTokenRef.current = null;
      setNeedPin(false);
      setDecodedPreview(decoded);
      setImportStatus("decoded");
      setImportError(null);
      return decoded;
    } catch (e) {
      if (core_cjs.isPinProtectedPairingToken(token)) {
        pendingTokenRef.current = token;
        setNeedPin(true);
        setImportStatus("need_pin");
      } else {
        setImportStatus("error");
      }
      setImportError(errMsg(e));
      return null;
    }
  }, []);
  const decodeTextInput = react.useCallback(
    async (rawText, importPin) => {
      const text = (rawText || "").trim();
      if (!text) {
        if (pendingTokenRef.current) return finishToken(pendingTokenRef.current, importPin);
        setImportStatus("error");
        setImportError("Empty input");
        return null;
      }
      const pieces = text.split(/\s+/).filter(Boolean);
      const tokens = [];
      for (const piece of pieces) {
        const t = core_cjs.extractQrConfigToken(piece);
        if (t) tokens.push(t);
      }
      if (tokens.length === 0) {
        setImportStatus("error");
        setImportError("Unrecognized pairing code");
        return null;
      }
      const multipart = tokens.filter((t) => /^(?:SMPCFG1P|JKCFG1P):/i.test(t));
      if (multipart.length === 0) {
        resetCollector();
        return finishToken(tokens[0], importPin);
      }
      for (const raw of multipart) {
        const chunk = core_cjs.parseMultipartQrChunk(raw);
        if (!chunk) {
          setImportStatus("error");
          setImportError("Invalid pairing chunk (CRC mismatch)");
          return null;
        }
        if (chunkTotalRef.current && chunk.total !== chunkTotalRef.current) {
          chunksRef.current = /* @__PURE__ */ new Map();
        }
        chunkTotalRef.current = chunk.total;
        chunksRef.current.set(chunk.index, raw);
        setProgress({ protocol: chunk.prefix, received: chunksRef.current.size, total: chunk.total });
      }
      if (chunksRef.current.size < chunkTotalRef.current) {
        setImportStatus("collecting");
        setImportError(null);
        return null;
      }
      const assembled = core_cjs.assembleMultipartQrChunks([...chunksRef.current.values()]);
      if (!assembled) {
        setImportStatus("error");
        setImportError("Failed to assemble multipart pairing code");
        return null;
      }
      return finishToken(assembled, importPin);
      function resetCollector() {
        chunksRef.current = /* @__PURE__ */ new Map();
        chunkTotalRef.current = 0;
        setProgress(null);
      }
    },
    [finishToken]
  );
  const decodeImageFile = react.useCallback(
    async (file, importPin) => {
      try {
        const decoder = opts.current.decodeImageData ?? decodeQrFromImageBlob;
        const text = await decoder(file);
        if (!text) {
          setImportStatus("error");
          setImportError("No QR code found in image");
          return null;
        }
        return await decodeTextInput(text, importPin);
      } catch (e) {
        setImportStatus("error");
        setImportError(errMsg(e));
        return null;
      }
    },
    [decodeTextInput]
  );
  const applyImported = react.useCallback(
    async (mode = "overwrite_cloud") => {
      if (!decodedPreview) return null;
      const o = opts.current;
      const merged = core_cjs.applyDecodedPairingTargets(o.targets, decodedPreview.targets, mode);
      await o.onApply?.({
        targets: merged,
        policy: decodedPreview.policy,
        extras: decodedPreview.extras,
        appId: decodedPreview.appId,
        mode
      });
      chunksRef.current = /* @__PURE__ */ new Map();
      chunkTotalRef.current = 0;
      pendingTokenRef.current = null;
      setDecodedPreview(null);
      setProgress(null);
      setNeedPin(false);
      setImportStatus("idle");
      return merged;
    },
    [decodedPreview]
  );
  return {
    selectedTargetIds,
    setSelectedTargetIds,
    pin,
    setPin,
    universalBaseUrl,
    setUniversalBaseUrl,
    generate,
    qrImages,
    activeSliceIndex,
    totalSlices: qrImages.length,
    setActiveSliceIndex,
    excludedLocalDirCount,
    exportError,
    isGenerating,
    resetExport,
    importStatus,
    decodeTextInput,
    decodeImageFile,
    progress,
    needPin,
    decodedPreview,
    importError,
    applyImported,
    resetImport
  };
}

Object.defineProperty(exports, "SIMPLE_SYNC_KIT_VERSION", {
  enumerable: true,
  get: function () { return core_cjs.SIMPLE_SYNC_KIT_VERSION; }
});
exports.decodeQrFromImageBlob = decodeQrFromImageBlob;
exports.useDevicePairing = useDevicePairing;
exports.useSyncRunner = useSyncRunner;
exports.useSyncTargets = useSyncTargets;
