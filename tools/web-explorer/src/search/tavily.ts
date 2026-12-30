import { WEB_EXPLORER_ERROR_CODES, WebExplorerError } from "../errors.ts";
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

export const DEFAULT_TAVILY_ENDPOINT = "https://api.tavily.com/search";

export interface TavilySearchProviderOptions {
  /** 显式传入的 Tavily API Key，严禁写入日志/缓存/错误响应。 */
  readonly apiKey: string;
  readonly endpoint?: string;
  readonly searchDepth?: "basic" | "advanced";
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly userAgent?: string;
  readonly fetchImpl?: FetchFn;
}

/**
 * Tavily Search API 适配器（不读取环境变量，apiKey 必须显式传入）。
 */
export class TavilySearchProvider implements SearchProvider {
  readonly name = "tavily";
  private readonly apiKey: string;
  private readonly endpointUrl: string;
  private readonly searchDepth: "basic" | "advanced";
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly userAgent: string;
  private readonly fetchImpl: FetchFn;

  constructor(options: TavilySearchProviderOptions) {
    this.apiKey = validateApiKey(options.apiKey, this.name);
    this.endpointUrl = validateSearchEndpoint(
      options.endpoint ?? DEFAULT_TAVILY_ENDPOINT,
      "endpoint",
    );
    const depth = options.searchDepth ?? "basic";
    if (depth !== "basic" && depth !== "advanced") {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        'searchDepth 必须是 "basic" 或 "advanced"',
        { details: { searchDepth: depth } },
      );
    }
    this.searchDepth = depth;
    const http = validateAdapterHttpOptions(options);
    this.timeoutMs = http.timeoutMs;
    this.maxBytes = http.maxBytes;
    this.userAgent = http.userAgent;
    this.fetchImpl = http.fetchImpl;
  }

  async search(query: string, options?: SearchOptions): Promise<readonly SearchResultItem[]> {
    const cleanedQuery = validateSearchQuery(query);
    const limit = validateSearchLimit(options?.limit);

    const requestBody = JSON.stringify({
      query: cleanedQuery,
      max_results: limit,
      search_depth: this.searchDepth,
      include_answer: false,
      include_raw_content: false,
    });

    const payload = await fetchSearchJson({
      url: this.endpointUrl,
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": this.userAgent,
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: requestBody,
      timeoutMs: this.timeoutMs,
      maxBytes: this.maxBytes,
      fetchImpl: this.fetchImpl,
      signal: options?.signal,
      secretToRedact: this.apiKey,
      providerName: this.name,
    });

    const rawResults =
      typeof payload === "object" &&
      payload !== null &&
      Array.isArray((payload as Record<string, unknown>)["results"])
        ? ((payload as Record<string, unknown>)["results"] as unknown[])
        : [];

    const candidates = rawResults
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .map((item) => ({
        title: item["title"],
        url: item["url"],
        snippet: item["content"],
        source: this.name,
        publishedAt: item["published_date"],
      }));

    return normalizeSearchItems(candidates, this.name, limit);
  }
}
