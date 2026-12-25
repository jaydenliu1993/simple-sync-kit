import { useCallback, useRef, useState } from 'react';
import jsQR from 'jsqr';
import QRCode from 'qrcode';
import {
  applyDecodedPairingTargets,
  assembleMultipartQrChunks,
  decodePairingToken,
  encodePairingConfig,
  extractQrConfigToken,
  isPinProtectedPairingToken,
  parseMultipartQrChunk,
  type PairingDecodeResult,
  type PairingImportMode,
  type SyncPolicyConfig,
  type SyncTargetConfig,
} from '@simple-sync-kit/core';

const PIN_RE = /^\d{4,8}$/;

export interface PairingApplyPayload {
  targets: SyncTargetConfig[];
  policy?: Partial<SyncPolicyConfig>;
  extras?: Record<string, unknown>;
  appId?: string;
  mode: PairingImportMode;
}

export interface UseDevicePairingOptions {
  appId?: string;
  /** Current local targets (export source, and base for merge/overwrite on import). */
  targets: SyncTargetConfig[];
  policy?: Partial<SyncPolicyConfig>;
  extras?: Record<string, unknown>;
  /** Called by `applyImported` with the final persisted configuration. */
  onApply?: (payload: PairingApplyPayload) => void | Promise<void>;
  /** Override image -> text QR decoding (defaults to browser Canvas + jsQR). */
  decodeImageData?: (file: Blob) => Promise<string | null>;
  /** QR image width in px (default 640). */
  qrWidth?: number;
}

export interface ImportProgress {
  protocol?: 'SMPCFG1P' | 'JKCFG1P';
  received: number;
  total: number;
}

export type ImportStatus = 'idle' | 'collecting' | 'need_pin' | 'decoded' | 'error';

export interface UseDevicePairingResult {
  // ---- export ----
  selectedTargetIds: string[];
  setSelectedTargetIds: (ids: string[]) => void;
  pin: string;
  setPin: (pin: string) => void;
  universalBaseUrl: string;
  setUniversalBaseUrl: (url: string) => void;
  generate: () => Promise<string[]>;
  qrImages: string[];
  activeSliceIndex: number;
  totalSlices: number;
  setActiveSliceIndex: (index: number) => void;
  excludedLocalDirCount: number;
  exportError: string | null;
  isGenerating: boolean;
  resetExport: () => void;
  // ---- import ----
  importStatus: ImportStatus;
  decodeTextInput: (rawText: string, pin?: string) => Promise<PairingDecodeResult | null>;
  decodeImageFile: (file: Blob, pin?: string) => Promise<PairingDecodeResult | null>;
  progress: ImportProgress | null;
  needPin: boolean;
  decodedPreview: PairingDecodeResult | null;
  importError: string | null;
  applyImported: (mode?: PairingImportMode) => Promise<SyncTargetConfig[] | null>;
  resetImport: () => void;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Browser Canvas + jsQR decoder. */
export async function decodeQrFromImageBlob(file: Blob): Promise<string | null> {
  let width: number;
  let height: number;
  let source: CanvasImageSource;
  let cleanup = () => {};
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(file);
    width = bmp.width;
    height = bmp.height;
    source = bmp;
    cleanup = () => bmp.close?.();
  } else {
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to load image'));
      img.src = url;
    });
    width = img.naturalWidth;
    height = img.naturalHeight;
    source = img;
    cleanup = () => URL.revokeObjectURL(url);
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(source, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height);
    const code = jsQR(data.data, data.width, data.height, { inversionAttempts: 'attemptBoth' });
    return code?.data ?? null;
  } finally {
    cleanup();
  }
}

