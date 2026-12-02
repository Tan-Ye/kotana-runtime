import type { RuntimeService } from "./runtime-service.js";
import type { SessionService } from "./session-service.js";
import type {
  ChatChannel,
  InboundChatMessage,
} from "../ports/chat-channel.js";

/** 路由日志出口。 */
export type ChannelRouterLog = (
  level: "info" | "warn" | "error",
  message: string,
  meta?: Record<string, unknown>,
) => void;

/** 渠道路由选项。 */
export interface ChannelRouterOptions {
  /** 下游渠道。 */
  readonly channel: ChatChannel;
  /** Runtime 主服务；只用到 runStream。 */
  readonly runtimeService: Pick<RuntimeService, "runStream">;
  /** 会话服务；QQ 私聊固定落到长期伴侣会话。 */
  readonly sessionService: Pick<SessionService, "getOrCreateCompanion">;
  /** 单条消息最大字符数，默认 1200（QQ 单条约 5000 上限，留余量）。 */
  readonly maxChunkChars?: number;
  /** 日志出口。 */
  readonly log?: ChannelRouterLog;
}

/** 去重窗口：QQ 会重发同一事件，10 分钟足够。 */
const DEDUPE_TTL_MS = 10 * 60_000;

/** 去重表上限，防止长时间运行无限增长。 */
const DEDUPE_MAX_ENTRIES = 2000;

const DEFAULT_MAX_CHUNK_CHARS = 1200;

/**
 * 渠道消息路由。
 *
 * 把入站消息接到 Runtime 的长期聊天会话上：去重 → 复用会话 → 流式生成 →
 * 按长度切段 → 逐段回复。去重状态只放内存，重启后从平台重放的消息会被当成新消息。
 */
export class ChannelRouter {
  private readonly options: ChannelRouterOptions;
  private readonly maxChunkChars: number;
  private readonly seen = new Map<string, number>();
  private sessionId: string | undefined;
  private tail: Promise<void> = Promise.resolve();

  constructor(options: ChannelRouterOptions) {
    this.options = options;
    this.maxChunkChars = Math.max(200, options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS);
  }

  /** 挂上渠道的消息处理并启动渠道。 */
  async start(): Promise<void> {
    this.options.channel.onMessage((message) => this.enqueue(message));
    await this.options.channel.start();
    this.log("info", "渠道已连接", { channel: this.options.channel.name });
  }

  /** 停止渠道。 */
  async stop(): Promise<void> {
    await this.options.channel.stop();
    this.log("info", "渠道已断开", { channel: this.options.channel.name });
  }

  /** 等待当前排队中的消息处理完（测试与优雅退出用）。 */
  async drain(): Promise<void> {
    await this.tail;
  }

  private enqueue(message: InboundChatMessage): void {
    // 单用户私聊不需要并发，串行处理避免上下文交错。
    this.tail = this.tail
      .then(() => this.handle(message))
      .catch((error: unknown) => {
        this.log("error", "渠道消息处理失败", {
          message: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private async handle(message: InboundChatMessage): Promise<void> {
    if (message.scope !== "c2c") {
      return;
    }

    if (this.isDuplicate(message.messageId)) {
      this.log("warn", "忽略重复投递的消息", { messageId: message.messageId });
      return;
    }

    const text = message.text.trim();

    if (!text) {
      return;
    }

    const sessionId = await this.ensureSession();
    this.log("info", "收到私聊消息", {
      senderId: message.senderId,
      chars: text.length,
    });

    try {
      const reply = await this.collectReply(sessionId, text);

      if (!reply) {
        return;
      }

      for (const part of splitMessage(reply, this.maxChunkChars)) {
        await this.options.channel.send({
          channel: this.options.channel.name,
          scope: "c2c",
          targetId: message.senderId,
          text: part,
          replyToMessageId: message.messageId,
        });
      }
    } catch (error) {
      this.log("error", "生成回复失败", {
        message: error instanceof Error ? error.message : String(error),
      });
      await this.options.channel
        .send({
          channel: this.options.channel.name,
          scope: "c2c",
          targetId: message.senderId,
          text: "刚才那条我没答上来，稍后再试一次。",
          replyToMessageId: message.messageId,
        })
        .catch(() => undefined);
    }
  }

  private async collectReply(sessionId: string, text: string): Promise<string> {
    const chunks: string[] = [];

    for await (const event of this.options.runtimeService.runStream({ sessionId, content: text })) {
      if (event.type === "text.delta") {
        chunks.push(event.text);
      }
    }

    return chunks.join("").trim();
  }

  private async ensureSession(): Promise<string> {
    if (this.sessionId !== undefined) {
      return this.sessionId;
    }

    const session = await this.options.sessionService.getOrCreateCompanion();
    this.sessionId = session.id;
    this.log("info", "渠道已接入长期聊天会话", { sessionId: session.id });

    return session.id;
  }

  private isDuplicate(messageId: string): boolean {
    const now = Date.now();
    this.pruneSeen(now);

    if (this.seen.has(messageId)) {
      return true;
    }

    this.seen.set(messageId, now);

    return false;
  }

  private pruneSeen(now: number): void {
    if (this.seen.size < DEDUPE_MAX_ENTRIES) {
      for (const [key, at] of this.seen) {
        if (now - at > DEDUPE_TTL_MS) {
          this.seen.delete(key);
        }
      }

      return;
    }

    // 超量时直接清掉最旧的一半，避免每次全表扫描。
    const entries = [...this.seen.entries()].sort((left, right) => left[1] - right[1]);
    const removeCount = Math.ceil(entries.length / 2);

    for (let index = 0; index < removeCount; index += 1) {
      this.seen.delete(entries[index]![0]);
    }
  }

  private log(level: "info" | "warn" | "error", message: string, meta?: Record<string, unknown>): void {
    this.options.log?.(level, message, meta);
  }
}

/**
 * 按长度切分回复。
 *
 * 优先在换行、句号、问号、感叹号后切，避免把一句话劈成两半；
 * 找不到合适断点就硬切。
 */
export function splitMessage(text: string, maxChars: number): string[] {
  const limit = Math.max(1, Math.floor(maxChars));
  const normalized = text.replace(/\r\n/g, "\n").trim();

  if (!normalized) {
    return [];
  }

  const parts: string[] = [];
  let rest = normalized;

  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const breakAt = findBreak(window);

    if (breakAt > 0) {
      parts.push(rest.slice(0, breakAt).trimEnd());
      rest = rest.slice(breakAt).trimStart();
      continue;
    }

    parts.push(window.trimEnd());
    rest = rest.slice(limit).trimStart();
  }

  if (rest.trim()) {
    parts.push(rest.trim());
  }

  return parts.filter((part) => part.length > 0);
}

function findBreak(window: string): number {
  for (const separator of ["\n\n", "\n", "。", "！", "？", ".", "!", "?"]) {
    const index = window.lastIndexOf(separator);

    if (index > 0) {
      return index + separator.length;
    }
  }

  return -1;
}
