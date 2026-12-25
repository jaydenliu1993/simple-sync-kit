/**
 * Cloudflare Workers same-origin streaming WebDAV proxy.
 * Platform-neutral: only standard Fetch API objects are used.
 */
declare const DEFAULT_UPSTREAM_ORIGIN = "https://dav.jianguoyun.com";
declare const DEFAULT_PATH_PREFIX = "/dav/";
declare const DEFAULT_USER_AGENT = "SimpleSyncKit-WebDAV/1.0";
interface WebDavProxyOptions {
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
interface WorkerEnv {
    ASSETS?: {
        fetch(request: Request): Promise<Response>;
    };
    [key: string]: unknown;
}
interface WebDavProxyWorker {
    fetch(request: Request, env?: WorkerEnv): Promise<Response>;
}
declare function handleWebDavProxy(request: Request, options?: WebDavProxyOptions): Promise<Response>;
declare function createWebDavProxyWorker(options?: WebDavProxyOptions): WebDavProxyWorker;

declare const WORKER_PROXY_VERSION = "1.0.0";

export { DEFAULT_PATH_PREFIX, DEFAULT_UPSTREAM_ORIGIN, DEFAULT_USER_AGENT, WORKER_PROXY_VERSION, createWebDavProxyWorker, handleWebDavProxy };
export type { WebDavProxyOptions, WebDavProxyWorker, WorkerEnv };
