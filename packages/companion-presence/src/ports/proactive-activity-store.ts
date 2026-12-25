import type { ProactiveChannelId } from "../domain/proactive.js";

/** 某一渠道最后一次活跃的时间。 */
export interface ProactiveChannelActivity {
  /** 渠道标识。 */
  readonly channel: ProactiveChannelId;
  /** 最后一次活跃的 ISO 时间。 */
  readonly at: string;
}

/**
 * 渠道活跃记录端口。
 *
 * 用户刚在 QQ 或值班台说过话，就优先把主动问候送回同一个入口；
 * 记录由宿主在收到用户消息时写入，本包只读取并参与排序。
 */
export interface ProactiveActivityStore {
  /** 读取最近活跃渠道；从未记录时返回 null。 */
  load(): Promise<ProactiveChannelActivity | null>;

  /** 记录一次渠道活跃。 */
  touch(channel: ProactiveChannelId, at: string): Promise<void>;
}
