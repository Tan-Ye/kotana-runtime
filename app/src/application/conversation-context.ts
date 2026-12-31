import type { Message } from "../domain/message.js";
import {
  withSessionSummary,
  type Session,
  type SessionSummary,
} from "../domain/session.js";
import { createMessage } from "../domain/message.js";
import type { Provider } from "../ports/provider.js";

/** 默认只把最近多少条消息发给 Provider。 */
const DEFAULT_WINDOW_SIZE = 16;

/** 摘要至少覆盖多少条额外消息，避免每轮都调一次模型。 */
const DEFAULT_SUMMARY_BATCH = 10;

/** 检索查询最多带几条最近消息。 */
const DEFAULT_RETRIEVAL_RECENT = 4;

/** 每条历史消息进入检索查询时的最大长度。 */
const RETRIEVAL_MESSAGE_CHARS = 120;

/** 粗略 token 估算尺度：与 LocalPromptAssembler 保持一致（中文约 1.5 字 ≈ 1 token）。 */
const CHARS_PER_TOKEN = 1.5;

/** 单轮对话消息窗口的默认 token 硬上限。 */
const DEFAULT_MAX_WINDOW_TOKENS = 6000;

/** 窗口内较早历史消息的默认 token 上限，防止单条长回复挤爆上下文。 */
const DEFAULT_MAX_MESSAGE_TOKENS = 1500;

/** 窗口内最新一条消息的默认 token 上限（仍受 maxWindowTokens 约束）。 */
const DEFAULT_MAX_LATEST_MESSAGE_TOKENS = 3000;

/** 注入窗口或续写摘要时的默认摘要 token 上限。 */
const DEFAULT_MAX_SUMMARY_TOKENS = 600;

/** 摘要器单次请求的待压缩文本默认 token 上限，避免失败积压导致死循环。 */
const DEFAULT_MAX_SUMMARY_INPUT_TOKENS = 4000;

/** 每条消息在请求协议中的粗略结构开销。 */
const MESSAGE_OVERHEAD_TOKENS = 8;

/** 内容超预算截断时追加的提示标记。 */
const TRUNCATED_SUFFIX = "…（内容过长已截断）";

/** 生成摘要所需的输入。 */
export interface ConversationSummaryInput {
  /** 需要被压缩的早前消息，按时间顺序。 */
  readonly messages: readonly Message[];
  /** 上一次摘要；用于累积而不是每轮重写。 */
  readonly previous?: SessionSummary;
  /** 关联会话；用于用量记录。 */
  readonly sessionId?: string;
}

/** 对话摘要器端口；实现方可以用任意模型或本地规则。 */
export interface ConversationSummarizer {
  summarize(input: ConversationSummaryInput): Promise<string>;
}

/** 滑动窗口与摘要的配置。 */
export interface ConversationContextOptions {
  /** 摘要之后最多保留多少条未总结消息。 */
  readonly windowSize?: number;
  /** 未总结消息超过 windowSize 多少条时触发摘要。 */
  readonly summaryBatch?: number;
  /** 检索查询带上的最近消息条数。 */
  readonly retrievalRecent?: number;
  /** 单轮发给 Provider 的消息窗口 token 硬上限；默认 6000。 */
  readonly maxWindowTokens?: number;
  /** 窗口内较早消息的单条 token 上限；默认 1500。 */
  readonly maxMessageTokens?: number;
  /** 窗口内最新消息的单条 token 上限；默认 3000。 */
  readonly maxLatestMessageTokens?: number;
  /** 窗口携带摘要的 token 上限；默认 600。 */
  readonly maxSummaryTokens?: number;
  /** 当前时间函数。 */
  readonly now?: () => string;
}

/** 一次上下文装配的结果。 */
export interface ConversationWindow {
  /** 本轮真正发给 Provider 的消息。 */
  readonly messages: readonly Message[];
  /** 窗口之前的对话摘要；没有时为空。 */
  readonly summaryText?: string;
  /** 是否因条数或 token 硬预算发生了裁剪或截断。 */
  readonly truncated?: boolean;
  /** 选中消息窗口的粗略估算 token 数（不含系统提示）。 */
  readonly estimatedTokens?: number;
}

/**
 * 对话上下文服务。
 *
 * 只做两件事：把整段会话裁剪成受条数与 token 硬预算约束的「摘要 + 最近窗口」，
 * 以及在消息积累到阈值时生成摘要。它不调用 Provider 说话，也不决定记忆写入。
 */
