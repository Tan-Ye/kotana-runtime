import { CompanionPresenceError } from "./errors.js";
import { isValidIsoTimestamp } from "./time.js";

/** 主动关心可用的投递渠道。 */
export type ProactiveChannelId = "qq" | "pet" | "web" | "system";

/** 没有更近活跃渠道时的兜底顺序。 */
export const PROACTIVE_CHANNEL_ORDER: readonly ProactiveChannelId[] = [
  "qq",
  "pet",
  "web",
  "system",
];

/** 单次投递尝试的记录。 */
export interface ProactiveDeliveryAttempt {
  /** 尝试的渠道。 */
  readonly channel: ProactiveChannelId;
  /** 本次尝试的结果。 */
  readonly status: "sent" | "unavailable" | "failed";
  /** 不可用或发送失败的原因。 */
  readonly error?: string;
}

/** 一次主动问候的最终投递记录。 */
export interface ProactiveDeliveryRecord {
  /** 生成并尝试投递的时间。 */
  readonly deliveredAt: string;
  /** 实际成功的渠道；全部失败时不存在。 */
  readonly channel?: ProactiveChannelId;
  /** 按尝试顺序记录的渠道结果。 */
  readonly attempts: readonly ProactiveDeliveryAttempt[];
}

/** 主动关心的持久化设置。 */
export interface ProactiveSettings {
  /** 是否开启主动关心。 */
  readonly enabled: boolean;
  /** 两次主动关心之间的最小间隔（分钟）。 */
  readonly intervalMinutes: number;
  /** 上一次成功投递的 ISO 时间。 */
  readonly lastTriggeredAt?: string;
  /** 上一次投递的渠道与失败明细。 */
  readonly lastDelivery?: ProactiveDeliveryRecord;
}

/** 修改主动关心设置时允许传入的字段。 */
export interface UpdateProactiveSettingsInput {
  /** 开启或关闭。 */
  readonly enabled?: boolean;
  /** 间隔分钟数，最少 5 分钟。 */
  readonly intervalMinutes?: number;
}

/** 设置允许的最小间隔。 */
export const MIN_PROACTIVE_INTERVAL_MINUTES = 5;

/** 设置允许的最大间隔。 */
export const MAX_PROACTIVE_INTERVAL_MINUTES = 24 * 60;

/** 默认设置：关闭，两小时一次。 */
export const DEFAULT_PROACTIVE_SETTINGS: ProactiveSettings = {
  enabled: false,
  intervalMinutes: 120,
};

/** 合并并校验主动关心设置。 */
export function updateProactiveSettings(
  current: ProactiveSettings,
  input: UpdateProactiveSettingsInput,
): ProactiveSettings {
  const intervalMinutes =
    input.intervalMinutes === undefined
      ? current.intervalMinutes
      : input.intervalMinutes;
  const enabled = input.enabled === undefined ? current.enabled : input.enabled;

  if (!Number.isFinite(intervalMinutes)) {
    throw new CompanionPresenceError(
      "INVALID_SETTINGS",
      "主动关心间隔必须是数字",
    );
  }

  if (
    intervalMinutes < MIN_PROACTIVE_INTERVAL_MINUTES ||
    intervalMinutes > MAX_PROACTIVE_INTERVAL_MINUTES
  ) {
    throw new CompanionPresenceError(
      "INVALID_SETTINGS",
      `主动关心间隔必须在 ${MIN_PROACTIVE_INTERVAL_MINUTES} 到 ${MAX_PROACTIVE_INTERVAL_MINUTES} 分钟之间`,
    );
  }

  return {
    enabled,
    intervalMinutes: Math.round(intervalMinutes),
    ...(current.lastTriggeredAt === undefined
      ? {}
      : { lastTriggeredAt: current.lastTriggeredAt }),
    ...(current.lastDelivery === undefined
      ? {}
      : { lastDelivery: current.lastDelivery }),
  };
}

/** 判断未知值是否是合法投递记录；读取本地文件时使用。 */
export function isProactiveDeliveryRecord(
  value: unknown,
): value is ProactiveDeliveryRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;

  if (
    typeof record.deliveredAt !== "string" ||
    !isValidIsoTimestamp(record.deliveredAt) ||
    !Array.isArray(record.attempts)
  ) {
    return false;
  }

  if (record.channel !== undefined && !isProactiveChannelId(record.channel)) {
    return false;
  }

  return record.attempts.every(isDeliveryAttempt);
}

/** 判断未知值是否是投递渠道。 */
export function isProactiveChannelId(
  value: unknown,
): value is ProactiveChannelId {
  return (
    value === "qq" ||
    value === "pet" ||
    value === "web" ||
    value === "system"
  );
}

/** 校验单条投递尝试。 */
function isDeliveryAttempt(value: unknown): value is ProactiveDeliveryAttempt {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;

  return (
    isProactiveChannelId(record.channel) &&
    (record.status === "sent" ||
      record.status === "unavailable" ||
      record.status === "failed") &&
    (record.error === undefined || typeof record.error === "string")
  );
}
