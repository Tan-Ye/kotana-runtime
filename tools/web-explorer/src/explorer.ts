import { FileCache } from "./cache/file-cache.ts";
import { WEB_EXPLORER_ERROR_CODES, WebExplorerError } from "./errors.ts";
import { parseFeedXml } from "./extract/feed-parser.ts";
import {
  DEFAULT_MAX_TEXT_CHARS,
  extractHtmlPage,
  extractPlainTextPage,
} from "./extract/html-reader.ts";
import { extractLinksFromHtml } from "./extract/link-extractor.ts";
import { SafeHttpClient } from "./http/safe-fetch.ts";
import { validateSearchLimit, validateSearchQuery } from "./search/provider.ts";
import { assertNotBlockedByGate } from "./security/gate-detector.ts";
import { DomainRateLimiter } from "./security/rate-limiter.ts";
import { UrlGuard } from "./security/url-guard.ts";
import { SCHEMA_VERSION } from "./types.ts";
import type {
  ExtractLinksOptions,
  ExtractLinksResult,
  InspectUrlResult,
  NowFn,
  ReadFeedOptions,
  ReadFeedResult,
  ReadPageOptions,
  ReadPageResult,
  SearchOptions,
  SearchProvider,
  SearchResult,
  WebExplorerOptions,
} from "./types.ts";

const DEFAULT_MIN_DOMAIN_INTERVAL_MS = 1000;

/** 判断响应 Content-Type 是否为 HTML / XHTML 文档。 */
function isHtmlContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return lower.includes("text/html") || lower.includes("application/xhtml+xml");
}

/** 构造页面缓存键（剥离 hash 片段并绑定 maxChars 参数）。 */
function buildPageCacheKey(normalizedUrl: string, maxChars: number): string {
  const parsed = new URL(normalizedUrl);
  parsed.hash = "";
  return `page:v1:${maxChars}:${parsed.toString()}`;
}

