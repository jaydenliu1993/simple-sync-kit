/**
 * SimpleSyncMigrator - automatic seamless migration to unified layout v2.
 * Supports:
 *   1. Transitional v2 namespace rename (e.g. `SimpleWell/jiankang/` or `jiankang/` -> `SimpleWell/`).
 *   2. In-place legacy v1 layout inside `<appId>/` (e.g. `SimpleWell/` or `SimpleLedger/`).
 *   3. Root-level legacy v1 layout at `''` -> `<appId>/`.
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
  REGISTRY_PATH,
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
  decodeShardFile,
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
  /** Legacy layout kind found (`'jiankang'`, `'jianzhang'`, `'v2_rename'`, or `'none'`). When `migrated`, this is the recorded origin. */
  kind: LegacyLayoutKind;
  /** Relative directory prefix where legacy / transitional files were found (`''`, `<appId>`, `<appId>/jiankang`, `jiankang`, etc.). */
  source_prefix?: string;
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
  const lower = appId.toLowerCase();
  if (lower === 'jianzhang' || lower === 'simpleledger') return ['jianzhang'];
  if (lower === 'jiankang' || lower === 'simplewell') return ['jiankang'];
  return ['jianzhang', 'jiankang'];
}

/** Transitional v2 alias directories created by earlier pinyin-named releases. */
function legacyV2AliasPrefixes(appId: string): Array<{ prefix: string; aliasAppId: string }> {
  const lower = appId.toLowerCase();
  if (lower === 'simplewell') {
    return [
      { prefix: `${appId}/jiankang`, aliasAppId: 'jiankang' },
      { prefix: 'jiankang', aliasAppId: 'jiankang' },
    ];
  }
  if (lower === 'simpleledger') {
    return [
      { prefix: `${appId}/jianzhang`, aliasAppId: 'jianzhang' },
      { prefix: 'jianzhang', aliasAppId: 'jianzhang' },
    ];
  }
  return [];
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

function joinPrefix(prefix: string, rel: string): string {
  const p = prefix ? normalizeRelPath(prefix) : '';
  const r = rel ? normalizeRelPath(rel) : '';
  if (!p) return r;
  if (!r) return p;
  if (r === p || r.startsWith(`${p}/`)) return r;
  return `${p}/${r}`;
}

function resolveV2SourcePath(sourcePrefix: string, srcAppId: string, storedPath: string): string {
  const clean = normalizeRelPath(storedPath);
  const srcClean = normalizeRelPath(sourcePrefix);
  if (clean.startsWith(`${srcClean}/`)) return clean;
  const appPrefix = `${normalizeAppId(srcAppId)}/`;
  const inner = clean.startsWith(appPrefix) ? clean.slice(appPrefix.length) : clean;
  return `${srcClean}/${inner}`;
}

/** Live v2 paths that must NEVER be deleted during legacy cleanup (critical for in-place migrations). */
function isProtectedV2Path(relPath: string, paths: AppSyncPaths): boolean {
  const p = normalizeRelPath(relPath);
  if (
    p === paths.manifest ||
    p === paths.authMembers ||
    p === paths.appSettings ||
    p === paths.secretsEnc ||
    p === paths.indexManifest ||
    p === paths.migrationCheckpoint ||
    p === REGISTRY_PATH
  ) {
    return true;
  }
  return (
    p.startsWith(`${paths.shardsDir}/`) ||
    p.startsWith(`${paths.vaultsDir}/`) ||
    p.startsWith(`${paths.snapshotsDir}/`)
  );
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
  sourcePrefix: string;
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
        source_prefix: manifest.migration?.legacy_source_prefix ?? '',
        manifest,
        legacy_paths: [],
      };
    }

    // 1. Check transitional v2 alias folders FIRST (e.g. `SimpleWell/jiankang/` or `jiankang/`)
    //    so attachments already moved into a transitional v2 namespace are always relocated cleanly.
    for (const alias of legacyV2AliasPrefixes(appId)) {
      const aliasManifestPath = `${alias.prefix}/manifest.json`;
      const aliasManifest = await readJson<RemoteAppManifest>(adapter, aliasManifestPath);
      if (isV2Manifest(aliasManifest)) {
        return {
          migrated: false,
          kind: 'v2_rename',
          source_prefix: alias.prefix,
          manifest: aliasManifest,
          legacy_paths: [aliasManifestPath],
        };
      }
      const aliasCheckpointPath = `${alias.prefix}/index/migration_checkpoint.json`;
      if (await adapter.getFile(aliasCheckpointPath)) {
        return {
          migrated: false,
          kind: 'v2_rename',
          source_prefix: alias.prefix,
          manifest: null,
          legacy_paths: [aliasCheckpointPath],
        };
      }
    }

    // 2. Check legacy v1 files INSIDE `<appId>/` first (in-place layout under universal roots),
    //    then fall back to root-level `''` legacy layout.
    const prefixes = [appId, ''];
    for (const prefix of prefixes) {
      for (const kind of candidateKinds(appId)) {
        const probes = kind === 'jianzhang' ? JIANZHANG_PROBES : JIANKANG_PROBES;
        const found: string[] = [];
        for (const rel of probes) {
          const p = joinPrefix(prefix, rel);
          const bytes = await adapter.getFile(p);
          if (!bytes) continue;
          if (rel === LEGACY_JIANKANG_PATHS.manifest) {
            const parsed = parseJsonBytes<Record<string, unknown>>(bytes);
            if (!parsed || (parsed as { schema?: unknown }).schema === 'simple_sync_manifest_v2') continue;
          }
          found.push(p);
        }
        if (found.length > 0) {
          return { migrated: false, kind, source_prefix: prefix, manifest: null, legacy_paths: found };
        }
      }
    }

    return { migrated: false, kind: 'none', source_prefix: '', manifest: null, legacy_paths: [] };
  }

  /** Prefer `<app_id>/config/auth_members.enc.json`; fall back through transitional v2 and legacy v1 paths. */
  async readAuthWithLegacyFallback(adapter: ISyncStorageAdapter, rawAppId: string): Promise<AuthReadResult> {
    const appId = normalizeAppId(rawAppId);
    const paths = buildAppSyncPaths(appId);
    const v2 = normalizeAuth(await readJson(adapter, paths.authMembers));
    if (v2) return { snapshot: v2, source: 'v2', path: paths.authMembers };

    for (const alias of legacyV2AliasPrefixes(appId)) {
      const p = `${alias.prefix}/config/auth_members.enc.json`;
      const aliased = normalizeAuth(await readJson(adapter, p));
      if (aliased) return { snapshot: aliased, source: 'v2_rename', path: p };
    }

    for (const prefix of [appId, '']) {
      for (const kind of candidateKinds(appId)) {
        const rel = legacyAuthPath(kind);
        if (!rel) continue;
        const p = joinPrefix(prefix, rel);
        const legacy = normalizeAuth(await readJson(adapter, p));
        if (legacy) return { snapshot: legacy, source: kind, path: p };
      }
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
    const ctx = (kind: LegacyLayoutKind, sourcePrefix: string): MigrationCtx => ({
      adapter: params.adapter,
      delegate: params.delegate,
      appId,
      paths: buildAppSyncPaths(appId),
      kind,
      sourcePrefix,
      now,
      privacyMode: params.privacyMode ?? 'plain_vault_enc_auth',
    });

    if (detection.migrated && detection.manifest) {
      const migratedCtx = ctx(
        detection.manifest.migration?.from_layout ?? 'none',
        detection.manifest.migration?.legacy_source_prefix ?? '',
      );
      await this.tidyLeftoverMigrationArtifacts(migratedCtx);
      return this.sweepGracePeriod(migratedCtx, detection.manifest);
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
    if (detection.kind === 'v2_rename') {
      return this.runV2NamespaceMigration(
        ctx('v2_rename', detection.source_prefix ?? ''),
        detection.manifest,
        params.graceDays ?? this.graceDays,
      );
    }
    return this.runMigration(ctx(detection.kind, detection.source_prefix ?? ''), params.graceDays ?? this.graceDays);
  }

  // ============================================================
  // Phase 2A - seamless v2 namespace migration (e.g. `SimpleWell/jiankang/` -> `SimpleWell/`)
  // ============================================================

  private async runV2NamespaceMigration(
    ctx: MigrationCtx,
    srcManifest: RemoteAppManifest | null,
    graceDays: number,
  ): Promise<MigrationReport> {
    const { adapter, delegate, paths, appId, sourcePrefix, now } = ctx;
    const srcAppId = normalizeAppId(srcManifest?.app_id ?? sourcePrefix.split('/').pop() ?? appId);
    const outerPrefix = sourcePrefix.includes('/') ? sourcePrefix.slice(0, sourcePrefix.lastIndexOf('/')) : '';

    let checkpoint = await readJson<MigrationCheckpoint>(adapter, paths.migrationCheckpoint);
    const resumed =
      !!checkpoint &&
      checkpoint.schema === 'simple_sync_migration_checkpoint_v1' &&
      checkpoint.from_layout === 'v2_rename' &&
      checkpoint.source_prefix === sourcePrefix;
    if (!resumed || !checkpoint) {
      checkpoint = {
        schema: 'simple_sync_migration_checkpoint_v1',
        app_id: appId,
        from_layout: 'v2_rename',
        source_prefix: sourcePrefix,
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

    const sourceCleanupFiles = new Set<string>([
      `${sourcePrefix}/manifest.json`,
      `${sourcePrefix}/config/auth_members.enc.json`,
      `${sourcePrefix}/config/app_settings.json`,
      `${sourcePrefix}/config/secrets.enc.json`,
      `${sourcePrefix}/config/sync_targets.enc.json`,
      `${sourcePrefix}/config/recognition_providers.enc.json`,
      `${sourcePrefix}/index/index_manifest.json`,
      `${sourcePrefix}/index/migration_checkpoint.json`,
    ]);

    // ---- 1. auth ----
    if (!cp.auth_migrated) {
      const auth = normalizeAuth(await readJson(adapter, `${sourcePrefix}/config/auth_members.enc.json`));
      if (auth) {
        const existing = normalizeAuth(await readJson(adapter, paths.authMembers));
        if (!existing) await writeJson(adapter, paths.authMembers, { ...auth, schema: 'simple_sync_auth_v2' });
        await delegate.mergeAuthSnapshot(auth);
      }
      cp.auth_migrated = true;
      await saveCheckpoint();
    }

    // ---- 2. settings & secrets ----
    if (!cp.settings_migrated) {
      const settingsBytes = await adapter.getFile(`${sourcePrefix}/config/app_settings.json`);
      const settings = parseJsonBytes<Record<string, unknown>>(settingsBytes);
      if (settingsBytes && settings) {
        if (!(await adapter.getFile(paths.appSettings))) {
          await writeBytes(adapter, paths.appSettings, settingsBytes, 'application/json');
        }
        await delegate.mergeAppSettings?.(settings);
      }
      const secretsBytes = await adapter.getFile(`${sourcePrefix}/config/secrets.enc.json`);
      if (secretsBytes && !(await adapter.getFile(paths.secretsEnc))) {
        await writeBytes(adapter, paths.secretsEnc, secretsBytes, 'application/json');
      }
      cp.settings_migrated = true;
      await saveCheckpoint();
    }

    // ---- 3. v2 shards (merge into delegate + relocate other devices' shards) ----
    const srcIndex = await readJson<RemoteIndexManifest>(adapter, `${sourcePrefix}/index/index_manifest.json`);
    const migratedShardPaths: string[] = [];
    const migratedShardHashes: Record<string, string> = {};
    const keys = delegate.getUnlockedKeys();

    if (srcIndex && Array.isArray(srcIndex.shards)) {
      for (const storedShardPath of srcIndex.shards) {
        const srcPath = resolveV2SourcePath(sourcePrefix, srcAppId, storedShardPath);
        sourceCleanupFiles.add(srcPath);
        const bytes = await adapter.getFile(srcPath);
        if (!bytes) continue;

        let decoded = null;
        try {
          decoded = await decodeShardFile(bytes, keys?.umkB64 ?? null);
        } catch {
          decoded = null;
        }
        if (decoded) {
          if (!cp.migrated_legacy_shards.includes(srcPath)) {
            await delegate.mergeScopeShard(decoded);
            cp.migrated_legacy_shards.push(srcPath);
          }
          const destPath = paths.shardPath(decoded.scope_id, decoded.device_id);
          // Preserve other devices' shards under the new namespace; own device shard is freshly exported below.
          if (decoded.device_id !== delegate.deviceId) {
            await writeBytes(adapter, destPath, bytes, 'application/json');
            if (!migratedShardPaths.includes(destPath)) migratedShardPaths.push(destPath);
            migratedShardHashes[destPath] = decoded.content_hash;
          }
        } else {
          // Encrypted shard belonging to another user/key: copy raw bytes cleanly to the new namespace without losing it.
          const relInner = srcPath.startsWith(`${sourcePrefix}/`) ? srcPath.slice(sourcePrefix.length + 1) : srcPath;
          const destPath = `${paths.root}/${relInner}`;
          await writeBytes(adapter, destPath, bytes, 'application/json');
          if (!migratedShardPaths.includes(destPath)) migratedShardPaths.push(destPath);
          const storedHash = srcIndex.shard_hashes?.[storedShardPath];
          if (storedHash) migratedShardHashes[destPath] = storedHash;
        }
      }
    }
    await saveCheckpoint();

    // ---- 4. attachments (server-side MOVE from `<sourcePrefix>/vaults/...` -> `<appId>/vaults/...`) ----
    const newAttachments: Record<string, SyncAttachmentIndexEntry> = {};
    const srcAtts = srcIndex?.attachments && typeof srcIndex.attachments === 'object' ? srcIndex.attachments : {};
    let sinceFlush = 0;
    for (const [attId, att] of Object.entries(srcAtts)) {
      if (!att || typeof att.rel_path !== 'string' || !att.rel_path) continue;
      const cleanRel = stripVaultsPrefix(att.rel_path).replace(/\.(jkenc|ssenc)$/i, '');
      const encrypted = Boolean(att.encrypted) || /\.(jkenc|ssenc)$/i.test(att.rel_path);
      const oldPath = `${sourcePrefix}/vaults/${cleanRel}${encrypted && !cleanRel.endsWith('.ssenc') ? '.ssenc' : ''}`;
      const newPath = paths.vaultPath(cleanRel, encrypted);
      newAttachments[attId] = {
        att_id: attId,
        rel_path: cleanRel,
        sha256: att.sha256 ?? '',
        encrypted,
        size: att.size ?? 0,
        updated_at: att.updated_at,
      };
      if (cp.migrated_attachment_ids.includes(attId)) continue;

      const r = await this.relocateFile(adapter, oldPath, newPath);
      if (r === 'moved' || r === 'in_place') cp.moved_count++;
      else if (r === 'copied') {
        cp.copied_count++;
        sourceCleanupFiles.add(oldPath);
      }
      cp.migrated_attachment_ids.push(attId);
      if (++sinceFlush >= CHECKPOINT_FLUSH_EVERY) {
        sinceFlush = 0;
        await saveCheckpoint();
      }
    }
    await saveCheckpoint();

    // ---- 5. best-effort move snapshots from `<sourcePrefix>/snapshots/...` -> `<appId>/snapshots/...` ----
    await this.relocateSubtreeBestEffort(adapter, `${sourcePrefix}/snapshots`, paths.snapshotsDir, sourceCleanupFiles);

    // ---- 6. write new layout shards for this device + index ----
    await this.writeNewLayoutIndex(ctx, newAttachments, migratedShardPaths, migratedShardHashes);

    // ---- 7. update root registry (register `<appId>`, remove stale alias e.g. `jiankang`) ----
    const origMig = srcManifest?.migration;
    const carriedFromLayout: LegacyLayoutKind =
      origMig && origMig.from_layout !== 'none' && origMig.from_layout !== 'v2_rename'
        ? origMig.from_layout
        : 'v2_rename';

    await updateRegistry(
      adapter,
      {
        app_id: appId,
        app_name: delegate.appName,
        layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
        updated_at: isoNow(now),
        migrated_from: carriedFromLayout,
      },
      now,
      { removeAppIds: srcAppId !== appId ? [srcAppId] : [] },
    );

    // ---- 8. atomically commit `<appId>/manifest.json` ----
    const carriedLegacySnapshot = (origMig?.legacy_paths_snapshot ?? [])
      .map((p) => joinPrefix(outerPrefix, p))
      .filter((p) => !isProtectedV2Path(p, paths));

    const record: MigrationRecord = {
      from_layout: carriedFromLayout,
      legacy_source_prefix: origMig?.legacy_source_prefix ?? outerPrefix,
      started_at: origMig?.started_at ?? cp.started_at,
      completed_at: isoNow(this.nowFn()),
      grace_until: origMig?.grace_until ?? isoNow(new Date(now.getTime() + graceDays * DAY_MS)),
      legacy_cleaned_at: origMig?.legacy_cleaned_at,
      migrated_shards: cp.migrated_legacy_shards.length,
      migrated_attachments_moved: cp.moved_count,
      migrated_attachments_copied: cp.copied_count,
      legacy_paths_snapshot: carriedLegacySnapshot,
      last_legacy_index_hash: origMig?.last_legacy_index_hash,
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
    await writeJson(adapter, paths.manifest, manifest);

    try {
      await adapter.deleteFile(paths.migrationCheckpoint);
    } catch (e) {
      if (isPropagatedError(e)) throw e;
    }

    // ---- 9. tidy superseded transitional `<sourcePrefix>` files & empty folders ----
    for (const oldFile of sourceCleanupFiles) {
      if (isProtectedV2Path(oldFile, paths)) continue;
      try {
        await adapter.deleteFile(oldFile);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    if (outerPrefix === appId) {
      // Remove stale nested `<appId>/.simple-sync/registry.json` left by earlier non-universal root configs
      try {
        await adapter.deleteFile(`${appId}/${REGISTRY_PATH}`);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
      await this.pruneEmptyDirTree(adapter, `${appId}/.simple-sync`);
    }
    await this.pruneEmptyDirTree(adapter, sourcePrefix);
    await delegate.persistLocalState?.();

    return {
      detected: 'v2_rename',
      migrated: true,
      resumed,
      grace_sweep_merged: 0,
      migrated_shards: record.migrated_shards,
      attachments_moved: record.migrated_attachments_moved,
      attachments_copied: record.migrated_attachments_copied,
      legacy_cleanup_eligible: false,
      legacy_cleaned: false,
      grace_until: record.grace_until,
      message: `已将目录规范化迁移至 ${appId}/（分片 ${record.migrated_shards}，附件搬迁 ${record.migrated_attachments_moved} / 复制 ${record.migrated_attachments_copied}）`,
    };
  }

  // ============================================================
  // Phase 2B - legacy v1 -> unified v2 migration (in-place or root)
  // ============================================================

  private async runMigration(ctx: MigrationCtx, graceDays: number): Promise<MigrationReport> {
    const { adapter, delegate, paths, appId, kind, sourcePrefix, now } = ctx;

    let checkpoint = await readJson<MigrationCheckpoint>(adapter, paths.migrationCheckpoint);
    const resumed =
      !!checkpoint &&
      checkpoint.schema === 'simple_sync_migration_checkpoint_v1' &&
      checkpoint.from_layout === kind &&
      (checkpoint.source_prefix ?? '') === sourcePrefix;
    if (!resumed || !checkpoint) {
      checkpoint = {
        schema: 'simple_sync_migration_checkpoint_v1',
        app_id: appId,
        from_layout: kind,
        source_prefix: sourcePrefix,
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
    const indexRel = legacyIndexPath(kind);
    const indexPath = indexRel ? joinPrefix(sourcePrefix, indexRel) : null;
    const indexBytes = indexPath ? await adapter.getFile(indexPath) : null;
    const legacyIndex = parseJsonBytes<LegacyIndexFile>(indexBytes) ?? {};
    const legacyIndexHash = indexBytes ? await sha256Hex(indexBytes) : undefined;
    if (indexPath && indexBytes) discovered.add(indexPath);

    // ---- auth ----
    if (!cp.auth_migrated) {
      const authRel = legacyAuthPath(kind);
      const authPath = authRel ? joinPrefix(sourcePrefix, authRel) : null;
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
        const legacySettingsPath = joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.appSettings);
        const settingsBytes = await adapter.getFile(legacySettingsPath);
        const settings = parseJsonBytes<Record<string, unknown>>(settingsBytes);
        if (settingsBytes && settings) {
          if (!isProtectedV2Path(legacySettingsPath, paths)) discovered.add(legacySettingsPath);
          if (legacySettingsPath !== paths.appSettings && !(await adapter.getFile(paths.appSettings))) {
            await writeBytes(adapter, paths.appSettings, settingsBytes, 'application/json');
          }
          await delegate.mergeAppSettings?.(settings);
        }
        const blobMap: Array<[string, string]> = [
          [joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.syncTargetsEnc), `${appId}/config/sync_targets.enc.json`],
          [
            joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.recognitionProvidersEnc),
            `${appId}/config/recognition_providers.enc.json`,
          ],
        ];
        for (const [from, to] of blobMap) {
          const bytes = await adapter.getFile(from);
          if (!bytes) continue;
          if (!isProtectedV2Path(from, paths)) discovered.add(from);
          if (from !== to && !(await adapter.getFile(to))) await writeBytes(adapter, to, bytes, 'application/json');
        }
      }
      cp.settings_migrated = true;
      cp.legacy_paths_discovered = [...discovered];
      await saveCheckpoint();
    }

    // ---- shards ----
    const shardPaths = await this.discoverLegacyShards(adapter, kind, legacyIndex, sourcePrefix);
    const shardRes = await this.migrateShards(ctx, shardPaths, cp.migrated_legacy_shards, false, async (p, merged) => {
      if (merged) discovered.add(p);
      cp.legacy_paths_discovered = [...discovered];
      if (cp.migrated_legacy_shards.length % CHECKPOINT_FLUSH_EVERY === 0) await saveCheckpoint();
    });
    await saveCheckpoint();

    // ---- attachments (server-side MOVE first, copy fallback, in-place zero-op) ----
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

    // ---- bump legacy root manifest only when it sits outside `<appId>/manifest.json` ----
    if (kind === 'jiankang' && joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.manifest) !== paths.manifest) {
      await this.bumpLegacyJiankangManifest(adapter, sourcePrefix);
    }

    // ---- LAST STEP: atomically write `<appId>/manifest.json`, then drop checkpoint ----
    const legacyManifestPath = joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.manifest);
    const legacySnapshot = [...discovered].filter((p) => p !== legacyManifestPath && !isProtectedV2Path(p, paths));
    const record: MigrationRecord = {
      from_layout: kind,
      legacy_source_prefix: sourcePrefix,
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
      message: `已自动迁移至统一目录 v2（${appId}/ · 分片 ${record.migrated_shards}，附件搬迁 ${record.migrated_attachments_moved} / 复制 ${record.migrated_attachments_copied}）`,
    };
  }

  private async discoverLegacyShards(
    adapter: ISyncStorageAdapter,
    kind: LegacyLayoutKind,
    index: LegacyIndexFile,
    sourcePrefix: string,
  ): Promise<string[]> {
    const out = new Set<string>();
    if (Array.isArray(index.shards)) {
      for (const s of index.shards) {
        if (typeof s === 'string' && s) out.add(joinPrefix(sourcePrefix, s));
      }
    }
    if (kind === 'jianzhang' && adapter.listFiles) {
      try {
        for (const e of await adapter.listFiles(sourcePrefix)) {
          if (e.isDir) continue;
          if (LEGACY_JIANZHANG_PATHS.shardSuffixes.some((suf) => e.path.endsWith(suf))) {
            out.add(normalizeRelPath(e.path));
          }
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
      const username = delegate.getCurrentUsername()?.trim().toLowerCase() || '';
      try {
        if (env.scope === 'shared') {
          let wrapped: string | undefined;
          if (username && env.key_envelopes) {
            wrapped = env.key_envelopes[username];
            if (!wrapped) {
              for (const [k, v] of Object.entries(env.key_envelopes)) {
                if (k.trim().toLowerCase() === username) {
                  wrapped = v;
                  break;
                }
              }
            }
          }
          if (!wrapped || !keys.privateKey) return { skip: true };
          const sharedKeyB64 = await unwrapKeyWithRsaPrivate(wrapped, keys.privateKey);
          const payload = await decryptLegacyJianzhangShard(env, base64ToBytes(sharedKeyB64));
          return { skip: false, payload, sharedKeyB64 };
        }
        if (username && env.owner_username && env.owner_username.trim().toLowerCase() !== username) return { skip: true };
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
    const { adapter, paths, sourcePrefix } = ctx;
    const entries = legacyIndex.attachments && typeof legacyIndex.attachments === 'object' ? legacyIndex.attachments : {};
    let sinceFlush = 0;
    for (const [attId, att] of Object.entries(entries)) {
      if (!att || typeof att.rel_path !== 'string' || !att.rel_path) continue;
      const mapped = this.mapAttachment(paths, sourcePrefix, attId, att);
      out[attId] = mapped.entry;
      if (cp.migrated_attachment_ids.includes(attId)) continue;

      const result = await this.relocateFile(adapter, mapped.oldPath, mapped.newPath);
      if (result === 'moved' || result === 'in_place') cp.moved_count++;
      else if (result === 'copied') cp.copied_count++;
      if (result === 'copied' && !isProtectedV2Path(mapped.oldPath, paths)) discovered.add(mapped.oldPath);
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
    sourcePrefix: string,
    attId: string,
    att: Partial<SyncAttachmentIndexEntry> & { rel_path?: string },
  ): { oldPath: string; newPath: string; entry: SyncAttachmentIndexEntry } {
    const rawRel = normalizeRelPath(att.rel_path as string);
    const oldPath = joinPrefix(sourcePrefix, rawRel);
    const vaultRel = stripVaultsPrefix(rawRel);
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

  /** Move preferred; copy fallback; in-place zero-op when `from === to`. */
  private async relocateFile(
    adapter: ISyncStorageAdapter,
    from: string,
    to: string,
  ): Promise<'moved' | 'copied' | 'in_place' | 'missing'> {
    const cleanFrom = normalizeRelPath(from);
    const cleanTo = normalizeRelPath(to);
    if (cleanFrom === cleanTo) {
      return (await adapter.getFile(cleanTo)) ? 'in_place' : 'missing';
    }
    const dir = dirnameOf(cleanTo);
    if (dir) await adapter.ensureDir(dir);
    if (adapter.moveFile) {
      try {
        if (await adapter.moveFile(cleanFrom, cleanTo)) return 'moved';
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    const data = await adapter.getFile(cleanFrom);
    if (!data) return (await adapter.getFile(cleanTo)) ? 'moved' : 'missing';
    await adapter.putFile(cleanTo, data, 'application/octet-stream');
    return 'copied';
  }

  private async relocateSubtreeBestEffort(
    adapter: ISyncStorageAdapter,
    fromDir: string,
    toDir: string,
    cleanupFiles: Set<string>,
  ): Promise<void> {
    if (!adapter.listFiles) return;
    const queue = [normalizeRelPath(fromDir)];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (!cur || visited.has(cur)) continue;
      visited.add(cur);
      let entries;
      try {
        entries = await adapter.listFiles(cur);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
        continue;
      }
      for (const ent of entries) {
        const p = normalizeRelPath(ent.path);
        if (ent.isDir) {
          queue.push(p);
          continue;
        }
        const suffix = p.startsWith(`${fromDir}/`) ? p.slice(fromDir.length + 1) : p;
        const dest = `${toDir}/${suffix}`;
        const r = await this.relocateFile(adapter, p, dest);
        if (r === 'copied') cleanupFiles.add(p);
      }
    }
  }

  private async pruneEmptyDirTree(adapter: ISyncStorageAdapter, rootDir: string): Promise<boolean> {
    if (!adapter.deleteDir) return false;
    const cleanRoot = normalizeRelPath(rootDir);
    if (!cleanRoot) return false;
    const dirsToPrune: string[] = [cleanRoot];
    let foundAnyFile = false;
    let listedSuccessfully = false;
    if (adapter.listFiles) {
      const queue = [cleanRoot];
      const visited = new Set<string>([cleanRoot]);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        let entries;
        try {
          entries = await adapter.listFiles(cur);
          listedSuccessfully = true;
        } catch (e) {
          if (isPropagatedError(e)) throw e;
          continue;
        }
        for (const ent of entries) {
          if (!ent.isDir) {
            foundAnyFile = true;
            continue;
          }
          const p = normalizeRelPath(ent.path);
          if (p && !visited.has(p)) {
            visited.add(p);
            dirsToPrune.push(p);
            queue.push(p);
          }
        }
      }
    }

    // On WebDAV, deleting dozens of empty nested folders one-by-one can trigger rate limits (e.g. Nutstore 429/503).
    // Once full traversal confirms 0 files remain anywhere inside `cleanRoot`, issue a single atomic collection DELETE.
    if (listedSuccessfully && !foundAnyFile && adapter.targetType === 'webdav') {
      try {
        await adapter.deleteDir(cleanRoot, { verifiedNoFiles: true });
        return true;
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }

    // Remove deepest directories first so parents become empty cleanly (local FS / fallback).
    dirsToPrune.sort((a, b) => b.split('/').length - a.split('/').length || b.length - a.length);
    for (const dir of dirsToPrune) {
      try {
        await adapter.deleteDir(dir);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
      }
    }
    return !foundAnyFile;
  }

  private async writeNewLayoutIndex(
    ctx: MigrationCtx,
    attachments: Record<string, SyncAttachmentIndexEntry>,
    extraShards: string[] = [],
    extraShardHashes: Record<string, string> = {},
  ): Promise<RemoteIndexManifest> {
    const { adapter, delegate, paths, appId, now } = ctx;
    const existing = await readJson<RemoteIndexManifest>(adapter, paths.indexManifest);
    const mergedShards = new Set<string>([...(Array.isArray(existing?.shards) ? existing.shards : []), ...extraShards]);
    const index: RemoteIndexManifest = {
      schema: 'simple_sync_index_v2',
      app_id: appId,
      protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
      updated_at: isoNow(now),
      shards: [...mergedShards],
      shard_hashes: { ...(existing?.shard_hashes ?? {}), ...extraShardHashes },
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

  private async bumpLegacyJiankangManifest(adapter: ISyncStorageAdapter, sourcePrefix: string): Promise<void> {
    const p = joinPrefix(sourcePrefix, LEGACY_JIANKANG_PATHS.manifest);
    const legacy = await readJson<Record<string, unknown>>(adapter, p);
    if (!legacy || legacy.schema === 'simple_sync_manifest_v2') return;
    const current = typeof legacy.min_compatible_client_protocol === 'number' ? legacy.min_compatible_client_protocol : 0;
    if (current >= LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL) return;
    await writeJson(adapter, p, {
      ...legacy,
      min_compatible_client_protocol: LEGACY_JIANKANG_BUMPED_MIN_PROTOCOL,
    });
  }

  /**
   * One-shot self-healing tidy after migration is already finalized:
   * cleans any stale `migration_checkpoint.json` (from concurrent device runs) and any empty transitional
   * alias directory shell (e.g. `SimpleWell/jiankang/` left behind if a prior WebDAV cleanup hit rate limits).
   * Cached via `tidy_v2_rename:<targetId>:<appId>` so steady-state syncs incur 0 extra HTTP requests.
   */
  private async tidyLeftoverMigrationArtifacts(ctx: MigrationCtx): Promise<void> {
    const { adapter, delegate, paths, appId } = ctx;
    const tidyKey = `tidy_v2_rename:${adapter.targetId}:${appId}`;
    if ((await delegate.getSyncState(tidyKey)) === 'done') return;

    try {
      const cp = await adapter.getFile(paths.migrationCheckpoint);
      if (cp) {
        await adapter.deleteFile(paths.migrationCheckpoint);
      }
      let allAliasesClean = true;
      for (const alias of legacyV2AliasPrefixes(appId)) {
        if (!adapter.listFiles || !adapter.deleteDir) continue;
        const top = await adapter.listFiles(alias.prefix);
        if (top.length > 0) {
          const pruned = await this.pruneEmptyDirTree(adapter, alias.prefix);
          if (!pruned) allAliasesClean = false;
        } else {
          await adapter.deleteDir(alias.prefix).catch(() => undefined);
        }
      }
      if (allAliasesClean) {
        await delegate.setSyncState(tidyKey, 'done');
      }
    } catch (e) {
      // Never fail a healthy sync over best-effort cleanup; retry next round on transient/rate-limit errors.
      if (!isPropagatedError(e)) return;
    }
  }

  // ============================================================
  // Phase 3 - grace period sweep
  // ============================================================

  private async sweepGracePeriod(ctx: MigrationCtx, manifest: RemoteAppManifest): Promise<MigrationReport> {
    const { adapter, delegate, paths, now, appId, sourcePrefix } = ctx;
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
    if (!mig || mig.from_layout === 'none' || mig.from_layout === 'v2_rename' || mig.legacy_cleaned_at) return base;

    const graceEnd = Date.parse(mig.grace_until);
    if (Number.isFinite(graceEnd) && now.getTime() >= graceEnd) {
      return { ...base, legacy_cleanup_eligible: true, message: '宽限期已过，可安全清理旧版文件' };
    }

    const kind = mig.from_layout;
    const indexRel = legacyIndexPath(kind);
    if (!indexRel) return base;
    const indexPath = joinPrefix(sourcePrefix, indexRel);
    const indexBytes = await adapter.getFile(indexPath);
    if (!indexBytes) return base;
    const hash = await sha256Hex(indexBytes);
    if (hash === mig.last_legacy_index_hash) return base;

    // An old device wrote to the legacy layout again: incrementally pull it into v2.
    const legacyIndex = parseJsonBytes<LegacyIndexFile>(indexBytes) ?? {};
    let merged = 0;

    const authRel = legacyAuthPath(kind);
    const authPath = authRel ? joinPrefix(sourcePrefix, authRel) : null;
    const auth = authPath ? normalizeAuth(await readJson(adapter, authPath)) : null;
    if (auth) {
      merged += Number(await delegate.mergeAuthSnapshot(auth)) || 0;
    }

    const shardPaths = await this.discoverLegacyShards(adapter, kind, legacyIndex, sourcePrefix);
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
      const mapped = this.mapAttachment(paths, sourcePrefix, attId, att);
      const r = await this.relocateFile(adapter, mapped.oldPath, mapped.newPath);
      if (r === 'moved' || r === 'in_place') moved++;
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

    const snapshot = new Set(mig.legacy_paths_snapshot.filter((p) => !isProtectedV2Path(p, paths)));
    for (const p of shardPaths) {
      if (!isProtectedV2Path(p, paths) && !snapshot.has(p) && (await adapter.getFile(p))) snapshot.add(p);
    }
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
      if (isProtectedV2Path(p, paths)) continue;
      try {
        await adapter.deleteFile(p);
        deleted.push(p);
      } catch (e) {
        if (isPropagatedError(e)) throw e;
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
