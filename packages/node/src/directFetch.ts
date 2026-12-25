import type { FetchLike } from '@simple-sync-kit/core';

export interface DirectChinaWebDavFetchOptions {
  /** Prefer direct connection for domestic / LAN hosts (default true). */
  directBypassProxy?: boolean;
  /** Fetch that connects directly (default: Node native global fetch). */
  directFetch?: FetchLike;
  /** Fetch that may go through system proxy / VPN, e.g. Electron net.fetch (default: global fetch). */
  proxyFetch?: FetchLike;
}

const RETRY_STATUSES = new Set([502, 503, 504]);

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}

/** True for domestic WebDAV hosts (jianguoyun.com) and loopback / private LAN addresses. */
export function isDomesticDirectHost(url: string): boolean {
  const host = hostnameOf(url);
  if (!host) return false;
  if (host === 'jianguoyun.com' || host.endsWith('.jianguoyun.com')) return true;
  if (host === 'localhost' || host === '127.0.0.1') return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m) {
    const second = Number(m[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

const defaultFetch: FetchLike = (url, init) => globalThis.fetch(url, init);

/**
 * Smart fetch for desktop: domestic/LAN hosts connect directly (bypassing system proxy/VPN),
 * with proxy fallback on network failure; proxied 502/503/504 on such hosts retry once directly.
 */
export function createDirectChinaWebDavFetch(options: DirectChinaWebDavFetchOptions = {}): FetchLike {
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
