// @vitest-environment jsdom
import React from 'react';
import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import {
  DEFAULT_SYNC_POLICY,
  MemoryStorageAdapter,
  SIMPLE_SYNC_PROTOCOL_VERSION,
  SyncError,
  bytesToBase64,
  encodePairingConfig,
  randomBytes,
  type SyncTargetConfig,
} from '@simple-sync-kit/core';
import { useDevicePairing, useSyncRunner, useSyncTargets } from '@simple-sync-kit/react-headless';
import {
  DevicePairModal,
  SIMPLE_SYNC_STYLE_ID,
  SIMPLE_SYNC_THEME_CSS,
  SyncSettingsPanel,
  SyncStatusButton,
  formatCooldown,
  injectSimpleSyncStyles,
} from '@simple-sync-kit/react-ui';
import { FakeApp, mkTarget } from './helpers/fakeApp';

// Ensure WebCrypto SubtleCrypto is available under jsdom for PBKDF2 / AES-GCM / SHA-256
if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}

afterEach(() => {
  cleanup();
  document.head.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function webdavTarget(id: string, over: Partial<SyncTargetConfig> = {}): SyncTargetConfig {
  return mkTarget(id, {
    name: `WebDAV ${id}`,
    provider: 'jianguoyun',
    webdav_url: `https://dav.example.com/${id}/`,
    webdav_user: 'user@example.com',
    webdav_pass: 'secret-token',
    ...over,
  });
}

function localTarget(id: string, dir = 'D:/Sync/App'): SyncTargetConfig {
  return mkTarget(id, {
    name: `Local ${id}`,
    type: 'local_dir',
    provider: 'custom',
    local_dir: dir,
  });
}

function seedExpiredMigratedManifest(mem: MemoryStorageAdapter, appId = 'jiankang') {
  mem.seedJson('database/index_manifest.json', { protocol_version: 1, shards: [], attachments: {} });
  mem.seedJson(`${appId}/manifest.json`, {
    schema: 'simple_sync_manifest_v2',
    app_id: appId,
    app_name: appId,
    app_version: '1.4.0',
    layout_version: 2,
    protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
    min_compatible_client_protocol: SIMPLE_SYNC_PROTOCOL_VERSION,
    privacy_mode: 'plain_vault_enc_auth',
    last_device_id: 'dev-1',
    updated_at: '2020-01-01T00:00:00.000Z',
    migration: {
      from_layout: 'jiankang',
      started_at: '2020-01-01T00:00:00.000Z',
      completed_at: '2020-01-01T00:01:00.000Z',
      grace_until: '2020-01-15T00:01:00.000Z',
      migrated_shards: 1,
      migrated_attachments_moved: 0,
      migrated_attachments_copied: 0,
      legacy_paths_snapshot: ['database/index_manifest.json'],
    },
  });
}

// ============================================================
// 1. Headless Hooks: useSyncTargets
// ============================================================

describe('useSyncTargets', () => {
  it('supports uncontrolled CRUD, policy updates, onChange snapshots, and platform preset filtering', () => {
    const onChange = vi.fn();
    const { result: desktop } = renderHook(() =>
      useSyncTargets({ appId: 'jiankang', platform: 'desktop', onChange }),
    );
    expect(desktop.current.presets.some((p) => p.type === 'local_dir')).toBe(true);
    expect(desktop.current.policy).toEqual(DEFAULT_SYNC_POLICY);

    let built!: SyncTargetConfig;
    act(() => {
      built = desktop.current.addTargetFromPreset('webdav_jianguoyun');
    });
    expect(built.id).toMatch(/^jiankang_webdav_jianguoyun_/);
    expect(desktop.current.targets).toHaveLength(1);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ targets: expect.arrayContaining([expect.objectContaining({ id: built.id })]) }),
    );

    act(() => {
      desktop.current.addCustomTarget(localTarget('loc1'));
      desktop.current.updateTarget(built.id, { webdav_user: 'alice@example.com', id: 'ignored-id' });
      desktop.current.toggleTarget(built.id, false);
      desktop.current.updatePolicy({ debounce_seconds: 15, auto_sync_enabled: false });
    });
    expect(desktop.current.targets).toHaveLength(2);
    expect(desktop.current.targets[0]).toMatchObject({
      id: built.id,
      webdav_user: 'alice@example.com',
      enabled: false,
    });
    expect(desktop.current.policy).toMatchObject({ debounce_seconds: 15, auto_sync_enabled: false });

    act(() => {
      desktop.current.removeTarget(built.id);
    });
    expect(desktop.current.targets.map((t) => t.id)).toEqual(['loc1']);

    // Mobile platform automatically excludes desktop-only local_dir presets
    const { result: mobile } = renderHook(() => useSyncTargets({ platform: 'mobile' }));
    expect(mobile.current.presets.length).toBeGreaterThan(0);
    expect(mobile.current.presets.some((p) => p.type === 'local_dir')).toBe(false);
  });

  it('supports controlled targets/policy and runs testTargetConnection & cleanupLegacyLayout', async () => {
    const mem = new MemoryStorageAdapter('t1');
    seedExpiredMigratedManifest(mem, 'jiankang');
    const t1 = webdavTarget('t1');
    const t2 = webdavTarget('t2');
    const onChange = vi.fn();

    const { result } = renderHook(() =>
      useSyncTargets({
        appId: 'jiankang',
        targets: [t1, t2],
        policy: DEFAULT_SYNC_POLICY,
        onChange,
        adapterFactory: (t) => {
          if (t.id === 't2') {
            throw new SyncError({ code: 'AUTH_FAILED', status: 401, message: '认证失败' });
          }
          return mem;
        },
      }),
    );

    // Controlled mode delegates mutation to onChange without mutating props
    act(() => {
      result.current.toggleTarget('t1', false);
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(result.current.targets[0].enabled).toBe(true);

    await act(async () => {
      const ok = await result.current.testTargetConnection(t1);
      expect(ok.ok).toBe(true);
      const fail = await result.current.testTargetConnection(t2);
      expect(fail).toMatchObject({ ok: false, status: 401, error_code: 'AUTH_FAILED', message: '认证失败' });
    });
    expect(result.current.testingTargetId).toBeNull();
    expect(result.current.testResults.t1.ok).toBe(true);
    expect(result.current.testResults.t2.ok).toBe(false);

    await act(async () => {
      const cleaned = await result.current.cleanupLegacyLayout(t1);
      expect(cleaned).toMatchObject({ cleaned: true, deleted: ['database/index_manifest.json'] });
    });
    expect(mem.hasFile('database/index_manifest.json')).toBe(false);

    // cleanupLegacyLayout requires appId
    const { result: noApp } = renderHook(() => useSyncTargets({ adapterFactory: () => mem }));
    await expect(noApp.current.cleanupLegacyLayout(t1)).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  });
});

// ============================================================
// 2. Headless Hooks: useSyncRunner
// ============================================================

describe('useSyncRunner', () => {
  it('runs syncAll, syncTarget, pullAuthBeforeLogin, and collects migrationReports', async () => {
    const mem = new MemoryStorageAdapter('t1');
    mem.seedJson('manifest.json', {
      app: 'jiankang-app',
      app_name: '简康',
      app_version: '1.3.6',
      db_schema_version: 4,
      sync_protocol_version: 1,
      min_compatible_client_protocol: 1,
      privacy_mode: 'plain_vault_enc_auth',
      last_device_id: 'old-win',
      updated_at: '2026-12-20T00:00:00.000Z',
    });
    mem.seedJson('config/auth_members.jya.json', {
      schema: 'jiankang_auth_v1',
      updated_at: '2026-12-20T00:00:00.000Z',
      members: [{ username: 'alice', updated_at: '2026-12-20T00:00:00.000Z' }],
    });
    mem.seedJson('database/index_manifest.json', {
      protocol_version: 1,
      updated_at: '2026-12-20T00:00:00.000Z',
      shards: [],
      attachments: {},
    });

    const app = new FakeApp('jiankang', 'dev-react');
    app.put('prof-1', 'r1', '心率 72', '2026-12-26T00:00:00.000Z');
    const targets = [webdavTarget('t1')];
    const onResult = vi.fn();

    const { result } = renderHook(() =>
      useSyncRunner({
        delegate: app,
        targets,
        adapterFactory: () => mem,
        autoStart: false,
        onResult,
      }),
    );

    expect(result.current.isSyncing).toBe(false);
    expect(result.current.cooldownRemainingSec).toBe(0);

    // Pre-login auth dual-read works before migration
    await act(async () => {
      const auth = await result.current.pullAuthBeforeLogin();
      expect(auth).toMatchObject({ targets_checked: 1, merged: 1, errors: [] });
    });
    expect(app.members.has('alice')).toBe(true);

    // Full sync migrates legacy layout and populates migrationReports
    await act(async () => {
      const res = await result.current.syncAll();
      expect(res.ok).toBe(true);
    });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(result.current.lastResult?.ok).toBe(true);
    expect(result.current.migrationReports.t1).toMatchObject({ detected: 'jiankang', migrated: true });

    // Single target sync & unknown target id
    await act(async () => {
      const single = await result.current.syncTarget('t1');
      expect(single?.ok).toBe(true);
      const missing = await result.current.syncTarget('does-not-exist');
      expect(missing).toBeUndefined();
    });
  });

  it('tracks 429 cooldown countdown, clearCooldown, and debounced notifyLocalChange', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T00:00:00.000Z'));

    const mem = new MemoryStorageAdapter('t1');
    mem.injectFault({ kind: 429, op: 'put', times: 1 });
    const app = new FakeApp('jiankang', 'dev-react');
    app.put('p', 'k', 'v', '2026-12-26T00:00:00.000Z');
    const targets = [webdavTarget('t1')];
    let resolveSecondResult!: () => void;
    const secondResultReady = new Promise<void>((resolve) => {
      resolveSecondResult = resolve;
    });
    const onResult = vi.fn(() => {
      if (onResult.mock.calls.length >= 2) resolveSecondResult();
    });

    const { result } = renderHook(() =>
      useSyncRunner({
        delegate: app,
        targets,
        adapterFactory: () => mem,
        policy: { rate_limit_cooldown_seconds: 30, debounce_seconds: 2, poll_interval_seconds: 0 },
        autoStart: false,
        onResult,
      }),
    );

    await act(async () => {
      const res = await result.current.syncAll(false);
      expect(res.results[0].rate_limited).toBe(true);
    });
    expect(result.current.cooldownRemainingSec).toBe(30);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(result.current.cooldownRemainingSec).toBe(25);

    act(() => {
      result.current.clearCooldown();
    });
    expect(result.current.cooldownRemainingSec).toBe(0);

    // Debounced push runs after 2s
    act(() => {
      result.current.notifyLocalChange();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
      await secondResultReady;
    });
    expect(onResult).toHaveBeenCalledTimes(2);
    expect(result.current.lastResult?.ok).toBe(true);
  });
});

