import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MemoryStorageAdapter,
  SimpleSyncEngine,
  SimpleSyncMigrator,
  SyncScheduler,
  WebDavAdapter,
  buildAppSyncPaths,
  canonicalAuthSnapshotHash,
  createUserKeyBundle,
  formatEffectiveSyncDir,
  hashPassword,
  isLegacyPasswordHash,
  legacyJianzhangMobileHash,
  normalizeAppId,
  normalizeTargetRootForApp,
  randomBase64,
  resolveBrowserWebDavUrl,
  unlockUserKeyBundle,
  verifyPassword,
  type AuthSnapshot,
  type ISyncAppDelegate,
  type RemoteAppManifest,
  type RemoteIndexManifest,
  type RemoteRegistryFile,
  type RemoteScopeEnvelopeHeader,
  type SyncScopeDescriptor,
  type SyncScopeShard,
  type SyncTargetConfig,
  type UnlockedUserKeys,
} from '@simple-sync-kit/core';

const enc = new TextEncoder();
const dec = new TextDecoder();

function mkTarget(id: string, patch: Partial<SyncTargetConfig> = {}): SyncTargetConfig {
  return {
    id,
    name: `Target-${id}`,
    type: 'webdav',
    enabled: true,
    include_in_sync_all: true,
    direction: 'bidirectional',
    privacy_mode: 'plain_vault_enc_auth',
    sync_attachments: false,
    webdav_url: `https://dav.jianguoyun.com/dav/${id}`,
    webdav_user: 'user@example.com',
    webdav_pass: 'secret-token',
    ...patch,
  };
}

class HarnessDelegate implements ISyncAppDelegate {
  readonly appId: string = 'jiankang';
  readonly appName: string = '简康';
  readonly appVersion: string = '1.3.7';
  readonly deviceId: string;
  username: string | null;
  members: Array<Record<string, unknown>>;
  scopes: Map<string, { name: string; content: Record<string, unknown>; hash: string }>;
  kv = new Map<string, string>();

  constructor(deviceId: string, username: string | null, members: Array<Record<string, unknown>>) {
    this.deviceId = deviceId;
    this.username = username;
    this.members = members;
    this.scopes = new Map();
  }

  getCurrentUsername(): string | null {
    return this.username;
  }
  getUnlockedKeys() {
    return null;
  }
  getSyncState(key: string): string | null {
    return this.kv.get(key) ?? null;
  }
  setSyncState(key: string, value: string): void {
    this.kv.set(key, value);
  }
  exportAuthSnapshot(): AuthSnapshot {
    return {
      updated_at: new Date().toISOString(),
      members: this.members.map((m) => ({ ...m })),
      deleted_members: [],
    };
  }
  mergeAuthSnapshot(remote: AuthSnapshot): number {
    let added = 0;
    for (const m of remote.members || []) {
      const uname = String(m.username || '').toLowerCase();
      if (!uname) continue;
      const idx = this.members.findIndex((x) => String(x.username || '').toLowerCase() === uname);
      if (idx < 0) {
        this.members.push({ ...m });
        added++;
      } else if (String(m.auth_updated_at || '') > String(this.members[idx].auth_updated_at || '')) {
        this.members[idx] = { ...m };
        added++;
      }
    }
    return added;
  }
  listSyncScopes(): SyncScopeDescriptor[] {
    return Array.from(this.scopes.entries()).map(([scopeId, v]) => ({ scopeId, name: v.name }));
  }
  exportScopeShard(scopeId: string): SyncScopeShard | null {
    const entry = this.scopes.get(scopeId);
    if (!entry) return null;
    return {
      scope_id: scopeId,
      device_id: this.deviceId,
      content_hash: entry.hash,
      updated_at: '2026-12-26T00:00:00.000Z',
      payload: entry.content,
    };
  }
  mergeScopeShard(_shard: SyncScopeShard): number {
    return 0;
  }
}

