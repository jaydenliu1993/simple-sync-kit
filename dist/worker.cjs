'use strict';

// packages/worker/src/proxy.ts
var DEFAULT_UPSTREAM_ORIGIN = "https://dav.jianguoyun.com";
var DEFAULT_PATH_PREFIX = "/dav/";
var DEFAULT_USER_AGENT = "SimpleSyncKit-WebDAV/1.0";
var ALLOWED_METHODS = ["GET", "HEAD", "PUT", "DELETE", "PROPFIND", "MKCOL", "MOVE", "OPTIONS"];
var FORWARD_REQUEST_HEADERS = [
  "authorization",
  "content-type",
  "content-length",
  "cache-control",
  "depth",
  "overwrite",
  "if-none-match",
  "if-match",
  "range",
  "accept",
  "accept-encoding"
];
var CORS_ALLOW_HEADERS = "Authorization, Content-Type, Cache-Control, Depth, Destination, Overwrite, If-None-Match, If-Match";
var CORS_EXPOSE_HEADERS = "ETag, Content-Length, Last-Modified";
function normalizePrefix(prefix) {
  let p = prefix.startsWith("/") ? prefix : `/${prefix}`;
  if (!p.endsWith("/")) p += "/";
  return p;
}
function normalizeOrigin(origin) {
  const u = new URL(origin);
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("Invalid upstream origin protocol");
  }
  return u.origin;
}
function buildRoutes(options) {
  const routes = [
    {
      prefix: normalizePrefix(options.pathPrefix ?? DEFAULT_PATH_PREFIX),
      origin: normalizeOrigin(options.upstreamOrigin ?? DEFAULT_UPSTREAM_ORIGIN)
    }
  ];
  for (const [prefix, origin] of Object.entries(options.extraUpstreamRoutes ?? {})) {
    routes.push({ prefix: normalizePrefix(prefix), origin: normalizeOrigin(origin) });
  }
  return routes.sort((a, b) => b.prefix.length - a.prefix.length);
}
function matchRoute(routes, pathname) {
  return routes.find((r) => pathname.startsWith(r.prefix) || pathname === r.prefix.slice(0, -1));
}
function hasUnsafePath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return true;
  return decoded.split("/").some((seg) => seg === ".." || seg === ".");
}
function resolveAllowOrigin(allowed, requestOrigin) {
  if (allowed === void 0 || allowed === "*") return "*";
  const list = Array.isArray(allowed) ? allowed : [allowed];
  if (list.includes("*")) return "*";
  if (requestOrigin && list.includes(requestOrigin)) return requestOrigin;
  return list[0] ?? "*";
}
function corsHeaders(options, request) {
  const h = new Headers();
  const allowOrigin = resolveAllowOrigin(options.allowedOrigins, request.headers.get("origin"));
  h.set("Access-Control-Allow-Origin", allowOrigin);
  if (allowOrigin !== "*") h.append("Vary", "Origin");
  h.set("Access-Control-Allow-Methods", ALLOWED_METHODS.join(", "));
  h.set("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
  h.set("Access-Control-Expose-Headers", CORS_EXPOSE_HEADERS);
  h.set("Access-Control-Max-Age", "86400");
  return h;
}
function errorResponse(status, message, cors, extra) {
  const h = new Headers(cors);
  h.set("Content-Type", "text/plain; charset=utf-8");
  h.set("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(extra ?? {})) h.set(k, v);
  return new Response(message, { status, headers: h });
}
function rewriteDestination(destination, requestUrl, routes) {
  let dest;
  try {
    dest = new URL(destination.trim(), requestUrl);
  } catch {
    return null;
  }
  if (dest.origin !== requestUrl.origin) return null;
  if (hasUnsafePath(dest.pathname)) return null;
  const route = matchRoute(routes, dest.pathname);
  if (!route) return null;
  return `${route.origin}${dest.pathname}${dest.search}`;
}
async function handleWebDavProxy(request, options = {}) {
  const cors = corsHeaders(options, request);
  const method = request.method.toUpperCase();
  if (!ALLOWED_METHODS.includes(method)) {
    return errorResponse(405, "Method Not Allowed", cors, { Allow: ALLOWED_METHODS.join(", ") });
  }
  if (method === "OPTIONS") {
    const h = new Headers(cors);
    h.set("Cache-Control", "no-store");
    return new Response(null, { status: 204, headers: h });
  }
  const routes = buildRoutes(options);
  const url = new URL(request.url);
  if (hasUnsafePath(url.pathname)) {
    return errorResponse(400, "Bad Request", cors);
  }
  const route = matchRoute(routes, url.pathname);
  if (!route) {
    return errorResponse(404, "Not Found", cors);
  }
  const upstreamUrl = `${route.origin}${url.pathname}${url.search}`;
  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const v = request.headers.get(name);
    if (v !== null) headers.set(name, v);
  }
  headers.set("User-Agent", options.userAgent ?? DEFAULT_USER_AGENT);
  if (method === "MOVE") {
    const dest = request.headers.get("destination");
    if (dest === null) {
      return errorResponse(400, "Missing Destination header", cors);
    }
    const rewritten = rewriteDestination(dest, url, routes);
    if (rewritten === null) {
      return errorResponse(400, "Invalid Destination header", cors);
    }
    headers.set("Destination", rewritten);
  }
  const hasBody = method === "PUT" || method === "PROPFIND" || method === "MKCOL" || method === "DELETE";
  const init = {
    method,
    headers,
    redirect: "manual",
    credentials: "omit"
  };
  if (hasBody && request.body) {
    init.body = request.body;
    init.duplex = "half";
  }
  const fetchFn = options.fetchFn ?? ((r) => fetch(r));
  let upstreamResp;
  try {
    upstreamResp = await fetchFn(new Request(upstreamUrl, init));
  } catch (err) {
    console.error("WebDAV proxy upstream error:", err instanceof Error ? err.name : "unknown");
    return errorResponse(502, "Bad Gateway", cors);
  }
  const respHeaders = new Headers(upstreamResp.headers);
  respHeaders.delete("www-authenticate");
  respHeaders.delete("set-cookie");
  respHeaders.delete("location");
  cors.forEach((value, key) => {
    if (key.toLowerCase() === "vary") respHeaders.append(key, value);
    else respHeaders.set(key, value);
  });
  respHeaders.set("Cache-Control", "no-store");
  const nullBody = upstreamResp.status === 204 || upstreamResp.status === 205 || upstreamResp.status === 304;
  return new Response(nullBody || method === "HEAD" ? null : upstreamResp.body, {
    status: upstreamResp.status,
    statusText: upstreamResp.statusText,
    headers: respHeaders
  });
}
function createWebDavProxyWorker(options = {}) {
  const routes = buildRoutes(options);
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      if (matchRoute(routes, url.pathname)) {
        return handleWebDavProxy(request, options);
      }
      const assets = env?.ASSETS;
      if (!assets) {
        return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      const resp = await assets.fetch(request);
      const isNavigation = request.method === "GET" || request.method === "HEAD";
      if (resp.status === 404 && isNavigation) {
        const fallback = new URL("/index.html", url);
        return assets.fetch(new Request(fallback.toString(), request));
      }
      return resp;
    }
  };
}

// packages/worker/src/index.ts
var WORKER_PROXY_VERSION = "1.0.0";

exports.DEFAULT_PATH_PREFIX = DEFAULT_PATH_PREFIX;
exports.DEFAULT_UPSTREAM_ORIGIN = DEFAULT_UPSTREAM_ORIGIN;
exports.DEFAULT_USER_AGENT = DEFAULT_USER_AGENT;
exports.WORKER_PROXY_VERSION = WORKER_PROXY_VERSION;
exports.createWebDavProxyWorker = createWebDavProxyWorker;
exports.handleWebDavProxy = handleWebDavProxy;
