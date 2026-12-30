/**
 * web-explorer 宿主端口契约。
 *
 * 与独立工具 `tools/web-explorer` 输出契约（schemaVersion: 1）1:1 对齐；
 * 本模块仅定义纯类型、错误码常量与结构化错误类，不依赖工具源码、文件系统或网络。
 */

/** 搜索源类型。 */
export type WebExplorerSearchProviderKind = "searxng" | "brave" | "tavily";

/** Tavily 搜索深度。 */
export type WebExplorerSearchDepth = "basic" | "advanced";

/** 配置界面中可选的搜索源值（含关闭）。 */
export type WebExplorerSearchSelection = WebExplorerSearchProviderKind | "none";

/** 可被环境变量覆写的宿主级配置键。 */
export type WebExplorerEnvOverrideKey =
  | "allowProxyFakeIp"
  | "cacheEnabled"
  | "searchProvider"
  | "searchEndpoint"
  | "searchDepth";

/** web-explorer 配置快照（严禁包含 apiKey 原文）。 */
export interface WebExplorerConfigSnapshot {
  /** 已持久化到 `<dataDir>/config.json` 的非敏感设置。 */
  readonly persisted: {
    readonly allowProxyFakeIp: boolean;
    readonly cacheEnabled: boolean;
    readonly searchProvider: WebExplorerSearchSelection;
    readonly searchEndpoint: string | null;
    readonly searchDepth: WebExplorerSearchDepth | null;
  };
  /** 合并环境变量与默认值后的当前生效状态。 */
  readonly effective: {
    readonly allowProxyFakeIp: boolean;
    readonly cacheEnabled: boolean;
    readonly cacheDir: string | null;
    readonly searchConfigured: boolean;
    readonly searchProvider: WebExplorerSearchProviderKind | null;
    readonly searchEndpoint: string | null;
    readonly searchDepth: WebExplorerSearchDepth | null;
    readonly searchApiKeyConfigured: boolean;
    readonly searchConfigError: string | null;
  };
  /** 当前被环境变量覆写、保存文件不会立即改变生效值的字段。 */
  readonly envOverrides: readonly WebExplorerEnvOverrideKey[];
}

/** 更新 web-explorer 非敏感宿主配置的输入（禁止包含 apiKey）。 */
export interface UpdateWebExplorerConfigInput {
  readonly allowProxyFakeIp?: boolean;
  readonly cacheEnabled?: boolean;
  readonly searchProvider?: WebExplorerSearchSelection | null;
  readonly searchEndpoint?: string | null;
  readonly searchDepth?: WebExplorerSearchDepth | null;
}

/** 搜索源配置（apiKey 仅在内存中持有，绝不写入持久配置文件）。 */
export interface WebExplorerSearchConfig {
  readonly provider: WebExplorerSearchProviderKind;
  readonly endpoint?: string;
  readonly apiKey?: string;
  readonly searchDepth?: WebExplorerSearchDepth;
}

/** 宿主解析后的 web-explorer 完整配置。 */
export interface WebExplorerConfig {
  /** 是否允许域名经 DNS 解析到 198.18.0.0/15（常见本机 TUN/Fake-IP 代理），默认 false。 */
  readonly allowProxyFakeIp: boolean;
  /** 是否启用磁盘缓存，默认 true。 */
  readonly cacheEnabled: boolean;
  /** 磁盘缓存目录（绝对路径）；仅当 cacheEnabled 为 true 时生效。 */
  readonly cacheDir?: string;
  /** 磁盘缓存有效期（毫秒）。 */
  readonly cacheTtlMs?: number;
  /** 单次请求总超时（毫秒）。 */
  readonly timeoutMs?: number;
  /** 单次响应体最大字节数。 */
  readonly maxBytes?: number;
  /** 最大重定向跳数。 */
  readonly maxRedirects?: number;
  /** 正文最大保留字符数。 */
  readonly maxTextChars?: number;
  /** 同一主机名两次请求的最小间隔（毫秒）。 */
  readonly minDomainIntervalMs?: number;
  /** 允许访问的域名白名单。 */
  readonly allowedDomains?: readonly string[];
  /** 禁止访问的域名黑名单（优先级高于白名单）。 */
  readonly blockedDomains?: readonly string[];
  /** 自定义 User-Agent。 */
  readonly userAgent?: string;
  /** 仅在必填项完整时设置的搜索源配置。 */
  readonly search?: WebExplorerSearchConfig;
  /** 搜索源配置缺失时的可读诊断（不阻塞 Runtime 启动，仅在调用 search 时抛出）。 */
  readonly searchConfigError?: string;
}

/** 稳定错误码集合（与工具 13 个错误码 1:1 对齐，并补充宿主适配器错误码）。 */
export const WEB_EXPLORER_PORT_ERROR_CODES = {
  INVALID_CONFIG: "INVALID_CONFIG",
  INVALID_URL: "INVALID_URL",
  SSRF_BLOCKED: "SSRF_BLOCKED",
  TOO_MANY_REDIRECTS: "TOO_MANY_REDIRECTS",
  RESPONSE_TOO_LARGE: "RESPONSE_TOO_LARGE",
  UNSUPPORTED_CONTENT_TYPE: "UNSUPPORTED_CONTENT_TYPE",
  BLOCKED_BY_GATE: "BLOCKED_BY_GATE",
  RATE_LIMITED: "RATE_LIMITED",
  TIMEOUT: "TIMEOUT",
  NETWORK_ERROR: "NETWORK_ERROR",
  HTTP_ERROR: "HTTP_ERROR",
  PARSE_ERROR: "PARSE_ERROR",
  SEARCH_NOT_CONFIGURED: "SEARCH_NOT_CONFIGURED",
  TOOL_NOT_FOUND: "TOOL_NOT_FOUND",
  TOOL_LOAD_FAILED: "TOOL_LOAD_FAILED",
  CANCELLED: "CANCELLED",
} as const;

