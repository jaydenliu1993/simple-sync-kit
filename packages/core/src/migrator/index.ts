/**
 * SimpleSyncMigrator - automatic seamless migration to unified layout v2.
 * 100% platform-agnostic (no Node APIs).
 */
import {
  base64ToBytes,
  decryptChunkedBinary,
  decryptJsonWithKey,
  decryptLegacyJianzhangShard,
  isChunkedEncryptedBinary,
  isLegacyJianzhangShardEnvelope,
  sha256Hex,
  unwrapKeyWithRsaPrivate,
} from '../crypto';
import {
  LEGACY_JIANKANG_PATHS,
  LEGACY_JIANZHANG_PATHS,
  buildAppSyncPaths,
  normalizeAppId,
  normalizeRelPath,
  type AppSyncPaths,
} from '../layout';
import {
  SIMPLE_SYNC_LAYOUT_VERSION,
  SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL,
  SIMPLE_SYNC_PROTOCOL_VERSION,
  SyncError,
  type AesGcmEnvelope,
  type AuthSnapshot,
  type ISyncAppDelegate,
  type ISyncStorageAdapter,
  type LegacyJianzhangShardEnvelope,
  type LegacyLayoutKind,
  type MigrationCheckpoint,
  type MigrationRecord,
  type MigrationReport,
  type RemoteAppManifest,
  type RemoteIndexManifest,
  type SyncAttachmentIndexEntry,
  type SyncPrivacyMode,
} from '../types';
import {
  dirnameOf,
  encodeShardFile,
  isPropagatedError,
  isoNow,
  parseJsonBytes,
  readJson,
  resolveScopeKey,
  updateRegistry,
  writeBytes,
  writeJson,
} from '../engine/protocol';

export const DEFAULT_GRACE_PERIOD_DAYS = 14;
export const LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL = 99;
const DAY_MS = 24 * 60 * 60 * 1000;
const CHECKPOINT_FLUSH_EVERY = 10;

export interface LegacyDetection {
  /** True when `<app_id>/manifest.json` exists with layout_version >= 2. */
  migrated: boolean;
  /** Legacy layout kind found at the root (or `none`). When `migrated`, this is the recorded origin. */
  kind: LegacyLayoutKind;
  manifest: RemoteAppManifest | null;
  /** Legacy probe files that currently exist. */
  legacy_paths: string[];
}

export interface AuthReadResult {
  snapshot: AuthSnapshot | null;
  source: 'v2' | LegacyLayoutKind;
  path?: string;
}

export interface MigrationParams {
  adapter: ISyncStorageAdapter;
  delegate: ISyncAppDelegate;
  appId?: string;
  now?: Date;
  /** Privacy mode used when writing new-layout shards. Default plain_vault_enc_auth. */
  privacyMode?: SyncPrivacyMode;
  graceDays?: number;
}

export interface CleanupOptions {
  force?: boolean;
  now?: Date;
}

export interface CleanupResult {
  cleaned: boolean;
  deleted: string[];
  reason?: 'not_migrated' | 'already_cleaned' | 'grace_active' | 'incomplete';
}

export interface SimpleSyncMigratorOptions {
  now?: () => Date;
  graceDays?: number;
}

interface LegacyIndexFile {
  shards?: unknown;
  shard_hashes?: Record<string, string>;
  attachments?: Record<string, Partial<SyncAttachmentIndexEntry> & { rel_path?: string }>;
}

const JIANZHANG_PROBES = [LEGACY_JIANZHANG_PATHS.indexManifest, LEGACY_JIANZHANG_PATHS.authMembers];
const JIANKANG_PROBES = [LEGACY_JIANKANG_PATHS.indexManifest, LEGACY_JIANKANG_PATHS.authMembers, LEGACY_JIANKANG_PATHS.manifest];

function candidateKinds(appId: string): Array<'jianzhang' | 'jiankang'> {
  if (appId === 'jianzhang') return ['jianzhang'];
  if (appId === 'jiankang') return ['jiankang'];
  return ['jianzhang', 'jiankang'];
}

function legacyAuthPath(kind: LegacyLayoutKind): string | null {
  if (kind === 'jianzhang') return LEGACY_JIANZHANG_PATHS.authMembers;
  if (kind === 'jiankang') return LEGACY_JIANKANG_PATHS.authMembers;
  return null;
}

