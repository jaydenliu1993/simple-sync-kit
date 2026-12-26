import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MemoryStorageAdapter,
  SimpleSyncEngine,
  SyncScheduler,
  WebDavAdapter,
  buildAppSyncPaths,
  canonicalAuthSnapshotHash,
  hashPassword,
  isLegacyPasswordHash,
  legacyJianzhangMobileHash,
  resolveBrowserWebDavUrl,
  verifyPassword,
  type AuthSnapshot,
  type ISyncAppDelegate,
  type RemoteIndexManifest,
  type SyncScopeDescriptor,
  type SyncScopeShard,
  type SyncTargetConfig,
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
  readonly appId = 'jiankang';
  readonly appName = '简康';
  readonly appVersion = '1.3.7';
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
  mergeScopeShard(): number {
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
});
