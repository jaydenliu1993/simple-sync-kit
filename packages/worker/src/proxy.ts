/**
 * Cloudflare Workers same-origin streaming WebDAV proxy.
 * Platform-neutral: only standard Fetch API objects are used.
 */

export const DEFAULT_UPSTREAM_ORIGIN = 'https://dav.jianguoyun.com';
export const DEFAULT_PATH_PREFIX = '/dav/';
export const DEFAULT_USER_AGENT = 'SimpleSyncKit-WebDAV/1.0';

export interface WebDavProxyOptions {
  /** Upstream WebDAV origin for the default prefix. Default: https://dav.jianguoyun.com */
  upstreamOrigin?: string;
  /** Same-origin path prefix handled by the proxy. Default: /dav/ */
  pathPrefix?: string;
  /** User-Agent sent upstream. Default: SimpleSyncKit-WebDAV/1.0 */
  userAgent?: string;
  /** CORS Access-Control-Allow-Origin value(s). Default: '*' */
  allowedOrigins?: string | string[];
  /** Injectable fetch (for tests). Default: globalThis.fetch */
  fetchFn?: (request: Request) => Promise<Response>;
  /** Explicit allowlist mapping of extra path prefix -> upstream origin. Never user-supplied. */
  extraUpstreamRoutes?: Record<string, string>;
}

export interface WorkerEnv {
  ASSETS?: { fetch(request: Request): Promise<Response> };
  [key: string]: unknown;
}

export interface WebDavProxyWorker {
  fetch(request: Request, env?: WorkerEnv): Promise<Response>;
}

const ALLOWED_METHODS = ['GET', 'HEAD', 'PUT', 'DELETE', 'PROPFIND', 'MKCOL', 'MOVE', 'OPTIONS'];

const FORWARD_REQUEST_HEADERS = [
  'authorization',
  'content-type',
  'content-length',
  'cache-control',
  'depth',
  'overwrite',
  'if-none-match',
  'if-match',
  'range',
  'accept',
  'accept-encoding',
];

const CORS_ALLOW_HEADERS =
  'Authorization, Content-Type, Cache-Control, Depth, Destination, Overwrite, If-None-Match, If-Match';
const CORS_EXPOSE_HEADERS = 'ETag, Content-Length, Last-Modified';

interface Route {
  prefix: string;
  origin: string;
}

function normalizePrefix(prefix: string): string {
  let p = prefix.startsWith('/') ? prefix : `/${prefix}`;
  if (!p.endsWith('/')) p += '/';
  return p;
}

function normalizeOrigin(origin: string): string {
  const u = new URL(origin);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('Invalid upstream origin protocol');
  }
  return u.origin;
}

function buildRoutes(options: WebDavProxyOptions): Route[] {
  const routes: Route[] = [
    {
      prefix: normalizePrefix(options.pathPrefix ?? DEFAULT_PATH_PREFIX),
      origin: normalizeOrigin(options.upstreamOrigin ?? DEFAULT_UPSTREAM_ORIGIN),
    },
  ];
  for (const [prefix, origin] of Object.entries(options.extraUpstreamRoutes ?? {})) {
    routes.push({ prefix: normalizePrefix(prefix), origin: normalizeOrigin(origin) });
  }
  // Longest prefix first
  return routes.sort((a, b) => b.prefix.length - a.prefix.length);
}

function matchRoute(routes: Route[], pathname: string): Route | undefined {
  // Allow exact match of the prefix without trailing slash (e.g. "/dav")
  return routes.find((r) => pathname.startsWith(r.prefix) || pathname === r.prefix.slice(0, -1));
}

/** True when the path contains traversal / ambiguous segments. */
function hasUnsafePath(pathname: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return true;
  return decoded.split('/').some((seg) => seg === '..' || seg === '.');
}

function resolveAllowOrigin(allowed: string | string[] | undefined, requestOrigin: string | null): string {
  if (allowed === undefined || allowed === '*') return '*';
  const list = Array.isArray(allowed) ? allowed : [allowed];
  if (list.includes('*')) return '*';
  if (requestOrigin && list.includes(requestOrigin)) return requestOrigin;
  return list[0] ?? '*';
}

