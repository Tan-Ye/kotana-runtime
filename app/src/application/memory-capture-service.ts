import type {
  MemoryCandidate,
  MemorySessionKind,
  MemorySource,
  MemoryType,
  MemoryWriter,
} from "persistent-memory";
import { createMessage } from "../domain/message.js";
import type { MessageOrigin } from "../domain/message.js";
import { isCompanionSession, type Session } from "../domain/session.js";
import type { Provider } from "../ports/provider.js";

/** 记忆抽取的触发场景。 */
export type MemoryCaptureKind = "conversation" | "session-close";

/** 一次模型抽取请求。 */
export interface MemoryExtractionRequest {
  /** 触发场景；会话收尾时会要求更完整的回顾。 */
  readonly kind: MemoryCaptureKind;
  /** 供模型阅读的对话文本。 */
  readonly transcript: string;
  /** 会话类型。 */
  readonly sessionKind: MemorySessionKind;
  /** 关联会话；用于用量记录。 */
  readonly sessionId?: string;
}

/** 从对话中抽取候选记忆的端口。 */
export interface MemoryExtractor {
  extract(request: MemoryExtractionRequest): Promise<readonly MemoryCandidate[]>;
}

/** 模型抽取器依赖。 */
export interface ModelMemoryExtractorOptions {
  /** 用于抽取的模型 Provider。 */
  readonly provider: Provider;
  /** 当前时间函数。 */
  readonly now?: () => string;
}

/** 允许写入的记忆分类。 */
const MEMORY_TYPES = [
  "fact",
  "preference",
  "instruction",
  "event",
  "note",
] as const;

/** 单次抽取最多接受多少条候选，防止模型一次写入过多。 */
const MAX_CANDIDATES = 6;

/** 单条候选记忆的最大长度。 */
const MAX_CANDIDATE_CHARS = 160;

/** 会话收尾时最多回看的消息条数。 */
const MAX_CLOSE_MESSAGES = 30;

/**
 * 记忆抽取提示词。
 *
 * 刻意限制在「用户明确表达的长期信息」，避免把寒暄和助手自述写进记忆；
 * 输出固定 JSON，解析失败时整轮放弃，不猜测。
 */
const EXTRACT_SYSTEM_PROMPT = [
  "你是 Kotana 的记忆抽取器，只做抽取，不回答用户。",
  "从对话中找出值得长期记住的信息：用户的事实、偏好、习惯、明确指令、重要事件。",
  "规则：",
  "1. 只记用户明确说出的内容；助手的话只有在用户确认，或助手承诺了后续要做的事时才记。",
  "2. 不记一次性寒暄、临时情绪、对当前问题的复述。",
  "3. 每条不超过 80 字，写成第三人称陈述，例如「用户喜欢清淡口味」。",
  "4. key 是可选的稳定主题键（小写英文点号，如 user.location、user.diet），只用于会被新结论替换的主题；不确定就不给。",
  "只输出 JSON，不要 Markdown 围栏，不要解释：",
  '{"memories":[{"type":"fact","content":"用户常住上海","tags":["地点"],"key":"user.location"}]}',
  "没有值得记住的信息时输出 {\"memories\":[]}。",
].join("\n");

/** 用当前 Provider 抽取候选记忆。 */
export class ModelMemoryExtractor implements MemoryExtractor {
  private readonly provider: Provider;
  private readonly now: () => string;

