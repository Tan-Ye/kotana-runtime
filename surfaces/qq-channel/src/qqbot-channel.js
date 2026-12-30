import { QQBot } from "@tencent-connect/qqbot-nodejs";

/**
 * QQ 官方机器人渠道。
 *
 * 走 `@tencent-connect/qqbot-nodejs` 的 WebSocket 网关（长连接 + 心跳 + RESUME），
 * 只把 c2c 私聊消息交给上层；群聊与频道消息第一版直接忽略。
 * 白名单来自扫码绑定时的 openid，不在名单里的消息静默丢弃。
 *
 * @typedef {object} QqBotLike
 * @property {(event: string, handler: (...args: any[]) => void) => unknown} on
 * @property {(target: { scope: "c2c" | "group", targetId: string, msgId?: string }, content: string) => Promise<unknown>} sendText
 * @property {() => Promise<void>} start
 * @property {() => void} stop
 *
 * @typedef {object} QqInboundLike
 * @property {"c2c" | "group" | "guild" | "dm"} [kind]
 * @property {string} messageId
 * @property {string} [content]
 * @property {string} [senderId]
 * @property {{ id?: string, name?: string }} [author]
 *
 * @typedef {object} QqLogger
 * @property {(message: string, meta?: Record<string, unknown>) => void} info
 * @property {(message: string, meta?: Record<string, unknown>) => void} error
 * @property {(message: string, meta?: Record<string, unknown>) => void} warn
 * @property {(message: string, meta?: Record<string, unknown>) => void} debug
 *
 * @typedef {object} QqBotFactoryOptions
 * @property {string} appId
 * @property {string} appSecret
 * @property {QqLogger} logger
 *
 * @typedef {object} QqBotChannelOptions
 * @property {string} appId QQ 开放平台 AppID。
 * @property {string} appSecret QQ 开放平台 AppSecret。
 * @property {string} [allowOpenid] 私聊白名单 openid；有值时只处理该用户的消息。
 * @property {string[]} [allowOpenids] 额外允许的私聊白名单 openid 列表；与 allowOpenid 合并生效。
 * @property {(level: "info" | "warn" | "error", message: string, meta?: Record<string, unknown>) => void} [log] 结构化日志出口。
 * @property {(status: { name: string, state: "idle" | "connecting" | "connected" | "failed", lastError?: string }) => void} [onStateChange] 连接状态变化回调。
 * @property {number} [connectTimeoutMs] 连接建立等待上限，默认 15 秒。
 * @property {(options: QqBotFactoryOptions) => QqBotLike} [createBot] 测试注入：创建 bot 实例。
 *
 * @typedef {object} InboundChatMessage
 * @property {string} channel
 * @property {string} messageId
 * @property {"c2c"} scope
 * @property {string} senderId
 * @property {string} [senderName]
 * @property {string} text
 * @property {number} receivedAt
 *
 * @typedef {object} OutboundChatMessage
 * @property {string} channel
 * @property {"c2c" | "group"} scope
 * @property {string} targetId
 * @property {string} text
 * @property {string} [replyToMessageId]
 */

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

export class QqBotChannel {
  name = "qq";

  /** @type {QqBotChannelOptions} */
  #options;
  /** @type {string | undefined} */
  #allowOpenid;
  /** @type {Set<string>} */
  #extraAllowedOpenids;
  /** @type {((message: InboundChatMessage) => void | Promise<void>) | undefined} */
  #handler;
  /** @type {QqBotLike | undefined} */
  #bot;
  /** @type {"idle" | "connecting" | "connected" | "failed"} */
  #state = "idle";
  /** @type {string | undefined} */
  #lastError;
  /** @type {Promise<void> | undefined} */
  #starting;

