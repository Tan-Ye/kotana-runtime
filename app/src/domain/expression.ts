import type { LifeActivityKind, LifeState } from "./life.js";

/** 标准表达渠道标识。 */
export const EXPRESSION_CHANNEL_IDS = [
  "cli",
  "qq",
  "pet",
  "web",
  "system",
] as const;

/** 表达渠道标识。 */
export type ExpressionChannelId = (typeof EXPRESSION_CHANNEL_IDS)[number];

/** 表达渠道默认优先级（当最近活跃渠道不可用时按此顺序回退）。 */
export const EXPRESSION_FALLBACK_ORDER: readonly ExpressionChannelId[] = [
  "qq",
  "pet",
  "web",
  "cli",
  "system",
];

/** 表达渠道中文标签（避免禁用词）。 */
export const EXPRESSION_CHANNEL_LABELS: Readonly<
  Record<ExpressionChannelId, string>
> = {
  cli: "命令行对话",
  qq: "QQ 私聊",
  pet: "桌面形象",
  web: "桌面界面",
  system: "系统提醒",
};

/** 渠道可用性状态。 */
export type ExpressionChannelAvailability = "online" | "degraded" | "offline";

/** 单个表达渠道的健康快照。 */
export interface ExpressionChannelSnapshot {
  readonly id: ExpressionChannelId;
  readonly label: string;
  readonly availability: ExpressionChannelAvailability;
  /** 是否处于受限/异常状态。 */
  readonly degraded: boolean;
  /** 是否支持主动投递文本消息。 */
  readonly canDeliver: boolean;
  /** 最近一次主动使用时间戳（ISO）。 */
  readonly lastActiveAt?: string;
  /** 最近一次异常诊断信息。 */
  readonly lastError?: string;
  /** 附加状态说明。 */
  readonly detail?: string;
  /** 状态采集时间（ISO）。 */
  readonly updatedAt?: string;
}

/** 桌宠工作态枚举（与 `PetWorkState` 保持等价，避免领域层依赖适配器层）。 */
export type PetExpressionWorkState =
  | "idle"
  | "busy"
  | "waiting"
  | "error"
  | "sleep";

/** 由 LifeState 推演出的桌宠表达提示。 */
export interface PetExpressionHint {
  readonly workState: PetExpressionWorkState;
  readonly label: string;
  readonly moodTag: string;
}

/** 单次表达路由尝试记录。 */
export interface ExpressionRouteAttempt {
  readonly channel: ExpressionChannelId;
  readonly ok: boolean;
  readonly reason?: string;
}

/** 表达路由投递结果。 */
export interface ExpressionRouteResult {
  readonly delivered: boolean;
  readonly channel?: ExpressionChannelId;
  readonly attempts: readonly ExpressionRouteAttempt[];
}

/** 最近一次 LifeState → 桌宠状态同步记录。 */
export interface PetExpressionSyncRecord {
  readonly mood: string;
  readonly attention: string;
  readonly workState: PetExpressionWorkState;
  readonly label: string;
  readonly syncedAt: string;
}

/** 表达路由整体状态快照。 */
export interface ExpressionStatusSnapshot {
  readonly channels: readonly ExpressionChannelSnapshot[];
  readonly preferredChannel?: ExpressionChannelId;
  readonly activeChannelsCount: number;
  readonly degradedChannels: readonly ExpressionChannelId[];
  readonly lastPetSync?: PetExpressionSyncRecord;
  readonly updatedAt: string;
}

/** 活动类型对应的桌宠短标签。 */
const ACTIVITY_LABELS: Readonly<Record<LifeActivityKind, string>> = {
  read_book: "专心看书",
  read_web: "浏览网页",
  explore_topic: "自主查资料",
  write_note: "写点笔记",
  write_diary: "写点日记",
  organize_memory: "整理思绪",
  rest: "安静休息",
};

/**
 * 由当前 LifeState 与暂停态推演桌宠表达提示。
 *
 * 纯领域规则：不触达任何 I/O 或桌宠进程，只产出面向用户的简短状态标签。
 */
export function resolvePetExpressionFromLifeState(
  state: LifeState,
  paused: boolean,
): PetExpressionHint {
  if (paused || state.attention.focus === "emergency_stop") {
    return {
      workState: "waiting",
      label: "已暂停",
      moodTag: "paused",
    };
  }

  if (state.attention.focus === "user_conversation") {
    return {
      workState: "busy",
      label: "聊天中",
      moodTag: "conversation",
    };
  }

  if (state.attention.focus === "active_autonomous_activity") {
    const kind = state.attention.activityKind;
    if (kind === "rest") {
      return {
        workState: "sleep",
        label: ACTIVITY_LABELS.rest,
        moodTag: "resting",
      };
    }
    return {
      workState: "busy",
      label: kind ? ACTIVITY_LABELS[kind] : "独自忙着",
      moodTag: kind ?? "active",
    };
  }

  if (state.energy < 0.25 || state.mood.current === "fatigued") {
    return {
      workState: "sleep",
      label: "有点累",
      moodTag: "fatigued",
    };
  }

  if (state.mood.current === "restless" || state.emotions.tension >= 0.6) {
    return {
      workState: "idle",
      label: "稍微紧绷",
      moodTag: "restless",
    };
  }

  if (
    state.mood.current === "positive" ||
    state.emotions.joy >= 0.55 ||
    state.emotions.curiosity >= 0.55
  ) {
    return {
      workState: "idle",
      label: "精神不错",
      moodTag: "uplifted",
    };
  }

  return {
    workState: "idle",
    label: "平静待机",
    moodTag: "calm",
  };
}

/**
 * 选择当前首选表达渠道。
 *
 * 优先复用仍处于在线状态的最近活跃渠道；否则按默认优先级选取首个在线渠道。
 */
export function selectPreferredExpressionChannel(
  channels: readonly ExpressionChannelSnapshot[],
  recentChannel?: ExpressionChannelId,
): ExpressionChannelId | undefined {
  const byId = new Map<ExpressionChannelId, ExpressionChannelSnapshot>();
  for (const channel of channels) {
    byId.set(channel.id, channel);
  }

  if (recentChannel !== undefined && byId.get(recentChannel)?.availability === "online") {
    return recentChannel;
  }

  for (const candidate of EXPRESSION_FALLBACK_ORDER) {
    if (byId.get(candidate)?.availability === "online") {
      return candidate;
    }
  }

  return undefined;
}

/**
 * 按首选渠道 + 固定回退顺序生成尝试列表（自动去重）。
 */
export function buildExpressionFallbackOrder(
  preferred?: ExpressionChannelId,
): readonly ExpressionChannelId[] {
  const order: ExpressionChannelId[] = [];
  if (preferred !== undefined) {
    order.push(preferred);
  }
  for (const candidate of EXPRESSION_FALLBACK_ORDER) {
    if (!order.includes(candidate)) {
      order.push(candidate);
    }
  }
  return order;
}
