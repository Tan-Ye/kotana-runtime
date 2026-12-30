import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  WEB_EXPLORER_PORT_ERROR_CODES,
  WebExplorerPortError,
  type WebExplorerConfig,
  type WebExplorerPort,
  type WebExplorerPortErrorCode,
  type WebExplorerSearchConfig,
  type WebExplorerSearchProviderKind,
  type WebExtractLinksOptions,
  type WebExtractLinksResult,
  type WebInspectOptions,
  type WebInspectResult,
  type WebReadFeedOptions,
  type WebReadFeedResult,
  type WebReadPageOptions,
  type WebReadPageResult,
  type WebSearchOptions,
  type WebSearchResult,
} from "../../ports/web-explorer.js";

/** DNS 解析记录（与工具签名兼容）。 */
export interface WebExplorerDnsRecord {
  readonly address: string;
  readonly family: number;
}

/** 适配器可选测试/宿主注入依赖。 */
export interface WebExplorerAdapterOptions {
  /** web-explorer 零副作用库入口绝对路径（通常为 tools/web-explorer/src/index.ts）。 */
  readonly libPath: string;
  /** 经宿主校验的不可变配置（严禁从调用参数动态覆写安全边界）。 */
  readonly config: WebExplorerConfig;
  /** 测试注入：自定义模块加载器。 */
  readonly loadModule?: (libPath: string) => Promise<unknown>;
  /** 测试注入：fetch 实现。 */
  readonly fetchImpl?: (
    input: string | URL,
    init?: RequestInit,
  ) => Promise<Response>;
  /** 测试注入：DNS 解析函数。 */
  readonly dnsLookup?: (
    hostname: string,
  ) => Promise<readonly WebExplorerDnsRecord[]>;
  /** 测试注入：时钟函数。 */
  readonly now?: () => number;
  /** 测试注入：可取消等待函数。 */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** 诊断日志回调。 */
  readonly log?: (level: "info" | "warn", message: string) => void;
}

/** 工具模块最小契约（动态加载，避免 app/ 静态依赖 tools/ 源码）。 */
interface ToolWebExplorerInstance {
  inspectUrl(url: string): Promise<WebInspectResult>;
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
}

interface ToolSearchProviderInstance {
  readonly name: string;
  search(
    query: string,
    options?: WebSearchOptions,
  ): Promise<readonly unknown[]>;
}

interface ToolWebExplorerModule {
  readonly WebExplorer: new (
    options?: Record<string, unknown>,
  ) => ToolWebExplorerInstance;
  readonly SearxngSearchProvider?: new (
    options: Record<string, unknown>,
  ) => ToolSearchProviderInstance;
  readonly BraveSearchProvider?: new (
    options: Record<string, unknown>,
  ) => ToolSearchProviderInstance;
  readonly TavilySearchProvider?: new (
    options: Record<string, unknown>,
  ) => ToolSearchProviderInstance;
}

const VALID_PORT_ERROR_CODES = new Set<string>(
  Object.values(WEB_EXPLORER_PORT_ERROR_CODES),
);

/**
 * 独立工具 `web-explorer` 适配器。
 *
 * - 构造阶段零 I/O、零网络请求；
 * - 首次调用时按 `libPath` 延迟加载工具并缓存单个 `WebExplorer` 实例（跨调用共享域名限速）；
 * - 加载失败不缓存失败 Promise，工具补齐后同一实例可直接重试；
 * - 所有对外错误统一转为 `WebExplorerPortError` 并强制脱敏 `search.apiKey`。
 */
export class WebExplorerAdapter implements WebExplorerPort {
  private readonly libPath: string;
  private readonly config: WebExplorerConfig;
  private readonly effectiveSearch: WebExplorerSearchConfig | undefined;
  private readonly effectiveSearchConfigError: string | undefined;
  private readonly customLoader:
    | ((libPath: string) => Promise<unknown>)
    | undefined;
  private readonly fetchImpl: WebExplorerAdapterOptions["fetchImpl"];
  private readonly dnsLookup: WebExplorerAdapterOptions["dnsLookup"];
  private readonly now: WebExplorerAdapterOptions["now"];
  private readonly sleep: WebExplorerAdapterOptions["sleep"];
  private readonly log: (level: "info" | "warn", message: string) => void;
  private instancePromise: Promise<ToolWebExplorerInstance> | undefined;