  /** 创建模型抽取器。 */
  constructor(options: ModelMemoryExtractorOptions) {
    this.provider = options.provider;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 抽取候选记忆；模型输出不可解析时抛错，由调用方决定是否忽略。 */
  async extract(
    request: MemoryExtractionRequest,
  ): Promise<readonly MemoryCandidate[]> {
    if (!request.transcript.trim()) {
      return [];
    }

    const response = await this.provider.complete({
      system:
        request.kind === "session-close"
          ? `${EXTRACT_SYSTEM_PROMPT}\n这是一段即将结束的会话，请做一次完整回顾，不要遗漏仍然有效的结论。`
          : EXTRACT_SYSTEM_PROMPT,
      messages: [
        createMessage({
          role: "user",
          content: request.transcript,
          createdAt: this.now(),
        }),
      ],
      temperature: 0,
      maxTokens: 700,
      metadata: {
        purpose: "memory.extract",
        ...(request.sessionId === undefined
          ? {}
          : { sessionId: request.sessionId }),
      },
    });

    return parseMemoryCandidates(response.content);
  }
}

/** 一次对话记忆写入的上下文。 */
export interface CaptureConversationInput {
  /** 当前会话。 */
  readonly session: Session;
  /** 用户这一轮的输入。 */
  readonly userText: string;
  /** 助手这一轮的回复。 */
  readonly assistantText: string;
  /** 消息来源渠道。 */
  readonly origin?: MessageOrigin;
}

/** 一次派活结果的上下文。 */
export interface CaptureDispatchInput {
  /** 派活记录 ID。 */
  readonly id: string;
  /** 原始任务文字。 */
  readonly text: string;
  /** 终态或当前状态。 */
  readonly status: string;
  /** 管家汇报话术。 */
  readonly speech?: string;
  /** 验收正文。 */
  readonly reportText?: string;
  /** 任务来源渠道。 */
  readonly origin?: MessageOrigin;
}

/** 记忆抽取与写入的编排服务。 */
export interface MemoryCaptureOptions {
  /** 候选记忆抽取器。 */
  readonly extractor: MemoryExtractor;
  /** 带去重与覆盖策略的写入器。 */
  readonly writer: MemoryWriter;
  /** 抽取失败时的诊断回调；对话本身不应因此失败。 */
  readonly onError?: (error: unknown) => void;
}

/**
 * 把对话、会话收尾和派活结果变成长期记忆。
 *
 * 模型抽取可能失败，这里统一吞掉并回调诊断：聊天回复已经交付，记忆是
 * 附加能力，不能因为它把整轮交互标成失败。
 */
export class MemoryCaptureService {
  private readonly options: MemoryCaptureOptions;

  /** 创建记忆采集服务。 */
  constructor(options: MemoryCaptureOptions) {
    this.options = options;
  }

  /** 抽取一轮对话中的长期信息。 */
  async captureConversation(input: CaptureConversationInput): Promise<void> {
    const transcript = [
      `用户：${input.userText.trim()}`,
      `助手：${input.assistantText.trim()}`,
    ].join("\n");

    if (!input.userText.trim() && !input.assistantText.trim()) {
      return;
    }

    await this.capture({
      kind: "conversation",
      transcript,
      sessionKind: sessionKindOf(input.session),
      sessionId: input.session.id,
      source: sourceOf(input.origin),
    });
  }

  /** 会话结束时完整回顾一次；重复调用由写入器去重。 */
  async captureSessionClose(session: Session): Promise<void> {
    const messages = session.messages
      .filter((message) => message.role === "user" || message.role === "assistant")
      .slice(-MAX_CLOSE_MESSAGES);
    const transcript = messages
      .map(
        (message) =>
          `${message.role === "user" ? "用户" : "助手"}：${message.content.trim()}`,
      )
      .join("\n");

    if (!transcript.trim()) {
      return;
    }

    await this.capture({
      kind: "session-close",
      transcript,
      sessionKind: sessionKindOf(session),
      sessionId: session.id,
      source: sourceOf(lastUserOrigin(session)),
    });
  }