// ============================================================
// 3. Headless Hooks: useDevicePairing
// ============================================================

describe('useDevicePairing', () => {
  it('exports QR images, validates PIN, auto-excludes local_dir, and handles multipart & PIN import', async () => {
    const tCloud = webdavTarget('cloud-1', { name: '坚果云' });
    const tLocal = localTarget('local-1', 'D:/MySync');
    const onApply = vi.fn();

    const { result } = renderHook(() =>
      useDevicePairing({
        appId: 'jiankang',
        targets: [tCloud, tLocal],
        policy: { debounce_seconds: 6 },
        onApply,
        qrWidth: 120,
      }),
    );

    // local_dir is excluded from default selection
    expect(result.current.selectedTargetIds).toEqual(['cloud-1']);

    // Rejects invalid PIN
    act(() => {
      result.current.setPin('12');
    });
    await act(async () => {
      const imgs = await result.current.generate();
      expect(imgs).toEqual([]);
    });
    expect(result.current.exportError).toBe('PIN must be 4-8 digits');

    // Explicitly selecting local_dir still gets stripped during encode
    act(() => {
      result.current.setPin('2468');
      result.current.setSelectedTargetIds(['cloud-1', 'local-1']);
      result.current.setUniversalBaseUrl('https://app.example.com/');
    });
    await act(async () => {
      const imgs = await result.current.generate();
      expect(imgs.length).toBeGreaterThanOrEqual(1);
      expect(imgs[0].startsWith('data:image/png;base64,')).toBe(true);
    });
    expect(result.current.excludedLocalDirCount).toBe(1);
    expect(result.current.totalSlices).toBe(result.current.qrImages.length);

    act(() => {
      result.current.setActiveSliceIndex(99);
    });
    expect(result.current.activeSliceIndex).toBe(result.current.totalSlices - 1);
    act(() => {
      result.current.resetExport();
    });
    expect(result.current.qrImages).toEqual([]);

    // Import multipart + PIN-protected token chunk by chunk (use high-entropy secrets so deflate exceeds 520 chars)
    const bigTargets = Array.from({ length: 8 }, (_, i) =>
      webdavTarget(`imp-${i}`, {
        name: `Imported ${i}`,
        webdav_url: `https://dav${i}.example.com/${bytesToBase64(randomBytes(24))}/`,
        webdav_pass: bytesToBase64(randomBytes(48)),
      }),
    );
    const enc = await encodePairingConfig({ appId: 'jiankang', targets: bigTargets, pin: '4321' });
    expect(enc.chunks.length).toBeGreaterThan(1);

    for (let i = 0; i < enc.chunks.length - 1; i++) {
      await act(async () => {
        const dec = await result.current.decodeTextInput(enc.chunks[i]);
        expect(dec).toBeNull();
      });
      expect(result.current.importStatus).toBe('collecting');
      expect(result.current.progress).toEqual({
        protocol: 'SMPCFG1P',
        received: i + 1,
        total: enc.chunks.length,
      });
    }

    // Final chunk triggers PIN prompt
    await act(async () => {
      await result.current.decodeTextInput(enc.chunks[enc.chunks.length - 1]);
    });
    expect(result.current.importStatus).toBe('need_pin');
    expect(result.current.needPin).toBe(true);

    // Wrong PIN keeps pending token for retry
    await act(async () => {
      const bad = await result.current.decodeTextInput('', '0000');
      expect(bad).toBeNull();
    });
    expect(result.current.importStatus).toBe('need_pin');
    expect(result.current.importError).toBeTruthy();

    // Correct PIN unlocks preview
    await act(async () => {
      const ok = await result.current.decodeTextInput('', '4321');
      expect(ok?.targets).toHaveLength(8);
    });
    expect(result.current.importStatus).toBe('decoded');
    expect(result.current.decodedPreview?.targets).toHaveLength(8);

    // Apply with overwrite_cloud: replaces stale cloud-1, keeps desktop local-1
    await act(async () => {
      const merged = await result.current.applyImported('overwrite_cloud');
      expect(merged?.some((t) => t.id === 'cloud-1')).toBe(false);
      expect(merged?.some((t) => t.id === 'local-1')).toBe(true);
      expect(merged?.filter((t) => t.type === 'webdav')).toHaveLength(8);
    });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(result.current.importStatus).toBe('idle');
    expect(result.current.decodedPreview).toBeNull();
  });

  it('decodes QR images via custom decodeImageData and reports missing QR codes', async () => {
    const enc = await encodePairingConfig({ targets: [webdavTarget('img-1')] });
    const decodeImageData = vi
      .fn<(file: Blob) => Promise<string | null>>()
      .mockResolvedValueOnce(enc.fullToken)
      .mockResolvedValueOnce(null);

    const { result } = renderHook(() => useDevicePairing({ targets: [], decodeImageData }));
    await act(async () => {
      const dec = await result.current.decodeImageFile(new Blob(['fake-png']));
      expect(dec?.targets[0].id).toBe('img-1');
    });
    expect(result.current.importStatus).toBe('decoded');

    await act(async () => {
      const none = await result.current.decodeImageFile(new Blob(['blank']));
      expect(none).toBeNull();
    });
    expect(result.current.importStatus).toBe('error');
    expect(result.current.importError).toBe('No QR code found in image');
  });
});

