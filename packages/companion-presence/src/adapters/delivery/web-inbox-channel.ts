import type { ProactiveChannel } from "../../ports/proactive-channel.js";

/** 投递到主界面站内消息的文本。 */
export interface WebInboxMessage {
  /** 问候正文。 */
  readonly text: string;
  /** 投递时间。 */
  readonly createdAt: string;
}

/** 主界面站内消息渠道配置。 */
export interface WebInboxChannelOptions {
  /**
   * 把消息放进主界面可见的位置。
   *
   * 宿主可以用它追加到当前会话、写入站内消息文件或推给 WebView；
   * 本包只负责投递一次并报告成功或失败。
   */
  readonly publish: (message: WebInboxMessage) => Promise<void>;
  /** 主界面是否正在运行；停掉时该渠道不可用。 */
  readonly isAvailable?: () => boolean | Promise<boolean>;
  /** 当前时间函数。 */
  readonly now?: () => string;
}

/**
 * 主界面站内消息渠道。
 *
 * 只有在主界面运行且被选中时才会发布；不会同时写日志或广播到其他渠道。
 */
export class WebInboxChannel implements ProactiveChannel {
  /** 渠道标识。 */
  readonly id = "web" as const;

  private readonly publish: (message: WebInboxMessage) => Promise<void>;
  private readonly availability:
    | (() => boolean | Promise<boolean>)
    | undefined;
  private readonly now: () => string;

  /** 创建主界面站内消息渠道。 */
  constructor(options: WebInboxChannelOptions) {
    this.publish = options.publish;
    this.availability = options.isAvailable;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 当前是否可用。 */
  async isAvailable(): Promise<boolean> {
    return this.availability === undefined ? true : this.availability();
  }

  /** 发布一条站内消息。 */
  async send(text: string): Promise<void> {
    await this.publish({ text, createdAt: this.now() });
  }
}