/** 校验正整数参数。 */
function validatePositiveInt(value: number, fieldName: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 必须是大于 0 的整数`,
      { details: { fieldName, value } },
    );
  }
  return value;
}

/**
 * web-explorer 主类：提供只读、防 SSRF、诚实报告门禁的互联网检查、阅读、链接提取、订阅解析与检索能力。
 * 遵守 TOOLS_API.md：所有基础配置必须显式传入，构造期完成全部校验且不产生磁盘或网络副作用。
 */
export class WebExplorer {
  private readonly urlGuard: UrlGuard;
  private readonly httpClient: SafeHttpClient;
  private readonly cache: FileCache | null;
  private readonly maxTextChars: number;
  private readonly searchProvider: SearchProvider | null;
  private readonly now: NowFn;

  constructor(options?: WebExplorerOptions) {
    const opts = options ?? {};

    if (opts.now !== undefined && typeof opts.now !== "function") {
      throw new WebExplorerError(WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG, "now 必须是函数");
    }
    this.now = opts.now ?? Date.now;

    this.maxTextChars = validatePositiveInt(
      opts.maxTextChars ?? DEFAULT_MAX_TEXT_CHARS,
      "maxTextChars",
    );

    if (opts.cacheTtlMs !== undefined) {
      if (
        typeof opts.cacheTtlMs !== "number" ||
        !Number.isFinite(opts.cacheTtlMs) ||
        opts.cacheTtlMs <= 0
      ) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
          "cacheTtlMs 必须是大于 0 的有限数字",
          { details: { cacheTtlMs: opts.cacheTtlMs } },
        );
      }
    }

    if (opts.searchProvider !== undefined) {
      if (
        typeof opts.searchProvider !== "object" ||
        opts.searchProvider === null ||
        typeof opts.searchProvider.name !== "string" ||
        opts.searchProvider.name.trim().length === 0 ||
        typeof opts.searchProvider.search !== "function"
      ) {
        throw new WebExplorerError(
          WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
          "searchProvider 必须包含非空 name 字符串与 search 方法",
        );
      }
    }
    this.searchProvider = opts.searchProvider ?? null;

    this.urlGuard = new UrlGuard({
      allowedDomains: opts.allowedDomains,
      blockedDomains: opts.blockedDomains,
      allowProxyFakeIp: opts.allowProxyFakeIp,
      dnsLookup: opts.dnsLookup,
    });

    const rateLimiter = new DomainRateLimiter({
      minIntervalMs: opts.minDomainIntervalMs ?? DEFAULT_MIN_DOMAIN_INTERVAL_MS,
      now: this.now,
      sleep: opts.sleep,
    });

    this.httpClient = new SafeHttpClient({
      urlGuard: this.urlGuard,
      rateLimiter,
      timeoutMs: opts.timeoutMs,
      maxBytes: opts.maxBytes,
      maxRedirects: opts.maxRedirects,
      userAgent: opts.userAgent,
      fetchImpl: opts.fetchImpl,
      now: this.now,
    });

    this.cache =
      opts.cacheDir !== undefined
        ? new FileCache({
            cacheDir: opts.cacheDir,
            ttlMs: opts.cacheTtlMs,
            now: this.now,
          })
        : null;
  }

  /**
   * 仅校验 URL 协议、域名策略与 SSRF/DNS 安全性，不发起正文下载。
   */
  async inspectUrl(url: string): Promise<InspectUrlResult> {
    return this.urlGuard.inspect(url);
  }

  /**
   * 安全读取网页或可读文本/JSON 文档，返回结构化元数据、正文、Markdown 与链接。
   */
  async readPage(url: string, options?: ReadPageOptions): Promise<ReadPageResult> {
    const startMs = this.now();
    const maxChars =
      options?.maxChars !== undefined
        ? validatePositiveInt(options.maxChars, "maxChars")
        : this.maxTextChars;

    // 即使启用缓存也必须先校验 URL 与 SSRF/域名策略。
    const inspected = await this.urlGuard.inspect(url);
    const cacheKey = buildPageCacheKey(inspected.normalizedUrl, maxChars);

    if (this.cache && options?.skipCache !== true) {
      const cached = await this.cache.get<ReadPageResult>(cacheKey);
      if (cached !== null) {
        // 若缓存结果源自重定向，命中时必须按当前策略重验 finalUrl 防止绕过域名限制。
        if (
          typeof cached.finalUrl === "string" &&
          cached.finalUrl !== inspected.normalizedUrl
        ) {
          await this.urlGuard.inspect(cached.finalUrl);
        }
        return {
          ...cached,
          schemaVersion: SCHEMA_VERSION,
          requestedUrl: url,
          fromCache: true,
          durationMs: Math.max(0, this.now() - startMs),
        };
      }
    }

    const fetched = await this.httpClient.fetchText(inspected.normalizedUrl, {
      allowHttpErrors: true,
      preInspected: inspected,
      signal: options?.signal,
    });

    assertNotBlockedByGate({
      statusCode: fetched.statusCode,
      headers: fetched.headers,
      body: fetched.body,
      finalUrl: fetched.finalUrl,
      requestedUrl: inspected.normalizedUrl,
      contentType: fetched.contentType,
    });

    if (fetched.statusCode >= 400) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.HTTP_ERROR,
        `目标站点返回 HTTP ${fetched.statusCode}`,
        { statusCode: fetched.statusCode, url: fetched.finalUrl },
      );
    }

    const parsed = isHtmlContentType(fetched.contentType)
      ? extractHtmlPage(fetched.body, fetched.finalUrl, { maxChars })
      : extractPlainTextPage(fetched.body, fetched.contentType, { maxChars });

    const fetchedAt = new Date(this.now()).toISOString();
    const result: ReadPageResult = {
      schemaVersion: SCHEMA_VERSION,
      requestedUrl: url,
      finalUrl: fetched.finalUrl,
      statusCode: fetched.statusCode,
      contentType: fetched.contentType,
      fetchedAt,
      title: parsed.title,
      byline: parsed.byline,
      publishedAt: parsed.publishedAt,
      siteName: parsed.siteName,
      language: parsed.language,
      excerpt: parsed.excerpt,
      text: parsed.text,
      truncated: parsed.truncated,
      markdown: parsed.markdown,
      links: parsed.links,
      fromCache: false,
      durationMs: Math.max(0, this.now() - startMs),
    };

    if (this.cache && fetched.statusCode >= 200 && fetched.statusCode < 300) {
      await this.cache.set(cacheKey, result);
    }

    return result;
  }

  /**
   * 仅提取页面中规范化去重后的 http/https 链接列表。
   */
  async extractLinks(url: string, options?: ExtractLinksOptions): Promise<ExtractLinksResult> {
    const startMs = this.now();
    const inspected = await this.urlGuard.inspect(url);

    const fetched = await this.httpClient.fetchText(inspected.normalizedUrl, {
      allowHttpErrors: true,
      preInspected: inspected,
      signal: options?.signal,
    });

    assertNotBlockedByGate({
      statusCode: fetched.statusCode,
      headers: fetched.headers,
      body: fetched.body,
      finalUrl: fetched.finalUrl,
      requestedUrl: inspected.normalizedUrl,
      contentType: fetched.contentType,
    });

    if (fetched.statusCode >= 400) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.HTTP_ERROR,
        `目标站点返回 HTTP ${fetched.statusCode}`,
        { statusCode: fetched.statusCode, url: fetched.finalUrl },
      );
    }

    const links = isHtmlContentType(fetched.contentType)
      ? extractLinksFromHtml(fetched.body, fetched.finalUrl, {
          sameOriginOnly: options?.sameOriginOnly,
        })
      : [];

    return {
      schemaVersion: SCHEMA_VERSION,
      requestedUrl: url,
      finalUrl: fetched.finalUrl,
      fetchedAt: new Date(this.now()).toISOString(),
      links,
      total: links.length,
      durationMs: Math.max(0, this.now() - startMs),
    };
  }

  /**
   * 只读解析 RSS 2.0 / RSS 1.0 / Atom 1.0 订阅源。
   */
  async readFeed(url: string, options?: ReadFeedOptions): Promise<ReadFeedResult> {
    const startMs = this.now();
    if (options?.limit !== undefined) {
      validatePositiveInt(options.limit, "limit");
    }

    const inspected = await this.urlGuard.inspect(url);
    const fetched = await this.httpClient.fetchText(inspected.normalizedUrl, {
      accept:
        "application/rss+xml,application/atom+xml,application/xml;q=0.9,text/xml;q=0.8,*/*;q=0.1",
      allowHttpErrors: true,
      preInspected: inspected,
      signal: options?.signal,
    });

    assertNotBlockedByGate({
      statusCode: fetched.statusCode,
      headers: fetched.headers,
      body: fetched.body,
      finalUrl: fetched.finalUrl,
      requestedUrl: inspected.normalizedUrl,
      contentType: fetched.contentType,
    });

    if (fetched.statusCode >= 400) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.HTTP_ERROR,
        `目标站点返回 HTTP ${fetched.statusCode}`,
        { statusCode: fetched.statusCode, url: fetched.finalUrl },
      );
    }

    const feed = parseFeedXml(fetched.body, fetched.finalUrl, { limit: options?.limit });
    return {
      schemaVersion: SCHEMA_VERSION,
      requestedUrl: url,
      finalUrl: fetched.finalUrl,
      fetchedAt: new Date(this.now()).toISOString(),
      feedFormat: feed.feedFormat,
      feedTitle: feed.feedTitle,
      siteUrl: feed.siteUrl,
      items: feed.items,
      durationMs: Math.max(0, this.now() - startMs),
    };
  }

  /**
   * 经显式配置的 SearchProvider 执行检索（不会写入磁盘缓存）。
   */
  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    if (!this.searchProvider) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.SEARCH_NOT_CONFIGURED,
        "尚未配置搜索源，请在构造 WebExplorer 时显式传入 searchProvider",
      );
    }

    const startMs = this.now();
    const cleanedQuery = validateSearchQuery(query);
    const limit = validateSearchLimit(options?.limit);

    const items = await this.searchProvider.search(cleanedQuery, {
      ...options,
      limit,
    });

    return {
      schemaVersion: SCHEMA_VERSION,
      query: cleanedQuery,
      provider: this.searchProvider.name,
      fetchedAt: new Date(this.now()).toISOString(),
      items,
      durationMs: Math.max(0, this.now() - startMs),
    };
  }
}