  constructor(options: WebExplorerAdapterOptions) {
    const trimmedPath = options.libPath.trim();
    if (!trimmedPath) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.INVALID_CONFIG,
        "web-explorer libPath 不能为空",
      );
    }
    if (
      typeof options.config !== "object" ||
      options.config === null ||
      Array.isArray(options.config)
    ) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.INVALID_CONFIG,
        "web-explorer config 必须是对象",
      );
    }

    this.libPath = path.resolve(trimmedPath);
    this.config = options.config;
    const resolvedSearch = resolveEffectiveSearch(options.config);
    this.effectiveSearch = resolvedSearch.search;
    this.effectiveSearchConfigError = resolvedSearch.error;
    this.customLoader = options.loadModule;
    this.fetchImpl = options.fetchImpl;
    this.dnsLookup = options.dnsLookup;
    this.now = options.now;
    this.sleep = options.sleep;
    this.log = options.log ?? (() => undefined);
  }

  isSearchConfigured(): boolean {
    return this.effectiveSearch !== undefined;
  }

  getSearchProviderName(): WebExplorerSearchProviderKind | null {
    return this.effectiveSearch?.provider ?? null;
  }

  async inspectUrl(
    url: string,
    options?: WebInspectOptions,
  ): Promise<WebInspectResult> {
    if (isSignalAborted(options?.signal)) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
        "网页检查已取消",
      );
    }
    try {
      const explorer = await this.load();
      if (isSignalAborted(options?.signal)) {
        throw new WebExplorerPortError(
          WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
          "网页检查已取消",
        );
      }
      const result = await explorer.inspectUrl(url);
      if (isSignalAborted(options?.signal)) {
        throw new WebExplorerPortError(
          WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
          "网页检查已取消",
        );
      }
      return result;
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async readPage(
    url: string,
    options?: WebReadPageOptions,
  ): Promise<WebReadPageResult> {
    if (options?.signal?.aborted === true) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
        "网页读取已取消",
      );
    }
    try {
      const explorer = await this.load();
      return await explorer.readPage(url, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async extractLinks(
    url: string,
    options?: WebExtractLinksOptions,
  ): Promise<WebExtractLinksResult> {
    if (options?.signal?.aborted === true) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
        "链接提取已取消",
      );
    }
    try {
      const explorer = await this.load();
      return await explorer.extractLinks(url, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async readFeed(
    url: string,
    options?: WebReadFeedOptions,
  ): Promise<WebReadFeedResult> {
    if (options?.signal?.aborted === true) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
        "订阅源读取已取消",
      );
    }
    try {
      const explorer = await this.load();
      return await explorer.readFeed(url, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async search(
    query: string,
    options?: WebSearchOptions,
  ): Promise<WebSearchResult> {
    if (options?.signal?.aborted === true) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
        "网页检索已取消",
      );
    }
    if (this.effectiveSearch === undefined) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.SEARCH_NOT_CONFIGURED,
        this.effectiveSearchConfigError ??
          "尚未配置搜索源，请先配置搜索源后再执行检索。",
      );
    }
    try {
      const explorer = await this.load();
      return await explorer.search(query, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  private load(): Promise<ToolWebExplorerInstance> {
    this.instancePromise ??= this.createInstance().catch((error: unknown) => {
      // 失败不缓存，便于工具文件补齐后在同一实例上重试。
      this.instancePromise = undefined;
      throw error;
    });
    return this.instancePromise;
  }

  private async createInstance(): Promise<ToolWebExplorerInstance> {
    let rawModule: unknown;

    if (this.customLoader !== undefined) {
      rawModule = await this.customLoader(this.libPath);
    } else {
      if (!existsSync(this.libPath)) {
        throw new WebExplorerPortError(
          WEB_EXPLORER_PORT_ERROR_CODES.TOOL_NOT_FOUND,
          `未找到 web-explorer 工具入口：${this.libPath}`,
        );
      }
      try {
        rawModule = await import(
          /* @vite-ignore */ pathToFileURL(this.libPath).href
        );
      } catch (error) {
        throw new WebExplorerPortError(
          WEB_EXPLORER_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
          `加载 web-explorer 工具入口失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    }

    if (
      typeof rawModule !== "object" ||
      rawModule === null ||
      typeof (rawModule as ToolWebExplorerModule).WebExplorer !== "function"
    ) {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
        `web-explorer 入口未导出 WebExplorer 类：${this.libPath}`,
      );
    }

    const mod = rawModule as ToolWebExplorerModule;
    const searchProvider = this.createSearchProvider(mod);

    const explorerOptions: Record<string, unknown> = {
      allowProxyFakeIp: this.config.allowProxyFakeIp,
    };
    if (this.config.cacheEnabled && this.config.cacheDir !== undefined) {
      explorerOptions["cacheDir"] = this.config.cacheDir;
    }
    if (this.config.cacheTtlMs !== undefined) {
      explorerOptions["cacheTtlMs"] = this.config.cacheTtlMs;
    }
    if (this.config.timeoutMs !== undefined) {
      explorerOptions["timeoutMs"] = this.config.timeoutMs;
    }
    if (this.config.maxBytes !== undefined) {
      explorerOptions["maxBytes"] = this.config.maxBytes;
    }
    if (this.config.maxRedirects !== undefined) {
      explorerOptions["maxRedirects"] = this.config.maxRedirects;
    }
    if (this.config.maxTextChars !== undefined) {
      explorerOptions["maxTextChars"] = this.config.maxTextChars;
    }
    if (this.config.minDomainIntervalMs !== undefined) {
      explorerOptions["minDomainIntervalMs"] = this.config.minDomainIntervalMs;
    }
    if (this.config.allowedDomains !== undefined) {
      explorerOptions["allowedDomains"] = [...this.config.allowedDomains];
    }
    if (this.config.blockedDomains !== undefined) {
      explorerOptions["blockedDomains"] = [...this.config.blockedDomains];
    }
    if (this.config.userAgent !== undefined) {
      explorerOptions["userAgent"] = this.config.userAgent;
    }
    if (searchProvider !== undefined) {
      explorerOptions["searchProvider"] = searchProvider;
    }
    if (this.fetchImpl !== undefined) {
      explorerOptions["fetchImpl"] = this.fetchImpl;
    }
    if (this.dnsLookup !== undefined) {
      explorerOptions["dnsLookup"] = this.dnsLookup;
    }
    if (this.now !== undefined) {
      explorerOptions["now"] = this.now;
    }
    if (this.sleep !== undefined) {
      explorerOptions["sleep"] = this.sleep;
    }

    const instance = new mod.WebExplorer(explorerOptions);
    this.log("info", `已加载 web-explorer 工具入口：${this.libPath}`);
    return instance;
  }

  private createSearchProvider(
    mod: ToolWebExplorerModule,
  ): ToolSearchProviderInstance | undefined {
    const search = this.effectiveSearch;
    if (search === undefined) {
      return undefined;
    }

    const common: Record<string, unknown> = {};
    if (this.config.timeoutMs !== undefined) {
      common["timeoutMs"] = this.config.timeoutMs;
    }
    if (this.config.maxBytes !== undefined) {
      common["maxBytes"] = this.config.maxBytes;
    }
    if (this.config.userAgent !== undefined) {
      common["userAgent"] = this.config.userAgent;
    }
    if (this.fetchImpl !== undefined) {
      common["fetchImpl"] = this.fetchImpl;
    }

    if (search.provider === "searxng") {
      if (typeof mod.SearxngSearchProvider !== "function") {
        throw new WebExplorerPortError(
          WEB_EXPLORER_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
          `web-explorer 入口未导出 SearxngSearchProvider：${this.libPath}`,
        );
      }
      return new mod.SearxngSearchProvider({
        ...common,
        endpoint: search.endpoint,
      });
    }

    if (search.provider === "brave") {
      if (typeof mod.BraveSearchProvider !== "function") {
        throw new WebExplorerPortError(
          WEB_EXPLORER_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
          `web-explorer 入口未导出 BraveSearchProvider：${this.libPath}`,
        );
      }
      const opts: Record<string, unknown> = {
        ...common,
        apiKey: search.apiKey,
      };
      if (search.endpoint !== undefined) {
        opts["endpoint"] = search.endpoint;
      }
      return new mod.BraveSearchProvider(opts);
    }

    if (typeof mod.TavilySearchProvider !== "function") {
      throw new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
        `web-explorer 入口未导出 TavilySearchProvider：${this.libPath}`,
      );
    }
    const opts: Record<string, unknown> = {
      ...common,
      apiKey: search.apiKey,
    };
    if (search.endpoint !== undefined) {
      opts["endpoint"] = search.endpoint;
    }
    if (search.searchDepth !== undefined) {
      opts["searchDepth"] = search.searchDepth;
    }
    return new mod.TavilySearchProvider(opts);
  }

  private normalizeError(error: unknown): WebExplorerPortError {
    const secret = this.effectiveSearch?.apiKey;
    const sanitize = (text: string): string => redactSecret(text, secret);
    const sanitizeDetails = (
      details: Readonly<Record<string, unknown>> | undefined,
    ): Readonly<Record<string, unknown>> | undefined => {
      if (details === undefined) {
        return undefined;
      }
      if (!secret) {
        return details;
      }
      try {
        return JSON.parse(
          sanitize(JSON.stringify(details)),
        ) as Readonly<Record<string, unknown>>;
      } catch {
        return undefined;
      }
    };
    // 持有 apiKey 时不再挂载原始未脱敏 cause，防止日志/util.inspect 打印异常链泄漏密钥。
    const withCause = (
      cause: unknown,
    ): { readonly cause?: unknown } => (secret ? {} : { cause });

    if (error instanceof WebExplorerPortError) {
      if (!secret) {
        return error;
      }
      const details = sanitizeDetails(error.details);
      return new WebExplorerPortError(error.code, sanitize(error.message), {
        ...(error.statusCode === undefined
          ? {}
          : { statusCode: error.statusCode }),
        ...(error.url === undefined ? {} : { url: sanitize(error.url) }),
        ...(details === undefined ? {} : { details }),
      });
    }

    if (isAbortError(error)) {
      return new WebExplorerPortError(
        WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
        "网页操作已取消",
        withCause(error),
      );
    }

    if (isRecord(error)) {
      const rawCode = error["code"];
      if (typeof rawCode === "string" && VALID_PORT_ERROR_CODES.has(rawCode)) {
        const message =
          typeof error["message"] === "string"
            ? sanitize(error["message"])
            : `web-explorer 调用失败（${rawCode}）`;
        const statusCode =
          typeof error["statusCode"] === "number"
            ? error["statusCode"]
            : undefined;
        const url =
          typeof error["url"] === "string" ? sanitize(error["url"]) : undefined;
        const details = isRecord(error["details"])
          ? sanitizeDetails(error["details"])
          : undefined;
        return new WebExplorerPortError(
          rawCode as WebExplorerPortErrorCode,
          message,
          {
            ...(statusCode === undefined ? {} : { statusCode }),
            ...(url === undefined ? {} : { url }),
            ...(details === undefined ? {} : { details }),
            ...withCause(error),
          },
        );
      }
    }

    const message = error instanceof Error ? error.message : String(error);
    return new WebExplorerPortError(
      WEB_EXPLORER_PORT_ERROR_CODES.NETWORK_ERROR,
      sanitize(message),
      withCause(error),
    );
  }
}

/** 构造期归位搜索配置，防止绕过 loadWebExplorerConfig 直传缺参 search 时误报已配置。 */
function resolveEffectiveSearch(config: WebExplorerConfig): {
  readonly search: WebExplorerSearchConfig | undefined;
  readonly error: string | undefined;
} {
  const raw = config.search;
  if (raw === undefined) {
    return {
      search: undefined,
      error: config.searchConfigError,
    };
  }
  const provider = raw.provider;
  const endpoint = raw.endpoint?.trim() || undefined;
  const apiKey = raw.apiKey?.trim() || undefined;
  if (provider === "searxng" && endpoint === undefined) {
    return {
      search: undefined,
      error:
        config.searchConfigError ??
        "搜索源 searxng 缺少 endpoint，请配置 KOTANA_WEB_EXPLORER_SEARCH_ENDPOINT 或 config.json 的 webExplorer.search.endpoint。",
    };
  }
  if ((provider === "brave" || provider === "tavily") && apiKey === undefined) {
    return {
      search: undefined,
      error:
        config.searchConfigError ??
        `搜索源 ${provider} 缺少 KOTANA_WEB_EXPLORER_SEARCH_API_KEY，请通过环境变量注入密钥。`,
    };
  }
  return {
    search: {
      provider,
      ...(endpoint === undefined ? {} : { endpoint }),
      ...(apiKey === undefined ? {} : { apiKey }),
      ...(provider === "tavily" && raw.searchDepth !== undefined
        ? { searchDepth: raw.searchDepth }
        : {}),
    },
    error: undefined,
  };
}

function redactSecret(text: string, secret: string | undefined): string {
  if (!secret || !text.includes(secret)) {
    return text;
  }
  return text.split(secret).join("[REDACTED]");
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === "AbortError" || error.name === "CancelledError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
