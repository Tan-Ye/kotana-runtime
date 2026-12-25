import type { ProactiveChannelId } from "../../domain/proactive.js";
import type { ProactiveChannel } from "../../ports/proactive-channel.js";

/** 回调渠道配置；宿主把自己的发送能力接进来。 */
export interface CallbackProactiveChannelOptions {
  /** 渠道标识。 */
  readonly id: ProactiveChannelId;
  /** 真正发送文本；失败时抛错。 */
  readonly send: (text: string) => Promise<void>;
  /** 动态可用性；不提供时视为始终可用。 */
  readonly isAvailable?: () => boolean | Promise<boolean>;
}

/**
 * 用回调装配的轻量渠道。
 *
 * QQ 这类已经由宿主进程管理的通道不需要本包重新实现协议，
 * 宿主只需把 `sendOwner` 与连接状态接进来。
 */
export class CallbackProactiveChannel implements ProactiveChannel {
  /** 渠道标识。 */
  readonly id: ProactiveChannelId;

  private readonly sendImpl: (text: string) => Promise<void>;
  private readonly availability: (() => boolean | Promise<boolean>) | undefined;

  /** 创建回调渠道。 */
  constructor(options: CallbackProactiveChannelOptions) {
    this.id = options.id;
    this.sendImpl = options.send;
    this.availability = options.isAvailable;
  }

  /** 当前是否可用。 */
  async isAvailable(): Promise<boolean> {
    return this.availability === undefined ? true : this.availability();
  }

  /** 发送文本。 */
  send(text: string): Promise<void> {
    return this.sendImpl(text);
  }
}
