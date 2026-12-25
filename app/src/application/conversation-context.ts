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
  /** 当前时间函数。 */
  readonly now?: () => string;
}

/** 一次上下文装配的结果。 */
export interface ConversationWindow {
  /** 本轮真正发给 Provider 的消息。 */
  readonly messages: readonly Message[];
  /** 窗口之前的对话摘要；没有时为空。 */
  readonly summaryText?: string;
}

/**
 * 对话上下文服务。
 *
 * 只做两件事：把整段会话裁剪成「摘要 + 最近窗口」，以及在消息积累到阈值时
 * 生成摘要。它不调用 Provider 说话，也不决定记忆写入。
 */
export class ConversationContextService {
  private readonly windowSize: number;
  private readonly summaryBatch: number;
  private readonly retrievalRecent: number;
  private readonly now: () => string;

  /** 创建上下文服务。 */
  constructor(options: ConversationContextOptions = {}) {
    this.windowSize = Math.max(2, options.windowSize ?? DEFAULT_WINDOW_SIZE);
    this.summaryBatch = Math.max(1, options.summaryBatch ?? DEFAULT_SUMMARY_BATCH);
    this.retrievalRecent = Math.max(
      0,
      options.retrievalRecent ?? DEFAULT_RETRIEVAL_RECENT,
    );
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /**
   * 取出发给 Provider 的消息。
   *
   * 摘要覆盖之前的内容，消息只发摘要之后的部分；没有摘要时发送完整消息。
   * 摘要会在调用 Provider 之前生成，因此这里发送的消息不会无摘要地丢弃。
   */
  buildWindow(session: Session): ConversationWindow {
    const messages = session.messages;
    const summary = session.summary;
    const coveredIndex =
      summary === undefined
        ? -1
        : messages.findIndex((message) => message.id === summary.throughMessageId);

    if (summary === undefined || coveredIndex < 0) {
      return { messages };
    }

    return {
      messages: messages.slice(coveredIndex + 1),
      ...(summary.text.trim() ? { summaryText: summary.text.trim() } : {}),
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
      .slice(Math.max(0, messages.length - this.retrievalRecent))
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

    const toSummarize = tail.slice(0, tail.length - this.windowSize);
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

/** 用当前 Provider 把早前对话压缩成一段摘要。 */
export class ProviderConversationSummarizer implements ConversationSummarizer {
  private readonly provider: Provider;
  private readonly now: () => string;

  /** 创建摘要器。 */
  constructor(options: { readonly provider: Provider; readonly now?: () => string }) {
    this.provider = options.provider;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 生成或续写摘要。 */
  async summarize(input: ConversationSummaryInput): Promise<string> {
    const transcript = input.messages
      .map((message) => `${roleLabel(message.role)}：${message.content.trim()}`)
      .filter((line) => !line.endsWith("："))
      .join("\n");
    const previous = input.previous?.text.trim();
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

/** 消息角色在摘要里的中文标签。 */
function roleLabel(role: Message["role"]): string {
  if (role === "assistant") return "助手";
  if (role === "user") return "用户";
  if (role === "tool") return "工具";
  return "系统";
}
