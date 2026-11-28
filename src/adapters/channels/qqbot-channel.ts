import { QQBot } from "@tencent-connect/qqbot-nodejs";
import type {
  ChatChannel,
  ChatChannelStatus,
  ChatMessageHandler,
  InboundChatMessage,
  OutboundChatMessage,
} from "../../ports/chat-channel.js";

/** 适配器需要的 QQBot 最小接口，便于测试时替换。 */
export interface QqBotLike {
  on(event: "message", handler: (ctx: unknown, message: QqInboundLike) => void | Promise<void>): unknown;
  on(event: "connection", handler: (state: string) => void): unknown;
  on(event: "error", handler: (error: Error) => void): unknown;
  sendText(
    target: { scope: "c2c" | "group"; targetId: string; msgId?: string },
    content: string,
  ): Promise<unknown>;
  start(): Promise<void>;
  stop(): void;
}

/** 入站消息里适配器真正会读的字段。 */
export interface QqInboundLike {
  readonly kind?: "c2c" | "group" | "guild" | "dm";
  readonly messageId: string;
  readonly content?: string;
  readonly senderId?: string;
  readonly author?: { readonly id?: string; readonly name?: string };
}

/** 构造 QQBot 的最小参数。 */
export interface QqBotFactoryOptions {
  readonly appId: string;
  readonly appSecret: string;
  readonly logger: QqLogger;
}

/** QQBot 日志接口（与 SDK 的 Logger 对齐）。 */
export interface QqLogger {
  readonly info: (message: string, meta?: Record<string, unknown>) => void;
  readonly error: (message: string, meta?: Record<string, unknown>) => void;
  readonly warn: (message: string, meta?: Record<string, unknown>) => void;
  readonly debug: (message: string, meta?: Record<string, unknown>) => void;
}

/** QQ 适配器选项。 */
export interface QqBotChannelOptions {
  /** QQ 开放平台 AppID。 */
  readonly appId: string;
  /** QQ 开放平台 AppSecret。 */
  readonly appSecret: string;
  /** 私聊白名单 openid；有值时只处理该用户的消息。 */
  readonly allowOpenid?: string;
  /** 结构化日志出口。 */
  readonly log?: (level: "info" | "warn" | "error", message: string, meta?: Record<string, unknown>) => void;
  /** 连接建立等待上限，默认 15 秒。 */
  readonly connectTimeoutMs?: number;
  /** 测试注入：创建 bot 实例。 */
  readonly createBot?: (options: QqBotFactoryOptions) => QqBotLike;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

/**
 * QQ 官方机器人渠道适配器。
 *
 * 走 `@tencent-connect/qqbot-nodejs` 的 WebSocket 网关（长连接 + 心跳 + RESUME），
 * 只把 c2c 私聊消息交给上层；群聊与频道消息第一版直接忽略。
 * 白名单来自扫码绑定时的 openid，不在名单里的消息静默丢弃。
 */
export class QqBotChannel implements ChatChannel {
  readonly name = "qq";

  private readonly options: QqBotChannelOptions;
  private readonly allowOpenid: string | undefined;
  private handler: ChatMessageHandler | undefined;
  private bot: QqBotLike | undefined;
  private state: "idle" | "connecting" | "connected" | "failed" = "idle";
  private lastError: string | undefined;

  constructor(options: QqBotChannelOptions) {
    this.options = options;
    this.allowOpenid = options.allowOpenid;
  }

  /** 注册入站消息处理器。 */
  onMessage(handler: ChatMessageHandler): void {
    this.handler = handler;
  }

  /** 读取连接状态。 */
  status(): ChatChannelStatus {
    return {
      name: this.name,
      state: this.state,
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    };
  }

