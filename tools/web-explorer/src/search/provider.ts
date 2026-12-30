import { WEB_EXPLORER_ERROR_CODES, WebExplorerError, isWebExplorerError } from "../errors.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_TIMEOUT_MS, DEFAULT_USER_AGENT } from "../http/safe-fetch.ts";
import type { FetchFn, SearchOptions, SearchProvider, SearchResultItem } from "../types.ts";

export type { SearchOptions, SearchProvider, SearchResultItem };

export const DEFAULT_SEARCH_LIMIT = 8;
export const MAX_SEARCH_LIMIT = 50;

/** 对字符串中的敏感密钥做全量脱敏替换，防止泄入错误、日志或响应。 */
export function redactSecret(text: string, secret?: string): string {
  if (!secret || secret.length === 0) {
    return text;
  }
  return text.split(secret).join("[REDACTED]");
}

/** 校验搜索关键词必须是非空字符串。 */
export function validateSearchQuery(query: string): string {
  if (typeof query !== "string" || query.trim().length === 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      "搜索关键词 query 必须是非空字符串",
    );
  }
  return query.trim();
}

/** 校验搜索结果数量上限（1..50 整数）。 */
export function validateSearchLimit(limit: number | undefined): number {
  const value = limit ?? DEFAULT_SEARCH_LIMIT;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_SEARCH_LIMIT
  ) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `limit 必须是 1 到 ${MAX_SEARCH_LIMIT} 之间的整数`,
      { details: { limit } },
    );
  }
  return value;
}

/**
 * 校验搜索源 endpoint：必须是无内嵌凭据的 http/https URL。
 * 允许自托管回环地址（例如本地 SearXNG http://127.0.0.1:8080）。
 */
export function validateSearchEndpoint(endpoint: string, fieldName: string): string {
  if (typeof endpoint !== "string" || endpoint.trim().length === 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 必须是非空 http/https URL`,
      { details: { fieldName } },
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(endpoint.trim());
  } catch (error) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 不是合法的 URL`,
      { details: { fieldName }, cause: error },
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 仅支持 http/https 协议`,
      { details: { fieldName, protocol: parsed.protocol } },
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 禁止携带 URL 用户名或密码凭据`,
      { details: { fieldName } },
    );
  }
  return parsed.toString();
}

/** 校验显式传入的 API Key（严禁将原始密钥写入错误消息或 details）。 */
export function validateApiKey(apiKey: string, providerName: string): string {
  if (typeof apiKey !== "string" || apiKey.trim().length === 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `${providerName} 搜索适配器必须显式传入非空 apiKey`,
      { details: { provider: providerName } },
    );
  }
  return apiKey.trim();
}

/** 校验搜索适配器公共 HTTP 配置项。 */
export function validateAdapterHttpOptions(options: {
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly userAgent?: string;
  readonly fetchImpl?: FetchFn;
}): {
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly userAgent: string;
  readonly fetchImpl: FetchFn;
} {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;

  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      "timeoutMs 必须是大于 0 的有限数字",
      { details: { timeoutMs } },
    );
  }
  if (typeof maxBytes !== "number" || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      "maxBytes 必须是大于 0 的有限数字",
      { details: { maxBytes } },
    );
  }
  if (typeof userAgent !== "string" || userAgent.trim().length === 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      "userAgent 必须是非空字符串",
    );
  }
  if (options.fetchImpl !== undefined && typeof options.fetchImpl !== "function") {
    throw new WebExplorerError(WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG, "fetchImpl 必须是函数");
  }

  return {
    timeoutMs,
    maxBytes,
    userAgent,
    fetchImpl: options.fetchImpl ?? globalThis.fetch.bind(globalThis),
  };
}

export interface FetchSearchJsonParams {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly fetchImpl: FetchFn;
  readonly signal?: AbortSignal;
  readonly secretToRedact?: string;
  readonly providerName: string;
}

const REDIRECT_STATUSES = new Set<number>([301, 302, 303, 307, 308]);

type SearchAbortKind = "none" | "timeout" | "external" | "too_large";

