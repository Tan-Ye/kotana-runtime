import { WEB_EXPLORER_ERROR_CODES, WebExplorerError, isWebExplorerError } from "../errors.ts";
import { DomainRateLimiter } from "../security/rate-limiter.ts";
import { UrlGuard } from "../security/url-guard.ts";
import type { FetchFn, InspectUrlResult, NowFn } from "../types.ts";

const REDIRECT_STATUSES = new Set<number>([301, 302, 303, 307, 308]);

export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_REDIRECTS = 5;
export const DEFAULT_USER_AGENT = "web-explorer/0.1.0 (+readonly-safe-reader)";

export interface SafeHttpClientOptions {
  readonly urlGuard: UrlGuard;
  readonly rateLimiter: DomainRateLimiter;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly userAgent?: string;
  readonly fetchImpl?: FetchFn;
  readonly now?: NowFn;
}

export interface SafeFetchOptions {
  readonly accept?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * 为 true 时允许返回 >=400 的可读响应体（用于上游门禁识别），
   * 但 3xx 重定向仍由客户端手动重验 SSRF。
   */
  readonly allowHttpErrors?: boolean;
  /** 可选已校验的初始 URL 结果（仅在第 0 跳复用以避免重复 DNS 解析，重定向跳仍全量重验）。 */
  readonly preInspected?: InspectUrlResult;
  readonly signal?: AbortSignal;
}

export interface SafeFetchResult {
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly redirectChain: readonly string[];
  readonly statusCode: number;
  readonly contentType: string;
  readonly headers: Headers;
  readonly body: string;
  readonly byteLength: number;
  readonly durationMs: number;
}

/** 提取 Content-Type 主媒体类型（小写、去参数）。 */
function parseMediaType(contentType: string): string {
  const semi = contentType.indexOf(";");
  const raw = semi === -1 ? contentType : contentType.slice(0, semi);
  return raw.trim().toLowerCase();
}

/** 提取 Content-Type 中的 charset 参数（若有）。 */
function parseCharset(contentType: string): string | null {
  const match = /charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/iu.exec(contentType);
  const label = match?.[1] ?? match?.[2] ?? match?.[3];
  return label ? label.trim().toLowerCase() : null;
}

/**
 * 判断响应 Content-Type 是否属于允许读取的文本/结构化内容。
 * 拒绝空类型（除非调用方特殊允许）与二进制/音视频/压缩包/PDF。
 */
export function isReadableContentType(contentType: string): boolean {
  const media = parseMediaType(contentType);
  if (media.length === 0) {
    return false;
  }
  if (media.startsWith("text/")) {
    return true;
  }
  if (
    media === "application/xhtml+xml" ||
    media === "application/xml" ||
    media === "application/rss+xml" ||
    media === "application/atom+xml" ||
    media === "application/json" ||
    media === "application/ld+json" ||
    media === "application/feed+json"
  ) {
    return true;
  }
  if (media.startsWith("application/") && (media.endsWith("+xml") || media.endsWith("+json"))) {
    return true;
  }
  return false;
}

/** 安全取消响应体流，吞掉已关闭流的清理错误。 */
async function cancelBodySafely(response: Response): Promise<void> {
  try {
    if (response.body && !response.body.locked) {
      await response.body.cancel();
    }
  } catch {
    // 响应流可能已被中断或释放，忽略清理异常。
  }
}