describe('Hardening rules merged from jianzhang-ledger & production incident audits', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('1. Self-heals cloud auth_members when another device overwrites cloud with single admin (liuzhe incident replay)', async () => {
    const cloud = new MemoryStorageAdapter('dav-1');
    const paths = buildAppSyncPaths('jiankang');
    const desktop = new HarnessDelegate('win_01', 'admin', [
      { id: 1, member_uuid: 'u-admin', username: 'admin', display_name: '主理人', is_default: 1, auth_updated_at: '1970-01-01 00:00:00.000' },
      { id: 2, member_uuid: 'u-liuzhe', username: 'liuzhe', display_name: '刘喆', is_default: 0, auth_updated_at: '2026-12-20 15:40:11.813' },
    ]);
    const target = mkTarget('dav-1', { webdav_url: 'https://dav.jianguoyun.com/dav/SimpleWell' });
    const engine = new SimpleSyncEngine({ delegate: desktop, adapterFactory: () => cloud });

    // Initial sync populates remote auth + local pushed_auth cache
    const r1 = await engine.syncAll([target]);
    expect(r1.ok).toBe(true);
    const before = JSON.parse(dec.decode((await cloud.getFile(paths.authMembers))!));
    expect(before.members.map((m: any) => m.username).sort()).toEqual(['admin', 'liuzhe']);

    // Simulate another fresh device overwriting cloud auth_members with ONLY default admin!
    await cloud.putFile(
      paths.authMembers,
      enc.encode(
        JSON.stringify({
          schema: 'simple_sync_auth_v2',
          updated_at: '2026-12-26T00:00:10.000Z',
          members: [{ id: 1, member_uuid: 'u-fresh', username: 'admin', display_name: '主理人', is_default: 1, auth_updated_at: '1970-01-01 00:00:00.000' }],
          deleted_members: [],
        }),
      ),
    );

    // Desktop syncs again WITHOUT recreating the target -> MUST detect remoteAuthHash !== localAuthHash and self-heal liuzhe back to cloud!
    const r2 = await engine.syncAll([target]);
    expect(r2.ok).toBe(true);
    expect(r2.results[0].pushed_records).toBeGreaterThanOrEqual(1);
    const healed = JSON.parse(dec.decode((await cloud.getFile(paths.authMembers))!));
    expect(healed.members.map((m: any) => m.username).sort()).toEqual(['admin', 'liuzhe']);
  });

  it('2. Binds cache keys to normalized target endpoint so editing target URL immediately uploads full state', async () => {
    const cloudA = new MemoryStorageAdapter('dav-1');
    const cloudB = new MemoryStorageAdapter('dav-1');
    const paths = buildAppSyncPaths('jiankang');
    const desktop = new HarnessDelegate('win_01', 'liuzhe', [
      { member_uuid: 'u-admin', username: 'admin', auth_updated_at: '1970-01-01' },
      { member_uuid: 'u-liuzhe', username: 'liuzhe', auth_updated_at: '2026-12-20' },
    ]);
    desktop.scopes.set('prof-1', { name: '刘喆', content: { visits: [1] }, hash: 'h1' });

    const engine = new SimpleSyncEngine({
      delegate: desktop,
      adapterFactory: (t) => (t.webdav_url?.includes('/DAV/') ? cloudB : cloudA),
    });

    // Sync target id='dav-1' against URL A
    await engine.syncAll([mkTarget('dav-1', { webdav_url: 'https://dav.jianguoyun.com/dav/SimpleWell' })]);
    expect(await cloudA.getFile(paths.authMembers)).not.toBeNull();
    expect(await cloudB.getFile(paths.authMembers)).toBeNull();

    // Now user edits the SAME target id='dav-1' to point to URL B (/DAV/SimpleWell)
    const rB = await engine.syncAll([mkTarget('dav-1', { webdav_url: 'https://dav.jianguoyun.com/dav/DAV/SimpleWell' })]);
    expect(rB.ok).toBe(true);
    expect(await cloudB.getFile(paths.authMembers)).not.toBeNull();
    expect(await cloudB.getFile(paths.shardPath('prof-1', 'win_01'))).not.toBeNull();
  });

  it('3. Blocks unauthenticated fresh device from pushing and overwriting cloud auth_members', async () => {
    const cloud = new MemoryStorageAdapter('dav-1');
    const paths = buildAppSyncPaths('jiankang');
    await cloud.putFile(
      paths.authMembers,
      enc.encode(
        JSON.stringify({
          schema: 'simple_sync_auth_v2',
          updated_at: '2026-12-25T10:00:00.000Z',
          members: [
            { member_uuid: 'u-admin', username: 'admin', auth_updated_at: '1970-01-01' },
            { member_uuid: 'u-liuzhe', username: 'liuzhe', auth_updated_at: '2026-12-20' },
          ],
          deleted_members: [],
        }),
      ),
    );

    const freshPhone = new HarnessDelegate('mob_new', null, [
      { member_uuid: 'u-temp', username: 'admin', auth_updated_at: '1970-01-01' },
    ]);
    const engine = new SimpleSyncEngine({ delegate: freshPhone, adapterFactory: () => cloud });
    const res = await engine.syncAll([mkTarget('dav-1')]);
    expect(res.ok).toBe(true);
    // Phone pulled liuzhe...
    expect(freshPhone.members.map((m) => m.username).sort()).toEqual(['admin', 'liuzhe']);
    // ...and did NOT push while unauthenticated!
    expect(res.results[0].pushed_records).toBe(0);
    const remote = JSON.parse(dec.decode((await cloud.getFile(paths.authMembers))!));
    expect(remote.members.map((m: any) => m.username).sort()).toEqual(['admin', 'liuzhe']);
  });

  it('4. Verifies jiankang pbkdf2_sha256$, jianzhang pbkdf2$, legacy msha:, and stable canonicalAuthSnapshotHash', async () => {
    const jkHash = await hashPassword('pass1234', 'MDEyMzQ1Njc4OWFiY2RlZg==', 1000);
    expect(await verifyPassword('pass1234', jkHash)).toBe(true);
    expect(await verifyPassword('wrong', jkHash)).toBe(false);
    expect(isLegacyPasswordHash(jkHash)).toBe(false);

    // Jianzhang unified format uses `pbkdf2$` prefix
    const jzHash = jkHash.replace(/^pbkdf2_sha256\$/, 'pbkdf2$');
    expect(await verifyPassword('pass1234', jzHash)).toBe(true);
    expect(isLegacyPasswordHash(jzHash)).toBe(false);

    // Jianzhang legacy mobile weak hash `msha:`
    const msha = legacyJianzhangMobileHash('123456');
    expect(msha.startsWith('msha:')).toBe(true);
    expect(await verifyPassword('123456', msha)).toBe(true);
    expect(await verifyPassword('654321', msha)).toBe(false);
    expect(isLegacyPasswordHash(msha)).toBe(true);

    // Canonical auth hash ignores order & device-local id/is_default/updated_at
    const h1 = await canonicalAuthSnapshotHash({
      members: [
        { id: 1, username: 'Liuzhe', is_default: 0, password_hash: 'x', auth_updated_at: '2026-01-01' },
        { id: 2, username: 'admin', is_default: 1, password_hash: 'y', auth_updated_at: '1970-01-01' },
      ],
    });
    const h2 = await canonicalAuthSnapshotHash({
      members: [
        { id: 99, username: 'admin', is_default: 0, password_hash: 'y', auth_updated_at: '1970-01-01' },
        { id: 88, username: 'liuzhe', is_default: 1, password_hash: 'x', auth_updated_at: '2026-01-01' },
      ],
    });
    expect(h1).toBe(h2);
  });

  it('5. Routes Nutstore WebDAV through same-origin /dav/* proxy in pure HTTPS PWA mode', () => {
    const proxied = resolveBrowserWebDavUrl('https://dav.jianguoyun.com/dav/软件同步/DAV/SimpleWell/', {
      isPureBrowserPwa: true,
      origin: 'https://jiankang-ledger.jaydenliu1993.workers.dev',
    });
    expect(proxied).toBe(
      'https://jiankang-ledger.jaydenliu1993.workers.dev/dav/%E8%BD%AF%E4%BB%B6%E5%90%8C%E6%AD%A5/DAV/SimpleWell',
    );
    // Non-PWA (Electron/Capacitor) keeps original URL untouched
    expect(
      resolveBrowserWebDavUrl('https://dav.jianguoyun.com/dav/SimpleWell', {
        isPureBrowserPwa: false,
        origin: 'https://jiankang-ledger.jaydenliu1993.workers.dev',
      }),
    ).toBe('https://dav.jianguoyun.com/dav/SimpleWell');
    // Third-party NAS keeps original URL untouched
    expect(
      resolveBrowserWebDavUrl('https://nas.example.com:5006/dav/SimpleWell', {
        isPureBrowserPwa: true,
        origin: 'https://jiankang-ledger.jaydenliu1993.workers.dev',
      }),
    ).toBe('https://nas.example.com:5006/dav/SimpleWell');
  });

  it('6. WebDavAdapter auto-creates missing root subfolder via MKCOL on 404 during testConnection and putFile', async () => {
    let dirExists = false;
    const calls: string[] = [];
    const mockFetch = async (_url: string, init?: RequestInit) => {
      const m = (init?.method || 'GET').toUpperCase();
      calls.push(m);
      if (m === 'MKCOL') {
        dirExists = true;
        return new Response(null, { status: 201 });
      }
      if (m === 'PUT') {
        return dirExists ? new Response(null, { status: 201, headers: { ETag: '"e1"' } }) : new Response('Not Found', { status: 404 });
      }
      if (m === 'DELETE') return new Response(null, { status: 204 });
      return new Response(null, { status: 200 });
    };

    const adapter = new WebDavAdapter(mkTarget('dav-new'), mockFetch, { retryDelaysMs: [] }, false);
    const res = await adapter.testConnection();
    expect(res.ok).toBe(true);
    expect(res.message).toContain('自动创建同步子目录');
    expect(calls).toEqual(['PUT', 'MKCOL', 'PUT', 'DELETE']);
  });

  it('7. Supports queueIfBusy chaining, poll_interval_seconds=0 disable, manual cooldown clear, and superseded own-shard GC', async () => {
    // 7a. queueIfBusy chains smoothly behind in-flight run
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    let calls = 0;
    const cloud = new MemoryStorageAdapter('dav-1');
    const gatedAdapter = Object.assign(Object.create(Object.getPrototypeOf(cloud)), cloud, {
      async getFile(p: string) {
        if (calls === 0) {
          calls++;
          await gate;
        }
        return cloud.getFile(p);
      },
    });
    const desktop = new HarnessDelegate('win_01', 'admin', [{ member_uuid: 'u1', username: 'admin' }]);
    desktop.scopes.set('s1', { name: 'A', content: { x: 1 }, hash: 'h1' });
    desktop.scopes.set('s2', { name: 'B', content: { x: 2 }, hash: 'h2' });
    const engine = new SimpleSyncEngine({ delegate: desktop, adapterFactory: () => gatedAdapter });
    const t = mkTarget('dav-1');

    const p1 = engine.syncAll([t]);
    const p2 = engine.syncAll([t], { queueIfBusy: true });
    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r2.skipped_reason).toBeUndefined();

    // 7b. Superseded own-device shard GC when scope s2 is deleted locally
    const paths = buildAppSyncPaths('jiankang');
    expect(await cloud.getFile(paths.shardPath('s2', 'win_01'))).not.toBeNull();
    desktop.scopes.delete('s2');
    const r3 = await engine.syncAll([t]);
    expect(r3.ok).toBe(true);
    expect(await cloud.getFile(paths.shardPath('s2', 'win_01'))).toBeNull();
    const idx = JSON.parse(dec.decode((await cloud.getFile(paths.indexManifest))!)) as RemoteIndexManifest;
    expect(idx.shards).not.toContain(paths.shardPath('s2', 'win_01'));

    // 7c. SyncScheduler: poll_interval_seconds=0 disables polling, manual syncNow clears cooldown
    vi.useFakeTimers();
    let now = 1_000_000;
    const mockSyncAll = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        started_at: new Date(now).toISOString(),
        finished_at: new Date(now).toISOString(),
        results: [
          {
            target_id: 'dav-1',
            target_name: 'T',
            target_type: 'webdav',
            ok: false,
            pulled_records: 0,
            pushed_records: 0,
            uploaded_files: 0,
            downloaded_files: 0,
            skipped_unchanged: false,
            duration_ms: 1,
            message: '429',
            error_code: 'RATE_LIMITED',
            rate_limited: true,
          },
        ],
      })
      .mockResolvedValue({
        ok: true,
        started_at: new Date(now).toISOString(),
        finished_at: new Date(now).toISOString(),
        results: [],
      });
    const scheduler = new SyncScheduler({
      engine: { syncAll: mockSyncAll },
      getTargets: () => [t],
      policy: { poll_interval_seconds: 0, rate_limit_cooldown_seconds: 600 },
      now: () => now,
    });
    scheduler.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mockSyncAll).toHaveBeenCalledTimes(0);

    // Trigger 429 cooldown
    await scheduler.syncNow(true);
    expect(scheduler.getState().cooldownRemainingSec).toBe(600);
    // Manual syncNow(true) clears stale cooldown immediately and runs!
    const manualRes = await scheduler.syncNow({ force: true, fullPull: true });
    expect(manualRes.ok).toBe(true);
    expect(scheduler.getState().cooldownRemainingSec).toBe(0);
    expect(mockSyncAll).toHaveBeenLastCalledWith([t], { force: true, queueIfBusy: false });
    scheduler.dispose();
  });

  it('8. WebDavAdapter MOVE with Chinese base URL & Chinese filename sends pure-ASCII ByteString Destination header', async () => {
    const captured: Array<{ method: string; url: string; destination: string | null }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      // Constructing real Web Fetch Headers throws TypeError if any value contains code points > 255!
      const h = new Headers(init?.headers);
      captured.push({
        method: init?.method ?? 'GET',
        url,
        destination: h.get('Destination'),
      });
      return new Response(null, { status: 201 });
    });

    const adapter = new WebDavAdapter(
      mkTarget('cn-dav', {
        webdav_url: 'https://dav.jianguoyun.com/dav/软件同步/DAV/SimpleWell/',
      }),
      fetchMock,
      {},
      false,
    );

    const moved = await adapter.moveFile(
      'vaults/刘喆_0df0dd0f/visits/2026/发票.pdf',
      'jiankang/vaults/刘喆_0df0dd0f/visits/2026/发票.pdf',
    );
    expect(moved).toBe(true);
    const moveReq = captured.find((c) => c.method === 'MOVE');
    expect(moveReq).toBeDefined();
    expect(moveReq!.url).toContain('/dav/%E8%BD%AF%E4%BB%B6%E5%90%8C%E6%AD%A5/DAV/SimpleWell/');
    expect(moveReq!.destination).toContain('/dav/%E8%BD%AF%E4%BB%B6%E5%90%8C%E6%AD%A5/DAV/SimpleWell/jiankang/vaults/');
    expect(/[^\x00-\x7f]/.test(moveReq!.destination!)).toBe(false);
  });

  it('9. Preserves Simple-series PascalCase appIds (SimpleWell / SimpleLedger) and prevents <appId>/<appId> double nesting', () => {
    expect(normalizeAppId('SimpleWell')).toBe('SimpleWell');
    expect(normalizeAppId('SimpleLedger')).toBe('SimpleLedger');
    expect(buildAppSyncPaths('SimpleWell').manifest).toBe('SimpleWell/manifest.json');
    expect(buildAppSyncPaths('SimpleLedger').manifest).toBe('SimpleLedger/manifest.json');

    // Universal DAV root stays intact -> effective dir appends SimpleWell
    const davUniversal = mkTarget('dav-u', {
      webdav_url: 'https://dav.jianguoyun.com/dav/软件同步/DAV',
    });
    expect(normalizeTargetRootForApp(davUniversal, 'SimpleWell').webdav_url).toBe(
      'https://dav.jianguoyun.com/dav/软件同步/DAV',
    );
    expect(formatEffectiveSyncDir(davUniversal, 'SimpleWell')).toBe(
      'https://dav.jianguoyun.com/dav/软件同步/DAV/SimpleWell',
    );
    expect(formatEffectiveSyncDir(davUniversal, 'SimpleLedger')).toBe(
      'https://dav.jianguoyun.com/dav/软件同步/DAV/SimpleLedger',
    );

    // Universal direct root stays intact
    const directUniversal = mkTarget('dav-d', {
      webdav_url: 'https://dav.jianguoyun.com/dav/软件同步',
    });
    expect(formatEffectiveSyncDir(directUniversal, 'SimpleWell')).toBe(
      'https://dav.jianguoyun.com/dav/软件同步/SimpleWell',
    );

    // App-suffixed DAV URL strips trailing /SimpleWell -> NO SimpleWell/SimpleWell double nesting
    const davSuffixed = mkTarget('dav-s', {
      webdav_url: 'https://dav.jianguoyun.com/dav/软件同步/DAV/SimpleWell/',
    });
    expect(normalizeTargetRootForApp(davSuffixed, 'SimpleWell').webdav_url).toBe(
      'https://dav.jianguoyun.com/dav/%E8%BD%AF%E4%BB%B6%E5%90%8C%E6%AD%A5/DAV',
    );
    expect(formatEffectiveSyncDir(davSuffixed, 'SimpleWell')).toBe(
      'https://dav.jianguoyun.com/dav/软件同步/DAV/SimpleWell',
    );

    // App-suffixed Windows local_dir strips trailing \SimpleWell
    const localSuffixed = mkTarget('loc-s', {
      type: 'local_dir',
      local_dir: 'E:\\Nutstore\\软件同步\\SimpleWell\\',
    });
    expect(normalizeTargetRootForApp(localSuffixed, 'SimpleWell').local_dir).toBe('E:\\Nutstore\\软件同步');
    expect(formatEffectiveSyncDir(localSuffixed, 'SimpleWell')).toBe('E:\\Nutstore\\软件同步\\SimpleWell');

    // Universal Windows local_dir stays intact
    const localUniversal = mkTarget('loc-u', {
      type: 'local_dir',
      local_dir: 'E:\\Nutstore\\软件同步',
    });
    expect(normalizeTargetRootForApp(localUniversal, 'SimpleWell').local_dir).toBe('E:\\Nutstore\\软件同步');
    expect(formatEffectiveSyncDir(localUniversal, 'SimpleWell')).toBe('E:\\Nutstore\\软件同步\\SimpleWell');
  });

  it('10. Seamlessly migrates transitional SimpleWell/jiankang/ namespace up to SimpleWell/, moves attachments, cleans jiankang/, and protects live v2 config on legacy cleanup', async () => {
    const cloud = new MemoryStorageAdapter('nutstore-dav', { supportsMove: true });
    // Seed exact real Nutstore state left by v1.4.1 inside universal DAV root:
    // DAV/SimpleWell/manifest.json (legacy v1) + DAV/SimpleWell/jiankang/... (v1.4.1 transitional v2)
    cloud.seedJson('SimpleWell/manifest.json', {
      app: 'jiankang-app',
      sync_protocol_version: 1,
      min_compatible_client_protocol: 99,
    });
    cloud.seedJson('SimpleWell/config/auth_members.jya.json', {
      members: [{ username: 'liuzhe', password_hash: 'h1', auth_updated_at: '2026-12-25T10:00:00Z' }],
    });
    cloud.seedJson('SimpleWell/config/app_settings.json', { personal_cost_mode: 'cash' });
    cloud.seedJson('SimpleWell/database/index_manifest.json', { shards: [], attachments: {} });
    cloud.seedJson('SimpleWell/.simple-sync/registry.json', {
      schema: 'simple_sync_registry_v1',
      updated_at: '2026-12-26T05:16:00Z',
      apps: { jiankang: { app_id: 'jiankang', layout_version: 2, updated_at: '2026-12-26T05:16:00Z' } },
    });

    // Transitional v2 files under SimpleWell/jiankang/
    cloud.seedJson('SimpleWell/jiankang/manifest.json', {
      schema: 'simple_sync_manifest_v2',
      app_id: 'jiankang',
      app_name: '简康 WellLedger',
      app_version: '1.4.1',
      layout_version: 2,
      protocol_version: 2,
      min_compatible_client_protocol: 2,
      privacy_mode: 'plain_vault_enc_auth',
      last_device_id: 'win_01',
      updated_at: '2026-12-26T07:00:00Z',
      migration: {
        from_layout: 'jiankang',
        started_at: '2026-12-26T05:16:00Z',
        completed_at: '2026-12-26T06:54:00Z',
        grace_until: '2027-01-09T06:51:00Z',
        migrated_shards: 1,
        migrated_attachments_moved: 1,
        migrated_attachments_copied: 0,
        legacy_paths_snapshot: [
          'database/index_manifest.json',
          'config/auth_members.jya.json',
          'config/app_settings.json',
        ],
      },
    });
    cloud.seedJson('SimpleWell/jiankang/config/auth_members.enc.json', {
      schema: 'simple_sync_auth_v2',
      updated_at: '2026-12-26T07:00:00Z',
      members: [{ username: 'liuzhe', password_hash: 'h2', auth_updated_at: '2026-12-26T07:00:00Z' }],
    });
    cloud.seedJson('SimpleWell/jiankang/config/app_settings.json', { personal_cost_mode: 'cash', migrated: true });
    cloud.seedJson('SimpleWell/jiankang/config/secrets.enc.json', { v: 1, alg: 'AES-256-GCM', iv: 'a', ct: 'b' });
    cloud.seedJson('SimpleWell/jiankang/shards/p1/dev_mob_01.ssync.json', {
      schema: 'simple_sync_shard_v2',
      scope_id: 'p1',
      device_id: 'mob_01',
      content_hash: 'hash-mob',
      updated_at: '2026-12-26T06:50:00Z',
      encrypted: false,
      payload: { visits: [{ id: 'v-2026-12-20', updated_at: '2026-12-26T03:05:43Z' }] },
    });
    cloud.seedText('SimpleWell/jiankang/vaults/member_1/visits/2026/receipt.jpg', 'JPEG-BYTES');
    cloud.seedJson('SimpleWell/jiankang/index/index_manifest.json', {
      schema: 'simple_sync_index_v2',
      app_id: 'jiankang',
      protocol_version: 2,
      updated_at: '2026-12-26T07:00:00Z',
      shards: ['jiankang/shards/p1/dev_mob_01.ssync.json'],
      shard_hashes: { 'jiankang/shards/p1/dev_mob_01.ssync.json': 'hash-mob' },
      attachments: {
        'att-1': {
          att_id: 'att-1',
          rel_path: 'member_1/visits/2026/receipt.jpg',
          sha256: 'abc',
          encrypted: false,
          size: 10,
        },
      },
    });

    class SimpleWellDelegate extends HarnessDelegate {
      override readonly appId = 'SimpleWell';
      override readonly appName = 'SimpleWell';
      override readonly appVersion = '1.4.2';
      mergedScopes = new Map<string, SyncScopeShard>();
      override mergeScopeShard(shard: SyncScopeShard): number {
        this.mergedScopes.set(shard.scope_id, shard);
        return 1;
      }
    }

    const desktop = new SimpleWellDelegate('win_01', 'liuzhe', [
      { username: 'liuzhe', password_hash: 'h2', auth_updated_at: '2026-12-26T07:00:00Z' },
    ]);
    const engine = new SimpleSyncEngine({
      delegate: desktop,
      adapterFactory: () => cloud,
    });
    const t = mkTarget('dav', { webdav_url: 'https://dav.jianguoyun.com/dav/软件同步/DAV' });

    const res = await engine.syncAll([t]);
    expect(res.ok, res.results[0]?.message).toBe(true);
    expect(res.results[0].migration?.detected).toBe('v2_rename');
    expect(res.results[0].migration?.attachments_moved).toBe(1);

    // 1. Canonical SimpleWell/manifest.json is now v2 with app_id = SimpleWell
    const manifest = cloud.readJsonDirect<RemoteAppManifest>('SimpleWell/manifest.json');
    expect(manifest?.schema).toBe('simple_sync_manifest_v2');
    expect(manifest?.app_id).toBe('SimpleWell');
    expect(manifest?.layout_version).toBe(2);

    // 2. Attachment moved directly under SimpleWell/vaults/ and mobile shard merged + preserved
    expect(cloud.readTextDirect('SimpleWell/vaults/member_1/visits/2026/receipt.jpg')).toBe('JPEG-BYTES');
    expect(cloud.hasFile('SimpleWell/jiankang/vaults/member_1/visits/2026/receipt.jpg')).toBe(false);
    expect(cloud.hasFile('SimpleWell/shards/p1/dev_mob_01.ssync.json')).toBe(true);
    expect(desktop.mergedScopes.get('p1')).toBeDefined();

    // 3. Transitional SimpleWell/jiankang/ files and stale nested SimpleWell/.simple-sync/ cleaned up
    expect(cloud.listAllFilePaths().some((p) => p.startsWith('SimpleWell/jiankang/'))).toBe(false);
    expect(cloud.hasFile('SimpleWell/.simple-sync/registry.json')).toBe(false);

    // 4. Root registry cleanly registers SimpleWell
    const reg = cloud.readJsonDirect<RemoteRegistryFile>('.simple-sync/registry.json');
    expect(reg?.apps['SimpleWell']?.app_id).toBe('SimpleWell');
    expect(reg?.apps['jiankang']).toBeUndefined();

    // 5. Force legacy cleanup removes old v1 database/auth files WITHOUT touching live SimpleWell/config/app_settings.json!
    const migrator = new SimpleSyncMigrator();
    const cleaned = await migrator.cleanupMigratedLegacyFiles(cloud, 'SimpleWell', { force: true });
    expect(cleaned.cleaned).toBe(true);
    expect(cleaned.deleted).toContain('SimpleWell/database/index_manifest.json');
    expect(cleaned.deleted).toContain('SimpleWell/config/auth_members.jya.json');
    expect(cloud.hasFile('SimpleWell/config/app_settings.json')).toBe(true);
    expect(cloud.hasFile('SimpleWell/manifest.json')).toBe(true);
  });

  it('11. SimpleLedger migrates in-place inside SimpleLedger/ under universal root while ignoring stray root v1 files', async () => {
    const cloud = new MemoryStorageAdapter('nutstore-direct', { supportsMove: true });
    // Stray ancient root file outside SimpleLedger/
    cloud.seedJson('members_auth.jzauth.json', {
      members: [{ username: 'ancient_stray', password_hash: 'old', auth_updated_at: '2020-01-01T00:00:00Z' }],
    });
    // Real active SimpleLedger v1 files inside SimpleLedger/
    cloud.seedJson('SimpleLedger/members_auth.jzauth.json', {
      members: [{ username: 'liuzhe', password_hash: 'real_hash', auth_updated_at: '2026-12-25T10:00:00Z' }],
    });
    cloud.seedJson('SimpleLedger/sync_manifest.jzindex.json', { shards: [] });

    class SimpleLedgerDelegate extends HarnessDelegate {
      override readonly appId = 'SimpleLedger';
      override readonly appName = 'SimpleLedger';
      override readonly appVersion = '1.5.0';
    }

    const ledger = new SimpleLedgerDelegate('win_02', 'liuzhe', []);
    const engine = new SimpleSyncEngine({
      delegate: ledger,
      adapterFactory: () => cloud,
    });
    const t = mkTarget('direct', { type: 'local_dir', local_dir: 'E:\\Nutstore\\软件同步' });
    const res = await engine.syncAll([t]);
    expect(res.ok, res.results[0]?.message).toBe(true);

    const manifest = cloud.readJsonDirect<RemoteAppManifest>('SimpleLedger/manifest.json');
    expect(manifest?.app_id).toBe('SimpleLedger');
    expect(manifest?.migration?.from_layout).toBe('jianzhang');
    expect(manifest?.migration?.legacy_source_prefix).toBe('SimpleLedger');
    expect(ledger.members.some((m) => m.username === 'liuzhe')).toBe(true);
    expect(ledger.members.some((m) => m.username === 'ancient_stray')).toBe(false);
    // Stray root file untouched
    expect(cloud.hasFile('members_auth.jzauth.json')).toBe(true);
  });

  it('12. Post-migration self-healing tidy removes leftover stale checkpoint and nested empty jiankang/ shell on WebDAV cleanly', async () => {
    const cloud = new MemoryStorageAdapter('nutstore-dav', { supportsMove: true, targetType: 'webdav' });
    // Already migrated v2 manifest, but with leftover stale checkpoint + 3-level empty SimpleWell/jiankang/ tree
    cloud.seedJson('SimpleWell/manifest.json', {
      schema: 'simple_sync_manifest_v2',
      app_id: 'SimpleWell',
      app_name: 'SimpleWell',
      app_version: '1.4.2',
      layout_version: 2,
      protocol_version: 2,
      min_compatible_client_protocol: 2,
      privacy_mode: 'plain_vault_enc_auth',
      last_device_id: 'win_01',
      updated_at: '2026-12-26T10:08:38Z',
    });
    cloud.seedJson('SimpleWell/index/migration_checkpoint.json', {
      schema: 'simple_sync_migration_checkpoint_v1',
      app_id: 'SimpleWell',
      from_layout: 'v2_rename',
    });
    await cloud.ensureDir('SimpleWell/jiankang/vaults/member_1/visits/2026/invoices');

    class SimpleWellDelegate extends HarnessDelegate {
      override readonly appId = 'SimpleWell';
      override readonly appName = 'SimpleWell';
      override readonly appVersion = '1.4.2';
    }
    const desktop = new SimpleWellDelegate('win_01', 'liuzhe', [
      { username: 'liuzhe', password_hash: 'h2', auth_updated_at: '2026-12-26T10:00:00Z' },
    ]);
    const deleteDirSpy = vi.spyOn(cloud, 'deleteDir');

    const migrator = new SimpleSyncMigrator();
    await migrator.ensureMigratedOrSweep({ adapter: cloud, delegate: desktop, appId: 'SimpleWell' });

    expect(cloud.hasFile('SimpleWell/index/migration_checkpoint.json')).toBe(false);
    expect([...cloud.dirs].some((d) => d.startsWith('SimpleWell/jiankang'))).toBe(false);
    expect(deleteDirSpy).toHaveBeenCalledWith('SimpleWell/jiankang', { verifiedNoFiles: true });

    // Second run must be a 0-request no-op for tidy
    deleteDirSpy.mockClear();
    await migrator.ensureMigratedOrSweep({ adapter: cloud, delegate: desktop, appId: 'SimpleWell' });
    expect(deleteDirSpy).not.toHaveBeenCalled();
  });

  it('13. Supports simple-account-kit v1.1.0 shared RSA-OAEP envelope wrapping, unwrap callback, outer-envelope ACL revocation, and pendingPush transfer flush', async () => {
    const cloud = new MemoryStorageAdapter('shared-dav', { supportsMove: true });
    const adminBundle = await createUserKeyBundle('AdminPass#1');
    const wifeBundle = await createUserKeyBundle('WifePass#1');
    const adminKeys = await unlockUserKeyBundle('AdminPass#1', adminBundle);
    const wifeKeys = await unlockUserKeyBundle('WifePass#1', wifeBundle);
    const sharedBookKey = randomBase64(32);

    let adminPendingPush = true;
    let pendingCleared = false;
    const wifeUnwrapped: string[] = [];
    const wifeMerged: SyncScopeShard[] = [];
    let wifeRevoked = false;

    const adminDelegate: ISyncAppDelegate = {
      appId: 'SimpleLedger',
      appName: 'SimpleLedger',
      appVersion: '2.0.0',
      deviceId: 'win_admin',
      getCurrentUsername: () => 'admin',
      getUnlockedKeys: () => adminKeys,
      getSyncState: () => null,
      setSyncState: () => undefined,
      exportAuthSnapshot: () => ({ updated_at: '2026-12-26T10:00:00Z', members: [{ username: 'admin' }, { username: 'wife' }] }),
      mergeAuthSnapshot: () => 0,
      listSyncScopes: () => [
        {
          scopeId: 'book-family-1',
          name: '家庭账本',
          visibility: 'shared',
          ownerUsername: 'admin',
          sharingUpdatedAt: '2026-12-26 10:00:00.000',
          sharedKeyB64: sharedBookKey,
          memberPublicKeys: { admin: adminBundle.public_key, wife: wifeBundle.public_key },
          pendingPush: adminPendingPush,
        },
      ],
      exportScopeShard: () => ({
        scope_id: 'book-family-1',
        device_id: 'win_admin',
        content_hash: 'h-shared-1',
        updated_at: '2026-12-26 10:00:00.000',
        payload: { records: [{ id: 'tx-1', cents: 5000 }] },
      }),
      mergeScopeShard: () => 0,
      clearScopePendingPush: () => {
        adminPendingPush = false;
        pendingCleared = true;
      },
    };

    const wifeKv = new Map<string, string>();
    const wifeDelegate: ISyncAppDelegate = {
      appId: 'SimpleLedger',
      appName: 'SimpleLedger',
      appVersion: '2.0.0',
      deviceId: 'ios_wife',
      getCurrentUsername: () => 'wife',
      getUnlockedKeys: () => wifeKeys,
      getSyncState: (k) => wifeKv.get(k) ?? null,
      setSyncState: (k, v) => void wifeKv.set(k, v),
      exportAuthSnapshot: () => ({ updated_at: '2026-12-26T10:00:00Z', members: [{ username: 'admin' }, { username: 'wife' }] }),
      mergeAuthSnapshot: () => 0,
      listSyncScopes: () => [],
      exportScopeShard: () => null,
      mergeScopeShard: (shard) => {
        wifeMerged.push(shard);
        return 1;
      },
      onRemoteScopeEnvelope: (header: RemoteScopeEnvelopeHeader) => {
        if (header.scope === 'private' || !header.key_envelopes?.['wife']) {
          wifeRevoked = true;
          return { changed: true, skipDecrypt: true, revokedBookUuid: header.book_uuid };
        }
        return { changed: false, skipDecrypt: false };
      },
      onScopeSharedKeyUnwrapped: (_scopeId, keyB64) => {
        wifeUnwrapped.push(keyB64);
      },
    };

    const t = mkTarget('dav-e2ee', { privacy_mode: 'full_e2ee', webdav_url: 'https://dav.jianguoyun.com/dav/软件同步/DAV' });
    const adminEngine = new SimpleSyncEngine({ delegate: adminDelegate, adapterFactory: () => cloud });
    const wifeEngine = new SimpleSyncEngine({ delegate: wifeDelegate, adapterFactory: () => cloud });

    // 1. Admin pushes full_e2ee shared book -> RSA envelopes attached + pendingPush cleared
    const rPush = await adminEngine.syncAll([t]);
    expect(rPush.ok, rPush.results[0]?.message).toBe(true);
    expect(pendingCleared).toBe(true);

    // 2. Wife pulls -> unwraps sharedBookKey via RSA privateKey, decrypts shard, fires onScopeSharedKeyUnwrapped!
    const rPull = await wifeEngine.syncAll([t], { phase: 'pull' });
    expect(rPull.ok, rPull.results[0]?.message).toBe(true);
    expect(wifeUnwrapped).toEqual([sharedBookKey]);
    expect(wifeMerged).toHaveLength(1);
    expect((wifeMerged[0].payload as any).records[0].cents).toBe(5000);

    // 3. Admin revokes wife (switches to private with rotated key) -> wife's pull triggers onRemoteScopeEnvelope & skips decrypt!
    const rotated = randomBase64(32);
    adminDelegate.listSyncScopes = () => [
      {
        scopeId: 'book-family-1',
        name: '家庭账本',
        visibility: 'private',
        ownerUsername: 'admin',
        sharingUpdatedAt: '2026-12-26 11:00:00.000',
        sharedKeyB64: rotated,
        pendingPush: true,
      },
    ];
    adminDelegate.exportScopeShard = () => ({
      scope_id: 'book-family-1',
      device_id: 'win_admin',
      content_hash: 'h-private-2',
      updated_at: '2026-12-26 11:00:00.000',
      payload: { records: [{ id: 'tx-secret', cents: 9999 }] },
    });
    expect((await adminEngine.syncAll([t])).ok).toBe(true);
    const rRevokePull = await wifeEngine.syncAll([t], { phase: 'pull' });
    expect(rRevokePull.ok).toBe(true);
    expect(wifeRevoked).toBe(true);
    expect(wifeMerged).toHaveLength(1); // MUST NOT decrypt the revoked shard!
  });
});