  /** @param {QqBotChannelOptions} options */
  constructor(options) {
    this.#options = options;
    this.#allowOpenid = options.allowOpenid;
    this.#extraAllowedOpenids = new Set(
      Array.isArray(options.allowOpenids)
        ? options.allowOpenids
            .filter((item) => typeof item === "string")
            .map((item) => item.trim())
            .filter(Boolean)
        : [],
    );
  }

  /**
   * 运行时更新额外允许的私聊白名单（绑定人 allowOpenid 始终保留）。
   *
   * @param {readonly string[]} openids
   */
  setAllowedOpenids(openids) {
    const next = new Set();
    if (Array.isArray(openids)) {
      for (const item of openids) {
        if (typeof item === "string" && item.trim()) {
          next.add(item.trim());
        }
      }
    }
    this.#extraAllowedOpenids = next;
  }

  /**
   * 注册入站消息处理器。
   *
   * @param {(message: InboundChatMessage) => void | Promise<void>} handler
   */
  onMessage(handler) {
    this.#handler = handler;
  }

  /** 读取连接状态。 */
  status() {
    return {
      name: this.name,
      state: this.#state,
      ...(this.#lastError === undefined ? {} : { lastError: this.#lastError }),
    };
  }

  /** 建立 WebSocket 连接并开始收消息。 */
  async start() {
    if (this.#state === "connected") {
      return;
    }

    if (this.#starting) {
      return this.#starting;
    }

    this.#starting = this.#doStart().finally(() => {
      this.#starting = undefined;
    });

    return this.#starting;
  }

  /** 断开连接。 */
  async stop() {
    this.#bot?.stop();
    this.#bot = undefined;
    this.#setState("idle");
  }

  /**
   * 发送一条消息。
   *
   * @param {OutboundChatMessage} message
   */
  async send(message) {
    const bot = this.#bot;

    if (!bot) {
      throw new Error("QQ 通道尚未连接");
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
   * 支持绑定人 openid 及运行时通过 setAllowedOpenids 登记的联系人白名单。
   *
   * @param {string} text
   */
  async sendToOwner(text) {
    if (this.#allowOpenid === undefined) {
      throw new Error("没有记录绑定人 openid，无法主动推送；重新 /qq bind 一次即可");
    }

    await this.send({
      channel: this.name,
      scope: "c2c",
      targetId: this.#allowOpenid,
      text,
    });
  }

  async #doStart() {
    if (!this.#handler) {
      throw new Error("QQ 渠道尚未注册消息处理器");
    }

    this.#setState("connecting");

    const createBot = this.#options.createBot ?? createDefaultQqBot;
    const bot = createBot({
      appId: this.#options.appId,
      appSecret: this.#options.appSecret,
      logger: createQqLogger(this.#options.log),
    });
    this.#bot = bot;

    bot.on("connection", (/** @type {string} */ state) => {
      if (state === "connected") {
        this.#setState("connected");
      } else if (state === "disconnected") {
        this.#setState("failed", this.#lastError ?? "QQ 通道连接已断开");
      }
    });

    bot.on("error", (/** @type {Error} */ error) => {
      this.#lastError = error.message;
      this.#options.log?.("error", "QQ 通道错误", { message: error.message });
    });

    bot.on("message", (_ctx, /** @type {QqInboundLike} */ message) => {
      this.#handleInbound(message);
    });

    const started = bot.start();
    // start() 会一直挂到连接结束；这里只关心启动期间的失败。
    started.catch((error) => {
      if (this.#bot !== bot) {
        return;
      }

      this.#setState("failed", error instanceof Error ? error.message : String(error));
    });

    try {
      await Promise.race([
        this.#waitForConnected(),
        started.then(() => {
          if (this.#state !== "connected") {
            throw new Error(this.#lastError ?? "QQ 通道连接已结束");
          }
        }),
      ]);
    } catch (error) {
      if (this.#bot === bot) {
        this.#bot = undefined;
      }
      try {
        bot.stop();
      } catch {
        // 忽略清理期间的底层关闭错误。
      }
      throw error;
    }
  }

  /** @param {QqInboundLike} message */
  #handleInbound(message) {
    if (message.kind !== "c2c") {
      // 第一版只接私聊；群聊需要 @ 门禁，后面单独做。
      return;
    }

    const senderId = message.author?.id ?? message.senderId;

    if (!senderId) {
      return;
    }

    const hasAllowlist =
      this.#allowOpenid !== undefined || this.#extraAllowedOpenids.size > 0;
    const isAllowed =
      !hasAllowlist ||
      senderId === this.#allowOpenid ||
      this.#extraAllowedOpenids.has(senderId);

    if (!isAllowed) {
      this.#options.log?.("warn", "忽略非白名单用户的私聊", { senderId });
      return;
    }

    /** @type {InboundChatMessage} */
    const inbound = {
      channel: this.name,
      messageId: message.messageId,
      scope: "c2c",
      senderId,
      ...(message.author?.name === undefined ? {} : { senderName: message.author.name }),
      text: message.content ?? "",
      receivedAt: Date.now(),
    };

    void Promise.resolve(this.#handler?.(inbound)).catch((error) => {
      this.#options.log?.("error", "QQ 渠道处理消息失败", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }

  async #waitForConnected() {
    const timeoutMs = this.#options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (this.#state === "connected") {
        return;
      }

      if (this.#state === "failed") {
        throw new Error(this.#lastError ?? "QQ 通道连接失败");
      }

      if (this.#state === "idle") {
        throw new Error("QQ 连接已取消");
      }

      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    throw new Error("连接 QQ 通道超时，请检查网络和凭据");
  }

  /**
   * @param {"idle" | "connecting" | "connected" | "failed"} state
   * @param {string} [lastError]
   */
  #setState(state, lastError) {
    this.#state = state;
    this.#lastError = lastError;
    this.#options.onStateChange?.(this.status());
  }
}

/**
 * 用官方 SDK 创建真实 QQBot 实例。
 *
 * @param {QqBotFactoryOptions} options
 * @returns {QqBotLike}
 */
function createDefaultQqBot(options) {
  // markdownSupport 保持默认 false：第一版只发纯文本，避免需要个管权限。
  const bot = new QQBot({
    appId: options.appId,
    appSecret: options.appSecret,
    logger: options.logger,
  });

  return /** @type {QqBotLike} */ (/** @type {unknown} */ (bot));
}

/**
 * 把渠道的日志出口适配成 SDK 的 Logger。
 *
 * @param {QqBotChannelOptions["log"]} log
 * @returns {QqLogger}
 */
function createQqLogger(log) {
  const write = (level, message, meta) => {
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
