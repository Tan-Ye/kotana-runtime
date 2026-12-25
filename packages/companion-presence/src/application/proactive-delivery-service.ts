import { CompanionPresenceError } from "../domain/errors.js";
import {
  PROACTIVE_CHANNEL_ORDER,
  type ProactiveChannelId,
  type ProactiveDeliveryAttempt,
  type ProactiveDeliveryRecord,
} from "../domain/proactive.js";
import type { ProactiveActivityStore } from "../ports/proactive-activity-store.js";
import type { ProactiveChannel } from "../ports/proactive-channel.js";

/** 多渠道投递服务的依赖。 */
export interface ProactiveDeliveryServiceOptions {
  /** 宿主装配好的渠道；缺失的渠道按不可用处理。 */
  readonly channels: readonly ProactiveChannel[];
  /** 最近活跃渠道记录；有记录时优先尝试。 */
  readonly activityStore?: ProactiveActivityStore;
  /** 当前时间函数。 */
  readonly now?: () => string;
}

/** 所有渠道都失败时抛出的错误；错误自带完整尝试记录与稳定错误码。 */
export class ProactiveDeliveryError extends CompanionPresenceError {
  /** 本次投递的最终记录。 */
  readonly record: ProactiveDeliveryRecord;

  /** 创建投递错误。 */
  constructor(message: string, record: ProactiveDeliveryRecord) {
    super("ALL_CHANNELS_FAILED", message);
    this.name = "ProactiveDeliveryError";
    this.record = record;
  }
}

/**
 * 主动问候的多渠道投递服务。
 *
 * 一条问候只投递一次：按「最近活跃渠道 + 固定兜底顺序」逐个尝试，
 * 第一个成功的渠道就是最终渠道；之后的渠道不会再收到同一句话。
 * 不可用与发送失败都会记录在 attempts 里，便于解释为什么换了渠道。
 */
export class ProactiveDeliveryService {
  private readonly channels: ReadonlyMap<ProactiveChannelId, ProactiveChannel>;
  private readonly activityStore: ProactiveActivityStore | undefined;
  private readonly now: () => string;

  /** 创建投递服务。 */
  constructor(options: ProactiveDeliveryServiceOptions) {
    const channelMap = new Map<ProactiveChannelId, ProactiveChannel>();
    for (const channel of options.channels) {
      if (channelMap.has(channel.id)) {
        throw new CompanionPresenceError(
          "DUPLICATE_CHANNEL",
          `重复注册了投递渠道：${channel.id}`,
        );
      }
      channelMap.set(channel.id, channel);
    }

    this.channels = channelMap;
    this.activityStore = options.activityStore;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 投递一条已经生成好的问候；全部失败时抛出带记录的 ProactiveDeliveryError。 */
  async deliver(text: string): Promise<ProactiveDeliveryRecord> {
    const content = text.trim();
    if (!content) {
      throw new CompanionPresenceError("EMPTY_MESSAGE", "投递内容不能为空");
    }

    const deliveredAt = this.now();
    const recent = await this.readRecentChannel();
    const order = orderChannels(recent);
    const attempts: ProactiveDeliveryAttempt[] = [];

    for (const id of order) {
      const channel = this.channels.get(id);

      if (!channel) {
        attempts.push({
          channel: id,
          status: "unavailable",
          error: "该渠道未配置",
        });
        continue;
      }

      try {
        if (!(await channel.isAvailable())) {
          attempts.push({
            channel: id,
            status: "unavailable",
            error: "该渠道当前不可用",
          });
          continue;
        }
      } catch (error) {
        attempts.push({
          channel: id,
          status: "unavailable",
          error: readErrorMessage(error),
        });
        continue;
      }

      try {
        await channel.send(content);
        attempts.push({ channel: id, status: "sent" });
        return { deliveredAt, channel: id, attempts };
      } catch (error) {
        attempts.push({
          channel: id,
          status: "failed",
          error: readErrorMessage(error),
        });
      }
    }

    throw new ProactiveDeliveryError(
      "主动关心没有可用的投递渠道",
      { deliveredAt, attempts },
    );
  }

  /** 读取最近活跃渠道；记录损坏或读取失败时退回固定顺序。 */
  private async readRecentChannel(): Promise<ProactiveChannelId | undefined> {
    if (this.activityStore === undefined) {
      return undefined;
    }

    try {
      return (await this.activityStore.load())?.channel;
    } catch {
      return undefined;
    }
  }
}

/** 把最近活跃渠道提到最前，其余按固定顺序补齐。 */
function orderChannels(
  recent: ProactiveChannelId | undefined,
): readonly ProactiveChannelId[] {
  if (recent === undefined) {
    return PROACTIVE_CHANNEL_ORDER;
  }

  return [recent, ...PROACTIVE_CHANNEL_ORDER.filter((id) => id !== recent)];
}

/** 读取错误的可读描述。 */
function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