function legacyIndexPath(kind: LegacyLayoutKind): string | null {
  if (kind === 'jianzhang') return LEGACY_JIANZHANG_PATHS.indexManifest;
  if (kind === 'jiankang') return LEGACY_JIANKANG_PATHS.indexManifest;
  return null;
}

function normalizeAuth(raw: unknown): AuthSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.members)) return null;
  return {
    schema: typeof r.schema === 'string' ? r.schema : typeof r.format === 'string' ? r.format : undefined,
    updated_at: typeof r.updated_at === 'string' ? r.updated_at : '',
    members: r.members as Array<Record<string, unknown>>,
    deleted_members: Array.isArray(r.deleted_members) ? (r.deleted_members as Array<Record<string, unknown>>) : undefined,
  };
}

function isV2Manifest(m: unknown): m is RemoteAppManifest {
  return (
    !!m &&
    typeof m === 'object' &&
    typeof (m as RemoteAppManifest).layout_version === 'number' &&
    (m as RemoteAppManifest).layout_version >= SIMPLE_SYNC_LAYOUT_VERSION
  );
}

function stripVaultsPrefix(p: string): string {
  return normalizeRelPath(p).replace(/^vaults\//i, '');
}

interface MigrationCtx {
  adapter: ISyncStorageAdapter;
  delegate: ISyncAppDelegate;
  appId: string;
  paths: AppSyncPaths;
  kind: LegacyLayoutKind;
  now: Date;
  privacyMode: SyncPrivacyMode;
}

export class SimpleSyncMigrator {
  private readonly nowFn: () => Date;
  private readonly graceDays: number;

  constructor(options: SimpleSyncMigratorOptions = {}) {
    this.nowFn = options.now ?? (() => new Date());
    this.graceDays = options.graceDays ?? DEFAULT_GRACE_PERIOD_DAYS;
  }

  // ============================================================
  // Phase 1 - detection & dual read
  // ============================================================

  async detectLegacyLayout(adapter: ISyncStorageAdapter, rawAppId: string): Promise<LegacyDetection> {
    const appId = normalizeAppId(rawAppId);
    const paths = buildAppSyncPaths(appId);
    const manifest = await readJson<RemoteAppManifest>(adapter, paths.manifest);
    if (isV2Manifest(manifest)) {
      return {
        migrated: true,
        kind: manifest.migration?.from_layout ?? 'none',
        manifest,
        legacy_paths: [],
      };
    }

    for (const kind of candidateKinds(appId)) {
      const probes = kind === 'jianzhang' ? JIANZHANG_PROBES : JIANKANG_PROBES;
      const found: string[] = [];
      for (const p of probes) {
        const bytes = await adapter.getFile(p);
        if (!bytes) continue;
        if (p === LEGACY_JIANKANG_PATHS.manifest) {
          // A root manifest.json that is itself a unified v2 manifest is not a legacy artefact.
          const parsed = parseJsonBytes<Record<string, unknown>>(bytes);
          if (!parsed || (parsed as { schema?: unknown }).schema === 'simple_sync_manifest_v2') continue;
        }
        found.push(p);
      }
      if (found.length > 0) return { migrated: false, kind, manifest: null, legacy_paths: found };
    }
    return { migrated: false, kind: 'none', manifest: null, legacy_paths: [] };
  }

  /** Prefer `<app_id>/config/auth_members.enc.json`; fall back to the legacy path (dual-read). */
  async readAuthWithLegacyFallback(adapter: ISyncStorageAdapter, rawAppId: string): Promise<AuthReadResult> {
    const appId = normalizeAppId(rawAppId);
    const paths = buildAppSyncPaths(appId);
    const v2 = normalizeAuth(await readJson(adapter, paths.authMembers));
    if (v2) return { snapshot: v2, source: 'v2', path: paths.authMembers };
    for (const kind of candidateKinds(appId)) {
      const p = legacyAuthPath(kind);
      if (!p) continue;
      const legacy = normalizeAuth(await readJson(adapter, p));
      if (legacy) return { snapshot: legacy, source: kind, path: p };
    }
    return { snapshot: null, source: 'none' };
  }

  // ============================================================
  // Phase 2 / 3 - migrate or sweep
  // ============================================================

  async ensureMigratedOrSweep(params: MigrationParams): Promise<MigrationReport> {
    const appId = normalizeAppId(params.appId ?? params.delegate.appId);
    const now = params.now ?? this.nowFn();
    const detection = await this.detectLegacyLayout(params.adapter, appId);
    const ctx = (kind: LegacyLayoutKind): MigrationCtx => ({
      adapter: params.adapter,
      delegate: params.delegate,
      appId,
      paths: buildAppSyncPaths(appId),
      kind,
      now,
      privacyMode: params.privacyMode ?? 'plain_vault_enc_auth',
    });

    if (detection.migrated && detection.manifest) {
      return this.sweepGracePeriod(ctx(detection.manifest.migration?.from_layout ?? 'none'), detection.manifest);
    }
    if (detection.kind === 'none') {
      return {
        detected: 'none',
        migrated: false,
        resumed: false,
        grace_sweep_merged: 0,
        migrated_shards: 0,
        attachments_moved: 0,
        attachments_copied: 0,
        legacy_cleanup_eligible: false,
        legacy_cleaned: false,
        message: '未发现旧版目录，无需迁移',
      };
    }
    return this.runMigration(ctx(detection.kind), params.graceDays ?? this.graceDays);
  }

  private async runMigration(ctx: MigrationCtx, graceDays: number): Promise<MigrationReport> {
    const { adapter, delegate, paths, appId, kind, now } = ctx;

    let checkpoint = await readJson<MigrationCheckpoint>(adapter, paths.migrationCheckpoint);
    const resumed = !!checkpoint && checkpoint.schema === 'simple_sync_migration_checkpoint_v1' && checkpoint.from_layout === kind;
    if (!resumed || !checkpoint) {
      checkpoint = {
        schema: 'simple_sync_migration_checkpoint_v1',
        app_id: appId,
        from_layout: kind,
        started_at: isoNow(now),
        updated_at: isoNow(now),
        auth_migrated: false,
        settings_migrated: false,
        migrated_legacy_shards: [],
        migrated_attachment_ids: [],
        moved_count: 0,
        copied_count: 0,
        legacy_paths_discovered: [],
      };
    }
    const cp = checkpoint;
    const saveCheckpoint = async () => {
      cp.updated_at = isoNow(this.nowFn());
      await writeJson(adapter, paths.migrationCheckpoint, cp);
    };

    const discovered = new Set<string>(cp.legacy_paths_discovered);
    const indexPath = legacyIndexPath(kind);
    const indexBytes = indexPath ? await adapter.getFile(indexPath) : null;
    const legacyIndex = parseJsonBytes<LegacyIndexFile>(indexBytes) ?? {};
    const legacyIndexHash = indexBytes ? await sha256Hex(indexBytes) : undefined;
    if (indexPath && indexBytes) discovered.add(indexPath);

    // ---- auth ----
    if (!cp.auth_migrated) {
      const authPath = legacyAuthPath(kind);
      const auth = authPath ? normalizeAuth(await readJson(adapter, authPath)) : null;
      if (auth && authPath) {
        discovered.add(authPath);
        const existing = normalizeAuth(await readJson(adapter, paths.authMembers));
        if (!existing) await writeJson(adapter, paths.authMembers, { ...auth, schema: 'simple_sync_auth_v2' });
        await delegate.mergeAuthSnapshot(auth);
      }
      cp.auth_migrated = true;
      cp.legacy_paths_discovered = [...discovered];
      await saveCheckpoint();
    }

    // ---- app settings & encrypted config blobs (jiankang) ----
    if (!cp.settings_migrated) {
      if (kind === 'jiankang') {
        const settingsBytes = await adapter.getFile(LEGACY_JIANKANG_PATHS.appSettings);
        const settings = parseJsonBytes<Record<string, unknown>>(settingsBytes);
        if (settingsBytes && settings) {
          discovered.add(LEGACY_JIANKANG_PATHS.appSettings);
          if (!(await adapter.getFile(paths.appSettings))) {
            await writeBytes(adapter, paths.appSettings, settingsBytes, 'application/json');
          }
          await delegate.mergeAppSettings?.(settings);
        }
        const blobMap: Array<[string, string]> = [
          [LEGACY_JIANKANG_PATHS.syncTargetsEnc, `${appId}/config/sync_targets.enc.json`],
          [LEGACY_JIANKANG_PATHS.recognitionProvidersEnc, `${appId}/config/recognition_providers.enc.json`],
        ];
        for (const [from, to] of blobMap) {
          const bytes = await adapter.getFile(from);
          if (!bytes) continue;
          discovered.add(from);
          if (!(await adapter.getFile(to))) await writeBytes(adapter, to, bytes, 'application/json');
        }
      }
      cp.settings_migrated = true;
      cp.legacy_paths_discovered = [...discovered];
      await saveCheckpoint();
    }

    // ---- shards ----
    const shardPaths = await this.discoverLegacyShards(adapter, kind, legacyIndex);
    const shardRes = await this.migrateShards(ctx, shardPaths, cp.migrated_legacy_shards, false, async (p, merged) => {
      if (merged) discovered.add(p);
      cp.legacy_paths_discovered = [...discovered];
      if (cp.migrated_legacy_shards.length % CHECKPOINT_FLUSH_EVERY === 0) await saveCheckpoint();
    });
    await saveCheckpoint();

    // ---- attachments (server-side MOVE first, copy fallback) ----
    const newAttachments: Record<string, SyncAttachmentIndexEntry> = {};
    await this.migrateAttachments(ctx, legacyIndex, cp, newAttachments, discovered, saveCheckpoint);

    // ---- write new layout shards for this device + index ----
    const index = await this.writeNewLayoutIndex(ctx, newAttachments);

    // ---- registry ----
    await updateRegistry(
      adapter,
      {
        app_id: appId,
        app_name: delegate.appName,
        layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
        updated_at: isoNow(now),
        migrated_from: kind,
      },
      now,
    );

    // ---- bump legacy jiankang root manifest so old clients are guided to upgrade ----
    if (kind === 'jiankang') await this.bumpLegacyJiankangManifest(adapter);

    // ---- LAST STEP: atomically write manifest.json, then drop checkpoint ----
    const legacySnapshot = [...discovered].filter((p) => p !== LEGACY_JIANKANG_PATHS.manifest);
    const record: MigrationRecord = {
      from_layout: kind,
      started_at: cp.started_at,
      completed_at: isoNow(this.nowFn()),
      grace_until: isoNow(new Date(now.getTime() + graceDays * DAY_MS)),
      migrated_shards: cp.migrated_legacy_shards.length,
      migrated_attachments_moved: cp.moved_count,
      migrated_attachments_copied: cp.copied_count,
      legacy_paths_snapshot: legacySnapshot,
      last_legacy_index_hash: legacyIndexHash,
    };
    const manifest: RemoteAppManifest = {
      schema: 'simple_sync_manifest_v2',
      app_id: appId,
      app_name: delegate.appName,
      app_version: delegate.appVersion,
      layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
      protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
      min_compatible_client_protocol: SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL,
      db_schema_version: delegate.dbSchemaVersion,
      privacy_mode: ctx.privacyMode,
      last_device_id: delegate.deviceId,
      updated_at: isoNow(now),
      migration: record,
    };
    void index;
    await writeJson(adapter, paths.manifest, manifest);
    try {
      await adapter.deleteFile(paths.migrationCheckpoint);
    } catch (e) {
      if (isPropagatedError(e)) throw e;
    }
    await delegate.persistLocalState?.();

    void shardRes;
    return {
      detected: kind,
      migrated: true,
      resumed,
      grace_sweep_merged: 0,
      migrated_shards: record.migrated_shards,
      attachments_moved: record.migrated_attachments_moved,
      attachments_copied: record.migrated_attachments_copied,
      legacy_cleanup_eligible: false,
      legacy_cleaned: false,
      grace_until: record.grace_until,
      message: `已自动迁移至统一目录 v2（分片 ${record.migrated_shards}，附件搬迁 ${record.migrated_attachments_moved} / 复制 ${record.migrated_attachments_copied}）`,
    };
  }

  private async discoverLegacyShards(
    adapter: ISyncStorageAdapter,
    kind: LegacyLayoutKind,
    index: LegacyIndexFile,
  ): Promise<string[]> {
    const out = new Set<string>();
    if (Array.isArray(index.shards)) {
      for (const s of index.shards) if (typeof s === 'string' && s) out.add(normalizeRelPath(s));
    }
    if (kind === 'jianzhang' && adapter.listFiles) {
      try {
        for (const e of await adapter.listFiles('')) {
          if (e.isDir) continue;
          if (LEGACY_JIANZHANG_PATHS.shardSuffixes.some((suf) => e.path.endsWith(suf))) out.add(normalizeRelPath(e.path));
        }
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    return [...out].sort();
  }

  /**
   * Decrypt + merge legacy shards. Returns merged record count.
   * `onlyChanged` (grace sweep) skips shards whose bytes hash equals the stored state hash.
   */
  private async migrateShards(
    ctx: MigrationCtx,
    shardPaths: string[],
    done: string[],
    onlyChanged: boolean,
    after?: (path: string, merged: boolean) => Promise<void>,
  ): Promise<{ merged: number; processed: number }> {
    const { adapter, delegate, kind, appId } = ctx;
    let merged = 0;
    let processed = 0;
    for (const p of shardPaths) {
      if (!onlyChanged && done.includes(p)) continue;
      const bytes = await adapter.getFile(p);
      if (!bytes) {
        if (!done.includes(p)) done.push(p);
        continue;
      }
      const hash = await sha256Hex(bytes);
      const stateKey = `legacy_shard_hash:${appId}:${p}`;
      if (onlyChanged && (await delegate.getSyncState(stateKey)) === hash) continue;

      const outcome = await this.decodeLegacyShard(ctx, p, bytes);
      let didMerge = false;
      if (outcome.skip) {
        // Not decryptable by the current user (or unreadable): leave legacy file untouched.
        if (!done.includes(p)) done.push(p);
        await delegate.setSyncState(stateKey, hash);
        if (after) await after(p, false);
        continue;
      }
      if (delegate.mergeLegacyShard) {
        merged += await delegate.mergeLegacyShard({
          fromLayout: kind,
          legacyPath: p,
          rawPayload: outcome.payload,
          unwrappedSharedKeyB64: outcome.sharedKeyB64,
        });
        didMerge = true;
      } else if (this.looksLikeScopeShard(outcome.payload)) {
        merged += await delegate.mergeScopeShard(outcome.payload as never);
        didMerge = true;
      }
      processed++;
      if (!done.includes(p)) done.push(p);
      await delegate.setSyncState(stateKey, hash);
      if (after) await after(p, didMerge);
    }
    return { merged, processed };
  }

  private looksLikeScopeShard(v: unknown): boolean {
    return !!v && typeof v === 'object' && typeof (v as { scope_id?: unknown }).scope_id === 'string' && 'payload' in (v as object);
  }

  private async decodeLegacyShard(
    ctx: MigrationCtx,
    path: string,
    bytes: Uint8Array,
  ): Promise<{ skip: boolean; payload?: unknown; sharedKeyB64?: string }> {
    const { delegate } = ctx;
    const keys = delegate.getUnlockedKeys();

    if (isChunkedEncryptedBinary(bytes)) {
      if (!keys) throw this.needUnlock(path);
      try {
        const plain = await decryptChunkedBinary(bytes, keys.umkB64);
        return { skip: false, payload: parseJsonBytes(plain) };
      } catch {
        return { skip: true };
      }
    }

    const raw = parseJsonBytes<unknown>(bytes);
    if (raw === null) return { skip: true };

    if (isLegacyJianzhangShardEnvelope(raw)) {
      const env = raw as LegacyJianzhangShardEnvelope;
      if (!keys) throw this.needUnlock(path);
      const username = delegate.getCurrentUsername();
      try {
        if (env.scope === 'shared') {
          const wrapped = username ? env.key_envelopes?.[username] : undefined;
          if (!wrapped || !keys.privateKey) return { skip: true };
          const sharedKeyB64 = await unwrapKeyWithRsaPrivate(wrapped, keys.privateKey);
          const payload = await decryptLegacyJianzhangShard(env, base64ToBytes(sharedKeyB64));
          return { skip: false, payload, sharedKeyB64 };
        }
        if (username && env.owner_username && env.owner_username !== username) return { skip: true };
        const payload = await decryptLegacyJianzhangShard(env, base64ToBytes(keys.umkB64));
        return { skip: false, payload };
      } catch {
        return { skip: true };
      }
    }

    // jiankang E2EE shard: bare AES-GCM envelope
    const maybeEnv = raw as Partial<AesGcmEnvelope>;
    if (maybeEnv && typeof maybeEnv === 'object' && typeof maybeEnv.iv === 'string' && typeof maybeEnv.ct === 'string') {
      if (!keys) throw this.needUnlock(path);
      try {
        const payload = await decryptJsonWithKey(maybeEnv as AesGcmEnvelope, base64ToBytes(keys.umkB64));
        return { skip: false, payload };
      } catch {
        return { skip: true };
      }
    }

    return { skip: false, payload: raw };
  }

  private needUnlock(path: string): SyncError {
    return new SyncError({
      code: 'AUTH_FAILED',
      message: '迁移加密分片需要先登录并解锁密钥，登录后将自动继续迁移',
      detail: path,
      retryable: false,
    });
  }

  private async migrateAttachments(
    ctx: MigrationCtx,
    legacyIndex: LegacyIndexFile,
    cp: MigrationCheckpoint,
    out: Record<string, SyncAttachmentIndexEntry>,
    discovered: Set<string>,
    save: () => Promise<void>,
  ): Promise<void> {
    const { adapter, paths } = ctx;
    const entries = legacyIndex.attachments && typeof legacyIndex.attachments === 'object' ? legacyIndex.attachments : {};
    let sinceFlush = 0;
    for (const [attId, att] of Object.entries(entries)) {
      if (!att || typeof att.rel_path !== 'string' || !att.rel_path) continue;
      const mapped = this.mapAttachment(paths, attId, att);
      out[attId] = mapped.entry;
      if (cp.migrated_attachment_ids.includes(attId)) continue;

      const result = await this.relocateFile(adapter, mapped.oldPath, mapped.newPath);
      if (result === 'moved') cp.moved_count++;
      else if (result === 'copied') cp.copied_count++;
      if (result === 'copied') discovered.add(mapped.oldPath);
      cp.migrated_attachment_ids.push(attId);
      cp.legacy_paths_discovered = [...discovered];
      if (++sinceFlush >= CHECKPOINT_FLUSH_EVERY) {
        sinceFlush = 0;
        await save();
      }
    }
    await save();
  }

  private mapAttachment(
    paths: AppSyncPaths,
    attId: string,
    att: Partial<SyncAttachmentIndexEntry> & { rel_path?: string },
  ): { oldPath: string; newPath: string; entry: SyncAttachmentIndexEntry } {
    const oldPath = normalizeRelPath(att.rel_path as string);
    const vaultRel = stripVaultsPrefix(oldPath);
    const encrypted = Boolean(att.encrypted) || /\.(jkenc|ssenc)$/i.test(vaultRel);
    const cleanRel = vaultRel.replace(/\.(jkenc|ssenc)$/i, '');
    const newPath = paths.vaultPath(cleanRel, encrypted);
    return {
      oldPath,
      newPath,
      entry: {
        att_id: attId,
        rel_path: cleanRel,
        sha256: att.sha256 ?? '',
        encrypted,
        size: att.size ?? 0,
        updated_at: att.updated_at,
      },
    };
  }

  /** Move preferred; copy fallback. Resume-safe: if the source is gone but destination exists, treat as moved. */
  private async relocateFile(
    adapter: ISyncStorageAdapter,
    from: string,
    to: string,
  ): Promise<'moved' | 'copied' | 'missing'> {
    if (from === to) return 'missing';
    const dir = dirnameOf(to);
    if (dir) await adapter.ensureDir(dir);
    if (adapter.moveFile) {
      try {
        if (await adapter.moveFile(from, to)) return 'moved';
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    const data = await adapter.getFile(from);
    if (!data) return (await adapter.getFile(to)) ? 'moved' : 'missing';
    await adapter.putFile(to, data, 'application/octet-stream');
    return 'copied';
  }

  private async writeNewLayoutIndex(
    ctx: MigrationCtx,
    attachments: Record<string, SyncAttachmentIndexEntry>,
  ): Promise<RemoteIndexManifest> {
    const { adapter, delegate, paths, appId, now } = ctx;
    const existing = await readJson<RemoteIndexManifest>(adapter, paths.indexManifest);
    const index: RemoteIndexManifest = {
      schema: 'simple_sync_index_v2',
      app_id: appId,
      protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
      updated_at: isoNow(now),
      shards: Array.isArray(existing?.shards) ? [...existing.shards] : [],
      shard_hashes: { ...(existing?.shard_hashes ?? {}) },
      attachments: { ...(existing?.attachments ?? {}), ...attachments },
    };

    // Export this device's converged scopes into the new layout.
    const scopes = await delegate.listSyncScopes();
    for (const desc of scopes) {
      const shard = await delegate.exportScopeShard(desc.scopeId);
      if (!shard) continue;
      let key: string | null = null;
      if (ctx.privacyMode === 'full_e2ee') {
        key = resolveScopeKey(delegate, desc);
        if (!key) throw this.needUnlock(desc.scopeId);
      }
      const p = paths.shardPath(shard.scope_id, shard.device_id);
      await writeBytes(adapter, p, await encodeShardFile(shard, key), 'application/json');
      if (!index.shards.includes(p)) index.shards.push(p);
      index.shard_hashes[p] = shard.content_hash;
      await delegate.setSyncState(`pushed_hash:${adapter.targetId}:${desc.scopeId}`, shard.content_hash);
    }

    await writeJson(adapter, paths.indexManifest, index);
    return index;
  }

  private async bumpLegacyJiankangManifest(adapter: ISyncStorageAdapter): Promise<void> {
    const legacy = await readJson<Record<string, unknown>>(adapter, LEGACY_JIANKANG_PATHS.manifest);
    if (!legacy || legacy.schema === 'simple_sync_manifest_v2') return;
    const current = typeof legacy.min_compatible_client_protocol === 'number' ? legacy.min_compatible_client_protocol : 0;
    if (current >= LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL) return;
    await writeJson(adapter, LEGACY_JIANKANG_PATHS.manifest, {
      ...legacy,
      min_compatible_client_protocol: LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL,
    });
  }

  // ============================================================
  // Phase 3 - grace period sweep
  // ============================================================

  private async sweepGracePeriod(ctx: MigrationCtx, manifest: RemoteAppManifest): Promise<MigrationReport> {
    const { adapter, delegate, paths, now, appId } = ctx;
    const mig = manifest.migration;
    const base: MigrationReport = {
      detected: mig?.from_layout ?? 'none',
      migrated: false,
      resumed: false,
      grace_sweep_merged: 0,
      migrated_shards: mig?.migrated_shards ?? 0,
      attachments_moved: mig?.migrated_attachments_moved ?? 0,
      attachments_copied: mig?.migrated_attachments_copied ?? 0,
      legacy_cleanup_eligible: false,
      legacy_cleaned: Boolean(mig?.legacy_cleaned_at),
      grace_until: mig?.grace_until,
      message: '已是统一目录 v2',
    };
    if (!mig || mig.from_layout === 'none' || mig.legacy_cleaned_at) return base;

    const graceEnd = Date.parse(mig.grace_until);
    if (Number.isFinite(graceEnd) && now.getTime() >= graceEnd) {
      return { ...base, legacy_cleanup_eligible: true, message: '宽限期已过，可安全清理旧版文件' };
    }

    const kind = mig.from_layout;
    const indexPath = legacyIndexPath(kind);
    if (!indexPath) return base;
    const indexBytes = await adapter.getFile(indexPath);
    if (!indexBytes) return base;
    const hash = await sha256Hex(indexBytes);
    if (hash === mig.last_legacy_index_hash) return base;

    // An old device wrote to the legacy layout again: incrementally pull it into v2.
    const legacyIndex = parseJsonBytes<LegacyIndexFile>(indexBytes) ?? {};
    let merged = 0;

    const authPath = legacyAuthPath(kind);
    const auth = authPath ? normalizeAuth(await readJson(adapter, authPath)) : null;
    if (auth) {
      merged += Number(await delegate.mergeAuthSnapshot(auth)) || 0;
    }

    const shardPaths = await this.discoverLegacyShards(adapter, kind, legacyIndex);
    const res = await this.migrateShards(ctx, shardPaths, [], true);
    merged += res.merged;

    // New attachments written by old devices.
    const existingIndex = await readJson<RemoteIndexManifest>(adapter, paths.indexManifest);
    const newAtts: Record<string, SyncAttachmentIndexEntry> = { ...(existingIndex?.attachments ?? {}) };
    let moved = 0;
    let copied = 0;
    const entries = legacyIndex.attachments && typeof legacyIndex.attachments === 'object' ? legacyIndex.attachments : {};
    for (const [attId, att] of Object.entries(entries)) {
      if (!att || typeof att.rel_path !== 'string' || !att.rel_path || newAtts[attId]) continue;
      const mapped = this.mapAttachment(paths, attId, att);
      const r = await this.relocateFile(adapter, mapped.oldPath, mapped.newPath);
      if (r === 'moved') moved++;
      else if (r === 'copied') copied++;
      newAtts[attId] = mapped.entry;
    }
    if (moved + copied > 0 || !existingIndex) {
      const idx: RemoteIndexManifest = existingIndex ?? {
        schema: 'simple_sync_index_v2',
        app_id: appId,
        protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
        updated_at: isoNow(now),
        shards: [],
        shard_hashes: {},
        attachments: {},
      };
      idx.attachments = newAtts;
      idx.updated_at = isoNow(now);
      await writeJson(adapter, paths.indexManifest, idx);
    }

    const snapshot = new Set(mig.legacy_paths_snapshot);
    for (const p of shardPaths) if (!snapshot.has(p) && (await adapter.getFile(p))) snapshot.add(p);
    const nextManifest: RemoteAppManifest = {
      ...manifest,
      updated_at: isoNow(now),
      migration: {
        ...mig,
        last_legacy_index_hash: hash,
        legacy_paths_snapshot: [...snapshot],
        migrated_attachments_moved: mig.migrated_attachments_moved + moved,
        migrated_attachments_copied: mig.migrated_attachments_copied + copied,
      },
    };
    await writeJson(adapter, paths.manifest, nextManifest);
    await delegate.persistLocalState?.();

    return {
      ...base,
      grace_sweep_merged: merged,
      attachments_moved: nextManifest.migration!.migrated_attachments_moved,
      attachments_copied: nextManifest.migration!.migrated_attachments_copied,
      message: `宽限期内捞取旧端新数据并合并（${merged} 条）`,
    };
  }

  // ============================================================
  // Phase 4 - safe cleanup
  // ============================================================

  async cleanupMigratedLegacyFiles(
    adapter: ISyncStorageAdapter,
    rawAppId: string,
    options: CleanupOptions = {},
  ): Promise<CleanupResult> {
    const appId = normalizeAppId(rawAppId);
    const paths = buildAppSyncPaths(appId);
    const now = options.now ?? this.nowFn();
    const manifest = await readJson<RemoteAppManifest>(adapter, paths.manifest);
    const mig = manifest?.migration;
    if (!manifest || !isV2Manifest(manifest) || !mig || mig.from_layout === 'none') {
      return { cleaned: false, deleted: [], reason: 'not_migrated' };
    }
    if (mig.legacy_cleaned_at) return { cleaned: false, deleted: [], reason: 'already_cleaned' };
    if (!mig.completed_at || (await adapter.getFile(paths.migrationCheckpoint))) {
      return { cleaned: false, deleted: [], reason: 'incomplete' };
    }
    const graceEnd = Date.parse(mig.grace_until);
    if (!options.force && Number.isFinite(graceEnd) && now.getTime() < graceEnd) {
      return { cleaned: false, deleted: [], reason: 'grace_active' };
    }

    const deleted: string[] = [];
    for (const p of mig.legacy_paths_snapshot) {
      try {
        await adapter.deleteFile(p);
        deleted.push(p);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
        // NOT_FOUND / already removed: fine
      }
    }
    const next: RemoteAppManifest = {
      ...manifest,
      updated_at: isoNow(now),
      migration: { ...mig, legacy_cleaned_at: isoNow(now) },
    };
    await writeJson(adapter, paths.manifest, next);
    return { cleaned: true, deleted };
  }
}

// ------------------------------------------------------------
// Functional convenience wrappers
// ------------------------------------------------------------

const defaultMigrator = new SimpleSyncMigrator();

export function detectLegacyLayout(adapter: ISyncStorageAdapter, appId: string): Promise<LegacyDetection> {
  return defaultMigrator.detectLegacyLayout(adapter, appId);
}

export function readAuthWithLegacyFallback(adapter: ISyncStorageAdapter, appId: string): Promise<AuthReadResult> {
  return defaultMigrator.readAuthWithLegacyFallback(adapter, appId);
}

export function ensureMigratedOrSweep(params: MigrationParams): Promise<MigrationReport> {
  return defaultMigrator.ensureMigratedOrSweep(params);
}

export function cleanupMigratedLegacyFiles(
  adapter: ISyncStorageAdapter,
  appId: string,
  options?: CleanupOptions,
): Promise<CleanupResult> {
  return defaultMigrator.cleanupMigratedLegacyFiles(adapter, appId, options);
}
