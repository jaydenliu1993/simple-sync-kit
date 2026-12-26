/**
 * SimpleSyncEngine - two-phase (Pull -> Push) sync orchestration. 100% platform-agnostic.
 */
import { createCoreStorageAdapter } from '../adapters';
import {
  base64ToBytes,
  canonicalAuthSnapshotHash,
  decryptChunkedBinary,
  decryptJsonWithKey,
  encryptChunkedBinary,
  encryptJsonWithKey,
  isChunkedEncryptedBinary,
  sha256Hex,
  unwrapKeyWithRsaPrivate,
  wrapKeyWithRsaPublic,
} from '../crypto';
import { buildAppSyncPaths, normalizeAppId, normalizeTargetRootForApp, type AppSyncPaths } from '../layout';
import { SimpleSyncMigrator } from '../migrator';
import { normalizeTargetEndpoint } from '../presets';
import {
  SIMPLE_SYNC_LAYOUT_VERSION,
  SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL,
  SIMPLE_SYNC_PROTOCOL_VERSION,
  SyncError,
  type AesGcmEnvelope,
  type AuthSnapshot,
  type FetchLike,
  type ISyncAppDelegate,
  type ISyncStorageAdapter,
  type MigrationReport,
  type RemoteAppManifest,
  type RemoteIndexManifest,
  type RemoteScopeEnvelopeHeader,
  type SyncAllResult,
  type SyncAttachmentDescriptor,
  type SyncAttachmentIndexEntry,
  type SyncErrorCode,
  type SyncScopeDescriptor,
  type SyncTargetConfig,
  type SyncTargetRunResult,
} from '../types';
import {
  decodeShardFile,
  dirnameOf,
  encodeShardFile,
  isoNow,
  parseJsonBytes,
  readJson,
  readRemoteShardEnvelopeHeader,
  resolveScopeKey,
  stableHash,
  updateRegistry,
  utf8Decode,
  utf8Encode,
  writeBytes,
  writeJson,
} from './protocol';

export type SyncPhase = 'full' | 'pull' | 'push';

export interface SyncRunOptions {
  /** Restrict to Pull or Push only. Default `full`. */
  phase?: SyncPhase;
  /** Bypass hash/ETag gates (re-pull every shard, re-push everything). */
  force?: boolean;
  /** When another sync is already in flight, queue behind it instead of immediately skipping. */
  queueIfBusy?: boolean;
}

export interface SimpleSyncEngineOptions {
  delegate: ISyncAppDelegate;
  adapterFactory?: (target: SyncTargetConfig) => ISyncStorageAdapter | Promise<ISyncStorageAdapter>;
  fetchFn?: FetchLike;
  migrator?: SimpleSyncMigrator;
  now?: () => Date;
  /** Strictly block all pushes whenever `delegate.getCurrentUsername()` is null, even if `auth.members` is empty. */
  requireAuthForPush?: boolean;
  /** Allow pushing even when `delegate.getCurrentUsername()` is null and `auth.members` is non-empty (default `false` to prevent unauthenticated fresh devices from overwriting cloud accounts). */
  allowUnauthenticatedPush?: boolean;
  /** Optional delay (ms) between consecutive shard/attachment PUTs to soften WebDAV rate limits (default `0`). */
  uploadThrottleMs?: number;
  /** Automatically delete obsolete own-device shards no longer listed by `listSyncScopes()` (default `true`). */
  gcSupersededShards?: boolean;
}

export interface PullAuthResult {
  targets_checked: number;
  merged: number;
  errors: Array<{ target_id: string; error_code: SyncErrorCode; message: string }>;
}

interface TargetSession {
  target: SyncTargetConfig;
  adapter: ISyncStorageAdapter;
  paths: AppSyncPaths;
  /** Endpoint-bound cache key (`<target.id>@<endpointHash12>`) so editing target URL/bucket/dir automatically invalidates stale caches. */
  cacheScope: string;
  result: SyncTargetRunResult;
  startedAt: number;
  migration?: MigrationReport;
  /** Whether pull actually inspected remote auth_members (false for push_only or phase='push'). */
  remoteAuthObserved: boolean;
  /** Whether the remote auth file was observed during pull (false on 404). */
  remoteAuthExists: boolean;
  /** Canonical hash of the remote auth snapshot observed during pull (null when 404 or 304 not-modified). */
  remoteAuthHash: string | null;
  /** Whether pull received 304 Not Modified for auth. */
  remoteAuthNotModified: boolean;
  /** Whether anything remote has changed during this session (for meta gating). */
  failed: boolean;
}

const emptyIndex = (appId: string, now: Date): RemoteIndexManifest => ({
  schema: 'simple_sync_index_v2',
  app_id: appId,
  protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
  updated_at: isoNow(now),
  shards: [],
  shard_hashes: {},
  attachments: {},
});