  /** 建立 WebSocket 连接并开始收消息。 */
  async start(): Promise<void> {
    if (this.state === "connected") {
      return;
    }

    this.state = "connecting";
    this.lastError = undefined;

    const createBot = this.options.createBot ?? createDefaultQqBot;
    const bot = createBot({
      appId: this.options.appId,
      appSecret: this.options.appSecret,
      logger: createQqLogger(this.options.log),
    });
    this.bot = bot;

    if (!this.handler) {
      throw new Error("QQ 渠道尚未注册消息处理器");
    }

    bot.on("connection", (state) => {
      if (state === "connected") {
        this.state = "connected";
      } else if (state === "disconnected") {
        this.state = "failed";
        this.lastError = this.lastError ?? "QQ 机器人连接已断开";
      }
    });

    bot.on("error", (error) => {
      this.lastError = error.message;
      this.options.log?.("error", "QQ 机器人错误", { message: error.message });
    });

    bot.on("message", (_ctx, message) => {
      this.handleInbound(message);
    });

    const started = bot.start();
    // start() 会一直挂到连接结束；这里只关心启动期间的失败。
    started.catch((error: unknown) => {
      this.state = "failed";
      this.lastError = error instanceof Error ? error.message : String(error);
    });

    await Promise.race([
      this.waitForConnected(),
      started.then(() => {
        if (this.state !== "connected") {
          throw new Error(this.lastError ?? "QQ 机器人连接已结束");
        }
      }),
    ]);
  }

  /** 断开连接。 */
  async stop(): Promise<void> {
    this.bot?.stop();
    this.bot = undefined;
    this.state = "idle";
  }

  /** 发送一条消息。 */
  async send(message: OutboundChatMessage): Promise<void> {
    const bot = this.bot;

    if (!bot) {
      throw new Error("QQ 机器人尚未连接");
    }

    await bot.sendText(
      {
        scope: message.scope,
        targetId: message.targetId,
        ...(message.replyToMessageId === undefined ? {} : { msgId: message.replyToMessageId }),
      },
      message.text,
    );
  }

  /**
   * 主动推送给绑定人。
   *
   * 不带 msgId 就是 QQ 的主动消息（没有回复窗口可依附，走平台额度）；
   * 第一版只服务单人，所以直接拿扫码时记下的 openid 当目标。
   */
  async sendToOwner(text: string): Promise<void> {
    if (this.allowOpenid === undefined) {
      throw new Error("没有记录绑定人 openid，无法主动推送；重新 /qq bind 一次即可");
    }

    await this.send({
      channel: this.name,
      scope: "c2c",
      targetId: this.allowOpenid,
      text,
    });
  }

  private handleInbound(message: QqInboundLike): void {
    if (message.kind !== "c2c") {
      // 第一版只接私聊；群聊需要 @ 门禁，后面单独做。
      return;
    }

    const senderId = message.author?.id ?? message.senderId;

    if (!senderId) {
      return;
    }

    if (this.allowOpenid !== undefined && this.allowOpenid !== senderId) {
      this.options.log?.("warn", "忽略非绑定用户的私聊", { senderId });
      return;
    }

    const inbound: InboundChatMessage = {
      channel: this.name,
      messageId: message.messageId,
      scope: "c2c",
      senderId,
      ...(message.author?.name === undefined ? {} : { senderName: message.author.name }),
      text: message.content ?? "",
      receivedAt: Date.now(),
    };

    void Promise.resolve(this.handler?.(inbound)).catch((error: unknown) => {
      this.options.log?.("error", "QQ 渠道处理消息失败", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }

  private async waitForConnected(): Promise<void> {
    const timeoutMs = this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (this.state === "connected") {
        return;
      }

      if (this.state === "failed") {
        throw new Error(this.lastError ?? "QQ 机器人连接失败");
      }

      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    throw new Error("连接 QQ 机器人超时，请检查网络与凭据");
  }
}

/** 用官方 SDK 创建真实 QQBot 实例。 */
function createDefaultQqBot(options: QqBotFactoryOptions): QqBotLike {
  // markdownSupport 保持默认 false：第一版只发纯文本，避免需要个管权限。
  const bot = new QQBot({
    appId: options.appId,
    appSecret: options.appSecret,
    logger: options.logger,
  });

  return bot as unknown as QqBotLike;
}

/** 把适配器的日志出口适配成 SDK 的 Logger。 */
function createQqLogger(
  log: QqBotChannelOptions["log"],
): QqLogger {
  const write = (level: "info" | "warn" | "error" | "debug", message: string, meta?: Record<string, unknown>) => {
    if (level === "debug") {
      return;
    }

    log?.(level, message, meta);
  };

  return {
    info: (message, meta) => write("info", message, meta),
    warn: (message, meta) => write("warn", message, meta),
    error: (message, meta) => write("error", message, meta),
    debug: (message, meta) => write("debug", message, meta),
  };
}