export type WebExplorerPortErrorCode =
  (typeof WEB_EXPLORER_PORT_ERROR_CODES)[keyof typeof WEB_EXPLORER_PORT_ERROR_CODES];

export interface WebExplorerPortErrorOptions {
  readonly statusCode?: number;
  readonly url?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** web-explorer 端口统一结构化错误。 */
export class WebExplorerPortError extends Error {
  readonly code: WebExplorerPortErrorCode;
  readonly statusCode?: number;
  readonly url?: string;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: WebExplorerPortErrorCode,
    message: string,
    options?: WebExplorerPortErrorOptions,
  ) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "WebExplorerPortError";
    this.code = code;
    if (options?.statusCode !== undefined) {
      this.statusCode = options.statusCode;
    }
    if (options?.url !== undefined) {
      this.url = options.url;
    }
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }
}

/** 判断未知值是否为 WebExplorerPortError。 */
export function isWebExplorerPortError(
  value: unknown,
): value is WebExplorerPortError {
  return value instanceof WebExplorerPortError;
}

/** URL 安全预检选项（严禁包含可覆盖宿主安全策略的参数）。 */
export interface WebInspectOptions {
  readonly signal?: AbortSignal;
}

/** 网页阅读选项（严禁包含 endpoint、apiKey、allowProxyFakeIp、cacheDir 或域名策略）。 */
export interface WebReadPageOptions {
  readonly maxChars?: number;
  readonly skipCache?: boolean;
  readonly signal?: AbortSignal;
}

/** 链接提取选项。 */
export interface WebExtractLinksOptions {
  readonly sameOriginOnly?: boolean;
  readonly signal?: AbortSignal;
}

/** RSS / Atom 订阅读取选项。 */
export interface WebReadFeedOptions {
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

/** 检索选项（endpoint 与 apiKey 只能来自宿主可信配置）。 */
export interface WebSearchOptions {
  readonly limit?: number;
  readonly language?: string;
  readonly signal?: AbortSignal;
}

/** URL 安全性检查结果。 */
export interface WebInspectResult {
  readonly schemaVersion: 1;
  readonly inputUrl: string;
  readonly normalizedUrl: string;
  readonly protocol: "http:" | "https:";
  readonly hostname: string;
  readonly port: string;
  readonly resolvedAddresses: readonly string[];
  readonly allowed: true;
}

/** 规范化后的页面链接。 */
export interface WebExtractedLink {
  readonly href: string;
  readonly text: string;
  readonly sameOrigin: boolean;
}

/** 网页阅读结果。 */
export interface WebReadPageResult {
  readonly schemaVersion: 1;
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly statusCode: number;
  readonly contentType: string;
  readonly fetchedAt: string;
  readonly title: string;
  readonly byline: string | null;
  readonly publishedAt: string | null;
  readonly siteName: string | null;
  readonly language: string | null;
  readonly excerpt: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly markdown: string;
  readonly links: readonly WebExtractedLink[];
  readonly fromCache: boolean;
  readonly durationMs: number;
}

/** 链接提取结果。 */
export interface WebExtractLinksResult {
  readonly schemaVersion: 1;
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly fetchedAt: string;
  readonly links: readonly WebExtractedLink[];
  readonly total: number;
  readonly durationMs: number;
}

/** RSS / Atom 单条订阅内容。 */
export interface WebFeedItem {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly summary: string;
  readonly author: string | null;
  readonly publishedAt: string | null;
}

/** 订阅源解析结果。 */
export interface WebReadFeedResult {
  readonly schemaVersion: 1;
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly fetchedAt: string;
  readonly feedFormat: "rss" | "atom";
  readonly feedTitle: string;
  readonly siteUrl: string | null;
  readonly items: readonly WebFeedItem[];
  readonly durationMs: number;
}

/** 单条统一搜索结果。 */
export interface WebSearchResultItem {
  readonly rank: number;
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly source: string;
  readonly publishedAt?: string;
}

/** 搜索结果集合。 */
export interface WebSearchResult {
  readonly schemaVersion: 1;
  readonly query: string;
  readonly provider: string;
  readonly fetchedAt: string;
  readonly items: readonly WebSearchResultItem[];
  readonly durationMs: number;
}

/** web-explorer 宿主端口接口。 */
export interface WebExplorerPort {
  inspectUrl(
    url: string,
    options?: WebInspectOptions,
  ): Promise<WebInspectResult>;
  readPage(
    url: string,
    options?: WebReadPageOptions,
  ): Promise<WebReadPageResult>;
  extractLinks(
    url: string,
    options?: WebExtractLinksOptions,
  ): Promise<WebExtractLinksResult>;
  readFeed(
    url: string,
    options?: WebReadFeedOptions,
  ): Promise<WebReadFeedResult>;
  search(query: string, options?: WebSearchOptions): Promise<WebSearchResult>;
  isSearchConfigured(): boolean;
  getSearchProviderName(): WebExplorerSearchProviderKind | null;
}