// ============================================================
// 4. Theme CSS Variable Injection
// ============================================================

describe('Theme CSS variable injection', () => {
  it('injects semantic --ssk-* CSS variables idempotently and respects disableAutoStyles', () => {
    expect(document.getElementById(SIMPLE_SYNC_STYLE_ID)).toBeNull();

    // Opt-out via disableAutoStyles leaves head clean
    render(<SyncStatusButton disableAutoStyles />);
    expect(document.getElementById(SIMPLE_SYNC_STYLE_ID)).toBeNull();

    // Auto-injection adds stylesheet once
    const el1 = injectSimpleSyncStyles();
    const el2 = injectSimpleSyncStyles();
    expect(el1).not.toBeNull();
    expect(el2).toBe(el1);
    expect(document.head.querySelectorAll(`#${SIMPLE_SYNC_STYLE_ID}`)).toHaveLength(1);
    expect(el1!.textContent).toBe(SIMPLE_SYNC_THEME_CSS);
    for (const token of ['--ssk-accent:', '--ssk-bg:', '--ssk-surface:', '--ssk-border:', '--ssk-text:', '--ssk-danger:', '--ssk-radius:', '[data-ssk-theme="dark"]']) {
      expect(el1!.textContent).toContain(token);
    }
  });
});

// ============================================================
// 5. SyncSettingsPanel Component
// ============================================================

