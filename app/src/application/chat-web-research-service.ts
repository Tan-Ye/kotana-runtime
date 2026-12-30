/**
 * 日常对话主动查资料应用服务。
 *
 * 在 `WebExplorerService` 门禁服务之上串联：
 * 1. 外部联系人硬隔离（不调用搜索/读页、不读取本地私密记忆）；
 * 2. 确定性意图规划与敏感凭据/本机路径拦截；
 * 3. `local_only` 记忆重叠硬拦截（命中则 0 次外发且不回显私密正文）；
 * 4. 急停/预算水位阻断与搜索源未配置/网络异常的诚实说明；
 * 5. 抓取内容清洗与长度收敛，交由 `PromptAssembler` 放入不可信围栏。
 */
import type { Memory } from "persistent-memory";
import { CognitionGatewayError } from "../domain/cognition.js";
import { ExecutionPausedError } from "../domain/execution-control.js";
import {
  MAX_CHAT_READ_URLS,
  containsSensitiveOutboundText,
  expandOutboundForOverlapCheck,
  hasLocalOnlyMemoryOverlap,
  planChatWebResearch,
  sanitizeUntrustedWebText,
  type ChatWebResearchMode,
  type ChatWebResearchPromptContext,
  type ChatWebResearchStatus,
  type ChatWebSourceItem,
} from "../domain/chat-web-research.js";
import type { MessageOrigin } from "../domain/message.js";
import {
  WEB_EXPLORER_PORT_ERROR_CODES,
  isWebExplorerPortError,
} from "../ports/web-explorer.js";
import type { WebExplorerService } from "./web-explorer-service.js";

/** ChatWebResearchService 构造选项。 */
export interface ChatWebResearchServiceOptions {
  readonly webExplorerService: Pick<
    WebExplorerService,
    "readPage" | "search" | "getStatus"
  >;
  readonly listLocalOnlyMemories?: () => Promise<readonly Memory[]>;
  readonly readTopSearchResult?: boolean;
  readonly maxReadUrls?: number;
  readonly maxSearchResults?: number;
  readonly maxPageChars?: number;
  readonly maxTopResultPageChars?: number;
  readonly now?: () => string;
}

/** 单轮对话查资料输入。 */
export interface ChatWebResearchInput {
  readonly userText: string;
  readonly origin?: MessageOrigin;
  readonly isExternalContact?: boolean;
  readonly signal?: AbortSignal;
}

/** 单轮对话查资料输出（供 RuntimeService 写精简运行日志与装配提示）。 */
export interface ChatWebResearchOutcome {
  readonly context: ChatWebResearchPromptContext;
  readonly status: ChatWebResearchStatus;
  readonly mode?: ChatWebResearchMode;
  readonly sourceCount: number;
  readonly errorCode?: string;
}

const DEFAULT_MAX_SEARCH_RESULTS = 5;
const DEFAULT_MAX_PAGE_CHARS = 1600;
const DEFAULT_MAX_TOP_RESULT_PAGE_CHARS = 1200;
const DEFAULT_MAX_SNIPPET_CHARS = 360;

/**
 * 日常对话主动查资料应用服务。
 */
export class ChatWebResearchService {
  private readonly webExplorerService: Pick<
    WebExplorerService,
    "readPage" | "search" | "getStatus"
  >;
  private readonly listLocalOnlyMemories:
    | (() => Promise<readonly Memory[]>)
    | undefined;
  private readonly readTopSearchResult: boolean;
  private readonly maxReadUrls: number;
  private readonly maxSearchResults: number;
  private readonly maxPageChars: number;
  private readonly maxTopResultPageChars: number;
  private readonly now: () => string;

