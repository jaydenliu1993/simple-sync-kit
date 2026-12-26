'use strict';

var core_cjs = require('./core.cjs');
var fs = require('fs');
var path = require('path');
var zlib = require('zlib');

function _interopDefault (e) { return e && e.__esModule ? e : { default: e }; }

var path__default = /*#__PURE__*/_interopDefault(path);

// packages/node/src/index.ts

// packages/node/src/directFetch.ts
var RETRY_STATUSES = /* @__PURE__ */ new Set([502, 503, 504]);
function hostnameOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return null;
  }
}
function isDomesticDirectHost(url) {
  const host = hostnameOf(url);
  if (!host) return false;
  if (host === "jianguoyun.com" || host.endsWith(".jianguoyun.com")) return true;
  if (host === "localhost" || host === "127.0.0.1") return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m) {
    const second = Number(m[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}
var defaultFetch = (url, init) => globalThis.fetch(url, init);
function createDirectChinaWebDavFetch(options = {}) {
  const directFetch = options.directFetch ?? defaultFetch;
  const proxyFetch = options.proxyFetch ?? defaultFetch;
  const bypass = options.directBypassProxy !== false;
  return async (url, init) => {
    const domestic = bypass && isDomesticDirectHost(url);
    if (domestic) {
      try {
        return await directFetch(url, init);
      } catch {
        return proxyFetch(url, init);
      }
    }
    const res = await proxyFetch(url, init);
    if (bypass && RETRY_STATUSES.has(res.status) && isDomesticDirectHost(url)) {
      try {
        return await directFetch(url, init);
      } catch {
        return res;
      }
    }
    return res;
  };
}
function toSyncError(e, action, targetName) {
  if (e instanceof core_cjs.SyncError) return e;
  const err = e;
  const code = err?.code;
  if (code === "ENOENT") {
    return new core_cjs.SyncError({ code: "NOT_FOUND", message: `${action}\uFF1A\u8DEF\u5F84\u4E0D\u5B58\u5728`, targetName });
  }
  if (code === "EACCES" || code === "EPERM") {
    return new core_cjs.SyncError({ code: "FORBIDDEN", message: `${action}\uFF1A\u6CA1\u6709\u8BBF\u95EE\u6743\u9650`, detail: code, targetName });
  }
  if (code === "ENOSPC") {
    return new core_cjs.SyncError({ code: "QUOTA_EXCEEDED", message: `${action}\uFF1A\u78C1\u76D8\u7A7A\u95F4\u4E0D\u8DB3`, detail: code, targetName });
  }
  return new core_cjs.SyncError({
    code: "UNKNOWN",
    message: `${action}\uFF1A${err?.message ?? String(e)}`,
    detail: code,
    targetName
  });
}
function etagOf(st) {
  return `W/"${st.size}-${Math.floor(st.mtimeMs)}"`;
}
var LocalDirAdapter = class {
  targetId;
  targetType = "local_dir";
  rootDir;
  targetName;
  constructor(rootDir, options = {}) {
    if (!rootDir || !rootDir.trim()) {
      throw new core_cjs.SyncError({ code: "INVALID_CONFIG", message: "\u672C\u5730\u76EE\u5F55\u8DEF\u5F84\u4E0D\u80FD\u4E3A\u7A7A", targetName: options.targetName });
    }
    this.rootDir = path__default.default.resolve(rootDir.trim());
    this.targetId = options.targetId ?? "local_dir";
    this.targetName = options.targetName;
  }
  /** Resolve a relative path inside rootDir, rejecting any traversal outside it. */
  resolveSafe(relPath) {
    const normalized = (relPath ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
    const abs = path__default.default.resolve(this.rootDir, normalized);
    const rel = path__default.default.relative(this.rootDir, abs);
    if (rel.startsWith("..") || path__default.default.isAbsolute(rel)) {
      throw new core_cjs.SyncError({
        code: "INVALID_CONFIG",
        message: `\u975E\u6CD5\u8DEF\u5F84\uFF08\u8D8A\u51FA\u540C\u6B65\u6839\u76EE\u5F55\uFF09\uFF1A${relPath}`,
        targetName: this.targetName
      });
    }
    return abs;
  }
  toRel(abs) {
    return path__default.default.relative(this.rootDir, abs).split(path__default.default.sep).join("/");
  }
  async testConnection() {
    const start = Date.now();
    try {
      if (!fs.existsSync(this.rootDir) || !fs.statSync(this.rootDir).isDirectory()) {
        return { ok: false, latency_ms: Date.now() - start, message: "\u672C\u5730\u76EE\u5F55\u4E0D\u5B58\u5728", error_code: "NOT_FOUND" };
      }
      const probe = path__default.default.join(this.rootDir, `.tmp_probe_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      fs.writeFileSync(probe, "ok");
      const back = fs.readFileSync(probe, "utf8");
      fs.unlinkSync(probe);
      if (back !== "ok") {
        return { ok: false, latency_ms: Date.now() - start, message: "\u672C\u5730\u76EE\u5F55\u8BFB\u5199\u6821\u9A8C\u5931\u8D25", error_code: "UNKNOWN" };
      }
      return { ok: true, latency_ms: Date.now() - start, message: "\u672C\u5730\u76EE\u5F55\u8FDE\u63A5\u6B63\u5E38" };
    } catch (e) {
      const err = toSyncError(e, "\u672C\u5730\u76EE\u5F55\u6D4B\u8BD5", this.targetName);
      return { ok: false, latency_ms: Date.now() - start, message: err.message, error_code: err.code };
    }
  }
  async ensureDir(relDir) {
    try {
      fs.mkdirSync(this.resolveSafe(relDir), { recursive: true });
    } catch (e) {
      throw toSyncError(e, "\u521B\u5EFA\u76EE\u5F55\u5931\u8D25", this.targetName);
    }
  }
  async getFile(relPath) {
    const abs = this.resolveSafe(relPath);
    try {
      const buf = fs.readFileSync(abs);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (e) {
      const code = e?.code;
      if (code === "ENOENT" || code === "EISDIR") return null;
      throw toSyncError(e, "\u8BFB\u53D6\u6587\u4EF6\u5931\u8D25", this.targetName);
    }
  }
  async getFileConditional(relPath, ifNoneMatch) {
    const abs = this.resolveSafe(relPath);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) return { data: null };
      const etag = etagOf(st);
      if (ifNoneMatch && ifNoneMatch === etag) {
        return { data: null, etag, notModified: true };
      }
      const buf = fs.readFileSync(abs);
      return { data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), etag };
    } catch (e) {
      if (e?.code === "ENOENT") return { data: null };
      throw toSyncError(e, "\u8BFB\u53D6\u6587\u4EF6\u5931\u8D25", this.targetName);
    }
  }
  async putFile(relPath, data, _contentType) {
    const abs = this.resolveSafe(relPath);
    const tmp = path__default.default.join(path__default.default.dirname(abs), `.tmp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
    try {
      fs.mkdirSync(path__default.default.dirname(abs), { recursive: true });
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, abs);
      return { etag: etagOf(fs.statSync(abs)) };
    } catch (e) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
      }
      throw toSyncError(e, "\u5199\u5165\u6587\u4EF6\u5931\u8D25", this.targetName);
    }
  }
  async deleteFile(relPath) {
    const abs = this.resolveSafe(relPath);
    try {
      fs.unlinkSync(abs);
    } catch (e) {
      if (e?.code === "ENOENT") return;
      throw toSyncError(e, "\u5220\u9664\u6587\u4EF6\u5931\u8D25", this.targetName);
    }
  }
  async deleteDir(relDir) {
    const abs = this.resolveSafe(relDir);
    if (abs === this.rootDir) return;
    try {
      fs.rmdirSync(abs);
    } catch (e) {
      const code = e?.code;
      if (code === "ENOENT" || code === "ENOTEMPTY" || code === "EEXIST") return;
      throw toSyncError(e, "\u5220\u9664\u7A7A\u76EE\u5F55\u5931\u8D25", this.targetName);
    }
  }
  async moveFile(fromRelPath, toRelPath) {
    const from = this.resolveSafe(fromRelPath);
    const to = this.resolveSafe(toRelPath);
    if (!fs.existsSync(from)) return false;
    try {
      fs.mkdirSync(path__default.default.dirname(to), { recursive: true });
      fs.renameSync(from, to);
      return true;
    } catch (e) {
      throw toSyncError(e, "\u79FB\u52A8\u6587\u4EF6\u5931\u8D25", this.targetName);
    }
  }
  async listFiles(relDir = "") {
    const start = this.resolveSafe(relDir);
    const out = [];
    const walk = (dir) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        if (e?.code === "ENOENT") return;
        throw toSyncError(e, "\u5217\u51FA\u76EE\u5F55\u5931\u8D25", this.targetName);
      }
      for (const ent of entries) {
        if (ent.name.startsWith(".tmp_")) continue;
        const full = path__default.default.join(dir, ent.name);
        if (ent.isDirectory()) {
          out.push({ path: this.toRel(full), isDir: true });
          walk(full);
        } else if (ent.isFile()) {
          const st = fs.statSync(full);
          out.push({
            path: this.toRel(full),
            isDir: false,
            etag: etagOf(st),
            size: st.size,
            lastModified: st.mtime.toISOString()
          });
        }
      }
    };
    walk(start);
    return out;
  }
};
function compressGzip(data) {
  const out = zlib.gzipSync(data);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}