function corsHeaders(options: WebDavProxyOptions, request: Request): Headers {
  const h = new Headers();
  const allowOrigin = resolveAllowOrigin(options.allowedOrigins, request.headers.get('origin'));
  h.set('Access-Control-Allow-Origin', allowOrigin);
  if (allowOrigin !== '*') h.append('Vary', 'Origin');
  h.set('Access-Control-Allow-Methods', ALLOWED_METHODS.join(', '));
  h.set('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
  h.set('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
  h.set('Access-Control-Max-Age', '86400');
  return h;
}

function errorResponse(status: number, message: string, cors: Headers, extra?: Record<string, string>): Response {
  const h = new Headers(cors);
  h.set('Content-Type', 'text/plain; charset=utf-8');
  h.set('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extra ?? {})) h.set(k, v);
  return new Response(message, { status, headers: h });
}

/**
 * Safely rewrite a MOVE Destination header to the upstream origin.
 * Returns null if the destination is not acceptable.
 */
function rewriteDestination(
  destination: string,
  requestUrl: URL,
  routes: Route[],
): string | null {
  let dest: URL;
  try {
    dest = new URL(destination.trim(), requestUrl);
  } catch {
    return null;
  }
  // Must target this same origin (never a foreign host)
  if (dest.origin !== requestUrl.origin) return null;
  if (hasUnsafePath(dest.pathname)) return null;
  const route = matchRoute(routes, dest.pathname);
  if (!route) return null;
  return `${route.origin}${dest.pathname}${dest.search}`;
}

export async function handleWebDavProxy(
  request: Request,
  options: WebDavProxyOptions = {},
): Promise<Response> {
  const cors = corsHeaders(options, request);
  const method = request.method.toUpperCase();

  if (!ALLOWED_METHODS.includes(method)) {
    return errorResponse(405, 'Method Not Allowed', cors, { Allow: ALLOWED_METHODS.join(', ') });
  }

  if (method === 'OPTIONS') {
    const h = new Headers(cors);
    h.set('Cache-Control', 'no-store');
    return new Response(null, { status: 204, headers: h });
  }

  const routes = buildRoutes(options);
  const url = new URL(request.url);

  if (hasUnsafePath(url.pathname)) {
    return errorResponse(400, 'Bad Request', cors);
  }
  const route = matchRoute(routes, url.pathname);
  if (!route) {
    return errorResponse(404, 'Not Found', cors);
  }

  const upstreamUrl = `${route.origin}${url.pathname}${url.search}`;

  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const v = request.headers.get(name);
    if (v !== null) headers.set(name, v);
  }
  headers.set('User-Agent', options.userAgent ?? DEFAULT_USER_AGENT);

  if (method === 'MOVE') {
    const dest = request.headers.get('destination');
    if (dest === null) {
      return errorResponse(400, 'Missing Destination header', cors);
    }
    const rewritten = rewriteDestination(dest, url, routes);
    if (rewritten === null) {
      return errorResponse(400, 'Invalid Destination header', cors);
    }
    headers.set('Destination', rewritten);
  }

  const hasBody = method === 'PUT' || method === 'PROPFIND' || method === 'MKCOL' || method === 'DELETE';
  const init: RequestInit & { duplex?: 'half' } = {
    method,
    headers,
    redirect: 'manual',
    credentials: 'omit',
  };
  if (hasBody && request.body) {
    init.body = request.body;
    init.duplex = 'half';
  }

  const fetchFn = options.fetchFn ?? ((r: Request) => fetch(r));
  let upstreamResp: Response;
  try {
    upstreamResp = await fetchFn(new Request(upstreamUrl, init));
  } catch (err) {
    // Never log credentials: only a generic message and error name.
    console.error('WebDAV proxy upstream error:', err instanceof Error ? err.name : 'unknown');
    return errorResponse(502, 'Bad Gateway', cors);
  }

  const respHeaders = new Headers(upstreamResp.headers);
  // Prevent native Basic Auth dialogs / credential caching in browsers.
  respHeaders.delete('www-authenticate');
  respHeaders.delete('set-cookie');
  respHeaders.delete('location');
  cors.forEach((value, key) => {
    if (key.toLowerCase() === 'vary') respHeaders.append(key, value);
    else respHeaders.set(key, value);
  });
  respHeaders.set('Cache-Control', 'no-store');

  const nullBody = upstreamResp.status === 204 || upstreamResp.status === 205 || upstreamResp.status === 304;
  return new Response(nullBody || method === 'HEAD' ? null : upstreamResp.body, {
    status: upstreamResp.status,
    statusText: upstreamResp.statusText,
    headers: respHeaders,
  });
}

export function createWebDavProxyWorker(options: WebDavProxyOptions = {}): WebDavProxyWorker {
  const routes = buildRoutes(options);
  return {
    async fetch(request: Request, env?: WorkerEnv): Promise<Response> {
      const url = new URL(request.url);
      if (matchRoute(routes, url.pathname)) {
        return handleWebDavProxy(request, options);
      }
      const assets = env?.ASSETS;
      if (!assets) {
        return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
      }
      const resp = await assets.fetch(request);
      const isNavigation = request.method === 'GET' || request.method === 'HEAD';
      if (resp.status === 404 && isNavigation) {
        const fallback = new URL('/index.html', url);
        return assets.fetch(new Request(fallback.toString(), request));
      }
      return resp;
    },
  };
}
