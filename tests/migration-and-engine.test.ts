import { mkdtempSync, rmSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MemoryStorageAdapter,
  SIMPLE_SYNC_PROTOCOL_VERSION,
  SimpleSyncEngine,
  SimpleSyncMigrator,
  SyncScheduler,
  base64ToBytes,
  bytesToBase64,
  createCoreStorageAdapter,
  createUserKeyBundle,
  encryptLegacyJianzhangShard,
  randomBytes,
  unlockUserKeyBundle,
  wrapKeyWithRsaPublic,
  type ISyncStorageAdapter,
  type RemoteAppManifest,
  type SyncTargetConfig,
} from '@simple-sync-kit/core';
import { LocalDirAdapter } from '@simple-sync-kit/node';
import { handleWebDavProxy } from '@simple-sync-kit/worker';
import { FakeApp, FakeDavServer, mkTarget } from './helpers/fakeApp';

const golden = JSON.parse(readFileSync(path.resolve(__dirname, '../spec/legacy-golden-fixtures.json'), 'utf8'));
const jk = golden.jiankang_legacy;
const jz = golden.jianzhang_legacy;

const T0 = new Date('2026-12-26T00:00:00.000Z');
const DAY = 24 * 3600 * 1000;
const at = (days: number) => new Date(T0.getTime() + days * DAY);
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null);
const json = <T = any>(b: Uint8Array | null): T => JSON.parse(dec(b) as string) as T;

function engineFor(app: FakeApp, adapter: ISyncStorageAdapter | ((t: SyncTargetConfig) => ISyncStorageAdapter), now: Date = T0) {
  return new SimpleSyncEngine({
    delegate: app,
    adapterFactory: typeof adapter === 'function' ? adapter : () => adapter,
    now: () => now,
  });
}

const exists = async (a: ISyncStorageAdapter, p: string) => (await a.getFile(p)) !== null;

// ------------------------------------------------------------
// legacy seeding
// ------------------------------------------------------------

const JK_SHARD = 'database/shards/prof-001/shard__dev_win-desk-01.jksync.json';
const JK_ATTS: Record<string, { rel: string; body: string }> = {
  'att-001': { rel: jk.index_manifest.attachments['att-001'].rel_path, body: 'invoice-pdf-bytes' },
  'att-002': { rel: 'vaults/刘喆_prof001/visits/2026/2026-10-01_复查/reports/report_att002.jpg', body: 'jpeg-bytes-\u0000\u0001\u0002' },
  'att-003': { rel: 'vaults/刘喆_prof001/photos/photo_att003.png', body: 'png-bytes' },
};
const newVault = (rel: string) => `jiankang/vaults/${rel.replace(/^vaults\//, '')}`;

async function seedJiankangLegacy(a: ISyncStorageAdapter): Promise<void> {
  const put = (p: string, v: unknown) => a.putFile(p, enc(typeof v === 'string' ? v : JSON.stringify(v)));
  await put('manifest.json', jk.manifest);
  await put('config/auth_members.jya.json', jk.auth_members);
  await put('config/app_settings.json', { theme: 'light', locale: 'zh-CN' });
  await put(JK_SHARD, { scope: 'prof-001', records: { r1: { v: '血压 120/80', ts: '2026-12-25T10:00:00.000Z' } } });
  const attachments: Record<string, unknown> = {};
  for (const [id, { rel, body }] of Object.entries(JK_ATTS)) {
    await a.putFile(rel, enc(body));
    attachments[id] = { rel_path: rel, sha256: 'x'.repeat(8), encrypted: false, size: body.length };
  }
  await put('database/index_manifest.json', {
    protocol_version: 1,
    updated_at: '2026-12-25T16:00:00.000Z',
    shards: [JK_SHARD],
    attachments,
  });
}

const JZ_PRIVATE = jz.sync_manifest.shards[0] as string;
const JZ_SHARED = 'e2ee_shared_bob_团队账本_55667788__dev_ios01.jzshare.json';
const JZ_OTHER = 'e2ee_private_bob_私密_99887766__dev_ios01.jzsync.json';

async function seedJianzhangLegacy(a: ISyncStorageAdapter, bundle: Awaited<ReturnType<typeof createUserKeyBundle>>, umkB64: string) {
  const put = (p: string, v: unknown) => a.putFile(p, enc(JSON.stringify(v)));
  const meta = (scope: 'private' | 'shared', owner: string, uuid: string) => ({
    ledger_uuid: uuid,
    ledger_name: uuid,
    device_id: 'dev_win01',
    scope,
    owner_username: owner,
    content_hash: 'h-' + uuid,
    updated_at: '2026-12-20 10:00:00',
  });
  await put(
    JZ_PRIVATE,
    await encryptLegacyJianzhangShard(
      { scope: 'ledger-1', records: { r1: { v: '午餐 25', ts: '2026-12-20T04:00:00.000Z' } } },
      base64ToBytes(umkB64),
      meta('private', 'admin', 'ledger-1'),
    ),
  );
  const sharedKey = bytesToBase64(randomBytes(32));
  await put(JZ_SHARED, {
    ...(await encryptLegacyJianzhangShard(
      { scope: 'team', records: { t1: { v: '团建 300', ts: '2026-12-21T04:00:00.000Z' } } },
      base64ToBytes(sharedKey),
      meta('shared', 'bob', 'team'),
    )),
    key_envelopes: { admin: await wrapKeyWithRsaPublic(sharedKey, bundle.public_key) },
  });
  await put(
    JZ_OTHER,
    await encryptLegacyJianzhangShard(
      { scope: 'secret', records: { s1: { v: 'bob private', ts: '2026-12-21T04:00:00.000Z' } } },
      randomBytes(32),
      meta('private', 'bob', 'secret'),
    ),
  );
  await put('sync_manifest.jzindex.json', { ...jz.sync_manifest, shards: [JZ_PRIVATE, JZ_SHARED, JZ_OTHER] });
  await put('members_auth.jzauth.json', jz.members_auth);
}