describe('SyncSettingsPanel', () => {
  it('renders presets, adds/edits/tests/deletes targets, injects theme styles, and handles policy + slots + legacy cleanup', async () => {
    const mem = new MemoryStorageAdapter('t1');
    seedExpiredMigratedManifest(mem, 'jiankang');
    const onOpenPairing = vi.fn();
    const onLegacyCleaned = vi.fn();

    render(
      <SyncSettingsPanel
        appId="jiankang"
        platform="desktop"
        defaultTargets={[webdavTarget('t1', { name: '坚果云主力', last_status: 'ok' })]}
        legacyTargetIds={['t1']}
        onLegacyCleaned={onLegacyCleaned}
        onOpenPairing={onOpenPairing}
        adapterFactory={() => mem}
        slots={{
          headerExtra: <span data-testid="hdr-slot">Pro</span>,
          targetFooter: (t) => <span data-testid={`foot-${t.id}`}>Footer:{t.id}</span>,
        }}
        classNames={{ root: 'custom-root' }}
      />,
    );

    // Style auto-injected
    expect(document.getElementById(SIMPLE_SYNC_STYLE_ID)).not.toBeNull();
    expect(document.querySelector('.ssk-root.custom-root')).not.toBeNull();
    expect(screen.getByTestId('hdr-slot').textContent).toBe('Pro');
    expect(screen.getByTestId('foot-t1').textContent).toBe('Footer:t1');

    // Pairing entry button
    fireEvent.click(screen.getByRole('button', { name: '设备配对' }));
    expect(onOpenPairing).toHaveBeenCalledTimes(1);

    // Legacy cleanup banner appears and cleans expired legacy layout
    fireEvent.click(screen.getByRole('button', { name: '清理旧目录' }));
    await waitFor(() => {
      expect(onLegacyCleaned).toHaveBeenCalledWith('t1', ['database/index_manifest.json']);
    });

    // Test connection displays success latency
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
    await waitFor(() => {
      expect(screen.getByText(/连接成功 ·/)).not.toBeNull();
    });

    // Expand edit panel and mutate fields + E2EE toggle
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    const nameInput = screen.getByLabelText('名称') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '坚果云重命名' } });
    expect(screen.getByText('坚果云重命名')).not.toBeNull();

    const e2eeSwitch = screen.getByRole('switch', { name: '完全端到端加密' });
    expect(e2eeSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(e2eeSwitch);
    expect(e2eeSwitch.getAttribute('aria-checked')).toBe('true');

    // Open preset dialog on desktop -> shows domestic/international/S3/local_dir/server groups
    fireEvent.click(screen.getByRole('button', { name: '添加同步目标' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('国内 WebDAV')).not.toBeNull();
    expect(within(dialog).getByText('本地网盘目录')).not.toBeNull();
    expect(within(dialog).getByRole('button', { name: '坚果云本地同步目录' })).not.toBeNull();

    // Pick a preset -> closes dialog and adds card (both card title and provider badge show 'Cloudflare R2')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cloudflare R2' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getAllByText('Cloudflare R2').length).toBeGreaterThanOrEqual(1);

    // Auto-sync switch hides dependent fields when turned off
    const autoSync = screen.getByRole('switch', { name: '启用自动同步' });
    expect(autoSync.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: '国内 WebDAV 直连' })).not.toBeNull();
    fireEvent.click(autoSync);
    expect(screen.queryByRole('switch', { name: '国内 WebDAV 直连' })).toBeNull();

    // Delete target removes card
    const deleteButtons = screen.getAllByRole('button', { name: '删除' });
    fireEvent.click(deleteButtons[0]);
    expect(screen.queryByText('坚果云重命名')).toBeNull();
  });

  it('automatically hides local_dir targets and presets on mobile platform', () => {
    render(
      <SyncSettingsPanel
        platform="mobile"
        defaultTargets={[
          webdavTarget('cloud-1', { name: '云盘目标' }),
          localTarget('loc-1', 'D:/DesktopOnly'),
        ]}
      />,
    );

    // Mobile hides desktop local_dir target card while keeping cloud target
    expect(screen.getByText('云盘目标')).not.toBeNull();
    expect(screen.queryByText('Local loc-1')).toBeNull();

    // Preset picker on mobile hides local_dir group & presets
    fireEvent.click(screen.getByRole('button', { name: '添加同步目标' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('国内 WebDAV')).not.toBeNull();
    expect(within(dialog).queryByText('本地网盘目录')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '坚果云本地同步目录' })).toBeNull();

    // Escape closes preset dialog
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('respects features flags and custom emptyState slot', () => {
    render(
      <SyncSettingsPanel
        platform="desktop"
        features={{ localDir: false, policy: false, attachments: false, privacyMode: false }}
        slots={{ emptyState: <div data-testid="custom-empty">空状态</div> }}
      />,
    );
    expect(screen.getByTestId('custom-empty').textContent).toBe('空状态');
    expect(screen.queryByText('自动同步')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '添加同步目标' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByText('本地网盘目录')).toBeNull();
  });
});

