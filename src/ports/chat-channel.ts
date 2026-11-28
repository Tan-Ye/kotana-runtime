/** 消息渠道里的会话范围。 */
export type ChatScope = "c2c" | "group";

/** 渠道收到的一条入站消息。 */
export interface InboundChatMessage {
  /** 渠道名，例如 qq。 */
  readonly channel: string;
  /** 平台消息 ID，用于幂等去重。 */
  readonly messageId: string;
  /** 会话范围；第一版只处理 c2c。 */
  readonly scope: ChatScope;
  /** 发送方 openid。 */
  readonly senderId: string;
  /** 发送方昵称；平台不提供时省略。 */
  readonly senderName?: string;
  /** 纯文本内容。 */
  readonly text: string;
  /** 收到消息的时间戳（epoch 毫秒）。 */
  readonly receivedAt: number;
}

/** 渠道要发出的一条消息。 */
export interface OutboundChatMessage {
  /** 渠道名。 */
  readonly channel: string;
  /** 会话范围。 */
  readonly scope: ChatScope;
  /** 目标 openid（c2c）或群 openid（group）。 */
  readonly targetId: string;
  /** 正文。 */
  readonly text: string;
  /** 回复哪条入站消息；有值时为被动回复，去值时为主动推送。 */
  readonly replyToMessageId?: string;
}

/** 渠道连接状态。 */
export type ChatChannelState = "idle" | "connecting" | "connected" | "failed";

/** 渠道状态快照。 */
export interface ChatChannelStatus {
  readonly name: string;
  readonly state: ChatChannelState;
  /** 最近一次错误；连接正常时省略。 */
  readonly lastError?: string;
}

/** 入站消息处理器。 */
export type ChatMessageHandler = (
  message: InboundChatMessage,
) => void | Promise<void>;

/**
 * 外部聊天渠道端口。
 *
 * 渠道只负责收发与连接状态，不做会话管理、去重和回复切段；
 * 这些编排逻辑在 ChannelRouter 里，换渠道（QQ、微信、飞书）时只换适配器。
 */
export interface ChatChannel {
  /** 渠道名。 */
  readonly name: string;

  /** 开始接收消息；连接失败时应 reject。 */
  start(): Promise<void>;

  /** 停止接收消息。 */
  stop(): Promise<void>;

  /** 发送一条消息。 */
  send(message: OutboundChatMessage): Promise<void>;

  /** 注册入站消息处理器（同一渠道只保留一个处理器）。 */
  onMessage(handler: ChatMessageHandler): void;

  /** 读取当前连接状态。 */
  status(): ChatChannelStatus;
}