async function unlocked(password = 'pw-123456') {
  const bundle = await createUserKeyBundle(password);
  const keys = await unlockUserKeyBundle(password, bundle);
  return { bundle, keys };
}

// ------------------------------------------------------------
// backends under test (memory + real filesystem)
// ------------------------------------------------------------

describe.each(['memory', 'local_dir'] as const)('Jiankang legacy -> layout v2 migration [%s backend]', (backend) => {
  let adapter: ISyncStorageAdapter;
  let tmp: string | null = null;
  let putPaths: string[];

  beforeEach(async () => {
    if (backend === 'memory') adapter = new MemoryStorageAdapter('t1');
    else {
      tmp = mkdtempSync(path.join(os.tmpdir(), 'ssk-mig-'));
      adapter = new LocalDirAdapter(tmp, { targetId: 't1' });
    }
    await seedJiankangLegacy(adapter);
    putPaths = [];
    const orig = adapter.putFile.bind(adapter);
    adapter.putFile = async (p, d, c) => {
      putPaths.push(p);
      return orig(p, d, c);
    };
  });
  afterEach(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = null;
  });

  it('auto-detects, MOVEs attachments in place (zero re-upload), writes manifest.json last, bumps legacy protocol', async () => {
    const app = new FakeApp('jiankang', 'win-desk-02');
    const engine = engineFor(app, adapter);
    const det = await new SimpleSyncMigrator().detectLegacyLayout(adapter, 'jiankang');
    expect(det).toMatchObject({ migrated: false, kind: 'jiankang' });
    expect(det.legacy_paths).toEqual(expect.arrayContaining(['database/index_manifest.json', 'config/auth_members.jya.json', 'manifest.json']));

    const res = await engine.syncAll([mkTarget('t1')], { phase: 'pull' });
    expect(res.ok).toBe(true);
    const mig = res.results[0].migration!;
    expect(mig).toMatchObject({ detected: 'jiankang', migrated: true, attachments_moved: 3, attachments_copied: 0 });

    // zero re-transfer of attachment bytes: nothing was PUT under the new vaults dir
    expect(putPaths.filter((p) => p.startsWith('jiankang/vaults/'))).toEqual([]);
    for (const { rel, body } of Object.values(JK_ATTS)) {
      expect(dec(await adapter.getFile(newVault(rel)))).toBe(body);
      expect(await exists(adapter, rel)).toBe(false);
    }

    // atomic ordering: manifest.json is the very last write
    expect(putPaths.at(-1)).toBe('jiankang/manifest.json');
    const manifest = json<RemoteAppManifest>(await adapter.getFile('jiankang/manifest.json'));
    expect(manifest).toMatchObject({ schema: 'simple_sync_manifest_v2', app_id: 'jiankang', layout_version: 2, protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION });
    expect(manifest.migration).toMatchObject({ from_layout: 'jiankang', migrated_attachments_moved: 3, migrated_attachments_copied: 0, migrated_shards: 1 });
    expect(Date.parse(manifest.migration!.grace_until) - T0.getTime()).toBe(14 * DAY);
    expect(await exists(adapter, 'jiankang/index/migration_checkpoint.json')).toBe(false);

    // old clients: legacy manifest protocol is lifted so they refuse to write into the legacy layout
    const legacyManifest = json(await adapter.getFile('manifest.json'));
    expect(legacyManifest.min_compatible_client_protocol).toBeGreaterThan(SIMPLE_SYNC_PROTOCOL_VERSION);
    expect(legacyManifest.app).toBe('jiankang-app');

    // registry, auth, settings and data carried over
    expect(json(await adapter.getFile('.simple-sync/registry.json')).apps.jiankang).toMatchObject({ layout_version: 2, migrated_from: 'jiankang' });
    expect(json(await adapter.getFile('jiankang/config/auth_members.enc.json')).members[0].username).toBe('liuzhe');
    expect(json(await adapter.getFile('jiankang/config/app_settings.json'))).toMatchObject({ theme: 'light' });
    expect(app.members.has('liuzhe')).toBe(true);
    expect(app.snapshotRecords()['prof-001'].r1.v).toBe('血压 120/80');
    expect(app.settings.theme).toBe('light');
    // legacy files stay untouched during grace period
    expect(await exists(adapter, 'database/index_manifest.json')).toBe(true);
    expect(await exists(adapter, JK_SHARD)).toBe(true);
    expect(await exists(adapter, 'config/auth_members.jya.json')).toBe(true);
  });

  it('a second device converges on the migrated layout (attachments downloaded from new location) and empty sync writes nothing', async () => {
    const a = new FakeApp('jiankang', 'win-desk-02');
    const ea = engineFor(a, adapter);
    expect((await ea.syncAll([mkTarget('t1')])).ok).toBe(true);
    expect((await ea.syncAll([mkTarget('t1')])).ok).toBe(true);

    const b = new FakeApp('jiankang', 'android-01');
    const eb = engineFor(b, adapter);
    const rb = await eb.syncAll([mkTarget('t1')]);
    expect(rb.ok).toBe(true);
    expect(rb.results[0].migration?.migrated).toBe(false);
    expect(b.snapshotRecords()['prof-001'].r1.v).toBe('血压 120/80');
    expect(b.members.has('liuzhe')).toBe(true);
    expect(rb.results[0].downloaded_files).toBe(3);
    expect(dec(b.attachments.get(JK_ATTS['att-003'].rel.replace(/^vaults\//, ''))!.bytes)).toBe('png-bytes');

    await ea.syncAll([mkTarget('t1')]);
    await eb.syncAll([mkTarget('t1')]);
    putPaths.length = 0;
    for (const e of [ea, eb]) {
      const r = await e.syncAll([mkTarget('t1')]);
      expect(r.ok).toBe(true);
      expect(r.results[0]).toMatchObject({ skipped_unchanged: true, pushed_records: 0, pulled_records: 0, uploaded_files: 0 });
    }
    expect(putPaths).toEqual([]);
  });
});

describe('Jiankang migration edge cases (memory)', () => {
  it('drives to copy-based migration without losing files when the drive does not support MOVE', async () => {
    const a = new MemoryStorageAdapter('t1', { supportsMove: false });
    await seedJiankangLegacy(a);
    const res = await engineFor(new FakeApp('jiankang', 'd1'), a).syncAll([mkTarget('t1')]);
    expect(res.ok).toBe(true);
    expect(res.results[0].migration).toMatchObject({ migrated: true, attachments_moved: 0, attachments_copied: 3 });
    for (const { rel, body } of Object.values(JK_ATTS)) {
      expect(dec(await a.getFile(newVault(rel)))).toBe(body);
      expect(dec(await a.getFile(rel))).toBe(body); // originals intact for the grace period
    }
    expect(a.hasFile('jiankang/manifest.json')).toBe(true);
    expect(a.stats.moves).toBe(0);
    // copied originals are tracked for the post-grace cleanup
    const mig = a.readJsonDirect<RemoteAppManifest>('jiankang/manifest.json')!.migration!;
    expect(mig.legacy_paths_snapshot).toEqual(expect.arrayContaining(Object.values(JK_ATTS).map((x) => x.rel)));
  });

  it.each([
    [429, 'RATE_LIMITED'],
    ['network', 'NETWORK_ERROR'],
  ] as const)('resumes from checkpoint after a mid-migration %s interruption and converges to 100%% with legacy files intact', async (kind, code) => {
    const a = new MemoryStorageAdapter('t1');
    await seedJiankangLegacy(a);
    a.injectFault({ kind, op: 'move', times: 1, after: 1 });
    const app = new FakeApp('jiankang', 'd1');
    const engine = engineFor(app, a);

    const first = await engine.syncAll([mkTarget('t1')]);
    expect(first.ok).toBe(false);
    expect(first.results[0].error_code).toBe(code);
    if (kind === 429) expect(first.results[0].rate_limited).toBe(true);
    expect(a.hasFile('jiankang/manifest.json')).toBe(false); // manifest is only written at the very end
    const cp = a.readJsonDirect<any>('jiankang/index/migration_checkpoint.json')!;
    expect(cp).toMatchObject({ schema: 'simple_sync_migration_checkpoint_v1', from_layout: 'jiankang', auth_migrated: true });
    for (const { rel, body } of Object.values(JK_ATTS)) {
      const old = a.readTextDirect(rel);
      const neu = a.readTextDirect(newVault(rel));
      expect(old === body || neu === body).toBe(true); // nothing lost at any point
    }
    expect(a.hasFile('database/index_manifest.json')).toBe(true);

    const second = await engine.syncAll([mkTarget('t1')]);
    expect(second.ok).toBe(true);
    expect(second.results[0].migration).toMatchObject({ migrated: true, resumed: true });
    expect(a.hasFile('jiankang/manifest.json')).toBe(true);
    expect(a.hasFile('jiankang/index/migration_checkpoint.json')).toBe(false);
    for (const { rel, body } of Object.values(JK_ATTS)) {
      expect(a.readTextDirect(newVault(rel))).toBe(body);
      expect(a.hasFile(rel)).toBe(false);
    }
    expect(a.hasFile('database/index_manifest.json')).toBe(true);
    expect(a.hasFile('config/auth_members.jya.json')).toBe(true);
    expect(Object.keys(json(a.files.get('jiankang/index/index_manifest.json')!.data).attachments).sort()).toEqual(['att-001', 'att-002', 'att-003']);
  });

  it('14-day grace period: data written by a not-yet-upgraded device into the legacy layout is swept into v2, then cleaned safely afterwards', async () => {
    const a = new MemoryStorageAdapter('t1');
    await seedJiankangLegacy(a);
    const app = new FakeApp('jiankang', 'd1');
    const migrator = new SimpleSyncMigrator({ now: () => T0 });
    expect((await engineFor(app, a, T0).syncAll([mkTarget('t1')])).ok).toBe(true);
    const hashBefore = a.readJsonDirect<RemoteAppManifest>('jiankang/manifest.json')!.migration!.last_legacy_index_hash;
    expect(hashBefore).toBeTruthy();

    // An un-upgraded phone keeps writing in the old layout (new shard, new attachment, new member).
    const oldShard = 'database/shards/prof-001/shard__dev_old-phone.jksync.json';
    a.seedJson(oldShard, { scope: 'prof-001', records: { r2: { v: '体重 60kg', ts: '2026-12-27T09:00:00.000Z' } } });
    const newAttRel = 'vaults/刘喆_prof001/visits/2026/new_att004.pdf';
    a.seedText(newAttRel, 'att4-bytes');
    const idx = a.readJsonDirect<any>('database/index_manifest.json')!;
    idx.shards.push(oldShard);
    idx.attachments['att-004'] = { rel_path: newAttRel, sha256: 'x', encrypted: false, size: 10 };
    a.seedJson('database/index_manifest.json', idx);
    const auth = a.readJsonDirect<any>('config/auth_members.jya.json')!;
    auth.members.push({ ...auth.members[0], member_uuid: 'mem-002', username: 'newbie', updated_at: '2026-12-27T09:00:00.000Z' });
    a.seedJson('config/auth_members.jya.json', auth);

    const swept = await engineFor(app, a, at(3)).syncAll([mkTarget('t1')]);
    expect(swept.ok).toBe(true);
    expect(swept.results[0].migration!.grace_sweep_merged).toBeGreaterThanOrEqual(2);
    expect(app.snapshotRecords()['prof-001'].r2.v).toBe('体重 60kg');
    expect(app.members.has('newbie')).toBe(true);
    expect(a.readTextDirect(newVault(newAttRel))).toBe('att4-bytes');
    expect(a.hasFile(newAttRel)).toBe(false);
    expect(a.readJsonDirect<any>('jiankang/index/index_manifest.json')!.attachments['att-004'].rel_path).toBe('visits/2026/new_att004.pdf'.replace(/^/, '刘喆_prof001/'));
    const mig = a.readJsonDirect<RemoteAppManifest>('jiankang/manifest.json')!.migration!;
    expect(mig.last_legacy_index_hash).not.toBe(hashBefore);
    expect(mig.migrated_attachments_moved).toBe(4);

    // nothing new on the legacy side => no further sweep work
    const idle = await engineFor(app, a, at(4)).syncAll([mkTarget('t1')]);
    expect(idle.results[0].migration!.grace_sweep_merged).toBe(0);

    // cleanup is refused during grace (even when asked politely) ...
    const before = a.listAllFilePaths();
    expect(await migrator.cleanupMigratedLegacyFiles(a, 'jiankang', { now: at(5) })).toMatchObject({ cleaned: false, reason: 'grace_active' });
    expect(a.listAllFilePaths()).toEqual(before);

    // ... and performed after the window closes
    const late = await engineFor(app, a, at(15)).syncAll([mkTarget('t1')]);
    expect(late.results[0].migration).toMatchObject({ legacy_cleanup_eligible: true, legacy_cleaned: false });
    const cleaned = await migrator.cleanupMigratedLegacyFiles(a, 'jiankang', { now: at(15) });
    expect(cleaned.cleaned).toBe(true);
    expect(cleaned.deleted).toEqual(expect.arrayContaining(['database/index_manifest.json', 'config/auth_members.jya.json', JK_SHARD, oldShard]));
    for (const p of cleaned.deleted) expect(a.hasFile(p)).toBe(false);
    // v2 data fully intact
    expect(a.hasFile('jiankang/index/index_manifest.json') && a.hasFile('jiankang/config/auth_members.enc.json')).toBe(true);
    for (const { rel, body } of Object.values(JK_ATTS)) expect(a.readTextDirect(newVault(rel))).toBe(body);
    expect(a.readJsonDirect<RemoteAppManifest>('jiankang/manifest.json')!.migration!.legacy_cleaned_at).toBeTruthy();
    expect(await migrator.cleanupMigratedLegacyFiles(a, 'jiankang', { now: at(16) })).toMatchObject({ cleaned: false, reason: 'already_cleaned' });
    // a fresh device still syncs fine after cleanup
    const fresh = new FakeApp('jiankang', 'new-phone');
    const r = await engineFor(fresh, a, at(16)).syncAll([mkTarget('t1')]);
    expect(r.ok).toBe(true);
    expect(fresh.snapshotRecords()['prof-001'].r2.v).toBe('体重 60kg');
  });

  it('cleanup refuses when never migrated', async () => {
    const a = new MemoryStorageAdapter('t1');
    await seedJiankangLegacy(a);
    expect(await new SimpleSyncMigrator().cleanupMigratedLegacyFiles(a, 'jiankang', { force: true })).toMatchObject({ cleaned: false, reason: 'not_migrated' });
    expect(a.hasFile('database/index_manifest.json')).toBe(true);
  });
});

describe('Jianzhang legacy flat layout (E2EE v4 shards) -> jianzhang/', () => {
  it('pull-before-login dual-reads legacy auth without migrating (phone upgraded first, desktop not yet)', async () => {
    const a = new MemoryStorageAdapter('t1');
    const { bundle, keys } = await unlocked();
    await seedJianzhangLegacy(a, bundle, keys.umkB64);
    const phone = new FakeApp('jianzhang', 'phone');
    const r = await engineFor(phone, a).pullAuthBeforeLogin([mkTarget('t1')]);
    expect(r).toMatchObject({ targets_checked: 1, merged: 1, errors: [] });
    expect(phone.members.get('admin')?.role).toBe('admin');
    expect(a.hasFile('jianzhang/manifest.json')).toBe(false); // pure read, legacy layout untouched
    expect(a.hasFile('members_auth.jzauth.json')).toBe(true);

    // once the v2 copy exists it is preferred over the legacy one
    a.seedJson('jianzhang/config/auth_members.enc.json', { schema: 'simple_sync_auth_v2', updated_at: 'z', members: [{ username: 'v2user', updated_at: '2027' }] });
    const other = new FakeApp('jianzhang', 'tablet');
    await engineFor(other, a).pullAuthBeforeLogin([mkTarget('t1')]);
    expect([...other.members.keys()]).toEqual(['v2user']);
  });

  it('migrates flat layout into jianzhang/, waits for unlock, and a second device converges through encrypted shards', async () => {
    const a = new MemoryStorageAdapter('t1');
    const { bundle, keys } = await unlocked();
    await seedJianzhangLegacy(a, bundle, keys.umkB64);
    const target = mkTarget('t1', { privacy_mode: 'full_e2ee', sync_attachments: false });
    const desk = new FakeApp('jianzhang', 'dev_win02');
    const engine = engineFor(desk, a);

    const locked = await engine.syncAll([target]);
    expect(locked.ok).toBe(false);
    expect(locked.results[0].error_code).toBe('AUTH_FAILED');
    expect(a.hasFile('jianzhang/manifest.json')).toBe(false);
    expect(desk.members.has('admin')).toBe(true); // auth is available even before shards can be decrypted

    desk.unlockWith(keys, 'admin');
    const done = await engine.syncAll([target]);
    expect(done.ok).toBe(true);
    expect(done.results[0].migration).toMatchObject({ detected: 'jianzhang', migrated: true, resumed: true });
    const recs = desk.snapshotRecords();
    expect(recs['ledger-1'].r1.v).toBe('午餐 25');
    expect(recs.team.t1.v).toBe('团建 300');
    expect(recs.secret).toBeUndefined(); // another user's private shard is never merged
    expect(a.readJsonDirect<RemoteAppManifest>('jianzhang/manifest.json')!.migration).toMatchObject({ from_layout: 'jianzhang' });
    expect(a.hasFile('jianzhang/config/auth_members.enc.json')).toBe(true);
    for (const p of [JZ_PRIVATE, JZ_SHARED, JZ_OTHER, 'sync_manifest.jzindex.json', 'members_auth.jzauth.json']) expect(a.hasFile(p)).toBe(true);

    // new layout shards are encrypted at rest
    const shardFile = a.listAllFilePaths().find((p) => p.startsWith('jianzhang/shards/ledger-1/'))!;
    expect(a.readTextDirect(shardFile)).not.toContain('午餐');
    expect(JSON.parse(a.readTextDirect(shardFile)!).encrypted).toBe(true);

    const phone = new FakeApp('jianzhang', 'phone');
    phone.unlockWith(keys, 'admin');
    const r = await engineFor(phone, a).syncAll([target]);
    expect(r.ok).toBe(true);
    expect(phone.snapshotRecords()['ledger-1'].r1.v).toBe('午餐 25');
    expect(phone.members.has('admin')).toBe(true);
  });
});

describe('multi-app namespace isolation on a shared sync root', () => {
  it('jiankang and jianzhang legacy layouts + fresh data coexist with zero collisions or overwrites', async () => {
    const root = new MemoryStorageAdapter('t1');
    const { bundle, keys } = await unlocked();
    await seedJiankangLegacy(root);
    await seedJianzhangLegacy(root, bundle, keys.umkB64);
    const kang = new FakeApp('jiankang', 'k1');
    const zhang = new FakeApp('jianzhang', 'z1');
    zhang.unlockWith(keys, 'admin');
    zhang.put('ledger-9', 'x1', 'zhang-only', '2027-01-01T00:00:00.000Z');
    kang.put('prof-9', 'y1', 'kang-only', '2027-01-01T00:00:00.000Z');

    expect((await engineFor(kang, root).syncAll([mkTarget('t1')])).ok).toBe(true);
    expect((await engineFor(zhang, root).syncAll([mkTarget('t1')])).ok).toBe(true);
    expect((await engineFor(kang, root).syncAll([mkTarget('t1')])).ok).toBe(true);

    expect(JSON.stringify(kang.snapshotRecords())).not.toContain('午餐');
    expect(JSON.stringify(kang.snapshotRecords())).not.toContain('zhang-only');
    expect(JSON.stringify(zhang.snapshotRecords())).not.toContain('血压');
    expect(JSON.stringify(zhang.snapshotRecords())).not.toContain('kang-only');
    expect(kang.members.has('admin')).toBe(false);
    expect(zhang.members.has('liuzhe')).toBe(false);

    const files = root.listAllFilePaths();
    expect(files.filter((p) => p.startsWith('jiankang/')).every((p) => !p.includes('jianzhang'))).toBe(true);
    expect(files.some((p) => p.startsWith('jianzhang/shards/'))).toBe(true);
    expect(files.some((p) => p.startsWith('jiankang/shards/'))).toBe(true);
    const reg = root.readJsonDirect<any>('.simple-sync/registry.json')!;
    expect(Object.keys(reg.apps).sort()).toEqual(['jiankang', 'jianzhang']);
    expect(reg.apps.jiankang.migrated_from).toBe('jiankang');
    expect(reg.apps.jianzhang.migrated_from).toBe('jianzhang');
    // each app has its own manifest
    expect(root.readJsonDirect<RemoteAppManifest>('jiankang/manifest.json')!.app_id).toBe('jiankang');
    expect(root.readJsonDirect<RemoteAppManifest>('jianzhang/manifest.json')!.app_id).toBe('jianzhang');
  });

  it('fresh install of two apps on the same root preserves each other\'s registry entry', async () => {
    const root = new MemoryStorageAdapter('t1');
    const a = new FakeApp('jiankang', 'k1');
    const b = new FakeApp('jianzhang', 'z1');
    a.put('s', 'i', 'A', '2027-01-01T00:00:00.000Z');
    b.put('s', 'i', 'B', '2027-01-01T00:00:00.000Z');
    await engineFor(a, root).syncAll([mkTarget('t1')]);
    await engineFor(b, root).syncAll([mkTarget('t1')]);
    await engineFor(a, root).syncAll([mkTarget('t1')]);
    expect(Object.keys(root.readJsonDirect<any>('.simple-sync/registry.json')!.apps).sort()).toEqual(['jiankang', 'jianzhang']);
    expect(a.snapshotRecords().s.i.v).toBe('A');
    expect(b.snapshotRecords().s.i.v).toBe('B');
  });
});

describe('two-phase multi-target convergence', () => {
  it('device A <-> targets T1+T2 <-> device B converges, then idle syncs write nothing', async () => {
    const t1 = new MemoryStorageAdapter('T1');
    const t2 = new MemoryStorageAdapter('T2');
    const byId: Record<string, ISyncStorageAdapter> = { T1: t1, T2: t2 };
    const factory = (t: SyncTargetConfig) => byId[t.id];
    const A = new FakeApp('jiankang', 'devA');
    const B = new FakeApp('jiankang', 'devB');
    A.put('prof', 'a1', 'from-A', '2027-01-01T00:00:00.000Z');
    B.put('prof', 'b1', 'from-B', '2027-01-02T00:00:00.000Z');
    B.put('prof', 'a1', 'B-edits-a1-later', '2027-01-03T00:00:00.000Z');
    const targets = [mkTarget('T1'), mkTarget('T2')];
    const ea = engineFor(A, factory);
    const eb = engineFor(B, factory);

    for (let round = 0; round < 3; round++) {
      expect((await ea.syncAll(targets)).ok).toBe(true);
      expect((await eb.syncAll(targets)).ok).toBe(true);
    }
    expect(A.snapshotRecords()).toEqual(B.snapshotRecords());
    expect(A.snapshotRecords().prof.a1.v).toBe('B-edits-a1-later'); // LWW
    expect(A.snapshotRecords().prof.b1.v).toBe('from-B');
    // both targets carry both devices' shards
    for (const t of [t1, t2]) {
      expect(t.listAllFilePaths().filter((p) => p.startsWith('jiankang/shards/prof/'))).toHaveLength(2);
    }

    t1.resetStats();
    t2.resetStats();
    for (const e of [ea, eb]) {
      const r = await e.syncAll(targets);
      expect(r.ok).toBe(true);
      expect(r.results.every((x) => x.skipped_unchanged)).toBe(true);
    }
    expect(t1.stats.puts + t2.stats.puts).toBe(0);
    expect(t1.stats.deletes + t2.stats.deletes).toBe(0);
  });

  it('a bridge device with both targets relays between devices that can each only reach one (pull-all then push-all)', async () => {
    const t1 = new MemoryStorageAdapter('T1');
    const t2 = new MemoryStorageAdapter('T2');
    const byId: Record<string, ISyncStorageAdapter> = { T1: t1, T2: t2 };
    const factory = (t: SyncTargetConfig) => byId[t.id];
    const A = new FakeApp('jiankang', 'devA');
    const B = new FakeApp('jiankang', 'devB');
    const C = new FakeApp('jiankang', 'devC');
    A.put('p', 'a', 'A', '2027-01-01T00:00:00.000Z');
    B.put('p', 'b', 'B', '2027-01-01T00:00:00.000Z');
    const only = (id: string) => [mkTarget(id)];
    await engineFor(A, factory).syncAll(only('T1'));
    await engineFor(B, factory).syncAll(only('T2'));
    const bridge = await engineFor(C, factory).syncAll([mkTarget('T1'), mkTarget('T2')]);
    expect(bridge.ok).toBe(true);
    expect(Object.keys(C.snapshotRecords().p).sort()).toEqual(['a', 'b']);
    // phase B of the bridge pushes C's merged view to BOTH targets
    for (const t of [t1, t2]) expect(t.listAllFilePaths().some((p) => p.endsWith('dev_devC.ssync.json'))).toBe(true);
    await engineFor(A, factory).syncAll(only('T1'));
    await engineFor(B, factory).syncAll(only('T2'));
    expect(Object.keys(A.snapshotRecords().p).sort()).toEqual(['a', 'b']);
    expect(Object.keys(B.snapshotRecords().p).sort()).toEqual(['a', 'b']);
  });

  it('failure of one target is isolated: the other still syncs and the failure is reported', async () => {
    const t1 = new MemoryStorageAdapter('T1');
    const t2 = new MemoryStorageAdapter('T2');
    t2.injectFault({ kind: 403, op: 'put', times: Infinity });
    const A = new FakeApp('jiankang', 'devA');
    A.put('p', 'a', 'A', '2027-01-01T00:00:00.000Z');
    const res = await engineFor(A, (t) => (t.id === 'T1' ? t1 : t2)).syncAll([mkTarget('T1'), mkTarget('T2')]);
    expect(res.ok).toBe(false);
    expect(res.results[0].ok).toBe(true);
    expect(res.results[1]).toMatchObject({ ok: false, error_code: 'FORBIDDEN' });
    expect(t1.listAllFilePaths().some((p) => p.includes('/shards/p/'))).toBe(true);
  });

  it('disabled / excluded targets and pull_only / push_only directions are respected', async () => {
    const t1 = new MemoryStorageAdapter('T1');
    const t2 = new MemoryStorageAdapter('T2');
    const A = new FakeApp('jiankang', 'devA');
    const B = new FakeApp('jiankang', 'devB');
    A.put('p', 'a', 'A', '2027-01-01T00:00:00.000Z');
    B.put('p', 'b', 'B', '2027-01-01T00:00:00.000Z');
    await engineFor(A, t1).syncAll([mkTarget('T1')]);
    const none = await engineFor(B, t1).syncAll([mkTarget('T1', { enabled: false }), mkTarget('T2', { include_in_sync_all: false })]);
    expect(none).toMatchObject({ skipped_reason: 'no_targets', results: [] });
    await engineFor(B, t1).syncAll([mkTarget('T1', { direction: 'pull_only' })]);
    expect(Object.keys(B.snapshotRecords().p).sort()).toEqual(['a', 'b']);
    expect(t1.listAllFilePaths().some((p) => p.endsWith('dev_devB.ssync.json'))).toBe(false);
    const C = new FakeApp('jiankang', 'devC');
    await engineFor(C, t2).syncAll([mkTarget('T2', { direction: 'push_only' })]);
    expect(Object.keys(C.snapshotRecords())).toEqual([]);
  });
});

describe('protocol skew guard', () => {
  it('blocks sync with PROTOCOL_INCOMPATIBLE and performs zero writes / merges when cloud requires a newer protocol', async () => {
    const a = new MemoryStorageAdapter('t1');
    a.seedJson('jiankang/manifest.json', {
      schema: 'simple_sync_manifest_v2',
      app_id: 'jiankang',
      app_name: 'x',
      app_version: '9.0.0',
      layout_version: 2,
      protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION + 1,
      min_compatible_client_protocol: SIMPLE_SYNC_PROTOCOL_VERSION + 1,
      privacy_mode: 'plain_vault_enc_auth',
      last_device_id: 'future',
      updated_at: '2030-01-01T00:00:00.000Z',
    });
    a.seedJson('jiankang/config/auth_members.enc.json', { updated_at: '1', members: [{ username: 'future', updated_at: '1' }] });
    const before = a.listAllFilePaths();
    const app = new FakeApp('jiankang', 'old-client');
    app.put('p', 'r', 'local-data', '2027-01-01T00:00:00.000Z');
    const engine = engineFor(app, a);
    const r = await engine.syncAll([mkTarget('t1')]);
    expect(r.ok).toBe(false);
    expect(r.results[0]).toMatchObject({ ok: false, error_code: 'PROTOCOL_INCOMPATIBLE' });
    expect(r.results[0].message).toContain('升级');
    expect(a.stats.puts).toBe(0);
    expect(a.stats.deletes).toBe(0);
    expect(a.listAllFilePaths()).toEqual(before);
    expect(app.members.size).toBe(0);
    const single = await engine.syncSingleTarget(mkTarget('t1'));
    expect(single).toMatchObject({ ok: false, error_code: 'PROTOCOL_INCOMPATIBLE' });
  });

  it('a manifest requiring the CURRENT protocol is accepted', async () => {
    const a = new MemoryStorageAdapter('t1');
    const app = new FakeApp('jiankang', 'd1');
    app.put('p', 'r', 'v', '2027-01-01T00:00:00.000Z');
    expect((await engineFor(app, a).syncAll([mkTarget('t1')])).ok).toBe(true);
    const m = a.readJsonDirect<RemoteAppManifest>('jiankang/manifest.json')!;
    expect(m.min_compatible_client_protocol).toBe(SIMPLE_SYNC_PROTOCOL_VERSION);
    expect((await engineFor(new FakeApp('jiankang', 'd2'), a).syncAll([mkTarget('t1')])).ok).toBe(true);
  });
});

describe('single-flight lock', () => {
  class GatedAdapter extends MemoryStorageAdapter {
    gate: Promise<void> = Promise.resolve();
    async getFileConditional(p: string, e?: string) {
      await this.gate;
      return super.getFileConditional(p, e);
    }
  }

  it('rejects concurrent syncAll / syncSingleTarget while a run is in flight, then recovers', async () => {
    const a = new GatedAdapter('t1');
    let release!: () => void;
    a.gate = new Promise<void>((r) => (release = r));
    const app = new FakeApp('jiankang', 'd1');
    app.put('p', 'r', 'v', '2027-01-01T00:00:00.000Z');
    const engine = engineFor(app, a);
    const first = engine.syncAll([mkTarget('t1')]);
    expect(engine.isSyncing).toBe(true);
    expect(await engine.syncAll([mkTarget('t1')])).toMatchObject({ ok: false, skipped_reason: 'in_flight', results: [] });
    expect(await engine.syncSingleTarget(mkTarget('t1'))).toMatchObject({ ok: false, skipped_unchanged: true });
    release();
    expect((await first).ok).toBe(true);
    expect(engine.isSyncing).toBe(false);
    expect((await engine.syncAll([mkTarget('t1')])).ok).toBe(true);
  });

  it('lock is released even when a run throws', async () => {
    const a = new MemoryStorageAdapter('t1');
    a.injectFault({ kind: 401, op: 'get', times: 1 });
    const engine = engineFor(new FakeApp('jiankang', 'd1'), a);
    expect((await engine.syncAll([mkTarget('t1')])).ok).toBe(false);
    expect(engine.isSyncing).toBe(false);
    expect((await engine.syncAll([mkTarget('t1')])).ok).toBe(true);
  });
});

describe('SyncScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  const okResult = { ok: true, started_at: '', finished_at: '', results: [{ target_id: 't', ok: true }] } as any;

  it('debounces bursts of local changes into one push and respects policy flags', async () => {
    const syncAll = vi.fn(async () => okResult);
    const s = new SyncScheduler({ engine: { syncAll }, getTargets: () => [mkTarget('t1')], policy: { debounce_seconds: 3 } });
    s.notifyLocalChange();
    await vi.advanceTimersByTimeAsync(2000);
    s.notifyLocalChange();
    expect(s.getState().pendingDebounce).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(syncAll).not.toHaveBeenCalled();
    s.notifyLocalChange();
    await vi.advanceTimersByTimeAsync(3000);
    expect(syncAll).toHaveBeenCalledTimes(1);
    expect(s.getState().pendingDebounce).toBe(false);
    s.updatePolicy({ push_on_change: false });
    s.notifyLocalChange();
    await vi.advanceTimersByTimeAsync(10000);
    expect(syncAll).toHaveBeenCalledTimes(1);
    s.dispose();
    s.notifyLocalChange();
    await vi.advanceTimersByTimeAsync(10000);
    expect(syncAll).toHaveBeenCalledTimes(1);
  });

  it('poll + login pull triggers; no targets short-circuits', async () => {
    const syncAll = vi.fn(async () => okResult);
    const s = new SyncScheduler({ engine: { syncAll }, getTargets: () => [mkTarget('t1')], policy: { poll_interval_seconds: 60, login_pull_delay_ms: 100 } });
    s.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncAll).toHaveBeenCalledTimes(1);
    s.notifyLogin();
    await vi.advanceTimersByTimeAsync(150);
    expect(syncAll).toHaveBeenCalledTimes(2);
    s.dispose();
    const none = new SyncScheduler({ engine: { syncAll }, getTargets: () => [mkTarget('t1', { enabled: false })] });
    expect(await none.syncNow()).toMatchObject({ skipped_reason: 'no_targets' });
    expect(syncAll).toHaveBeenCalledTimes(2);
  });

  it('HTTP 429 from a real engine starts a cooldown countdown that blocks auto runs but not manual sync', async () => {
    const mem = new MemoryStorageAdapter('t1');
    mem.injectFault({ kind: 429, op: 'put', times: 1 });
    const app = new FakeApp('jiankang', 'd1');
    app.put('p', 'r', 'v', '2027-01-01T00:00:00.000Z');
    const engine = engineFor(app, mem, T0);
    const spy = vi.spyOn(engine, 'syncAll');
    const s = new SyncScheduler({ engine, getTargets: () => [mkTarget('t1')], policy: { rate_limit_cooldown_seconds: 600, debounce_seconds: 1 } });
    const seen: number[] = [];
    s.subscribe((st) => seen.push(st.cooldownRemainingSec));

    const r = await s.syncNow();
    expect(r.results[0]).toMatchObject({ ok: false, rate_limited: true });
    expect(r.cooldown_until).toBe(T0.getTime() + 600_000);
    expect(s.getState().cooldownRemainingSec).toBe(600);
    expect(seen).toContain(600);

    await vi.advanceTimersByTimeAsync(100_000);
    expect(s.getState().cooldownRemainingSec).toBe(500);

    // debounced auto-sync is swallowed by the cooldown
    s.notifyLocalChange();
    await vi.advanceTimersByTimeAsync(1500);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(s.getState().lastResult?.results[0].rate_limited).toBe(true);

    // manual (forced) sync bypasses the cooldown and succeeds (fault was one-shot)
    const manual = await s.syncNow(true);
    expect(manual.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(500_001);
    expect(s.getState().cooldownRemainingSec).toBe(0);
    expect(s.getState().cooldownUntil).toBe(0);
    s.notifyLocalChange();
    await vi.advanceTimersByTimeAsync(1500);
    expect(spy).toHaveBeenCalledTimes(3);

    s.clearCooldown();
    s.dispose();
  });

  it('in-flight scheduler runs are not duplicated and cooldown can be cleared', async () => {
    let release!: () => void;
    const syncAll = vi.fn(
      () =>
        new Promise<any>((res) => {
          release = () => res({ ok: false, started_at: '', finished_at: '', results: [{ target_id: 't', ok: false, rate_limited: true, error_code: 'RATE_LIMITED' }] });
        }),
    );
    const s = new SyncScheduler({ engine: { syncAll }, getTargets: () => [mkTarget('t1')], policy: { rate_limit_cooldown_seconds: 30 } });
    const p1 = s.syncNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.getState().isSyncing).toBe(true);
    expect(await s.syncNow()).toMatchObject({ skipped_reason: 'in_flight' });
    release();
    await p1;
    expect(s.getState().cooldownRemainingSec).toBe(30);
    s.clearCooldown();
    expect(s.getState().cooldownRemainingSec).toBe(0);
  });
});

describe('end-to-end interop through WebDavAdapter and the Cloudflare proxy', () => {
  it('two devices converge over WebDAV-via-proxy incl. Chinese attachment paths and server-side MOVE on rename', async () => {
    const dav = new FakeDavServer('https://dav.example.com/dav/SimpleSync');
    const viaProxy = (url: string, init?: RequestInit) =>
      handleWebDavProxy(new Request(url, init), { upstreamOrigin: 'https://dav.example.com', fetchFn: dav.handler });
    const target = mkTarget('dav1', {
      webdav_url: 'https://app.example.com/dav/SimpleSync',
      webdav_user: ' u ',
      webdav_pass: ' p ',
    });
    const factory = (t: SyncTargetConfig) => createCoreStorageAdapter(t, viaProxy, { retry: { retryDelaysMs: [] } });
    const A = new FakeApp('jiankang', 'devA');
    const B = new FakeApp('jiankang', 'devB');
    const oldRel = '刘喆_prof001/visits/2026/报告 one.pdf';
    await A.addAttachment('att-9', oldRel, enc('pdf-bytes-中文'));
    A.put('prof', 'a1', 'hello', '2027-01-01T00:00:00.000Z');
    const ea = engineFor(A, factory);
    const eb = engineFor(B, factory);

    expect((await ea.syncAll([target])).ok).toBe(true);
    expect((await eb.syncAll([target])).ok).toBe(true);
    expect(B.snapshotRecords().prof.a1.v).toBe('hello');
    expect(dec(B.attachments.get(oldRel)!.bytes)).toBe('pdf-bytes-中文');
    expect(dav.files.has(`jiankang/vaults/${oldRel}`)).toBe(true);

    // A renames the attachment locally => engine issues a server-side MOVE (no re-upload)
    const att = A.attachments.get(oldRel)!;
    A.attachments.delete(oldRel);
    const newRel = '刘喆_prof001/visits/2026/已归档/报告 one.pdf';
    A.attachments.set(newRel, att);
    dav.log.length = 0;
    // push-only: a full run would first re-download the (locally missing) old path before the rename is pushed
    expect((await ea.syncAll([target], { phase: 'push' })).ok).toBe(true);
    expect(dav.log.filter((l) => l.startsWith('MOVE ')).length).toBe(1);
    expect(dav.log.some((l) => l.startsWith('MOVE '))).toBe(true);
    expect(dav.log.filter((l) => l.startsWith('PUT ') && l.includes('vaults/'))).toEqual([]);
    expect(dav.files.has(`jiankang/vaults/${oldRel}`)).toBe(false);
    expect(dec(dav.files.get(`jiankang/vaults/${newRel}`) ?? null)).toBe('pdf-bytes-中文');

    expect((await eb.syncAll([target])).ok).toBe(true);
    expect(dec(B.attachments.get(newRel)!.bytes)).toBe('pdf-bytes-中文');

    // idle ETag-gated sync: 304 everywhere, zero uploads (after one settling round)
    for (const e of [ea, eb, ea, eb]) await e.syncAll([target]);
    dav.log.length = 0;
    for (const e of [ea, eb]) {
      const r = await e.syncAll([target]);
      expect(r.ok).toBe(true);
    }
    expect(dav.log.filter((l) => l.startsWith('PUT ') || l.startsWith('MOVE ') || l.startsWith('DELETE '))).toEqual([]);
  });

  it('wrong credentials surface as AUTH_FAILED without the proxy leaking WWW-Authenticate', async () => {
    const viaProxy = (url: string, init?: RequestInit) =>
      handleWebDavProxy(new Request(url, init), {
        upstreamOrigin: 'https://dav.example.com',
        fetchFn: async () => new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="dav"' } }),
      });
    const seenHeaders: Array<string | null> = [];
    const spy = async (url: string, init?: RequestInit) => {
      const res = await viaProxy(url, init);
      seenHeaders.push(res.headers.get('www-authenticate'));
      return res;
    };
    const target = mkTarget('dav1', { webdav_url: 'https://app.example.com/dav/x', webdav_user: 'u', webdav_pass: 'bad' });
    const res = await engineFor(new FakeApp('jiankang', 'd'), (t) => createCoreStorageAdapter(t, spy, { retry: { retryDelaysMs: [] } })).syncAll([target]);
    expect(res.results[0]).toMatchObject({ ok: false, error_code: 'AUTH_FAILED' });
    expect(seenHeaders.length).toBeGreaterThan(0);
    expect(seenHeaders.every((h) => h === null)).toBe(true);
  });
});