/** 使用指定字符集解码字节，不支持的字符集安全回退至 UTF-8。 */
function decodeBytes(bytes: Uint8Array, contentType: string): string {
  const charset = parseCharset(contentType);
  if (charset !== null) {
    try {
      return new TextDecoder(charset, { fatal: false }).decode(bytes);
    } catch {
      // 不支持的 charset 标签回退至 utf-8。
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

type HopAbortKind = "none" | "timeout" | "external" | "too_large";

/**
 * 安全只读 HTTP 客户端：
 * - 强制 GET + redirect: "manual"
 * - 每一跳重新执行 SSRF 与 DNS 全量 IP 校验
 * - 统一总超时预算与流式字节上限截断
 */
export class SafeHttpClient {
  private readonly urlGuard: UrlGuard;
  private readonly rateLimiter: DomainRateLimiter;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly maxRedirects: number;
  private readonly userAgent: string;
  private readonly fetchImpl: FetchFn;
  private readonly now: NowFn;

  constructor(options: SafeHttpClientOptions) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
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
    if (
      typeof maxRedirects !== "number" ||
      !Number.isInteger(maxRedirects) ||
      maxRedirects < 0
    ) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        "maxRedirects 必须是大于或等于 0 的整数",
        { details: { maxRedirects } },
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
    if (options.now !== undefined && typeof options.now !== "function") {
      throw new WebExplorerError(WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG, "now 必须是函数");
    }

    this.urlGuard = options.urlGuard;
    this.rateLimiter = options.rateLimiter;
    this.timeoutMs = timeoutMs;
    this.maxBytes = maxBytes;
    this.maxRedirects = maxRedirects;
    this.userAgent = userAgent;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
  }

  /**
   * 发起安全只读 GET 请求并返回解码后的文本响应。
   */
  async fetchText(url: string, options?: SafeFetchOptions): Promise<SafeFetchResult> {
    const startMs = this.now();
    const deadlineMs = startMs + this.timeoutMs;
    const redirectChain: string[] = [];
    let currentUrl = url;
    let redirectCount = 0;

    while (true) {
      // 第 0 跳可复用调用方刚完成的校验结果避免重复 DNS 查询；每一跳重定向均必须重新校验。
      const inspected =
        redirectCount === 0 && options?.preInspected?.normalizedUrl === currentUrl
          ? options.preInspected
          : await this.urlGuard.inspect(currentUrl);
      const remainingBeforeWait = deadlineMs - this.now();
      if (remainingBeforeWait <= 0) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.TIMEOUT,
          `请求超时（超过 ${this.timeoutMs}ms）`,
          { url: inspected.normalizedUrl },
        );
      }

      const hopController = new AbortController();
      const abortState: { kind: HopAbortKind } = { kind: "none" };

      const onExternalAbort = () => {
        if (abortState.kind === "none") {
          abortState.kind = "external";
          hopController.abort(options?.signal?.reason);
        }
      };

      const timeoutTimer = setTimeout(() => {
        if (abortState.kind === "none") {
          abortState.kind = "timeout";
          hopController.abort(new Error("timeout"));
        }
      }, remainingBeforeWait);

      if (options?.signal?.aborted) {
        clearTimeout(timeoutTimer);
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.TIMEOUT,
          "请求已被外部信号取消",
          { url: inspected.normalizedUrl, cause: options.signal.reason },
        );
      }
      options?.signal?.addEventListener("abort", onExternalAbort, { once: true });

      const cleanupListeners = () => {
        clearTimeout(timeoutTimer);
        options?.signal?.removeEventListener("abort", onExternalAbort);
      };

      let response: Response;
      try {
        await this.rateLimiter.acquire(inspected.hostname, hopController.signal);

        const requestUrl = new URL(inspected.normalizedUrl);
        requestUrl.hash = "";

        const headers = new Headers();
        headers.set("User-Agent", this.userAgent);
        headers.set(
          "Accept",
          options?.accept ??
            "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.1",
        );
        if (options?.headers) {
          for (const [key, value] of Object.entries(options.headers)) {
            headers.set(key, value);
          }
        }

        response = await this.fetchImpl(requestUrl.toString(), {
          method: "GET",
          redirect: "manual",
          headers,
          signal: hopController.signal,
        });
      } catch (error) {
        cleanupListeners();
        if (isWebExplorerError(error)) {
          throw error;
        }
        if (abortState.kind === "timeout" || abortState.kind === "external") {
          throw new WebExplorerError(
            WEB_EXPLORER_ERROR_CODES.TIMEOUT,
            abortState.kind === "timeout"
              ? `请求超时（超过 ${this.timeoutMs}ms）`
              : "请求已被外部信号取消",
            { url: inspected.normalizedUrl, cause: error },
          );
        }
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.NETWORK_ERROR,
          `网络请求失败: ${error instanceof Error ? error.message : String(error)}`,
          { url: inspected.normalizedUrl, cause: error },
        );
      }

      // 处理手动重定向。
      if (REDIRECT_STATUSES.has(response.status)) {
        await cancelBodySafely(response);
        cleanupListeners();

        const location = response.headers.get("location");
        if (!location || location.trim().length === 0) {
          throw new WebExplorerError(
            WEB_EXPLORER_ERROR_CODES.HTTP_ERROR,
            `重定向响应 (${response.status}) 缺少 Location 头`,
            { statusCode: response.status, url: inspected.normalizedUrl },
          );
        }

        if (redirectCount >= this.maxRedirects) {
          throw new WebExplorerError(
            WEB_EXPLORER_ERROR_CODES.TOO_MANY_REDIRECTS,
            `重定向次数超过上限 ${this.maxRedirects}`,
            {
              statusCode: response.status,
              url: inspected.normalizedUrl,
              details: { redirectCount, maxRedirects: this.maxRedirects },
            },
          );
        }

        let nextUrl: string;
        try {
          nextUrl = new URL(location.trim(), inspected.normalizedUrl).toString();
        } catch (error) {
          throw new WebExplorerError(
            WEB_EXPLORER_ERROR_CODES.INVALID_URL,
            `无效的重定向 Location: ${location}`,
            { url: inspected.normalizedUrl, cause: error },
          );
        }

        redirectChain.push(inspected.normalizedUrl);
        currentUrl = nextUrl;
        redirectCount += 1;
        continue;
      }

      const contentType = response.headers.get("content-type") ?? "";
      const statusCode = response.status;

      // 非重定向错误响应处理。
      if (statusCode >= 400 && !options?.allowHttpErrors) {
        const retryAfter = response.headers.get("retry-after");
        await cancelBodySafely(response);
        cleanupListeners();

        if (statusCode === 429) {
          throw new WebExplorerError(
            WEB_EXPLORER_ERROR_CODES.RATE_LIMITED,
            `目标站点返回 429 频控限制`,
            {
              statusCode,
              url: inspected.normalizedUrl,
              details: retryAfter ? { retryAfter } : undefined,
            },
          );
        }
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.HTTP_ERROR,
          `目标站点返回 HTTP ${statusCode}`,
          { statusCode, url: inspected.normalizedUrl },
        );
      }

      // 检查 Content-Type 是否可读。
      const allowEmptyErrorBody = options?.allowHttpErrors === true && statusCode >= 400 && contentType.trim() === "";
      if (!allowEmptyErrorBody && !isReadableContentType(contentType)) {
        await cancelBodySafely(response);
        cleanupListeners();
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.UNSUPPORTED_CONTENT_TYPE,
          `不支持的响应 Content-Type: ${contentType || "(空)"}`,
          {
            statusCode,
            url: inspected.normalizedUrl,
            details: { contentType },
          },
        );
      }

      // 预检 Content-Length，提前拦截超限大文件。
      const contentLengthHeader = response.headers.get("content-length")?.trim();
      if (contentLengthHeader && /^\d+$/u.test(contentLengthHeader)) {
        const declaredLength = Number(contentLengthHeader);
        if (Number.isFinite(declaredLength) && declaredLength > this.maxBytes) {
          await cancelBodySafely(response);
          cleanupListeners();
          throw new WebExplorerError(
            WEB_EXPLORER_ERROR_CODES.RESPONSE_TOO_LARGE,
            `响应体大小 (${declaredLength} 字节) 超过上限 ${this.maxBytes} 字节`,
            {
              statusCode,
              url: inspected.normalizedUrl,
              details: { declaredLength, maxBytes: this.maxBytes },
            },
          );
        }
      }

      // 流式读取并实时累计字节数，超限立刻取消流并中断连接。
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
                if (totalBytes > this.maxBytes) {
                  abortState.kind = "too_large";
                  try {
                    await reader.cancel();
                  } catch {
                    // 忽略取消异常，继续抛出超限错误。
                  }
                  hopController.abort(new Error("response too large"));
                  throw new WebExplorerError(
                    WEB_EXPLORER_ERROR_CODES.RESPONSE_TOO_LARGE,
                    `响应体流式读取超过上限 ${this.maxBytes} 字节`,
                    {
                      statusCode,
                      url: inspected.normalizedUrl,
                      details: { readBytes: totalBytes, maxBytes: this.maxBytes },
                    },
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

        const body = allowEmptyErrorBody ? "" : decodeBytes(merged, contentType);
        const durationMs = Math.max(0, this.now() - startMs);

        return {
          requestedUrl: url,
          finalUrl: inspected.normalizedUrl,
          redirectChain,
          statusCode,
          contentType,
          headers: response.headers,
          body,
          byteLength: totalBytes,
          durationMs,
        };
      } catch (error) {
        if (isWebExplorerError(error)) {
          throw error;
        }
        if (abortState.kind === "too_large") {
          throw new WebExplorerError(
            WEB_EXPLORER_ERROR_CODES.RESPONSE_TOO_LARGE,
            `响应体流式读取超过上限 ${this.maxBytes} 字节`,
            { statusCode, url: inspected.normalizedUrl, cause: error },
          );
        }
        if (abortState.kind === "timeout" || abortState.kind === "external") {
          throw new WebExplorerError(
            WEB_EXPLORER_ERROR_CODES.TIMEOUT,
            abortState.kind === "timeout"
              ? `读取响应体超时（超过 ${this.timeoutMs}ms）`
              : "读取响应体已被外部信号取消",
            { statusCode, url: inspected.normalizedUrl, cause: error },
          );
        }
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.NETWORK_ERROR,
          `读取响应体失败: ${error instanceof Error ? error.message : String(error)}`,
          { statusCode, url: inspected.normalizedUrl, cause: error },
        );
      } finally {
        cleanupListeners();
      }
    }
  }
}
