import {
  fetchSearchJson,
  normalizeSearchItems,
  validateAdapterHttpOptions,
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

export interface SearxngSearchProviderOptions {
  /** 显式传入的 SearXNG 服务地址（如 http://127.0.0.1:8080 或完整 /search 地址）。 */
  readonly endpoint: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly userAgent?: string;
  readonly fetchImpl?: FetchFn;
}

/** 将根地址安全拼接为 /search 查询地址。 */
function resolveSearxngSearchUrl(endpoint: string): URL {
  const url = new URL(endpoint);
  const trimmedPath = url.pathname.replace(/\/+$/u, "");
  if (!trimmedPath.endsWith("/search")) {
    url.pathname = `${trimmedPath}/search`;
  }
  return url;
}

/**
 * SearXNG JSON 搜索适配器（不读取环境变量，endpoint 必须显式传入）。
 */
export class SearxngSearchProvider implements SearchProvider {
  readonly name = "searxng";
  private readonly endpointUrl: string;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly userAgent: string;
  private readonly fetchImpl: FetchFn;

  constructor(options: SearxngSearchProviderOptions) {
    this.endpointUrl = validateSearchEndpoint(options.endpoint, "endpoint");
    const http = validateAdapterHttpOptions(options);
    this.timeoutMs = http.timeoutMs;
    this.maxBytes = http.maxBytes;
    this.userAgent = http.userAgent;
    this.fetchImpl = http.fetchImpl;
  }

  async search(query: string, options?: SearchOptions): Promise<readonly SearchResultItem[]> {
    const cleanedQuery = validateSearchQuery(query);
    const limit = validateSearchLimit(options?.limit);

    const requestUrl = resolveSearxngSearchUrl(this.endpointUrl);
    requestUrl.searchParams.set("q", cleanedQuery);
    requestUrl.searchParams.set("format", "json");
    if (options?.language && options.language.trim().length > 0) {
      requestUrl.searchParams.set("language", options.language.trim());
    }

    const payload = await fetchSearchJson({
      url: requestUrl.toString(),
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": this.userAgent,
      },
      timeoutMs: this.timeoutMs,
      maxBytes: this.maxBytes,
      fetchImpl: this.fetchImpl,
      signal: options?.signal,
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
        snippet: item["content"] ?? item["snippet"],
        source: item["engine"] ?? this.name,
        publishedAt: item["publishedDate"],
      }));

    return normalizeSearchItems(candidates, this.name, limit);
  }
}
