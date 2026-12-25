/**
 * Test-only helpers: an in-memory "host application" implementing ISyncAppDelegate with
 * last-writer-wins records, auth members, attachments and optional E2EE keys, plus a tiny
 * fake WebDAV origin used for end-to-end interop through the real WebDavAdapter / Cloudflare proxy.
 */
import {
  base64ToBytes,
  sha256Hex,
  type AuthSnapshot,
  type ISyncAppDelegate,
  type SyncAttachmentDescriptor,
  type SyncScopeDescriptor,
  type SyncScopeShard,
  type SyncTargetConfig,
  type UnlockedUserKeys,
} from '@simple-sync-kit/core';

export interface Rec {
  v: string;
  ts: string;
}

async function hashJson(value: unknown): Promise<string> {
  const canon = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(canon);
    if (x && typeof x === 'object') {
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(x as object).sort()) o[k] = canon((x as Record<string, unknown>)[k]);
      return o;
    }
    return x;
  };
  return sha256Hex(JSON.stringify(canon(value)));
}

export class FakeApp implements ISyncAppDelegate {
  readonly appName: string;
  readonly appVersion = '1.4.0';
  readonly dbSchemaVersion = 4;
  readonly state = new Map<string, string>();
  readonly members = new Map<string, Record<string, unknown>>();
  readonly records = new Map<string, Map<string, Rec>>();
  readonly attachments = new Map<string, { bytes: Uint8Array; attId: string; sha256: string }>();
  settings: Record<string, unknown> = {};
  keys: UnlockedUserKeys | null = null;
  username: string | null = null;
  legacyMerges: string[] = [];
  persisted = 0;

  constructor(
    public readonly appId: string,
    public readonly deviceId: string,
  ) {
    this.appName = appId;
  }

  // ---- helpers for tests ----
  put(scope: string, id: string, v: string, ts: string): void {
    if (!this.records.has(scope)) this.records.set(scope, new Map());
    this.records.get(scope)!.set(id, { v, ts });
  }

  snapshotRecords(): Record<string, Record<string, Rec>> {
    const out: Record<string, Record<string, Rec>> = {};
    for (const [scope, m] of [...this.records.entries()].sort()) {
      out[scope] = Object.fromEntries([...m.entries()].sort());
    }
    return out;
  }

  async addAttachment(attId: string, relPath: string, bytes: Uint8Array): Promise<void> {
    this.attachments.set(relPath, { bytes, attId, sha256: await sha256Hex(bytes) });
  }

  // ---- ISyncAppDelegate ----
  getCurrentUsername(): string | null {
    return this.username;
  }
  getUnlockedKeys(): UnlockedUserKeys | null {
    return this.keys;
  }
  getSyncState(key: string): string | null {
    return this.state.get(key) ?? null;
  }
  setSyncState(key: string, value: string): void {
    this.state.set(key, value);
  }

  exportAuthSnapshot(): AuthSnapshot {
    const members = [...this.members.values()].sort((a, b) => String(a.username).localeCompare(String(b.username)));
    return { updated_at: members.map((m) => String(m.updated_at ?? '')).sort().pop() ?? '', members };
  }
  mergeAuthSnapshot(remote: AuthSnapshot): number {
    let n = 0;
    for (const m of remote.members) {
      const name = String(m.username);
      const cur = this.members.get(name);
      if (!cur || String(m.updated_at ?? '') > String(cur.updated_at ?? '')) {
        this.members.set(name, { ...m });
        n++;
      }
    }
    return n;
  }

  listSyncScopes(): SyncScopeDescriptor[] {
    return [...this.records.keys()].sort().map((scopeId) => ({ scopeId }));
  }
  async exportScopeShard(scopeId: string): Promise<SyncScopeShard | null> {
    const m = this.records.get(scopeId);
    if (!m) return null;
    const payload = { records: Object.fromEntries([...m.entries()].sort()) };
    return { scope_id: scopeId, device_id: this.deviceId, content_hash: await hashJson(payload), updated_at: '2026-12-26T00:00:00.000Z', payload };
  }
  mergeScopeShard(shard: SyncScopeShard): number {
    return this.mergeRecords(shard.scope_id, (shard.payload as { records?: Record<string, Rec> })?.records ?? {});
  }
  mergeLegacyShard(params: { fromLayout: string; legacyPath: string; rawPayload: unknown; unwrappedSharedKeyB64?: string }): number {
    this.legacyMerges.push(params.legacyPath);
    const p = params.rawPayload as { scope?: string; records?: Record<string, Rec> } | null;
    return this.mergeRecords(p?.scope ?? 'default', p?.records ?? {});
  }
  private mergeRecords(scope: string, incoming: Record<string, Rec>): number {
    if (!this.records.has(scope)) this.records.set(scope, new Map());
    const mine = this.records.get(scope)!;
    let n = 0;
    for (const [id, r] of Object.entries(incoming)) {
      const cur = mine.get(id);
      if (!cur || r.ts > cur.ts) {
        mine.set(id, { v: r.v, ts: r.ts });
        n++;
      }
    }
    return n;
  }