function decompressGzip(data) {
  const out = zlib.gunzipSync(data);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

// packages/node/src/index.ts
function createNodeStorageAdapter(target, options = {}) {
  const effectiveTarget = options.appId ? core_cjs.normalizeTargetRootForApp(target, options.appId) : target;
  if (effectiveTarget.type === "local_dir") {
    const dir = effectiveTarget.local_dir?.trim();
    if (!dir) {
      throw new core_cjs.SyncError({
        code: "INVALID_CONFIG",
        message: `${effectiveTarget.name ? `[${effectiveTarget.name}] ` : ""}Local directory path is not configured`,
        targetName: effectiveTarget.name
      });
    }
    return new LocalDirAdapter(dir, { targetId: effectiveTarget.id, targetName: effectiveTarget.name });
  }
  const { directFetch, fetchFn, ...coreOptions } = options;
  const fetchImpl = fetchFn ?? createDirectChinaWebDavFetch(directFetch);
  return core_cjs.createCoreStorageAdapter(effectiveTarget, fetchImpl, coreOptions);
}

Object.defineProperty(exports, "SIMPLE_SYNC_KIT_VERSION", {
  enumerable: true,
  get: function () { return core_cjs.SIMPLE_SYNC_KIT_VERSION; }
});
exports.LocalDirAdapter = LocalDirAdapter;
exports.compressGzip = compressGzip;
exports.createDirectChinaWebDavFetch = createDirectChinaWebDavFetch;
exports.createNodeStorageAdapter = createNodeStorageAdapter;
exports.decompressGzip = decompressGzip;
exports.isDomesticDirectHost = isDomesticDirectHost;