export class ConversationContextService {
  private readonly windowSize: number;
  private readonly summaryBatch: number;
  private readonly retrievalRecent: number;
  private readonly maxWindowTokens: number;
  private readonly maxMessageTokens: number;
  private readonly maxLatestMessageTokens: number;
  private readonly maxSummaryTokens: number;
  private readonly now: () => string;

  /** 创建上下文服务。 */
  constructor(options: ConversationContextOptions = {}) {
    this.windowSize = Math.max(2, options.windowSize ?? DEFAULT_WINDOW_SIZE);
    this.summaryBatch = Math.max(1, options.summaryBatch ?? DEFAULT_SUMMARY_BATCH);
    this.retrievalRecent = Math.max(
      0,
      options.retrievalRecent ?? DEFAULT_RETRIEVAL_RECENT,
    );
    this.maxWindowTokens = normalizePositiveInteger(
      options.maxWindowTokens,
      DEFAULT_MAX_WINDOW_TOKENS,
    );
    this.maxMessageTokens = normalizePositiveInteger(
      options.maxMessageTokens,
      DEFAULT_MAX_MESSAGE_TOKENS,
    );
    this.maxLatestMessageTokens = normalizePositiveInteger(
      options.maxLatestMessageTokens,
      DEFAULT_MAX_LATEST_MESSAGE_TOKENS,
    );
    this.maxSummaryTokens = normalizePositiveInteger(
      options.maxSummaryTokens,
      DEFAULT_MAX_SUMMARY_TOKENS,
    );
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /**
   * 取出发给 Provider 的消息。
   *
   * 即使尚未生成摘要、摘要覆盖点失效或摘要失败，返回结果仍严格受
   * `windowSize + summaryBatch` 条数上限与 `maxWindowTokens` token 硬预算约束，
   * 避免长期会话或超长单条消息撑爆上下文与费用。
   */
  buildWindow(session: Session): ConversationWindow {
    const messages = session.messages;
    const summary = session.summary;
    const coveredIndex =
      summary === undefined
        ? -1
        : messages.findIndex((message) => message.id === summary.throughMessageId);

    const hasValidSummary = summary !== undefined && coveredIndex >= 0;
    const rawTail = hasValidSummary ? messages.slice(coveredIndex + 1) : messages;
    const maxUnsummarized = this.windowSize + this.summaryBatch;
    let truncated = false;

    const tail =
      rawTail.length > maxUnsummarized
        ? ((truncated = true), rawTail.slice(-maxUnsummarized))
        : rawTail;

    const selectedReversed: Message[] = [];
    let usedTokens = 0;

    for (let index = tail.length - 1; index >= 0; index -= 1) {
      const message = tail[index]!;
      const isLatest = index === tail.length - 1;
      const perMessageBudget = isLatest
        ? Math.min(
            this.maxLatestMessageTokens,
            Math.max(32, this.maxWindowTokens - MESSAGE_OVERHEAD_TOKENS),
          )
        : this.maxMessageTokens;
      const clipped = clipMessageToTokens(message.content, perMessageBudget);
      const tokenCost = estimateTokens(clipped.text) + MESSAGE_OVERHEAD_TOKENS;

      if (!isLatest && usedTokens + tokenCost > this.maxWindowTokens) {
        truncated = true;
        break;
      }

      if (clipped.truncated) {
        truncated = true;
      }

      selectedReversed.push(
        clipped.truncated ? { ...message, content: clipped.text } : message,
      );
      usedTokens += tokenCost;
    }

    selectedReversed.reverse();
    const sanitizedMessages = sanitizeToolMessageSequence(selectedReversed);

    let summaryText: string | undefined;
    if (hasValidSummary && summary.text.trim()) {
      const clippedSummary = clipMessageToTokens(
        summary.text.trim(),
        this.maxSummaryTokens,
      );
      if (clippedSummary.truncated) {
        truncated = true;
      }
      summaryText = clippedSummary.text;
    }

    return {
      messages: sanitizedMessages,
      ...(summaryText === undefined ? {} : { summaryText }),
      truncated,
      estimatedTokens: usedTokens,
    };
  }

  /**
   * 构造记忆检索查询：「当前句 + 最近几轮」。
   *
   * 只看最后一句会把「那它呢」这类追问变成无关查询；带上最近几轮可以让
   * 检索命中正在聊的话题，同时不把整段历史塞进查询。
   */
  buildRetrievalQuery(
    currentText: string,
    messages: readonly Message[],
  ): string {
    const recent = messages
      .filter((message) => message.role === "user" || message.role === "assistant")
      .slice(-this.retrievalRecent)
      .map((message) => clip(message.content.replace(/\s+/gu, " ").trim()))
      .filter(Boolean);

    return [...recent, currentText.trim()].filter(Boolean).join("\n");
  }

  /**
   * 未总结消息超过窗口 + 批量阈值时生成或续写摘要。
   *
   * 返回更新后的会话；没有新摘要可生成时返回 null，调用方不需要重复保存。
   * 摘要只覆盖「保留窗口之前」的消息，保证窗口不会被截断，也不会丢上下文。
   */
  async summarizeIfNeeded(
    session: Session,
    summarizer: ConversationSummarizer,
  ): Promise<Session | null> {
    const summary = session.summary;
    const coveredIndex =
      summary === undefined
        ? -1
        : session.messages.findIndex(
            (message) => message.id === summary.throughMessageId,
          );
    const start = Math.max(0, coveredIndex + 1);
    const tail = session.messages.slice(start);

    if (tail.length <= this.windowSize + this.summaryBatch) {
      return null;
    }

    let splitIndex = tail.length - this.windowSize;
    // 保证摘要切分点不会拆散一对 assistant(toolCalls) + role="tool" 消息。
    while (splitIndex > 0 && splitIndex < tail.length) {
      const prev = tail[splitIndex - 1]!;
      const curr = tail[splitIndex]!;
      if (prev.role === "assistant" && (prev.toolCalls?.length ?? 0) > 0) {
        splitIndex -= 1;
        continue;
      }
      if (curr.role === "tool") {
        splitIndex -= 1;
        continue;
      }
      break;
    }

    const toSummarize = tail.slice(0, splitIndex);
    const lastCovered = toSummarize.at(-1);

    if (toSummarize.length === 0 || lastCovered === undefined) {
      return null;
    }

    const text = (
      await summarizer.summarize({
        messages: toSummarize,
        ...(summary === undefined ? {} : { previous: summary }),
        sessionId: session.id,
      })
    ).trim();

    if (!text) {
      return null;
    }

    return withSessionSummary(session, {
      text,
      throughMessageId: lastCovered.id,
      updatedAt: this.now(),
    });
  }
}

/**
 * 生成摘要前后的协议完整性保护：
 * - 丢弃窗口开头或不成对的孤儿 `role: "tool"` 消息；
 * - 若带 `toolCalls` 的 `assistant` 消息未能紧跟覆盖全部 `toolCall.id` 的 `tool` 消息，
 *   剥离其 `toolCalls`（正文为空时整条剔除），防止 OpenAI/DeepSeek API 返回 HTTP 400。
 */
function sanitizeToolMessageSequence(messages: readonly Message[]): readonly Message[] {
  const result: Message[] = [];
  let index = 0;

  while (index < messages.length) {
    const message = messages[index]!;

    if (message.role === "tool") {
      // 跳过任何没有前驱 assistant(toolCalls) 的孤儿 tool 消息。
      index += 1;
      continue;
    }

    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      const expectedIds = new Set(message.toolCalls.map((tc) => tc.id));
      const matchedTools: Message[] = [];
      let cursor = index + 1;
      while (cursor < messages.length && messages[cursor]!.role === "tool") {
        const toolMsg = messages[cursor]!;
        if (toolMsg.toolCallId && expectedIds.has(toolMsg.toolCallId)) {
          matchedTools.push(toolMsg);
        }
        cursor += 1;
      }

      const matchedIds = new Set(matchedTools.map((msg) => msg.toolCallId!));
      const allCovered =
        expectedIds.size > 0 &&
        [...expectedIds].every((id) => matchedIds.has(id));

      if (allCovered) {
        result.push(message, ...matchedTools);
      } else if (message.content.trim().length > 0) {
        const { toolCalls: _stripped, ...withoutTools } = message;
        result.push(withoutTools);
      }
      index = cursor;
      continue;
    }

    result.push(message);
    index += 1;
  }