  /**
   * 派活结果写成一条事件记忆。
   *
   * 派活记录本身已经结构化落盘；这里只补一条「这件事发生过」的长期记忆，
   * 用 `dispatch:<id>` 做主题键，重试或重复回调都不会产生多条。
   */
  async captureDispatch(input: CaptureDispatchInput): Promise<void> {
    const detail = [input.speech, input.reportText]
      .map((item) => item?.trim())
      .find((item) => Boolean(item));
    const content = `派活「${input.text.trim()}」${statusLabel(input.status)}${
      detail ? `：${detail}` : ""
    }`;

    try {
      await this.options.writer.remember({
        type: "event",
        content: clip(content, MAX_CANDIDATE_CHARS * 2),
        tags: ["派活"],
        key: `dispatch:${input.id}`,
        source: sourceOf(input.origin),
        sessionKind: "standard",
      });
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  /** 显式记忆（如分流器提取的关键词）；同样经过去重策略。 */
  async rememberExplicit(input: {
    readonly type?: MemoryType;
    readonly content: string;
    readonly tags?: readonly string[];
    readonly source?: MemorySource;
    readonly sessionKind?: MemorySessionKind;
  }): Promise<void> {
    try {
      await this.options.writer.remember(input);
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  /** 抽取并写入；任何失败都只回调，不向调用方抛。 */
  private async capture(input: {
    readonly kind: MemoryCaptureKind;
    readonly transcript: string;
    readonly sessionKind: MemorySessionKind;
    readonly sessionId: string;
    readonly source: MemorySource;
  }): Promise<void> {
    let candidates: readonly MemoryCandidate[];

    try {
      candidates = await this.options.extractor.extract({
        kind: input.kind,
        transcript: input.transcript,
        sessionKind: input.sessionKind,
        sessionId: input.sessionId,
      });
    } catch (error) {
      this.options.onError?.(error);
      return;
    }

    for (const candidate of candidates.slice(0, MAX_CANDIDATES)) {
      try {
        await this.options.writer.remember({
          ...candidate,
          source: input.source,
          sessionKind: input.sessionKind,
        });
      } catch (error) {
        this.options.onError?.(error);
      }
    }
  }
}

/** 解析模型输出的候选记忆 JSON。 */
export function parseMemoryCandidates(text: string): readonly MemoryCandidate[] {
  const json = extractJsonObject(text);

  if (json === undefined) {
    return [];
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("记忆抽取输出不是有效 JSON");
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.memories)) {
    throw new Error("记忆抽取输出缺少 memories 数组");
  }

  return parsed.memories
    .map((item, index) => parseCandidate(item, index))
    .filter((item): item is MemoryCandidate => item !== null);
}

/** 解析单条候选；结构不合法时丢弃，不让整批失败。 */
function parseCandidate(value: unknown, index: number): MemoryCandidate | null {
  if (!isRecord(value)) {
    return null;
  }

  const content =
    typeof value.content === "string" ? value.content.trim() : "";
  if (!content) {
    return null;
  }

  const type = MEMORY_TYPES.includes(value.type as (typeof MEMORY_TYPES)[number])
    ? (value.type as MemoryType)
    : "note";
  const tags = Array.isArray(value.tags)
    ? value.tags.filter((tag): tag is string => typeof tag === "string")
    : [];
  const key = typeof value.key === "string" ? value.key.trim() : "";

  return {
    type,
    content: clip(content, MAX_CANDIDATE_CHARS),
    ...(tags.length > 0 ? { tags } : {}),
    ...(key ? { key } : {}),
    metadata: { extractedBy: "model", candidateIndex: index },
  };
}

/** 从带围栏或说明的文字中截出 JSON 对象；找不到时返回 undefined。 */
function extractJsonObject(text: string): string | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");

  if (start < 0 || end <= start) {
    return undefined;
  }

  return candidate.slice(start, end + 1);
}

/** 消息来源映射为记忆来源。 */
function sourceOf(origin: MessageOrigin | undefined): MemorySource {
  return origin ?? "system";
}

/** 会话类型映射。 */
function sessionKindOf(session: Session): MemorySessionKind {
  return isCompanionSession(session) ? "companion" : "standard";
}

/** 从会话最后一条用户消息读取来源渠道。 */
function lastUserOrigin(session: Session): MessageOrigin | undefined {
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const message = session.messages[index];
    if (message?.role !== "user") continue;
    const origin = message.metadata?.["origin"];
    if (origin === "cli" || origin === "qq" || origin === "web") {
      return origin;
    }
  }

  return undefined;
}

/** 派活状态的中文描述。 */
function statusLabel(status: string): string {
  switch (status) {
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
    case "timed-out":
      return "超时";
    case "cancelled":
      return "已取消";
    case "needs-approval":
      return "等待审批";
    default:
      return `状态：${status}`;
  }
}

/** 截断过长文本。 */
function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
