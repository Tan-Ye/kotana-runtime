import {
  fetchSearchJson,
  normalizeSearchItems,
  validateAdapterHttpOptions,
  validateApiKey,
  validateSearchEndpoint,
  validateSearchLimit,
  validateSearchQuery,
} from "./provider.ts";
import type {
  FetchFn,
  SearchOptions,
  SearchProvider,
  SearchResultItem,
} from "../types.ts";

export const DEFAULT_BRAVE_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";

export interface BraveSearchProviderOptions {
  /** 显式传入的 Brave Search API Key，严禁写入日志/缓存/错误响应。 */
  readonly apiKey: string;
  readonly endpoint?: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly userAgent?: string;
  readonly fetchImpl?: FetchFn;
}

/**
 * Brave Search API 适配器（不读取环境变量，apiKey 必须显式传入）。
 */
export class BraveSearchProvider implements SearchProvider {
  readonly name = "brave";
  private readonly apiKey: string;
  private readonly endpointUrl: string;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly userAgent: string;
  private readonly fetchImpl: FetchFn;

  constructor(options: BraveSearchProviderOptions) {
    this.apiKey = validateApiKey(options.apiKey, this.name);
    this.endpointUrl = validateSearchEndpoint(
      options.endpoint ?? DEFAULT_BRAVE_ENDPOINT,
      "endpoint",
    );
    const http = validateAdapterHttpOptions(options);
    this.timeoutMs = http.timeoutMs;
    this.maxBytes = http.maxBytes;
    this.userAgent = http.userAgent;
    this.fetchImpl = http.fetchImpl;
  }

  async search(query: string, options?: SearchOptions): Promise<readonly SearchResultItem[]> {
    const cleanedQuery = validateSearchQuery(query);
    const limit = validateSearchLimit(options?.limit);

    const requestUrl = new URL(this.endpointUrl);
    requestUrl.searchParams.set("q", cleanedQuery);
    requestUrl.searchParams.set("count", String(limit));
    if (options?.language && options.language.trim().length > 0) {
      requestUrl.searchParams.set("search_lang", options.language.trim());
    }

    const payload = await fetchSearchJson({
      url: requestUrl.toString(),
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": this.userAgent,
        "X-Subscription-Token": this.apiKey,
      },
      timeoutMs: this.timeoutMs,
      maxBytes: this.maxBytes,
      fetchImpl: this.fetchImpl,
      signal: options?.signal,
      secretToRedact: this.apiKey,
      providerName: this.name,
    });

    const webObj =
      typeof payload === "object" && payload !== null
        ? (payload as Record<string, unknown>)["web"]
        : undefined;
    const rawResults =
      typeof webObj === "object" &&
      webObj !== null &&
      Array.isArray((webObj as Record<string, unknown>)["results"])
        ? ((webObj as Record<string, unknown>)["results"] as unknown[])
        : [];

    const candidates = rawResults
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .map((item) => ({
        title: item["title"],
        url: item["url"],
        snippet: item["description"],
        source: this.name,
        publishedAt: item["page_age"] ?? item["age"],
      }));

    return normalizeSearchItems(candidates, this.name, limit);
  }
}
