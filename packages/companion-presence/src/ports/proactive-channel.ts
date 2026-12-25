import type { ProactiveChannelId } from "../domain/proactive.js";

/**
 * 一条主动问候的投递渠道。
 *
 * 渠道由宿主装配并注入；本包只负责选择顺序、一次性投递和记录结果，
 * 不关心 QQ、桌宠或系统通知各自如何实现。
 */
export interface ProactiveChannel {
  /** 渠道标识。 */
  readonly id: ProactiveChannelId;

  /** 当前是否可用；不可用时直接跳过，不尝试发送。 */
  isAvailable(): boolean | Promise<boolean>;

  /** 把问候送到该渠道；失败时抛错，由投递服务降级到下一个渠道。 */
  send(text: string): Promise<void>;
}
