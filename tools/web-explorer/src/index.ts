/**
 * web-explorer 零副作用库入口（exports["."]）。
 * 导入本模块不会读取 process.argv、不读取环境变量、不访问磁盘或发起网络请求。
 * 遵循 TOOLS_API.md：仅导出类、稳定常量与公共类型。
 */
export { WebExplorer } from "./explorer.ts";
export {
  WEB_EXPLORER_ERROR_CODES,
  WebExplorerError,
} from "./errors.ts";
export { BraveSearchProvider } from "./search/brave.ts";
export { SearxngSearchProvider } from "./search/searxng.ts";
export { TavilySearchProvider } from "./search/tavily.ts";
export { SCHEMA_VERSION } from "./types.ts";

export type {
  SerializedWebExplorerError,
  WebExplorerErrorCode,
  WebExplorerErrorOptions,
} from "./errors.ts";
export type { BraveSearchProviderOptions } from "./search/brave.ts";
export type { SearxngSearchProviderOptions } from "./search/searxng.ts";
export type { TavilySearchProviderOptions } from "./search/tavily.ts";
export type {
  DnsLookupFn,
  DnsLookupRecord,
  ExtractLinksOptions,
  ExtractLinksResult,
  ExtractedLink,
  FeedItem,
  FetchFn,
  GateDetectionResult,
  GateKind,
  InspectUrlResult,
  NowFn,
  ReadFeedOptions,
  ReadFeedResult,
  ReadPageOptions,
  ReadPageResult,
  SchemaVersion,
  SearchOptions,
  SearchProvider,
  SearchResult,
  SearchResultItem,
  SleepFn,
  WebExplorerOptions,
} from "./types.ts";