export function useDevicePairing(options: UseDevicePairingOptions): UseDevicePairingResult {
  const opts = useRef(options);
  opts.current = options;

  // ---------------- export state ----------------
  const [selectedTargetIds, setSelectedTargetIds] = useState<string[]>(() =>
    options.targets.filter((t) => t.type !== 'local_dir').map((t) => t.id),
  );
  const [pin, setPin] = useState('');
  const [universalBaseUrl, setUniversalBaseUrl] = useState('');
  const [qrImages, setQrImages] = useState<string[]>([]);
  const [activeSliceIndex, setActiveSliceIndexState] = useState(0);
  const [excludedLocalDirCount, setExcludedLocalDirCount] = useState(0);
  const [exportError, setExportError] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  const setActiveSliceIndex = useCallback((index: number) => {
    setActiveSliceIndexState((prev) => {
      const total = Math.max(1, qrCountRef.current);
      const n = Number.isFinite(index) ? Math.trunc(index) : prev;
      return Math.min(total - 1, Math.max(0, n));
    });
  }, []);
  const qrCountRef = useRef(0);

  const generate = useCallback(async (): Promise<string[]> => {
    const o = opts.current;
    setExportError(null);
    const trimmedPin = pin.trim();
    if (trimmedPin && !PIN_RE.test(trimmedPin)) {
      const msg = 'PIN must be 4-8 digits';
      setExportError(msg);
      return [];
    }
    const chosen = o.targets.filter((t) => selectedTargetIds.includes(t.id));
    if (chosen.length === 0) {
      setExportError('No target selected');
      return [];
    }
    setIsGenerating(true);
    try {
      const base = universalBaseUrl.trim();
      const enc = await encodePairingConfig({
        appId: o.appId,
        targets: chosen,
        policy: o.policy,
        extras: o.extras,
        pin: trimmedPin || undefined,
        excludeLocalDir: true,
        universalBaseUrl: base || undefined,
      });
      const images = await Promise.all(
        enc.qrContents.map((content) =>
          QRCode.toDataURL(content, {
            errorCorrectionLevel: 'L',
            margin: 2,
            width: o.qrWidth ?? 640,
            color: { dark: '#000000', light: '#ffffff' },
          }),
        ),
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

  const resetExport = useCallback(() => {
    qrCountRef.current = 0;
    setQrImages([]);
    setActiveSliceIndexState(0);
    setExcludedLocalDirCount(0);
    setExportError(null);
  }, []);

  // ---------------- import state ----------------
  const [importStatus, setImportStatus] = useState<ImportStatus>('idle');
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [needPin, setNeedPin] = useState(false);
  const [decodedPreview, setDecodedPreview] = useState<PairingDecodeResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const chunksRef = useRef<Map<number, string>>(new Map());
  const chunkTotalRef = useRef(0);
  const pendingTokenRef = useRef<string | null>(null);

  const resetImport = useCallback(() => {
    chunksRef.current = new Map();
    chunkTotalRef.current = 0;
    pendingTokenRef.current = null;
    setImportStatus('idle');
    setProgress(null);
    setNeedPin(false);
    setDecodedPreview(null);
    setImportError(null);
  }, []);

  const finishToken = useCallback(async (token: string, importPin?: string): Promise<PairingDecodeResult | null> => {
    const trimmed = importPin?.trim();
    if (isPinProtectedPairingToken(token) && !trimmed) {
      pendingTokenRef.current = token;
      setNeedPin(true);
      setImportStatus('need_pin');
      setImportError(null);
      return null;
    }
    try {
      const decoded = await decodePairingToken(token, trimmed || undefined);
      pendingTokenRef.current = null;
      setNeedPin(false);
      setDecodedPreview(decoded);
      setImportStatus('decoded');
      setImportError(null);
      return decoded;
    } catch (e) {
      // Keep the token so the user can retry with a corrected PIN.
      if (isPinProtectedPairingToken(token)) {
        pendingTokenRef.current = token;
        setNeedPin(true);
        setImportStatus('need_pin');
      } else {
        setImportStatus('error');
      }
      setImportError(errMsg(e));
      return null;
    }
  }, []);

  const decodeTextInput = useCallback(
    async (rawText: string, importPin?: string): Promise<PairingDecodeResult | null> => {
      const text = (rawText || '').trim();
      // Retry path: PIN supplied for an already collected token.
      if (!text) {
        if (pendingTokenRef.current) return finishToken(pendingTokenRef.current, importPin);
        setImportStatus('error');
        setImportError('Empty input');
        return null;
      }

      const pieces = text.split(/\s+/).filter(Boolean);
      const tokens: string[] = [];
      for (const piece of pieces) {
        const t = extractQrConfigToken(piece);
        if (t) tokens.push(t);
      }
      if (tokens.length === 0) {
        setImportStatus('error');
        setImportError('Unrecognized pairing code');
        return null;
      }

      const multipart = tokens.filter((t) => /^(?:SMPCFG1P|JKCFG1P):/i.test(t));
      if (multipart.length === 0) {
        resetCollector();
        return finishToken(tokens[0], importPin);
      }

      for (const raw of multipart) {
        const chunk = parseMultipartQrChunk(raw);
        if (!chunk) {
          setImportStatus('error');
          setImportError('Invalid pairing chunk (CRC mismatch)');
          return null;
        }
        if (chunkTotalRef.current && chunk.total !== chunkTotalRef.current) {
          chunksRef.current = new Map();
        }
        chunkTotalRef.current = chunk.total;
        chunksRef.current.set(chunk.index, raw);
        setProgress({ protocol: chunk.prefix, received: chunksRef.current.size, total: chunk.total });
      }

      if (chunksRef.current.size < chunkTotalRef.current) {
        setImportStatus('collecting');
        setImportError(null);
        return null;
      }
      const assembled = assembleMultipartQrChunks([...chunksRef.current.values()]);
      if (!assembled) {
        setImportStatus('error');
        setImportError('Failed to assemble multipart pairing code');
        return null;
      }
      return finishToken(assembled, importPin);

      function resetCollector() {
        chunksRef.current = new Map();
        chunkTotalRef.current = 0;
        setProgress(null);
      }
    },
    [finishToken],
  );

  const decodeImageFile = useCallback(
    async (file: Blob, importPin?: string): Promise<PairingDecodeResult | null> => {
      try {
        const decoder = opts.current.decodeImageData ?? decodeQrFromImageBlob;
        const text = await decoder(file);
        if (!text) {
          setImportStatus('error');
          setImportError('No QR code found in image');
          return null;
        }
        return await decodeTextInput(text, importPin);
      } catch (e) {
        setImportStatus('error');
        setImportError(errMsg(e));
        return null;
      }
    },
    [decodeTextInput],
  );

  const applyImported = useCallback(
    async (mode: PairingImportMode = 'overwrite_cloud'): Promise<SyncTargetConfig[] | null> => {
      if (!decodedPreview) return null;
      const o = opts.current;
      const merged = applyDecodedPairingTargets(o.targets, decodedPreview.targets, mode);
      await o.onApply?.({
        targets: merged,
        policy: decodedPreview.policy,
        extras: decodedPreview.extras,
        appId: decodedPreview.appId,
        mode,
      });
      chunksRef.current = new Map();
      chunkTotalRef.current = 0;
      pendingTokenRef.current = null;
      setDecodedPreview(null);
      setProgress(null);
      setNeedPin(false);
      setImportStatus('idle');
      return merged;
    },
    [decodedPreview],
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
    resetImport,
  };
}