function isDelegate(v: unknown): v is ISyncAppDelegate {
  return !!v && typeof v === 'object' && typeof (v as ISyncAppDelegate).exportAuthSnapshot === 'function';
}

export class SimpleSyncEngine {
  private readonly delegate: ISyncAppDelegate;
  private readonly adapterFactory: (target: SyncTargetConfig) => ISyncStorageAdapter | Promise<ISyncStorageAdapter>;
  private readonly migrator: SimpleSyncMigrator;
  private readonly nowFn: () => Date;
  private readonly requireAuthForPush: boolean;
  private readonly allowUnauthenticatedPush: boolean;
  private readonly uploadThrottleMs: number;
  private readonly gcSupersededShards: boolean;
  private syncInFlight = false;
  private activePromise: Promise<unknown> | null = null;

  constructor(delegateOrOptions: ISyncAppDelegate | SimpleSyncEngineOptions, extra: Partial<SimpleSyncEngineOptions> = {}) {
    const opts: SimpleSyncEngineOptions = isDelegate(delegateOrOptions)
      ? { ...extra, delegate: delegateOrOptions }
      : { ...extra, ...delegateOrOptions };
    this.delegate = opts.delegate;
    this.nowFn = opts.now ?? (() => new Date());
    this.requireAuthForPush = Boolean(opts.requireAuthForPush);
    this.allowUnauthenticatedPush = Boolean(opts.allowUnauthenticatedPush);
    this.uploadThrottleMs = Math.max(0, Number(opts.uploadThrottleMs ?? 0));
    this.gcSupersededShards = opts.gcSupersededShards !== false;
    this.migrator = opts.migrator ?? new SimpleSyncMigrator({ now: this.nowFn });
    this.adapterFactory =
      opts.adapterFactory ?? ((t) => createCoreStorageAdapter(t, opts.fetchFn, { appId: this.delegate.appId }));
  }

  get isSyncing(): boolean {
    return this.syncInFlight;
  }

  // ============================================================
  // Public API
  // ============================================================

  /** Before login: dual-read the auth snapshot from every enabled target and merge into the delegate. */
  async pullAuthBeforeLogin(targets: readonly SyncTargetConfig[]): Promise<PullAuthResult> {
    const out: PullAuthResult = { targets_checked: 0, merged: 0, errors: [] };
    for (const target of this.activeTargets(targets)) {
      out.targets_checked++;
      try {
        const effectiveTarget = normalizeTargetRootForApp(target, this.delegate.appId);
        const adapter = await this.adapterFactory(effectiveTarget);
        const read = await this.migrator.readAuthWithLegacyFallback(adapter, this.delegate.appId);
        if (read.snapshot) out.merged += Number(await this.delegate.mergeAuthSnapshot(read.snapshot)) || 0;
      } catch (e) {
        const err = this.toError(e, target);
        out.errors.push({ target_id: target.id, error_code: err.code, message: err.message });
      }
    }
    if (out.merged > 0) await this.delegate.persistLocalState?.();
    return out;
  }

  async syncSingleTarget(target: SyncTargetConfig, options: SyncRunOptions = {}): Promise<SyncTargetRunResult> {
    if (this.syncInFlight) {
      if (options.queueIfBusy && this.activePromise) {
        await this.activePromise.catch(() => undefined);
        return this.syncSingleTarget(target, { ...options, queueIfBusy: false });
      }
      return this.baseResult(target, {
        ok: false,
        skipped_unchanged: true,
        message: '同步正在进行中，已跳过本次请求',
      });
    }
    this.syncInFlight = true;
    const task = (async (): Promise<SyncTargetRunResult> => {
      try {
        const phase = options.phase ?? 'full';
        const session = await this.openSession(target);
        if ('ok' in session) return session;
        if (phase !== 'push') await this.runGuarded(session, () => this.pull(session, options));
        if (phase !== 'pull' && !session.failed) await this.runGuarded(session, () => this.push(session, options));
        return this.finish(session);
      } finally {
        this.syncInFlight = false;
        this.activePromise = null;
      }
    })();
    this.activePromise = task;
    return task;
  }