async function cancelBodyQuietly(response: Response): Promise<void> {
  try {
    if (response.body && !response.body.locked) {
      await response.body.cancel();
    }
  } catch {
    // 忽略取消流时的清理异常。
  }
}

/**
 * 执行受限的搜索 JSON 请求：
 * - redirect: "manual"（拒绝 3xx 重定向，防止凭据头随重定向泄漏）；
 * - 统一超时、流式字节上限与 API Key 脱敏。
 */
export async function fetchSearchJson(params: FetchSearchJsonParams): Promise<unknown> {
  const {
    url,
    method,
    headers,
    body,
    timeoutMs,
    maxBytes,
    fetchImpl,
    signal,
    secretToRedact,
    providerName,
  } = params;

  const safeUrl = redactSecret(url, secretToRedact);
  const sanitize = (msg: string) => redactSecret(msg, secretToRedact);

  const controller = new AbortController();
  const abortState: { kind: SearchAbortKind } = { kind: "none" };

  const onExternalAbort = () => {
    if (abortState.kind === "none") {
      abortState.kind = "external";
      controller.abort(signal?.reason);
    }
  };

  if (signal?.aborted) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.TIMEOUT,
      `${providerName} 搜索请求已被外部信号取消`,
      { url: safeUrl },
    );
  }

  const timer = setTimeout(() => {
    if (abortState.kind === "none") {
      abortState.kind = "timeout";
      controller.abort(new Error("timeout"));
    }
  }, timeoutMs);
  signal?.addEventListener("abort", onExternalAbort, { once: true });

  const cleanup = () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onExternalAbort);
  };

  let response: Response;
  try {
    const requestHeaders = new Headers();
    for (const [key, value] of Object.entries(headers)) {
      requestHeaders.set(key, value);
    }
    response = await fetchImpl(url, {
      method,
      redirect: "manual",
      headers: requestHeaders,
      body,
      signal: controller.signal,
    });
  } catch (error) {
    cleanup();
    if (isWebExplorerError(error)) {
      throw error;
    }
    if (abortState.kind === "timeout" || abortState.kind === "external") {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.TIMEOUT,
        abortState.kind === "timeout"
          ? `${providerName} 搜索请求超时（超过 ${timeoutMs}ms）`
          : `${providerName} 搜索请求已被外部信号取消`,
        { url: safeUrl },
      );
    }
    const rawMsg = error instanceof Error ? error.message : String(error);
    const hasSecret = Boolean(secretToRedact && rawMsg.includes(secretToRedact));
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.NETWORK_ERROR,
      `${providerName} 搜索网络请求失败: ${sanitize(rawMsg)}`,
      hasSecret ? { url: safeUrl } : { url: safeUrl, cause: error },
    );
  }

  if (REDIRECT_STATUSES.has(response.status)) {
    await cancelBodyQuietly(response);
    cleanup();
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.HTTP_ERROR,
      `${providerName} 搜索接口返回重定向 (${response.status})，拒绝转发认证凭据`,
      { statusCode: response.status, url: safeUrl },
    );
  }

  if (response.status === 429) {
    const retryAfter = response.headers.get("retry-after");
    await cancelBodyQuietly(response);
    cleanup();
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.RATE_LIMITED,
      `${providerName} 搜索接口返回 429 频控限制`,
      {
        statusCode: 429,
        url: safeUrl,
        details: retryAfter ? { retryAfter } : undefined,
      },
    );
  }

  if (response.status >= 400) {
    await cancelBodyQuietly(response);
    cleanup();
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.HTTP_ERROR,
      `${providerName} 搜索接口返回 HTTP ${response.status}`,
      { statusCode: response.status, url: safeUrl },
    );
  }

  const contentLength = response.headers.get("content-length")?.trim();
  if (contentLength && /^\d+$/u.test(contentLength)) {
    const declaredLength = Number(contentLength);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await cancelBodyQuietly(response);
      cleanup();
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.RESPONSE_TOO_LARGE,
        `${providerName} 搜索响应大小 (${declaredLength} 字节) 超过上限 ${maxBytes} 字节`,
        { statusCode: response.status, url: safeUrl },
      );
    }
  }

  let rawText = "";
  try {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    if (response.body) {
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (value && value.byteLength > 0) {
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
              abortState.kind = "too_large";
              try {
                await reader.cancel();
              } catch {
                // 忽略取消异常。
              }
              controller.abort(new Error("response too large"));
              throw new WebExplorerError(
                WEB_EXPLORER_ERROR_CODES.RESPONSE_TOO_LARGE,
                `${providerName} 搜索响应流式读取超过上限 ${maxBytes} 字节`,
                { statusCode: response.status, url: safeUrl },
              );
            }
            chunks.push(value);
          }
        }
      } finally {
        reader.releaseLock();
      }
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    rawText = new TextDecoder("utf-8", { fatal: false }).decode(merged);
  } catch (error) {
    if (isWebExplorerError(error)) {
      throw error;
    }
    if (abortState.kind === "too_large") {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.RESPONSE_TOO_LARGE,
        `${providerName} 搜索响应流式读取超过上限 ${maxBytes} 字节`,
        { statusCode: response.status, url: safeUrl },
      );
    }
    if (abortState.kind === "timeout" || abortState.kind === "external") {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.TIMEOUT,
        abortState.kind === "timeout"
          ? `${providerName} 搜索响应读取超时（超过 ${timeoutMs}ms）`
          : `${providerName} 搜索请求已被外部信号取消`,
        { statusCode: response.status, url: safeUrl },
      );
    }
    const rawMsg = error instanceof Error ? error.message : String(error);
    const hasSecret = Boolean(secretToRedact && rawMsg.includes(secretToRedact));
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.NETWORK_ERROR,
      `${providerName} 读取搜索响应失败: ${sanitize(rawMsg)}`,
      hasSecret ? { statusCode: response.status, url: safeUrl } : { statusCode: response.status, url: safeUrl, cause: error },
    );
  } finally {
    cleanup();
  }

  try {
    return JSON.parse(rawText) as unknown;
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    const hasSecret = Boolean(secretToRedact && rawMsg.includes(secretToRedact));
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.PARSE_ERROR,
      `${providerName} 搜索响应不是合法 JSON: ${sanitize(rawMsg)}`,
      hasSecret ? { statusCode: response.status, url: safeUrl } : { statusCode: response.status, url: safeUrl, cause: error },
    );
  }
}