// ============================================================
// 6. DevicePairModal Component
// ============================================================

describe('DevicePairModal', () => {
  it('renders nothing when closed, exports QR + copies #sync= link, and excludes local_dir', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const onClose = vi.fn();

    const { rerender } = render(
      <DevicePairModal open={false} onClose={onClose} targets={[webdavTarget('c1')]} />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <DevicePairModal
        open={true}
        onClose={onClose}
        appId="jiankang"
        universalBaseUrl="https://sync.example.com/app"
        qrWidth={120}
        targets={[webdavTarget('c1', { name: '坚果云' }), localTarget('l1', 'D:/LocalOnly')]}
      />,
    );

    const dialog = screen.getByRole('dialog');
    // Only cloud target appears in export checkboxes
    expect(within(dialog).getByText('坚果云')).not.toBeNull();
    expect(within(dialog).queryByText('Local l1')).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: '生成配对码' }));
    await waitFor(() => {
      const img = within(dialog).getByAltText(/配对二维码 1 \/ 1/) as HTMLImageElement;
      expect(img.src.startsWith('data:image/png;base64,')).toBe(true);
    });

    // Copy universal #sync= URL
    fireEvent.click(within(dialog).getByRole('button', { name: '复制通用 #sync= 网址' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(writeText.mock.calls[0][0]).toContain('https://sync.example.com/app#sync=');
    expect(within(dialog).getByRole('button', { name: '已复制' })).not.toBeNull();

    // Escape triggers onClose
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('handles PIN-protected import preview with overwrite/new badges and overwrite_cloud confirmation', async () => {
    const existingCloud = webdavTarget('t-existing', { name: '旧坚果云', webdav_pass: 'old-pass' });
    const staleCloud = webdavTarget('t-stale', { name: '失效网盘' });
    const desktopLocal = localTarget('t-local', 'D:/KeepMe');

    const enc = await encodePairingConfig({
      appId: 'jiankang',
      pin: '5678',
      targets: [
        webdavTarget('t-existing', { name: '新坚果云', webdav_pass: 'new-pass' }),
        webdavTarget('t-added', { name: '新增 S3', type: 's3', s3_endpoint: 'https://s3.example.com', s3_bucket: 'b' }),
      ],
    });

    const onApply = vi.fn();
    const onClose = vi.fn();

    render(
      <DevicePairModal
        open={true}
        defaultTab="import"
        onClose={onClose}
        onApply={onApply}
        targets={[existingCloud, staleCloud, desktopLocal]}
      />,
    );

    // Paste token without PIN -> prompts for PIN
    const textarea = screen.getByLabelText('或粘贴配对码 / 链接');
    fireEvent.change(textarea, { target: { value: enc.fullToken } });
    fireEvent.click(screen.getByRole('button', { name: '识别' }));

    const pinInput = await screen.findByLabelText('该配对码受 PIN 保护，请输入 PIN');
    fireEvent.change(pinInput, { target: { value: '5678' } });
    fireEvent.click(screen.getByRole('button', { name: '识别' }));

    // Preview displays count + overwrite/new status badges
    await waitFor(() => {
      expect(screen.getByText('将导入 2 个同步目标')).not.toBeNull();
    });
    expect(screen.getByText('新坚果云')).not.toBeNull();
    expect(screen.getByText('覆盖现有')).not.toBeNull();
    expect(screen.getByText('新增 S3')).not.toBeNull();
    expect(screen.getByText('新增')).not.toBeNull();

    // Default mode is overwrite_cloud -> confirm import replaces stale clouds & preserves desktop local_dir
    const modeSelect = screen.getByLabelText('导入方式') as HTMLSelectElement;
    expect(modeSelect.value).toBe('overwrite_cloud');

    fireEvent.click(screen.getByRole('button', { name: '确认导入' }));
    await waitFor(() => {
      expect(onApply).toHaveBeenCalledTimes(1);
    });
    const payload = onApply.mock.calls[0][0];
    expect(payload.mode).toBe('overwrite_cloud');
    expect(payload.targets.map((t: SyncTargetConfig) => t.id)).toEqual(['t-existing', 't-added', 't-local']);
    expect(payload.targets.find((t: SyncTargetConfig) => t.id === 't-existing')?.webdav_pass).toBe('new-pass');
    expect(payload.targets.find((t: SyncTargetConfig) => t.id === 't-local')?.local_dir).toBe('D:/KeepMe');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// ============================================================
// 7. SyncStatusButton Component
// ============================================================

describe('SyncStatusButton', () => {
  it('renders idle, unconfigured, ok, error, syncing, cooldown, icon-only, and custom icon states', () => {
    const onClick = vi.fn();
    const { rerender } = render(<SyncStatusButton health="idle" onClick={onClick} />);
    let btn = screen.getByRole('button') as HTMLButtonElement;
    expect(btn.getAttribute('data-state')).toBe('idle');
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('同步');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<SyncStatusButton health="unconfigured" />);
    btn = screen.getByRole('button') as HTMLButtonElement;
    expect(btn.getAttribute('data-state')).toBe('idle');
    expect(btn.textContent).toBe('未配置同步');

    rerender(<SyncStatusButton health="ok" />);
    btn = screen.getByRole('button') as HTMLButtonElement;
    expect(btn.getAttribute('data-state')).toBe('ok');

    rerender(<SyncStatusButton health="error" />);
    btn = screen.getByRole('button') as HTMLButtonElement;
    expect(btn.getAttribute('data-state')).toBe('error');
    expect(btn.textContent).toBe('同步失败');

    rerender(<SyncStatusButton isSyncing={true} health="ok" />);
    btn = screen.getByRole('button') as HTMLButtonElement;
    expect(btn.getAttribute('data-state')).toBe('syncing');
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe('同步中…');

    rerender(<SyncStatusButton cooldownRemainingSec={125} />);
    btn = screen.getByRole('button') as HTMLButtonElement;
    expect(btn.getAttribute('data-state')).toBe('cooldown');
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe(`限流冷却 ${formatCooldown(125)}`);
    expect(btn.textContent).toBe('限流冷却 02:05');

    rerender(<SyncStatusButton health="ok" showLabel={false} icon={<svg data-testid="custom-icon" />} />);
    btn = screen.getByRole('button') as HTMLButtonElement;
    expect(screen.getByTestId('custom-icon')).not.toBeNull();
    expect(btn.getAttribute('aria-label')).toBe('同步');
  });

  it('preserves focus and mid-string cursor position under async controlled onChange and supports explicit draft save mode', async () => {
    const initialUrl = 'https://dav.jianguoyun.com/dav/SimpleWell';
    const onSaveSpy = vi.fn();

    function AsyncControlledHost() {
      const [targets, setTargets] = React.useState<SyncTargetConfig[]>([
        webdavTarget('t1', { name: '坚果云', webdav_url: initialUrl }),
      ]);
      return (
        <SyncSettingsPanel
          platform="desktop"
          targets={targets}
          onChange={(snap) => {
            onSaveSpy(snap.targets[0]?.webdav_url);
            // Simulate async Electron IPC / IndexedDB persistence delay (15ms)
            setTimeout(() => {
              setTargets(snap.targets);
            }, 15);
          }}
        />
      );
    }

    const { unmount } = render(<AsyncControlledHost />);
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    const urlInput = screen.getByLabelText('WebDAV 地址') as HTMLInputElement;
    urlInput.focus();
    expect(document.activeElement).toBe(urlInput);

    // Edit in the middle of the URL (inserting "DAV/" right after "/dav/")
    const midPos = 'https://dav.jianguoyun.com/dav/'.length;
    const editedUrl = 'https://dav.jianguoyun.com/dav/DAV/SimpleWell';
    urlInput.setSelectionRange(midPos, midPos);
    fireEvent.change(urlInput, { target: { value: editedUrl } });
    urlInput.setSelectionRange(midPos + 4, midPos + 4);

    // Even after the async onChange resolves and re-renders controlled props, focus & caret stay intact!
    await new Promise((r) => setTimeout(r, 40));
    expect(document.activeElement).toBe(urlInput);
    expect(urlInput.value).toBe(editedUrl);
    expect(urlInput.selectionStart).toBe(midPos + 4);
    expect(onSaveSpy).toHaveBeenCalledWith(editedUrl);
    unmount();

    // Explicit draft mode: typing does NOT fire onChange until clicking 保存更改, and 取消 reverts cleanly
    const draftOnChange = vi.fn();
    const onSyncTarget = vi.fn();
    const onFullVerify = vi.fn();
    render(
      <SyncSettingsPanel
        platform="desktop"
        editSaveMode="draft"
        defaultTargets={[webdavTarget('t2', { name: '坚果云草稿', webdav_url: initialUrl })]}
        onChange={draftOnChange}
        onSyncTarget={onSyncTarget}
        onFullVerify={onFullVerify}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '全量校验' }));
    expect(onFullVerify).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '立即同步' }));
    expect(onSyncTarget).toHaveBeenCalledWith('t2');

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    const draftUrlInput = screen.getByLabelText('WebDAV 地址') as HTMLInputElement;
    fireEvent.change(draftUrlInput, { target: { value: '  https://dav.jianguoyun.com/dav/NewDir  ' } });
    // Nothing persisted yet!
    expect(draftOnChange).not.toHaveBeenCalled();

    // Cancel discards draft
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(draftOnChange).not.toHaveBeenCalled();

    // Re-open, edit, and click 保存更改 -> trims and commits once
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    fireEvent.change(screen.getByLabelText('WebDAV 地址'), {
      target: { value: '  https://dav.jianguoyun.com/dav/DAV/SimpleWell  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存更改' }));
    expect(draftOnChange).toHaveBeenCalledTimes(1);
    expect(draftOnChange.mock.calls[0][0].targets[0].webdav_url).toBe(
      'https://dav.jianguoyun.com/dav/DAV/SimpleWell',
    );
  });
});
