import type {
  ChatChannel,
  InboundChatMessage,
} from "../ports/chat-channel.js";
import {
  approvalInputFromPrompt,
  normalizeApprovalPrompt,
  type ApprovalOrigin,
  type ApprovalPrompt,
} from "../domain/approval.js";
import type { ApprovalService } from "./approval-service.js";

/** 路由日志出口。 */
export type ChannelRouterLog = (
  level: "info" | "warn" | "error",
  message: string,
  meta?: Record<string, unknown>,
) => void;

/** 入站消息发送方信息（透传给上层做独立人物识别与隔离）。 */
export interface ChannelSenderInfo {
  readonly channel: string;
  readonly externalId: string;
  readonly displayName?: string;
  readonly scope: "c2c" | "group";
}

/** 单条消息处理时可用的渠道能力。 */
export interface ChannelMessageContext {
  /**
   * 向当前发送者请求确认，返回用户是否同意。
   *
   * 问题作为普通消息发到渠道；下一条来自同一发送者的消息被当作答复
   * 直接消费，不进入常规队列，避免正在等待的任务与队列互相阻塞。
   * 传入审批服务时，pending 会登记到统一收件箱，Web 等其它渠道也能答复。
   */
  readonly requestApproval?: (
    prompt: ApprovalPrompt | string,
  ) => Promise<boolean>;
  /** 入站消息发送方元数据（可选，向后兼容）。 */
  readonly sender?: ChannelSenderInfo;
}

/** 渠道路由选项。 */
export interface ChannelRouterOptions {
  /** 下游渠道。 */
  readonly channel: ChatChannel;
  /**
   * 共享的输入处理：与 CLI 使用同一套命令与聊天路径。
   *
   * 返回完整的回复文本；空字符串表示无需回复。
   */
  readonly handleMessage: (
    text: string,
    context: ChannelMessageContext,
  ) => Promise<string>;
  /** 单条消息最大字符数，默认 1200（QQ 单条约 5000 上限，留余量）。 */
  readonly maxChunkChars?: number;
  /** 日志出口。 */
  readonly log?: ChannelRouterLog;
  /** 统一审批服务；提供后 pending 会进入 Web 收件箱，并支持跨渠道答复。 */
  readonly approvals?: ApprovalService;
  /** 本渠道在审批审计里的来源；默认 qq。 */
  readonly approvalOrigin?: ApprovalOrigin;
}

/** 审批等待上限：超时按拒绝处理，避免任务永久挂起。 */
const APPROVAL_TIMEOUT_MS = 120_000;

const APPROVE_ANSWERS = new Set(["y", "yes", "是", "确认", "同意", "ok", "好"]);

const REJECT_ANSWERS = new Set(["n", "no", "否", "取消", "cancel"]);

/** 去重窗口：QQ 会重发同一事件，10 分钟足够。 */
const DEDUPE_TTL_MS = 10 * 60_000;

/** 去重表上限，防止长时间运行无限增长。 */
const DEDUPE_MAX_ENTRIES = 2000;

const DEFAULT_MAX_CHUNK_CHARS = 1200;

/**
 * 渠道消息路由。
 *
 * 把入站消息接到共享输入处理上：去重 → 处理 → 按长度切段 → 逐段回复。
 * 去重状态只放内存，重启后从平台重放的消息会被当成新消息。
 */
export class ChannelRouter {
  private readonly options: ChannelRouterOptions;
  private readonly maxChunkChars: number;
  private readonly seen = new Map<string, number>();
  private tail: Promise<void> = Promise.resolve();
  private approvalTail: Promise<void> = Promise.resolve();
  private pendingApproval:
    | {
        readonly kind: "local";
        readonly senderId: string;
        readonly resolve: (approved: boolean) => void;
        readonly timer: ReturnType<typeof setTimeout>;
      }
    | {
        readonly kind: "service";
        readonly senderId: string;
        readonly id: string;
      }
    | null = null;

  constructor(options: ChannelRouterOptions) {
    this.options = options;
    this.maxChunkChars = Math.max(200, options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS);
  }

  /** 挂上渠道的消息处理并启动渠道。 */
  async start(): Promise<void> {
    this.options.channel.onMessage((message) => {
      // 幂等去重必须在审批消费与入队之前统一执行，避免重推的“是”误批后续审批或掉入普通对话。
      if (this.isDuplicate(message.messageId)) {
        this.log("warn", "忽略重复投递的消息", { messageId: message.messageId });
        return;
      }

      // 审批答复串行消费且先于常规队列：当前任务正挂起等待它。
      this.approvalTail = this.approvalTail
        .then(async () => {
          const consumed = await this.consumeApproval(message);
          if (!consumed) {
            this.enqueue(message);
          }
        })
        .catch((error: unknown) => {
          this.log("error", "审批答复处理失败", {
            message: error instanceof Error ? error.message : String(error),
          });
        });
    });
    await this.options.channel.start();
    this.log("info", "渠道已连接", { channel: this.options.channel.name });
  }

  /** 停止渠道。 */
  async stop(): Promise<void> {
    await this.settleApproval(false);
    await this.options.channel.stop();
    this.log("info", "渠道已断开", { channel: this.options.channel.name });
  }