  constructor(options: ChatWebResearchServiceOptions) {
    this.webExplorerService = options.webExplorerService;
    this.listLocalOnlyMemories = options.listLocalOnlyMemories;
    this.readTopSearchResult = options.readTopSearchResult ?? true;
    this.maxReadUrls = clampPositiveInt(options.maxReadUrls, MAX_CHAT_READ_URLS);
    this.maxSearchResults = clampPositiveInt(
      options.maxSearchResults,
      DEFAULT_MAX_SEARCH_RESULTS,
    );
    this.maxPageChars = clampPositiveInt(
      options.maxPageChars,
      DEFAULT_MAX_PAGE_CHARS,
    );
    this.maxTopResultPageChars = clampPositiveInt(
      options.maxTopResultPageChars,
      DEFAULT_MAX_TOP_RESULT_PAGE_CHARS,
    );
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 为本轮对话按意图执行只读网页读取或联网检索。 */
  async researchForTurn(
    input: ChatWebResearchInput,
  ): Promise<ChatWebResearchOutcome | undefined> {
    // 外部联系人会话硬隔离：零联网调用、零读取本地私密记忆。
    if (input.isExternalContact === true) {
      return undefined;
    }

    const plan = planChatWebResearch(input.userText);
    if (plan.kind === "none") {
      return undefined;
    }

    const fetchedAt = this.now();
    if (plan.kind === "blocked_sensitive") {
      return buildOutcome({
        status: "blocked",
        mode: plan.mode,
        notice: plan.reason,
        sources: [],
        fetchedAt,
        errorCode: "SENSITIVE_CONTENT_BLOCKED",
      });
    }

    if (input.signal?.aborted) {
      throw createAbortError(input.signal.reason);
    }

    if (plan.kind === "read_urls") {
      return this.executeReadUrls(plan.urls.slice(0, this.maxReadUrls), input, fetchedAt);
    }

    return this.executeSearch(plan.query, plan.readTopResult, input, fetchedAt);
  }

  private async executeReadUrls(
    targetUrls: readonly string[],
    input: ChatWebResearchInput,
    fetchedAt: string,
  ): Promise<ChatWebResearchOutcome> {
    const blockedByLocalOnly = await this.checkLocalOnlyOverlap(
      expandOutboundForOverlapCheck([input.userText, ...targetUrls]),
    );
    if (blockedByLocalOnly) {
      return buildOutcome({
        status: "blocked",
        mode: "read_page",
        notice: "链接内容与仅限本地保存的私密记忆重叠，已停止联网读取。",
        sources: [],
        fetchedAt,
        errorCode: "LOCAL_ONLY_BLOCKED",
      });
    }

    const sources: ChatWebSourceItem[] = [];
    const errors: string[] = [];
    let lastErrorCode: string | undefined;

    for (const url of targetUrls) {
      if (input.signal?.aborted) {
        throw createAbortError(input.signal.reason);
      }

      try {
        const page = await this.webExplorerService.readPage(url, {
          maxChars: this.maxPageChars,
          initiator: "user",
          purpose: "chat.web_read",
          category: "chat",
          channel: input.origin ?? "system",
          ...(input.signal ? { signal: input.signal } : {}),
        });
        const cleanBody = sanitizeUntrustedWebText(
          page.text || page.excerpt,
          this.maxPageChars,
        );
        sources.push({
          kind: "page",
          title: sanitizeUntrustedWebText(page.title || page.finalUrl, 160),
          url: page.finalUrl,
          excerpt: cleanBody || "该页面未提取到可读正文。",
          ...(page.publishedAt ? { publishedAt: page.publishedAt } : {}),
          ...(page.siteName ? { siteName: page.siteName } : {}),
          ...(page.truncated ? { truncated: true } : {}),
        });
      } catch (error) {
        if (isCancelError(error, input.signal)) {
          throw createAbortError(error);
        }
        if (isGateBlockedError(error)) {
          const notice = formatGateBlockedNotice(error);
          const errorCode =
            error instanceof ExecutionPausedError
              ? "EXECUTION_PAUSED"
              : error.code;
          return buildOutcome({
            status: "blocked",
            mode: "read_page",
            targetUrls,
            notice,
            sources: [],
            fetchedAt,
            errorCode,
          });
        }
        lastErrorCode = extractErrorCode(error);
        errors.push(formatSafeWebError(error));
      }
    }

    if (sources.length === 0) {
      return buildOutcome({
        status: "degraded",
        mode: "read_page",
        targetUrls,
        notice: errors[0] ?? "读取网页失败，请稍后重试或粘贴正文。",
        sources: [],
        fetchedAt,
        ...(lastErrorCode ? { errorCode: lastErrorCode } : {}),
      });
    }

    return buildOutcome({
      status: "fetched",
      mode: "read_page",
      targetUrls,
      ...(errors.length > 0
        ? { notice: `部分链接未能读取：${errors.join("；")}` }
        : {}),
      sources,
      fetchedAt,
    });
  }

  private async executeSearch(
    query: string,
    planReadTopResult: boolean,
    input: ChatWebResearchInput,
    fetchedAt: string,
  ): Promise<ChatWebResearchOutcome> {
    if (containsSensitiveOutboundText(query)) {
      return buildOutcome({
        status: "blocked",
        mode: "search",
        notice: "检测到查询内容可能包含敏感凭据或本机路径，已停止联网检索。",
        sources: [],
        fetchedAt,
        errorCode: "SENSITIVE_CONTENT_BLOCKED",
      });
    }

    const blockedByLocalOnly = await this.checkLocalOnlyOverlap(query);
    if (blockedByLocalOnly) {
      return buildOutcome({
        status: "blocked",
        mode: "search",
        notice: "查询内容与仅限本地保存的私密记忆重叠，已停止联网检索。",
        sources: [],
        fetchedAt,
        errorCode: "LOCAL_ONLY_BLOCKED",
      });
    }

    let searchResult;
    try {
      searchResult = await this.webExplorerService.search(query, {
        limit: this.maxSearchResults,
        initiator: "user",
        purpose: "chat.web_search",
        category: "chat",
        channel: input.origin ?? "system",
        ...(input.signal ? { signal: input.signal } : {}),
      });
    } catch (error) {
      if (isCancelError(error, input.signal)) {
        throw createAbortError(error);
      }
      if (isGateBlockedError(error)) {
        const errorCode =
          error instanceof ExecutionPausedError
            ? "EXECUTION_PAUSED"
            : error.code;
        return buildOutcome({
          status: "blocked",
          mode: "search",
          query,
          notice: formatGateBlockedNotice(error),
          sources: [],
          fetchedAt,
          errorCode,
        });
      }
      return buildOutcome({
        status: "degraded",
        mode: "search",
        query,
        notice: formatSafeWebError(error),
        sources: [],
        fetchedAt,
        errorCode: extractErrorCode(error),
      });
    }

    if (searchResult.items.length === 0) {
      return buildOutcome({
        status: "empty",
        mode: "search",
        query,
        notice: "未检索到相关的公开网页结果。",
        sources: [],
        fetchedAt,
      });
    }

    const sources: ChatWebSourceItem[] = searchResult.items
      .slice(0, this.maxSearchResults)
      .map((item) => ({
        kind: "search_result",
        title: sanitizeUntrustedWebText(item.title || item.url, 160),
        url: item.url,
        excerpt: sanitizeUntrustedWebText(
          item.snippet || "未提供摘要片段。",
          DEFAULT_MAX_SNIPPET_CHARS,
        ),
        ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
      }));

    if (this.readTopSearchResult && planReadTopResult && sources[0]) {
      const topUrl = sources[0].url;
      if (!containsSensitiveOutboundText(topUrl)) {
        try {
          const page = await this.webExplorerService.readPage(topUrl, {
            maxChars: this.maxTopResultPageChars,
            initiator: "user",
            purpose: "chat.web_read",
            category: "chat",
            channel: input.origin ?? "system",
            ...(input.signal ? { signal: input.signal } : {}),
          });
          const body = sanitizeUntrustedWebText(
            page.text || page.excerpt,
            this.maxTopResultPageChars,
          );
          if (body) {
            sources[0] = {
              kind: "page",
              title: sanitizeUntrustedWebText(
                page.title || sources[0].title || page.finalUrl,
                160,
              ),
              url: page.finalUrl,
              excerpt: body,
              ...(page.publishedAt
                ? { publishedAt: page.publishedAt }
                : sources[0].publishedAt
                  ? { publishedAt: sources[0].publishedAt }
                  : {}),
              ...(page.siteName ? { siteName: page.siteName } : {}),
              ...(page.truncated ? { truncated: true } : {}),
            };
          }
        } catch (error) {
          if (isCancelError(error, input.signal)) {
            throw createAbortError(error);
          }
          if (isGateBlockedError(error)) {
            return buildOutcome({
              status: "blocked",
              mode: "search",
              query,
              notice: formatGateBlockedNotice(error),
              sources: [],
              fetchedAt,
              errorCode:
                error instanceof ExecutionPausedError
                  ? "EXECUTION_PAUSED"
                  : error.code,
            });
          }
          // 首条读页遇到 403/超时/SSRF 等非致命失败时，保留搜索摘要即可。
        }
      }
    }

    return buildOutcome({
      status: "fetched",
      mode: "search",
      query,
      sources,
      fetchedAt,
    });
  }

  private async checkLocalOnlyOverlap(outboundText: string): Promise<boolean> {
    if (!this.listLocalOnlyMemories) return false;
    const memories = await this.listLocalOnlyMemories();
    if (memories.length === 0) return false;
    return hasLocalOnlyMemoryOverlap(
      outboundText,
      memories.map((item) => item.content),
    );
  }
}

function buildOutcome(params: {
  readonly status: ChatWebResearchStatus;
  readonly mode?: ChatWebResearchMode;
  readonly query?: string;
  readonly targetUrls?: readonly string[];
  readonly notice?: string;
  readonly sources: readonly ChatWebSourceItem[];
  readonly fetchedAt: string;
  readonly errorCode?: string;
}): ChatWebResearchOutcome {
  const context: ChatWebResearchPromptContext = {
    status: params.status,
    ...(params.mode === undefined ? {} : { mode: params.mode }),
    ...(params.query === undefined ? {} : { query: params.query }),
    ...(params.targetUrls === undefined ? {} : { targetUrls: params.targetUrls }),
    ...(params.notice === undefined ? {} : { notice: params.notice }),
    sources: params.sources,
    fetchedAt: params.fetchedAt,
  };
  return {
    context,
    status: params.status,
    ...(params.mode === undefined ? {} : { mode: params.mode }),
    sourceCount: params.sources.length,
    ...(params.errorCode === undefined ? {} : { errorCode: params.errorCode }),
  };
}

function isCancelError(
  error: unknown,
  signal: AbortSignal | undefined,
): boolean {
  if (signal?.aborted) return true;
  if (
    isWebExplorerPortError(error) &&
    error.code === WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED
  ) {
    return true;
  }
  return error instanceof Error && error.name === "AbortError";
}

function isGateBlockedError(
  error: unknown,
): error is ExecutionPausedError | CognitionGatewayError {
  return (
    error instanceof ExecutionPausedError ||
    error instanceof CognitionGatewayError
  );
}

function formatGateBlockedNotice(
  error: ExecutionPausedError | CognitionGatewayError,
): string {
  if (error instanceof ExecutionPausedError) {
    return "当前已急停，已停止联网查资料，请先用 /resume 恢复。";
  }
  if (error.code === "AUTONOMOUS_PAUSED") {
    return "当前已暂停运行，已停止联网查资料。";
  }
  return `受当前预算水位限制，已停止本次联网查资料：${error.message}`;
}

function formatSafeWebError(error: unknown): string {
  if (isWebExplorerPortError(error)) {
    switch (error.code) {
      case WEB_EXPLORER_PORT_ERROR_CODES.SEARCH_NOT_CONFIGURED:
        return "当前尚未配置搜索源，无法执行关键词检索；你可以直接发给我具体的网页链接来读取。";
      case WEB_EXPLORER_PORT_ERROR_CODES.SSRF_BLOCKED:
      case WEB_EXPLORER_PORT_ERROR_CODES.INVALID_URL:
        return "该地址被安全策略拦截（仅支持公开的 HTTP/HTTPS 网页地址）。";
      case WEB_EXPLORER_PORT_ERROR_CODES.TIMEOUT:
        return "访问网页超时，未能取回最新内容。";
      case WEB_EXPLORER_PORT_ERROR_CODES.RATE_LIMITED:
        return "目标站点访问频率受限，请稍后再试。";
      case WEB_EXPLORER_PORT_ERROR_CODES.HTTP_ERROR:
        return error.statusCode
          ? `目标网页返回异常状态（HTTP ${error.statusCode}），未能读取正文。`
          : "目标网页返回异常状态，未能读取正文。";
      case WEB_EXPLORER_PORT_ERROR_CODES.UNSUPPORTED_CONTENT_TYPE:
        return "该链接返回的内容类型不是可读网页文本。";
      case WEB_EXPLORER_PORT_ERROR_CODES.RESPONSE_TOO_LARGE:
        return "目标网页体积过大，已停止读取。";
      case WEB_EXPLORER_PORT_ERROR_CODES.TOOL_NOT_FOUND:
      case WEB_EXPLORER_PORT_ERROR_CODES.TOOL_LOAD_FAILED:
        return "网页读取工具当前不可用，未能完成联网查资料。";
      default:
        return "联网读取失败，未能取回最新内容。";
    }
  }
  return "联网读取失败，未能取回最新内容。";
}

function extractErrorCode(error: unknown): string {
  if (isWebExplorerPortError(error)) {
    return error.code;
  }
  return "WEB_RESEARCH_ERROR";
}

function createAbortError(cause: unknown): Error {
  const error = new Error(
    "联网查资料已取消。",
    cause === undefined ? undefined : { cause },
  );
  error.name = "AbortError";
  return error;
}

function clampPositiveInt(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : fallback;
}