export interface RawSearchResultCandidate {
  readonly title?: unknown;
  readonly url?: unknown;
  readonly snippet?: unknown;
  readonly source?: unknown;
  readonly publishedAt?: unknown;
}

/**
 * 归一化搜索结果：过滤非 http/https、按去 hash URL 去重、分配从 1 开始的 rank 并按 limit 截断。
 */
export function normalizeSearchItems(
  candidates: readonly RawSearchResultCandidate[],
  defaultSource: string,
  limit: number,
): SearchResultItem[] {
  const seen = new Set<string>();
  const items: SearchResultItem[] = [];

  for (const candidate of candidates) {
    if (items.length >= limit) {
      break;
    }
    if (typeof candidate.url !== "string" || candidate.url.trim().length === 0) {
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(candidate.url.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      continue;
    }
    parsed.hash = "";
    const normalizedUrl = parsed.toString();
    if (seen.has(normalizedUrl)) {
      continue;
    }
    seen.add(normalizedUrl);

    const title = typeof candidate.title === "string" ? candidate.title.replace(/\s+/gu, " ").trim() : "";
    const snippet = typeof candidate.snippet === "string" ? candidate.snippet.replace(/\s+/gu, " ").trim() : "";
    const source =
      typeof candidate.source === "string" && candidate.source.trim().length > 0
        ? candidate.source.trim()
        : defaultSource;
    const publishedAt =
      typeof candidate.publishedAt === "string" && candidate.publishedAt.trim().length > 0
        ? candidate.publishedAt.trim()
        : undefined;

    const item: {
      rank: number;
      title: string;
      url: string;
      snippet: string;
      source: string;
      publishedAt?: string;
    } = {
      rank: items.length + 1,
      title,
      url: normalizedUrl,
      snippet,
      source,
    };
    if (publishedAt !== undefined) {
      item.publishedAt = publishedAt;
    }
    items.push(item);
  }

  return items;
}