  /** 等待当前排队中的消息处理完（测试与优雅退出用）。 */
  async drain(): Promise<void> {
    await this.approvalTail;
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

    const text = message.text.trim();

    if (!text) {
      return;
    }

    this.log("info", "收到私聊消息", {
      senderId: message.senderId,
      chars: text.length,
    });

    try {
      const reply = (
        await this.options.handleMessage(text, {
          requestApproval: (question) =>
            this.requestApproval(message.senderId, question),
          sender: {
            channel: this.options.channel.name,
            externalId: message.senderId,
            ...(message.senderName === undefined
              ? {}
              : { displayName: message.senderName }),
            scope: message.scope,
          },
        })
      ).trim();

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

  /**
   * 消费审批答复；命中返回 true，表示这条消息不再进入常规队列。
   *
   * 同一发送者发来无关内容时按拒绝处理，并把该消息继续当普通输入，
   * 避免用户因为说错话就被永久挂在一个确认问题上。
   */
  private async consumeApproval(
    message: InboundChatMessage,
  ): Promise<boolean> {
    const pending = this.pendingApproval;

    if (
      pending === null ||
      message.scope !== "c2c" ||
      message.senderId !== pending.senderId
    ) {
      return false;
    }

    const text = message.text.trim().toLowerCase();

    if (REJECT_ANSWERS.has(text)) {
      return await this.settleApproval(false, message.senderId);
    }

    if (APPROVE_ANSWERS.has(text)) {
      return await this.settleApproval(true, message.senderId);
    }

    await this.settleApproval(false, message.senderId);
    return false;
  }

  /** 向发送者提问并等待答复；同一时刻只保留一个待确认请求。 */
  private requestApproval(
    senderId: string,
    prompt: ApprovalPrompt | string,
  ): Promise<boolean> {
    const normalized = normalizeApprovalPrompt(prompt);
    const approvals = this.options.approvals;

    if (approvals !== undefined) {
      return this.requestApprovalViaService(senderId, normalized, approvals);
    }

    // 本地回退模式必须同步登记 pending：下一条消息可能紧接着到达。
    this.settleLocalApproval(false);

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.settleLocalApproval(false);
        void this.sendDirect(senderId, "操作确认超时，已取消。");
      }, APPROVAL_TIMEOUT_MS);
      timer.unref?.();

      this.pendingApproval = {
        kind: "local",
        senderId,
        resolve,
        timer,
      };
      void this.sendDirect(
        senderId,
        `${normalized.question}\n回复“是”执行，回复“否”取消。`,
      );
    });
  }

  /** 只收敛本地回退模式的 pending；审批服务模式走 respond。 */
  private settleLocalApproval(approved: boolean): void {
    const pending = this.pendingApproval;

    if (pending === null || pending.kind !== "local") {
      return;
    }

    this.pendingApproval = null;
    clearTimeout(pending.timer);
    pending.resolve(approved);
  }

  /** 通过统一审批服务登记 pending；下一句话或其它渠道都能答复同一请求。 */
  private async requestApprovalViaService(
    senderId: string,
    prompt: ApprovalPrompt,
    approvals: ApprovalService,
  ): Promise<boolean> {
    await this.settleApproval(false, senderId);
    const origin = this.options.approvalOrigin ?? "qq";
    const approvalInput = approvalInputFromPrompt(prompt, origin);
    const { id, result } = await approvals.request(
      origin === "qq" ? { ...approvalInput, requesterId: senderId } : approvalInput,
      (request) => {
        this.log("info", "已登记待审批请求", {
          id: request.id,
          origin,
          title: request.title,
        });
      },
    );

    this.pendingApproval = { kind: "service", senderId, id };

    let outcome;
    try {
      await this.sendDirect(
        senderId,
        `${prompt.question}\n回复“是”执行，回复“否”取消；也可在主界面「待审批」里处理。`,
      );

      outcome = await result;
    } finally {
      if (this.pendingApproval?.kind === "service" && this.pendingApproval.id === id) {
        this.pendingApproval = null;
      }
    }

    if (outcome.status === "expired") {
      await this.sendDirect(senderId, "操作审批超时，已取消。");
      // 抛出让任务进入明确失败态，而不是伪装成用户拒绝后继续尝试。
      throw new Error("操作审批超时，已取消执行。");
    }

    return outcome.approved;
  }

  private async settleApproval(
    approved: boolean,
    senderId?: string,
  ): Promise<boolean> {
    const pending = this.pendingApproval;

    if (pending === null) {
      return true;
    }

    if (pending.kind === "local") {
      this.pendingApproval = null;
      clearTimeout(pending.timer);
      pending.resolve(approved);
      return true;
    }

    const approvals = this.options.approvals;

    if (approvals === undefined) {
      this.pendingApproval = null;
      return true;
    }

    // 路由停止时用 shutdown 过期，不伪造一个没有 userId 的 QQ 答复。
    if (senderId === undefined) {
      await approvals.expireRequest(pending.id, "shutdown");
      this.pendingApproval = null;
      return true;
    }

    const response = await approvals.respond(pending.id, approved, {
      origin: this.options.approvalOrigin ?? "qq",
      userId: senderId,
    });

    if (response.ok || response.reason === "already-handled") {
      this.pendingApproval = null;
      return true;
    }

    // 身份不匹配时保留 pending，避免错误消息把真实审批丢掉。
    return false;
  }

  /** 直接向单个用户发送文本；审批问答不走常规回复的排队与切段逻辑。 */
  private async sendDirect(targetId: string, text: string): Promise<void> {
    for (const part of splitMessage(text, this.maxChunkChars)) {
      try {
        await this.options.channel.send({
          channel: this.options.channel.name,
          scope: "c2c",
          targetId,
          text: part,
        });
      } catch (error) {
        this.log("error", "审批消息发送失败", {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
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