  return result;
}

/** 用当前 Provider 把早前对话压缩成一段摘要。 */
export class ProviderConversationSummarizer implements ConversationSummarizer {
  private readonly provider: Provider;
  private readonly maxInputTokens: number;
  private readonly maxSummaryTokens: number;
  private readonly now: () => string;

  /** 创建摘要器。 */
  constructor(options: {
    readonly provider: Provider;
    readonly maxInputTokens?: number;
    readonly maxSummaryTokens?: number;
    readonly now?: () => string;
  }) {
    this.provider = options.provider;
    this.maxInputTokens = normalizePositiveInteger(
      options.maxInputTokens,
      DEFAULT_MAX_SUMMARY_INPUT_TOKENS,
    );
    this.maxSummaryTokens = normalizePositiveInteger(
      options.maxSummaryTokens,
      DEFAULT_MAX_SUMMARY_TOKENS,
    );
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 生成或续写摘要；对积压输入和旧摘要施加 token 上限，防止摘要请求超长死循环。 */
  async summarize(input: ConversationSummaryInput): Promise<string> {
    const lines = input.messages
      .map((message) => `${roleLabel(message.role)}：${message.content.trim()}`)
      .filter((line) => !line.endsWith("："));
    const transcript = buildBoundedTranscript(lines, this.maxInputTokens);
    const rawPrevious = input.previous?.text.trim();
    const previous = rawPrevious
      ? clipMessageToTokens(rawPrevious, this.maxSummaryTokens).text
      : undefined;
    const response = await this.provider.complete({
      system: [
        "你是 Kotana 的对话摘要器，只做压缩，不回答用户。",
        "把早前对话压成一段不超过 400 字的中文摘要，按发生顺序保留：",
        "1. 用户明确说过的决定、偏好、边界和承诺，以及谁答应做什么；",
        "2. 未完成事项和进行到哪一步；",
        "3. 用户的情绪状态与变化（例如从焦虑慢慢放松），以及触发它的事；",
        "4. 会影响后续对话的关键事实（人名、项目、时间、数字）。",
        "用「用户」「助手」区分说话人；相对时间（昨天、上周）保留原话，不要换算成日期。",
        "不确定的细节宁可不写，不要编造。",
        previous ? `已有摘要（可以在此基础上续写）：\n${previous}` : "",
        "不要加标题或 Markdown，只输出摘要正文。",
      ]
        .filter(Boolean)
        .join("\n"),
      messages: [
        createMessage({
          role: "user",
          content: transcript,
          createdAt: this.now(),
        }),
      ],
      temperature: 0,
      maxTokens: 700,
      metadata: {
        purpose: "conversation.summary",
        ...(input.sessionId === undefined
          ? {}
          : { sessionId: input.sessionId }),
      },
    });

    return response.content.trim();
  }
}

/** 检索查询里的单条消息截断。 */
function clip(text: string): string {
  return text.length > RETRIEVAL_MESSAGE_CHARS
    ? `${text.slice(0, RETRIEVAL_MESSAGE_CHARS)}…`
    : text;
}

/** 规范化正整数预算参数；非法值退回默认值。 */
function normalizePositiveInteger(
  value: number | undefined,
  fallback: number,
): number {
  return Number.isInteger(value) && (value as number) > 0
    ? (value as number)
    : fallback;
}

/** 粗略估算文本 token 数。 */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** 按 token 预算截断单段文本，保留结尾截断标记。 */
function clipMessageToTokens(
  text: string,
  budgetTokens: number,
): { readonly text: string; readonly truncated: boolean } {
  if (estimateTokens(text) <= budgetTokens) {
    return { text, truncated: false };
  }

  const maxChars = Math.max(1, Math.floor(budgetTokens * CHARS_PER_TOKEN));
  if (maxChars <= TRUNCATED_SUFFIX.length) {
    return { text: text.slice(0, maxChars), truncated: true };
  }

  return {
    text: `${text.slice(0, maxChars - TRUNCATED_SUFFIX.length)}${TRUNCATED_SUFFIX}`,
    truncated: true,
  };
}

/** 从最新行倒序保留不超过 token 预算的待摘要对话文本。 */
function buildBoundedTranscript(
  lines: readonly string[],
  maxInputTokens: number,
): string {
  const selectedReversed: string[] = [];
  let usedTokens = 0;

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!;
    const remaining = maxInputTokens - usedTokens;
    if (remaining <= 0) {
      break;
    }

    const lineTokens = estimateTokens(line) + 1;
    if (lineTokens <= remaining) {
      selectedReversed.push(line);
      usedTokens += lineTokens;
      continue;
    }

    // 至少保留最新一条，避免超大单条消息导致摘要输入为空。
    if (selectedReversed.length === 0) {
      selectedReversed.push(clipMessageToTokens(line, maxInputTokens).text);
    }
    break;
  }

  selectedReversed.reverse();
  return selectedReversed.join("\n");
}

/** 消息角色在摘要里的中文标签。 */
function roleLabel(role: Message["role"]): string {
  if (role === "assistant") return "助手";
  if (role === "user") return "用户";
  if (role === "tool") return "工具";
  return "系统";
}