  /** Phase A: serial Pull convergence per target. Phase B: concurrent Push, failures isolated. */
  async syncAll(targets: readonly SyncTargetConfig[], options: SyncRunOptions = {}): Promise<SyncAllResult> {
    const startedAt = isoNow(this.nowFn());
    if (this.syncInFlight) {
      if (options.queueIfBusy && this.activePromise) {
        await this.activePromise.catch(() => undefined);
        return this.syncAll(targets, { ...options, queueIfBusy: false });
      }
      return { ok: false, started_at: startedAt, finished_at: isoNow(this.nowFn()), results: [], skipped_reason: 'in_flight' };
    }
    const active = this.activeTargets(targets);
    if (active.length === 0) {
      return { ok: true, started_at: startedAt, finished_at: isoNow(this.nowFn()), results: [], skipped_reason: 'no_targets' };
    }

    this.syncInFlight = true;
    const task = (async (): Promise<SyncAllResult> => {
      try {
        const phase = options.phase ?? 'full';
        const sessions: Array<TargetSession | SyncTargetRunResult> = [];
        for (const target of active) {
          const session = await this.openSession(target);
          sessions.push(session);
          if ('ok' in session) continue;
          if (phase !== 'push') await this.runGuarded(session, () => this.pull(session, options));
        }
        const results = await Promise.all(
          sessions.map(async (s) => {
            if ('ok' in s) return s;
            if (phase !== 'pull' && !s.failed) await this.runGuarded(s, () => this.push(s, options));
            return this.finish(s);
          }),
        );
        return {
          ok: results.every((r) => r.ok),
          started_at: startedAt,
          finished_at: isoNow(this.nowFn()),
          results,
        };
      } finally {
        this.syncInFlight = false;
        this.activePromise = null;
      }
    })();
    this.activePromise = task;
    return task;
  }

  // ============================================================
  // Session plumbing
  // ============================================================

  private activeTargets(targets: readonly SyncTargetConfig[]): SyncTargetConfig[] {
    return targets.filter((t) => t.enabled && t.include_in_sync_all !== false);
  }

  private baseResult(target: SyncTargetConfig, patch: Partial<SyncTargetRunResult> = {}): SyncTargetRunResult {
    return {
      target_id: target.id,
      target_name: target.name,
      target_type: target.type,
      ok: true,
      pulled_records: 0,
      pushed_records: 0,
      uploaded_files: 0,
      downloaded_files: 0,
      skipped_unchanged: false,
      duration_ms: 0,
      message: '',
      ...patch,
    };
  }

  private toError(e: unknown, target: SyncTargetConfig): { code: SyncErrorCode; message: string } {
    if (e instanceof SyncError) return { code: e.code, message: e.message };
    const msg = e instanceof Error ? e.message : String(e);
    return { code: 'UNKNOWN', message: `[${target.name}] ${msg}` };
  }

  private async openSession(target: SyncTargetConfig): Promise<TargetSession | SyncTargetRunResult> {
    const t0 = Date.now();
    try {
      const effectiveTarget = normalizeTargetRootForApp(target, this.delegate.appId);
      const adapter = await this.adapterFactory(effectiveTarget);
      const paths = buildAppSyncPaths(this.delegate.appId);
      const endpointNorm = normalizeTargetEndpoint(effectiveTarget) || `${effectiveTarget.type}:${effectiveTarget.id}`;
      const epHash = (await sha256Hex(endpointNorm)).slice(0, 12);
      const cacheScope = `${target.id}@${epHash}`;
      return {
        target,
        adapter,
        paths,
        cacheScope,
        result: this.baseResult(target),
        startedAt: t0,
        remoteAuthObserved: false,
        remoteAuthExists: false,
        remoteAuthHash: null,
        remoteAuthNotModified: false,
        failed: false,
      };
    } catch (e) {
      const err = this.toError(e, target);
      return this.baseResult(target, {
        ok: false,
        error_code: err.code,
        message: err.message,
        duration_ms: Date.now() - t0,
      });
    }
  }

