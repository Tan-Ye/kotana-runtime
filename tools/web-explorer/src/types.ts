/** 对外 JSON 输出契约版本号，字段只增不减。 */
export const SCHEMA_VERSION = 1 as const;

export type SchemaVersion = typeof SCHEMA_VERSION;

/** DNS 解析返回的单个地址记录。 */
export interface DnsLookupRecord {
  readonly address: string;
  readonly family: number;
}

/** 可注入的 DNS 解析函数，必须返回主机名对应的全部 IP 记录。 */
export type DnsLookupFn = (hostname: string) => Promise<readonly DnsLookupRecord[]>;

/** 可注入的 fetch 实现（与标准 Web Fetch 签名兼容）。 */
export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** 可注入的单调/当前时钟函数，返回毫秒时间戳。 */
export type NowFn = () => number;

/** 可注入的可取消等待函数，便于离线测试确定性验证限速与超时。 */
export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

/** 搜索源端口接口，由外部或内建适配器实现。 */
export interface SearchProvider {
  readonly name: string;
  search(query: string, options?: SearchOptions): Promise<readonly SearchResultItem[]>;
}

/** WebExplorer 构造选项；所有基础配置必须由调用方显式传入。 */
export interface WebExplorerOptions {
  /** 可选磁盘缓存目录，必须为绝对路径；未传则纯内存无落盘。 */
  readonly cacheDir?: string;
  /** 磁盘缓存有效期（毫秒）。 */
  readonly cacheTtlMs?: number;
  /** 单次请求总超时（毫秒，含重定向与正文读取），默认 15000。 */
  readonly timeoutMs?: number;
  /** 单次响应体最大字节数，默认 2MB。 */
  readonly maxBytes?: number;
  /** 最大重定向跳数，默认 5。 */
  readonly maxRedirects?: number;
  /** 正文最大保留字符数，默认 16000。 */
  readonly maxTextChars?: number;
  /** 同一主机名两次请求的最小间隔（毫秒），默认 1000。 */
  readonly minDomainIntervalMs?: number;
  /** 允许访问的域名白名单（精确或子域名匹配）；未传表示不限白名单。 */
  readonly allowedDomains?: readonly string[];
  /** 禁止访问的域名黑名单（优先级高于白名单）。 */
  readonly blockedDomains?: readonly string[];
  /**
   * 允许域名经 DNS 解析到 198.18.0.0/15（常见本机 TUN/Fake-IP 代理地址池），默认 false。
   * 仅作用于域名 DNS 解析结果；URL 字面量 IP（如 http://198.18.0.1/）与其余受禁网段仍硬拦截。
   */
  readonly allowProxyFakeIp?: boolean;
  /** 自定义 User-Agent。 */
  readonly userAgent?: string;
  /** 显式配置的搜索适配器。 */
  readonly searchProvider?: SearchProvider;
  /** 测试或宿主注入的 fetch 实现。 */
  readonly fetchImpl?: FetchFn;
  /** 测试或宿主注入的 DNS 解析函数。 */
  readonly dnsLookup?: DnsLookupFn;
  /** 测试或宿主注入的时钟函数。 */
  readonly now?: NowFn;
  /** 测试或宿主注入的等待函数。 */
  readonly sleep?: SleepFn;
}

export interface ReadPageOptions {
  /** 覆盖默认的正文最大字符数。 */
  readonly maxChars?: number;
  /** 是否跳过缓存读取（仍按策略更新缓存）。 */
  readonly skipCache?: boolean;
  /** 外部取消信号。 */
  readonly signal?: AbortSignal;
}

export interface ExtractLinksOptions {
  /** 仅返回与最终页面同源的链接。 */
  readonly sameOriginOnly?: boolean;
  /** 外部取消信号。 */
  readonly signal?: AbortSignal;
}

export interface ReadFeedOptions {
  /** 最大返回条目数。 */
  readonly limit?: number;
  /** 外部取消信号。 */
  readonly signal?: AbortSignal;
}

export interface SearchOptions {
  /** 最大返回结果数。 */
  readonly limit?: number;
  /** 可选语言偏好代码。 */
  readonly language?: string;
  /** 外部取消信号。 */
  readonly signal?: AbortSignal;
}

/** URL 安全性检查结果（仅校验协议、域名策略与 SSRF，不下载正文）。 */
export interface InspectUrlResult {
  readonly schemaVersion: SchemaVersion;
  readonly inputUrl: string;
  readonly normalizedUrl: string;
  readonly protocol: "http:" | "https:";
  readonly hostname: string;
  readonly port: string;
  readonly resolvedAddresses: readonly string[];
  readonly allowed: true;
}

/** 规范化后的页面链接。 */
export interface ExtractedLink {
  readonly href: string;
  readonly text: string;
  readonly sameOrigin: boolean;
}

/** 网页阅读结果。 */
export interface ReadPageResult {
  readonly schemaVersion: SchemaVersion;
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
  readonly links: readonly ExtractedLink[];
  readonly fromCache: boolean;
  readonly durationMs: number;
}

/** 链接提取结果。 */
export interface ExtractLinksResult {
  readonly schemaVersion: SchemaVersion;
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly fetchedAt: string;
  readonly links: readonly ExtractedLink[];
  readonly total: number;
  readonly durationMs: number;
}

/** RSS / Atom 单条订阅内容。 */
export interface FeedItem {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly summary: string;
  readonly author: string | null;
  readonly publishedAt: string | null;
}

/** 订阅源解析结果。 */
export interface ReadFeedResult {
  readonly schemaVersion: SchemaVersion;
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly fetchedAt: string;
  readonly feedFormat: "rss" | "atom";
  readonly feedTitle: string;
  readonly siteUrl: string | null;
  readonly items: readonly FeedItem[];
  readonly durationMs: number;
}

/** 单条统一搜索结果。 */
export interface SearchResultItem {
  readonly rank: number;
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly source: string;
  readonly publishedAt?: string;
}

/** 搜索结果集合。 */
export interface SearchResult {
  readonly schemaVersion: SchemaVersion;
  readonly query: string;
  readonly provider: string;
  readonly fetchedAt: string;
  readonly items: readonly SearchResultItem[];
  readonly durationMs: number;
}

/** 访问门禁类型。 */
export type GateKind =
  | "captcha"
  | "cloudflare_challenge"
  | "login_wall"
  | "paywall"
  | "rate_limit";

/** 门禁检测结果。 */
export interface GateDetectionResult {
  readonly blocked: boolean;
  readonly kind?: GateKind;
  readonly reason?: string;
  readonly signals: readonly string[];
}
