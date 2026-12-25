import { SyncError, type FetchLike, type SyncErrorCode } from '../types';

/**
 * Strip HTML/style/script/comments/tags, redact credentials, collapse whitespace, and truncate.
 */
export function sanitizeErrorBody(raw: string, maxLen = 160): string {
  const cleaned = String(raw || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\b(Basic|Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

interface StatusInfo {
  code: SyncErrorCode;
  retryable: boolean;
  hint: string;
}

function classifyStatus(status: number): StatusInfo {
  switch (status) {
    case 401:
      return {
        code: 'AUTH_FAILED',
        retryable: false,
        hint: '认证失败，请检查账号、密码或应用专用密码/Token 是否正确（坚果云等需使用应用密码）',
      };
    case 403:
      return {
        code: 'FORBIDDEN',
        retryable: false,
        hint: '无访问或写入权限，请检查目录授权范围、账号权限或存储桶访问策略',
      };
    case 404:
      return {
        code: 'NOT_FOUND',
        retryable: false,
        hint: '目标路径不存在，请检查服务地址、同步目录或存储桶名称是否正确',
      };
    case 429:
      return {
        code: 'RATE_LIMITED',
        retryable: true,
        hint: '请求过于频繁触发限流，系统将自动退避冷却后重试，也可适当调大同步间隔',
      };
    case 503:
      return {
        code: 'RATE_LIMITED',
        retryable: true,
        hint: '服务暂时不可用或触发并发限流，系统将自动退避后重试',
      };
    case 507:
      return {
        code: 'QUOTA_EXCEEDED',
        retryable: false,
        hint: '云端存储空间配额不足，请清理网盘空间或升级存储容量',
      };
    default:
      return {
        code: status >= 500 ? 'NETWORK_ERROR' : 'UNKNOWN',
        retryable: status >= 500,
        hint: status >= 500 ? '服务端网关或内部异常，请稍后重试' : '服务端返回异常响应，请检查同步目标配置',
      };
  }
}

/**
 * Parse an HTTP error response body (stripping HTML/style/script/tags, truncated to 160 chars)
 * and construct a structured SyncError with localized troubleshooting diagnostics.
 */
export async function formatHttpStorageError(
  resp: Response,
  actionLabel: string,
  targetName?: string,
): Promise<SyncError> {
  let detail = '';
  try {
    if (!resp.bodyUsed && typeof resp.text === 'function') {
      detail = sanitizeErrorBody(await resp.text(), 160);
    }
  } catch {
    detail = '';
  }
  const info = classifyStatus(resp.status);
  const prefix = targetName ? `[${targetName}] ` : '';
  const suffix = detail ? `（服务端响应：${detail}）` : '';
  const message = `${prefix}${actionLabel}失败（HTTP ${resp.status}）：${info.hint}${suffix}`;
  return new SyncError({
    code: info.code,
    message,
    status: resp.status,
    retryable: info.retryable,
    detail: detail || undefined,
    targetName,
  });
}

export interface RateLimitRetryOptions {
  /** Explicit delay schedule (ms) per retry. When provided, length determines max retries (e.g. [0, 0] for zero-wait tests). */
  retryDelaysMs?: number[];
  /** Maximum number of retries when retryDelaysMs is not explicitly provided (default: 2). */
  maxRetries?: number;
  /** Base exponential backoff delay in ms when retryDelaysMs is omitted (default: 1000). */
  baseDelayMs?: number;
  /** Maximum backoff delay cap in ms when honoring Retry-After headers (default: 15000). */
  maxRetryDelayMs?: number;
  /** HTTP status codes eligible for retry (default: [429, 503]). */
  retryStatuses?: number[];
  /** Custom sleep implementation for deterministic tests. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms));

function buildDefaultDelays(maxRetries = 2, baseDelayMs = 1000): number[] {
  const out: number[] = [];
  for (let i = 0; i < maxRetries; i++) {
    const exp = baseDelayMs * Math.pow(2, i);
    const jitter = Math.floor(Math.random() * 300);
    out.push(exp + jitter);
  }
  return out;
}

/**
 * Fetch wrapper that automatically retries 429 / 503 responses using exponential backoff + jitter.
 * Defaults to at most 2 retries and supports custom `retryDelaysMs` (such as `[0, 0]`) for zero-wait unit tests.
 */
export async function fetchWithRateLimitRetry(
  fetchFn: FetchLike,
  url: string,
  init?: RequestInit,
  options: RateLimitRetryOptions = {},
): Promise<Response> {
  const hasCustomDelays = Array.isArray(options.retryDelaysMs);
  const delays = hasCustomDelays
    ? (options.retryDelaysMs as number[])
    : buildDefaultDelays(options.maxRetries ?? 2, options.baseDelayMs ?? 1000);
  const statuses = options.retryStatuses ?? [429, 503];
  const sleep = options.sleep ?? defaultSleep;
  const maxCap = options.maxRetryDelayMs ?? 15000;

  let attempt = 0;
  for (;;) {
    const resp = await fetchFn(url, init);
    if (!statuses.includes(resp.status) || attempt >= delays.length) {
      return resp;
    }
    let wait = delays[attempt] ?? 0;
    if (!hasCustomDelays) {
      const retryAfterSec = Number(resp.headers?.get?.('Retry-After'));
      if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
        wait = Math.min(Math.max(wait, retryAfterSec * 1000), maxCap);
      }
    }
    attempt++;
    if (wait > 0) {
      await sleep(wait);
    }
  }
}

/** Wrap network-level failures (fetch throwing) into a structured retryable SyncError. */
export function toNetworkError(e: unknown, actionLabel: string, targetName?: string): SyncError {
  if (e instanceof SyncError) return e;
  const rawMsg = e instanceof Error ? e.message : String(e);
  const detail = sanitizeErrorBody(rawMsg, 160);
  const prefix = targetName ? `[${targetName}] ` : '';
  return new SyncError({
    code: 'NETWORK_ERROR',
    message: `${prefix}${actionLabel}失败：网络连接异常，请检查网络状态或服务地址${detail ? `（${detail}）` : ''}`,
    retryable: true,
    detail: detail || undefined,
    targetName,
  });
}