  private async runGuarded(session: TargetSession, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      const err = this.toError(e, session.target);
      session.failed = true;
      session.result.ok = false;
      session.result.error_code = err.code;
      session.result.message = err.message;
      if (err.code === 'RATE_LIMITED') session.result.rate_limited = true;
    }
  }

  private finish(s: TargetSession): SyncTargetRunResult {
    const r = s.result;
    r.duration_ms = Date.now() - s.startedAt;
    if (s.migration) r.migration = s.migration;
    if (r.ok) {
      r.skipped_unchanged =
        r.pulled_records === 0 && r.pushed_records === 0 && r.uploaded_files === 0 && r.downloaded_files === 0 && !r.meta_updated;
      if (!r.message) {
        r.message = r.skipped_unchanged
          ? '已是最新，无需同步'
          : `同步完成：拉取 ${r.pulled_records}，推送 ${r.pushed_records}，上传文件 ${r.uploaded_files}，下载文件 ${r.downloaded_files}`;
      }
    }
    return r;
  }

  // ============================================================
  // State helpers
  // ============================================================

  private async getState(key: string): Promise<string | null> {
    return (await this.delegate.getSyncState(key)) ?? null;
  }

  private async readTracked(
    adapter: ISyncStorageAdapter,
    targetId: string,
    path: string,
    force: boolean,
  ): Promise<{ data: Uint8Array | null; unchanged: boolean; etag?: string }> {
    if (adapter.getFileConditional) {
      const prev = force ? null : await this.getState(`etag:${targetId}:${path}`);
      const r = await adapter.getFileConditional(path, prev || undefined);
      if (r.notModified) return { data: null, unchanged: true };
      return { data: r.data, unchanged: false, etag: r.etag };
    }
    return { data: await adapter.getFile(path), unchanged: false };
  }

  private async rememberEtag(targetId: string, path: string, etag?: string): Promise<void> {
    if (etag) await this.delegate.setSyncState(`etag:${targetId}:${path}`, etag);
  }

  // ============================================================
  // Pull
  // ============================================================

  private async pull(s: TargetSession, options: SyncRunOptions): Promise<void> {
    const { adapter, paths, target, result, cacheScope } = s;
    const delegate = this.delegate;
    const force = Boolean(options.force);
    const now = this.nowFn();

    // Protocol guard FIRST: protect newer-generation data from older clients.
    const remoteManifest = await readJson<RemoteAppManifest>(adapter, paths.manifest);
    this.guardProtocol(remoteManifest, target);

    // Pre-login auth-only fast path when requireAuthForPush is enabled:
    // Dual-read auth (v2 + legacy v1 fallback) without running migration or pulling private shards/attachments before login.
    if (this.requireAuthForPush && !delegate.getCurrentUsername()) {
      if (target.direction !== 'push_only') {
        const dual = await this.migrator.readAuthWithLegacyFallback(adapter, paths.appId);
        if (dual.snapshot && Array.isArray(dual.snapshot.members)) {
          result.pulled_records += Number(await delegate.mergeAuthSnapshot(dual.snapshot)) || 0;
        }
        if (result.pulled_records > 0) await delegate.persistLocalState?.();
      }
      return;
    }

    // Migration / grace-period sweep (also writes manifest when legacy layout is found).
    s.migration = await this.migrator.ensureMigratedOrSweep({
      adapter,
      delegate,
      appId: paths.appId,
      now,
      privacyMode: target.privacy_mode,
    });
    if (s.migration.migrated || s.migration.grace_sweep_merged > 0) {
      result.pulled_records += s.migration.grace_sweep_merged;
      result.meta_updated = result.meta_updated || s.migration.migrated;
    }
    if (target.direction === 'push_only') return;

    // ---- auth (record observed remote canonical hash for self-healing push!) ----
    const authRead = await this.readTracked(adapter, cacheScope, paths.authMembers, force);
    s.remoteAuthObserved = true;
    if (authRead.data) {
      const snap = parseJsonBytes<AuthSnapshot>(authRead.data);
      if (snap && Array.isArray(snap.members)) {
        const remoteAuthCanon = await canonicalAuthSnapshotHash(snap);
        s.remoteAuthExists = true;
        s.remoteAuthHash = remoteAuthCanon;
        s.remoteAuthNotModified = false;
        result.pulled_records += Number(await delegate.mergeAuthSnapshot(snap)) || 0;
        await this.rememberEtag(cacheScope, paths.authMembers, authRead.etag);
        const exported = await delegate.exportAuthSnapshot();
        const localAuthCanon = await canonicalAuthSnapshotHash(exported);
        if (localAuthCanon === remoteAuthCanon) {
          await delegate.setSyncState(`pushed_auth:${cacheScope}`, localAuthCanon);
        }
      }
    } else if (authRead.unchanged) {
      s.remoteAuthExists = true;
      s.remoteAuthNotModified = true;
    } else {
      s.remoteAuthExists = false;
      s.remoteAuthHash = null;
      s.remoteAuthNotModified = false;
    }

    // ---- app settings ----
    if (delegate.mergeAppSettings) {
      const r = await this.readTracked(adapter, cacheScope, paths.appSettings, force);
      const remote = parseJsonBytes<Record<string, unknown>>(r.data);
      if (remote) {
        if (await delegate.mergeAppSettings(remote)) result.pulled_records += 1;
        await this.rememberEtag(cacheScope, paths.appSettings, r.etag);
        const exported = delegate.exportAppSettings ? await delegate.exportAppSettings() : null;
        if (exported && (await stableHash(exported)) === (await stableHash(remote))) {
          await delegate.setSyncState(`pushed_settings:${cacheScope}`, await stableHash(exported));
        }
      }
    }

    // ---- secrets ----
    const keys = delegate.getUnlockedKeys();
    if (delegate.mergeSecrets && keys) {
      const r = await this.readTracked(adapter, cacheScope, paths.secretsEnc, force);
      const env = parseJsonBytes<AesGcmEnvelope>(r.data);
      if (env && typeof env.iv === 'string') {
        try {
          const remote = await decryptJsonWithKey<Record<string, unknown>>(env, base64ToBytes(keys.umkB64));
          if (await delegate.mergeSecrets(remote)) result.pulled_records += 1;
          await this.rememberEtag(cacheScope, paths.secretsEnc, r.etag);
          const exported = delegate.exportSecrets ? await delegate.exportSecrets() : null;
          if (exported && (await stableHash(exported, [])) === (await stableHash(remote, []))) {
            await delegate.setSyncState(`pushed_secrets:${cacheScope}`, await stableHash(exported, []));
          }
        } catch {
          // Undecryptable secrets (other key / corrupted): ignore, never block sync.
        }
      }
    }

    // ---- shards of other devices ----
    const indexRead = await this.readTracked(adapter, cacheScope, paths.indexManifest, force);
    const index = parseJsonBytes<RemoteIndexManifest>(indexRead.data);
    if (index && Array.isArray(index.shards)) {
      const ownName = paths.shardPath('x', delegate.deviceId).split('/').pop() as string;
      const scopes = new Map<string, SyncScopeDescriptor>();
      for (const d of await delegate.listSyncScopes()) scopes.set(d.scopeId, d);

      for (const shardPath of index.shards) {
        if (shardPath.endsWith(`/${ownName}`)) continue;
        const remoteHash = index.shard_hashes?.[shardPath];
        const stateKey = `shard_hash:${cacheScope}:${shardPath}`;
        if (!force && remoteHash && (await this.getState(stateKey)) === remoteHash) continue;

        const r = await this.readTracked(adapter, cacheScope, shardPath, force);
        if (r.unchanged || !r.data) continue;
        const scopeHint = shardPath.split('/').slice(-2, -1)[0];

        // Evaluate non-sensitive outer envelope ACL BEFORE decryption (pairs with simple-account-kit)
        const envHeader = readRemoteShardEnvelopeHeader(r.data);
        if (envHeader && delegate.onRemoteScopeEnvelope) {
          const acl = await delegate.onRemoteScopeEnvelope(envHeader);
          if (acl.changed) result.pulled_records += 1;
          if (acl.skipDecrypt) {
            await this.rememberEtag(cacheScope, shardPath, r.etag);
            if (remoteHash) await delegate.setSyncState(stateKey, remoteHash);
            continue;
          }
        }

        let scopeKey = resolveScopeKey(delegate, scopes.get(scopeHint));
        const curUserLower = delegate.getCurrentUsername()?.trim().toLowerCase() || '';
        let unwrappedKeyB64: string | null = null;
        if (envHeader?.scope === 'shared' && curUserLower && envHeader.key_envelopes?.[curUserLower] && keys?.privateKey) {
          try {
            unwrappedKeyB64 = await unwrapKeyWithRsaPrivate(envHeader.key_envelopes[curUserLower], keys.privateKey);
            scopeKey = unwrappedKeyB64;
          } catch {
            // Fall back to known scope key if unwrap fails
          }
        }

        let shard;
        try {
          shard = await decodeShardFile(r.data, scopeKey);
        } catch {
          continue; // cannot decrypt yet (e.g. awaiting login / key share) - retry next round
        }
        if (!shard) continue;
        if (unwrappedKeyB64 && delegate.onScopeSharedKeyUnwrapped) {
          await delegate.onScopeSharedKeyUnwrapped(shard.scope_id, unwrappedKeyB64, envHeader?.sharing_updated_at);
        }
        const merged = await delegate.mergeScopeShard(shard);
        result.pulled_records += Number(merged) || 0;
        await this.rememberEtag(cacheScope, shardPath, r.etag);
        await delegate.setSyncState(stateKey, remoteHash ?? shard.content_hash);
      }
      if (indexRead.etag) await this.rememberEtag(cacheScope, paths.indexManifest, indexRead.etag);
    }

    // ---- missing attachments ----
    if (target.sync_attachments && index?.attachments && delegate.hasLocalAttachment && delegate.writeLocalAttachment) {
      for (const [attId, att] of Object.entries(index.attachments)) {
        if (await delegate.hasLocalAttachment(att.rel_path)) continue;
        let bytes = await adapter.getFile(paths.vaultPath(att.rel_path, att.encrypted));
        if (!bytes) continue;
        if (att.encrypted || isChunkedEncryptedBinary(bytes)) {
          if (!keys) continue;
          try {
            bytes = await decryptChunkedBinary(bytes, keys.umkB64);
          } catch {
            continue;
          }
        }
        const desc: SyncAttachmentDescriptor = { attId: att.att_id || attId, relPath: att.rel_path, sha256: att.sha256, size: att.size };
        await delegate.writeLocalAttachment(desc, bytes);
        result.downloaded_files++;
      }
    }

    if (result.pulled_records > 0 || result.downloaded_files > 0) await delegate.persistLocalState?.();
  }

  private guardProtocol(manifest: RemoteAppManifest | null, target: SyncTargetConfig): void {
    // Only enforce v2 protocol guard on v2 manifests; legacy v1 manifests sitting in-place at `<appId>/manifest.json`
    // (which may have min_compatible_client_protocol=99 set by earlier migrations) are handled by SimpleSyncMigrator.
    const isV2 =
      !!manifest &&
      (manifest.schema === 'simple_sync_manifest_v2' ||
        (typeof manifest.layout_version === 'number' && manifest.layout_version >= SIMPLE_SYNC_LAYOUT_VERSION));
    if (isV2 && typeof manifest.min_compatible_client_protocol === 'number' && manifest.min_compatible_client_protocol > SIMPLE_SYNC_PROTOCOL_VERSION) {
      throw new SyncError({
        code: 'PROTOCOL_INCOMPATIBLE',
        message: `[${target.name}] 云端数据协议版本较新（需要客户端协议 ≥ ${manifest.min_compatible_client_protocol}），请先升级本应用后再同步`,
        targetName: target.name,
      });
    }
  }

  // ============================================================
  // Push (dirty-only)
  // ============================================================

  private async push(s: TargetSession, options: SyncRunOptions): Promise<void> {
    const { adapter, paths, target, result, cacheScope } = s;
    const delegate = this.delegate;
    const force = Boolean(options.force);
    const now = this.nowFn();
    if (target.direction === 'pull_only') return;

    // Pre-login push guard:
    // - When `requireAuthForPush` is enabled, block ALL pushes while unauthenticated.
    // - By default (`!allowUnauthenticatedPush`), NEVER overwrite cloud `auth_members` while unauthenticated!
    const auth = await delegate.exportAuthSnapshot();
    const isUnauthenticated = !delegate.getCurrentUsername();
    if (this.requireAuthForPush && isUnauthenticated) return;

    // Re-read right before writing to minimise lost-update windows with other devices.
    const remoteManifest = await readJson<RemoteAppManifest>(adapter, paths.manifest);
    this.guardProtocol(remoteManifest, target);
    const existingIndex = await readJson<RemoteIndexManifest>(adapter, paths.indexManifest);
    const index: RemoteIndexManifest = existingIndex && Array.isArray(existingIndex.shards)
      ? { ...existingIndex, shard_hashes: { ...(existingIndex.shard_hashes ?? {}) }, attachments: { ...(existingIndex.attachments ?? {}) }, shards: [...existingIndex.shards] }
      : emptyIndex(paths.appId, now);
    let indexDirty = !existingIndex;
    let metaDirty = !remoteManifest;
    const keys = delegate.getUnlockedKeys();
    const e2ee = target.privacy_mode === 'full_e2ee';
    let uploadOps = 0;
    const maybeThrottle = async () => {
      if (uploadOps > 0 && this.uploadThrottleMs > 0) {
        await new Promise((r) => setTimeout(r, this.uploadThrottleMs));
      }
      uploadOps++;
    };

    // ---- auth (self-healing: always push when authenticated AND remote is missing or remote canonical hash differs!) ----
    const canPushAuth = this.allowUnauthenticatedPush || !isUnauthenticated;
    if (canPushAuth && auth && Array.isArray(auth.members)) {
      const localAuthCanon = await canonicalAuthSnapshotHash(auth);
      const cachedAuth = await this.getState(`pushed_auth:${cacheScope}`);
      const remoteDiffers = s.remoteAuthObserved
        ? !s.remoteAuthExists ||
          (s.remoteAuthHash !== null && s.remoteAuthHash !== localAuthCanon) ||
          (s.remoteAuthNotModified && cachedAuth !== localAuthCanon)
        : false;
      if (force || remoteDiffers || cachedAuth !== localAuthCanon) {
        await maybeThrottle();
        await writeJson(adapter, paths.authMembers, { ...auth, schema: 'simple_sync_auth_v2' });
        await delegate.setSyncState(`pushed_auth:${cacheScope}`, localAuthCanon);
        s.remoteAuthExists = true;
        s.remoteAuthHash = localAuthCanon;
        result.pushed_records += 1;
        metaDirty = true;
      }
    }

    // ---- app settings ----
    if (delegate.exportAppSettings) {
      const settings = await delegate.exportAppSettings();
      if (settings) {
        const h = await stableHash(settings);
        if (force || (await this.getState(`pushed_settings:${cacheScope}`)) !== h) {
          await maybeThrottle();
          await writeJson(adapter, paths.appSettings, settings);
          await delegate.setSyncState(`pushed_settings:${cacheScope}`, h);
          result.pushed_records += 1;
          metaDirty = true;
        }
      }
    }

    // ---- secrets (always encrypted with the user's master key) ----
    if (delegate.exportSecrets && keys) {
      const secrets = await delegate.exportSecrets();
      if (secrets) {
        const h = await stableHash(secrets, []);
        if (force || (await this.getState(`pushed_secrets:${cacheScope}`)) !== h) {
          await maybeThrottle();
          const env = await encryptJsonWithKey(secrets, base64ToBytes(keys.umkB64));
          await writeJson(adapter, paths.secretsEnc, env);
          await delegate.setSyncState(`pushed_secrets:${cacheScope}`, h);
          result.pushed_records += 1;
          metaDirty = true;
        }
      }
    }

    // ---- business shards: only changed content_hash ----
    const activeOwnShardPaths = new Set<string>();
    for (const desc of await delegate.listSyncScopes()) {
      const shard = await delegate.exportScopeShard(desc.scopeId);
      if (!shard) continue;
      const shardPath = paths.shardPath(shard.scope_id, shard.device_id);
      activeOwnShardPaths.add(shardPath);
      const stateKey = `pushed_hash:${cacheScope}:${desc.scopeId}`;
      const unchanged =
        !force &&
        !desc.pendingPush &&
        (await this.getState(stateKey)) === shard.content_hash &&
        index.shard_hashes[shardPath] === shard.content_hash;
      if (unchanged) continue;

      let key: string | null = null;
      if (e2ee) {
        key = resolveScopeKey(delegate, desc);
        if (!key) {
          throw new SyncError({ code: 'AUTH_FAILED', message: `[${target.name}] 全端到端加密模式需要先登录解锁密钥`, targetName: target.name });
        }
      }

      let envelopeHeader: RemoteScopeEnvelopeHeader | undefined;
      if (desc.ownerUsername || desc.visibility || desc.keyEnvelopes || desc.sharingUpdatedAt || desc.isArchived) {
        let keyEnvelopes = desc.keyEnvelopes;
        if (!keyEnvelopes && desc.visibility === 'shared' && desc.sharedKeyB64 && desc.memberPublicKeys) {
          keyEnvelopes = {};
          for (const [u, pub] of Object.entries(desc.memberPublicKeys)) {
            if (!u || !pub) continue;
            keyEnvelopes[u.trim().toLowerCase()] = await wrapKeyWithRsaPublic(desc.sharedKeyB64, pub);
          }
        }
        envelopeHeader = {
          book_uuid: desc.scopeId,
          book_name: desc.name,
          scope: desc.visibility ?? 'private',
          owner_username: desc.ownerUsername ?? delegate.getCurrentUsername() ?? '',
          updated_at: shard.updated_at,
          sharing_updated_at: desc.sharingUpdatedAt,
          book_updated_at: desc.updatedAt,
          is_archived: Boolean(desc.isArchived),
          ...(keyEnvelopes ? { key_envelopes: keyEnvelopes } : {}),
        };
      }

      await maybeThrottle();
      await writeBytes(adapter, shardPath, await encodeShardFile(shard, key, envelopeHeader), 'application/json');
      if (!index.shards.includes(shardPath)) index.shards.push(shardPath);
      index.shard_hashes[shardPath] = shard.content_hash;
      await delegate.setSyncState(stateKey, shard.content_hash);
      if (desc.pendingPush && delegate.clearScopePendingPush) {
        await delegate.clearScopePendingPush(desc.scopeId);
      }
      indexDirty = true;
      metaDirty = true;
      result.pushed_records += 1;
    }

    // ---- GC obsolete own-device shards when scopes were deleted/archived locally ----
    if (this.gcSupersededShards) {
      const ownSuffix = `/${paths.shardPath('x', delegate.deviceId).split('/').pop() as string}`;
      const obsolete = index.shards.filter((p) => p.endsWith(ownSuffix) && !activeOwnShardPaths.has(p));
      for (const stalePath of obsolete) {
        try {
          await adapter.deleteFile(stalePath);
        } catch {
          // non-fatal GC cleanup
        }
        index.shards = index.shards.filter((p) => p !== stalePath);
        delete index.shard_hashes[stalePath];
        indexDirty = true;
        metaDirty = true;
      }
    }

    // ---- attachments: MOVE on path change, upload when new/changed ----
    if (target.sync_attachments && delegate.listAttachments) {
      for (const att of await delegate.listAttachments()) {
        const prev = index.attachments[att.attId];
        const encrypted = e2ee;
        if (!force && prev && prev.sha256 === att.sha256 && prev.rel_path === att.relPath && prev.encrypted === encrypted) continue;

        const newPath = paths.vaultPath(att.relPath, encrypted);
        let handled = false;
        if (!force && prev && prev.sha256 === att.sha256 && prev.encrypted === encrypted && prev.rel_path !== att.relPath && adapter.moveFile) {
          const oldPath = paths.vaultPath(prev.rel_path, prev.encrypted);
          const dir = dirnameOf(newPath);
          if (dir) await adapter.ensureDir(dir);
          try {
            handled = await adapter.moveFile(oldPath, newPath);
          } catch (e) {
            if (e instanceof SyncError && (e.code === 'RATE_LIMITED' || e.code === 'NETWORK_ERROR')) throw e;
            handled = false;
          }
        }
        if (!handled) {
          const local = delegate.readLocalAttachment ? await delegate.readLocalAttachment(att.relPath) : null;
          if (!local) continue;
          let data = local;
          if (encrypted) {
            if (!keys) {
              throw new SyncError({ code: 'AUTH_FAILED', message: `[${target.name}] 附件加密需要先登录解锁密钥`, targetName: target.name });
            }
            data = await encryptChunkedBinary(local, keys.umkB64);
          }
          await maybeThrottle();
          await writeBytes(adapter, newPath, data, 'application/octet-stream');
          result.uploaded_files++;
        }
        const entry: SyncAttachmentIndexEntry = {
          att_id: att.attId,
          rel_path: att.relPath,
          sha256: att.sha256,
          encrypted,
          size: att.size ?? 0,
          updated_at: isoNow(now),
        };
        index.attachments[att.attId] = entry;
        indexDirty = true;
        metaDirty = true;
      }
    }

    // ---- daily compressed snapshot ----
    if (target.sync_snapshots && delegate.createCompressedSnapshot) {
      const day = isoNow(now).slice(0, 10);
      const stateKey = `snapshot_day:${cacheScope}`;
      if (force || (await this.getState(stateKey)) !== day) {
        const snap = await delegate.createCompressedSnapshot();
        if (snap) {
          let data = snap;
          if (e2ee) {
            if (!keys) {
              throw new SyncError({ code: 'AUTH_FAILED', message: `[${target.name}] 快照加密需要先登录解锁密钥`, targetName: target.name });
            }
            data = await encryptChunkedBinary(snap, keys.umkB64);
          }
          await writeBytes(adapter, paths.snapshotPath(day, delegate.dbSchemaVersion ?? 1), data, 'application/gzip');
          result.uploaded_files++;
          metaDirty = true;
        }
        await delegate.setSyncState(stateKey, day);
      }
    }

    // ---- meta: index -> manifest -> registry (only when something changed) ----
    if (!metaDirty && !indexDirty) return;
    if (indexDirty) {
      index.updated_at = isoNow(now);
      await writeJson(adapter, paths.indexManifest, index);
    }
    const isRemoteV2 =
      !!remoteManifest &&
      (remoteManifest.schema === 'simple_sync_manifest_v2' ||
        (typeof remoteManifest.layout_version === 'number' && remoteManifest.layout_version >= SIMPLE_SYNC_LAYOUT_VERSION));
    const manifest: RemoteAppManifest = {
      schema: 'simple_sync_manifest_v2',
      app_id: paths.appId,
      app_name: delegate.appName,
      app_version: delegate.appVersion,
      layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
      protocol_version: SIMPLE_SYNC_PROTOCOL_VERSION,
      min_compatible_client_protocol: Math.max(
        isRemoteV2 ? (remoteManifest?.min_compatible_client_protocol ?? 0) : 0,
        SIMPLE_SYNC_MIN_COMPATIBLE_PROTOCOL,
      ),
      db_schema_version: delegate.dbSchemaVersion,
      privacy_mode: target.privacy_mode,
      last_device_id: delegate.deviceId,
      updated_at: isoNow(now),
      ...(remoteManifest?.migration ? { migration: remoteManifest.migration } : {}),
    };
    await writeJson(adapter, paths.manifest, manifest);
    await updateRegistry(
      adapter,
      {
        app_id: paths.appId,
        app_name: delegate.appName,
        layout_version: SIMPLE_SYNC_LAYOUT_VERSION,
        updated_at: isoNow(now),
        migrated_from: remoteManifest?.migration?.from_layout !== 'none' ? remoteManifest?.migration?.from_layout : undefined,
      },
      now,
    );
    result.meta_updated = true;
  }
}

// keep helpers referenced for tree-shaking friendly re-use
void normalizeAppId;
void sha256Hex;
void utf8Decode;
void utf8Encode;