  exportAppSettings(): Record<string, unknown> | null {
    return Object.keys(this.settings).length ? { ...this.settings } : null;
  }
  mergeAppSettings(remote: Record<string, unknown>): boolean {
    const before = JSON.stringify(this.settings);
    this.settings = { ...remote, ...this.settings };
    return JSON.stringify(this.settings) !== before;
  }

  listAttachments(): SyncAttachmentDescriptor[] {
    return [...this.attachments.entries()].map(([relPath, a]) => ({ attId: a.attId, relPath, sha256: a.sha256, size: a.bytes.length }));
  }
  hasLocalAttachment(relPath: string): boolean {
    return this.attachments.has(relPath);
  }
  readLocalAttachment(relPath: string): Uint8Array | null {
    return this.attachments.get(relPath)?.bytes ?? null;
  }
  writeLocalAttachment(att: SyncAttachmentDescriptor, bytes: Uint8Array): void {
    // host semantics: an attachment is identified by attId, a new relPath means it was renamed upstream
    for (const [rel, a] of [...this.attachments]) if (a.attId === att.attId && rel !== att.relPath) this.attachments.delete(rel);
    this.attachments.set(att.relPath, { bytes, attId: att.attId, sha256: att.sha256 });
  }
  persistLocalState(): void {
    this.persisted++;
  }

  unlockWith(keys: UnlockedUserKeys, username: string): void {
    this.keys = keys;
    this.username = username;
  }

  umkBytes(): Uint8Array {
    return base64ToBytes(this.keys!.umkB64);
  }
}

export function mkTarget(id: string, over: Partial<SyncTargetConfig> = {}): SyncTargetConfig {
  return {
    id,
    name: id,
    type: 'webdav',
    enabled: true,
    include_in_sync_all: true,
    direction: 'bidirectional',
    privacy_mode: 'plain_vault_enc_auth',
    sync_attachments: true,
    ...over,
  };
}

// ============================================================
// Minimal fake WebDAV origin (GET/PUT/DELETE/MKCOL/MOVE/PROPFIND)
// ============================================================

export class FakeDavServer {
  readonly files = new Map<string, Uint8Array>();
  readonly dirs = new Set<string>(['']);
  readonly log: string[] = [];
  private counter = 0;
  private readonly etags = new Map<string, string>();

  constructor(private readonly baseUrl: string) {}

  private rel(url: string): string {
    const u = new URL(url);
    const base = new URL(this.baseUrl).pathname.replace(/\/+$/, '');
    const p = decodeURIComponent(u.pathname);
    return (p.startsWith(base) ? p.slice(base.length) : p).replace(/^\/+|\/+$/g, '');
  }

  handler = async (req: Request): Promise<Response> => {
    const method = req.method.toUpperCase();
    const rel = this.rel(req.url);
    this.log.push(`${method} ${rel}`);
    switch (method) {
      case 'GET': {
        const data = this.files.get(rel);
        if (!data) return new Response('not found', { status: 404 });
        const etag = this.etags.get(rel)!;
        if (req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
        return new Response(data.slice(), { status: 200, headers: { ETag: etag } });
      }
      case 'PUT': {
        const data = new Uint8Array(await req.arrayBuffer());
        this.files.set(rel, data);
        const etag = `"d${++this.counter}"`;
        this.etags.set(rel, etag);
        return new Response(null, { status: 201, headers: { ETag: etag } });
      }
      case 'DELETE':
        this.files.delete(rel);
        return new Response(null, { status: 204 });
      case 'MKCOL':
        if (this.dirs.has(rel)) return new Response('exists', { status: 405 });
        this.dirs.add(rel);
        return new Response(null, { status: 201 });
      case 'MOVE': {
        const dest = this.rel(req.headers.get('destination') ?? '');
        const data = this.files.get(rel);
        if (!data) return new Response('nf', { status: 404 });
        this.files.delete(rel);
        this.files.set(dest, data);
        this.etags.set(dest, `"d${++this.counter}"`);
        return new Response(null, { status: 201 });
      }
      case 'PROPFIND':
        return new Response('<d:multistatus xmlns:d="DAV:"></d:multistatus>', { status: 207 });
      default:
        return new Response('nope', { status: 405 });
    }
  };

  /** FetchLike that talks directly to this server. */
  fetchLike = (url: string, init?: RequestInit): Promise<Response> => this.handler(new Request(url, init));
}
