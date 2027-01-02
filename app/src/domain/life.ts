import type { PersonalityTraits } from "./individual.js";
import { createDomainId } from "./identity.js";

/** Life Engine 持久化结构版本号。 */
export const LIFE_SCHEMA_VERSION = 1 as const;

/** 个人空间标准子目录列表（位于 `<dataDir>/home/` 下）。 */
export const HOME_SUBDIRECTORIES = [
  "Diary",
  "Books",
  "Notes",
  "Music",
  "Pictures",
  "Collection",
  "Works",
  "Projects",
] as const;

/** 个人空间子目录名称。 */
export type HomeSubdirectory = (typeof HOME_SUBDIRECTORIES)[number];

/** 可写入的个人空间创作目录。 */
export type WritableHomeSubdirectory = "Notes" | "Diary" | "Works" | "Collection";

/** 7 维并行情绪键名（多情绪共存，不彼此覆写）。 */
export const EMOTION_KEYS = [
  "joy",
  "curiosity",
  "satisfaction",
  "surprise",
  "confusion",
  "disappointment",
  "tension",
] as const;

/** 情绪键名。 */
export type EmotionKey = (typeof EMOTION_KEYS)[number];

/** 负面情绪集合（离线保护时绝不随离线时长上升）。 */
export const NEGATIVE_EMOTION_KEYS: readonly EmotionKey[] = [
  "confusion",
  "disappointment",
  "tension",
];

/** 情绪中文标签。 */
export const EMOTION_LABELS: Readonly<Record<EmotionKey, string>> = {
  joy: "开心",
  curiosity: "好奇",
  satisfaction: "满足",
  surprise: "惊讶",
  confusion: "困惑",
  disappointment: "失望",
  tension: "紧张",
};

/** 情绪基线与指数衰减半衰期配置。 */
export interface EmotionSpec {
  readonly baseline: number;
  readonly halfLifeMs: number;
  readonly valenceWeight: number;
  readonly arousalWeight: number;
}

/** 7 维情绪物理参数表：短期情绪按半衰期向基线回归。 */
export const EMOTION_SPECS: Readonly<Record<EmotionKey, EmotionSpec>> = {
  joy: {
    baseline: 0.32,
    halfLifeMs: 90 * 60_000,
    valenceWeight: 0.9,
    arousalWeight: 0.35,
  },
  curiosity: {
    baseline: 0.38,
    halfLifeMs: 120 * 60_000,
    valenceWeight: 0.45,
    arousalWeight: 0.45,
  },
  satisfaction: {
    baseline: 0.34,
    halfLifeMs: 110 * 60_000,
    valenceWeight: 0.85,
    arousalWeight: -0.25,
  },
  surprise: {
    baseline: 0.08,
    halfLifeMs: 20 * 60_000,
    valenceWeight: 0.1,
    arousalWeight: 0.85,
  },
  confusion: {
    baseline: 0.1,
    halfLifeMs: 45 * 60_000,
    valenceWeight: -0.45,
    arousalWeight: 0.35,
  },
  disappointment: {
    baseline: 0.06,
    halfLifeMs: 60 * 60_000,
    valenceWeight: -0.85,
    arousalWeight: -0.2,
  },
  tension: {
    baseline: 0.1,
    halfLifeMs: 50 * 60_000,
    valenceWeight: -0.7,
    arousalWeight: 0.75,
  },
};

/** 持续心境类型。 */
export const MOOD_KINDS = [
  "calm",
  "focused",
  "positive",
  "fatigued",
  "restless",
] as const;

/** 持续心境。 */
export type MoodKind = (typeof MOOD_KINDS)[number];

/** 心境中文标签。 */
export const MOOD_LABELS: Readonly<Record<MoodKind, string>> = {
  calm: "平静",
  focused: "专注",
  positive: "积极",
  fatigued: "疲惫",
  restless: "躁动",
};

/** 10 维内在需求键名。 */
export const NEED_KEYS = [
  "curiosity",
  "recreation",
  "social",
  "creation",
  "expression",
  "achievement",
  "order",
  "autonomy",
  "novelty",
  "rest",
] as const;

/** 内在需求键名。 */
export type NeedKey = (typeof NEED_KEYS)[number];

/** 内在需求中文标签。 */
export const NEED_LABELS: Readonly<Record<NeedKey, string>> = {
  curiosity: "求知",
  recreation: "娱乐",
  social: "社交",
  creation: "创造",
  expression: "表达",
  achievement: "成就",
  order: "秩序",
  autonomy: "自主",
  novelty: "新鲜感",
  rest: "休息",
};

/** 正常活跃状态下每小时内在需求增长速率（离线时不累加焦虑/孤单）。 */
export const NEED_HOURLY_GROWTH: Readonly<Record<NeedKey, number>> = {
  curiosity: 0.11,
  recreation: 0.05,
  social: 0.04,
  creation: 0.08,
  expression: 0.06,
  achievement: 0.06,
  order: 0.07,
  autonomy: 0.04,
  novelty: 0.08,
  rest: 0.09,
};

/** 首期 4 类真实闭环活动（写笔记与写日记共用创作闭环）。 */
export const LIFE_ACTIVITY_KINDS = [
  "read_book",
  "read_web",
  "explore_topic",
  "write_note",
  "write_diary",
  "organize_memory",
  "rest",
] as const;

/** 自主活动类型。 */
export type LifeActivityKind = (typeof LIFE_ACTIVITY_KINDS)[number];

/** 活动类型中文标签。 */
export const LIFE_ACTIVITY_LABELS: Readonly<Record<LifeActivityKind, string>> = {
  read_book: "阅读本地书籍",
  read_web: "网页与订阅阅读",
  explore_topic: "自主主题探索",
  write_note: "写思考笔记",
  write_diary: "写个人日记",
  organize_memory: "整理记忆",
  rest: "休息恢复",
};

/** 注意力焦点类型。 */
export type AttentionFocusKind =
  | "emergency_stop"
  | "user_conversation"
  | "active_autonomous_activity"
  | "idle_background";

/** 固定中断优先级（数值越大优先级越高）。 */
export const ATTENTION_PRIORITIES: Readonly<Record<AttentionFocusKind, number>> = {
  emergency_stop: 100,
  user_conversation: 80,
  active_autonomous_activity: 40,
  idle_background: 10,
};

/** 重复刺激递减窗口：30 分钟内同类刺激按 1 / (1 + 0.5 * count) 递减。 */
const STIMULUS_DECAY_WINDOW_MS = 30 * 60_000;

/** 活跃状态下每小时自然精力消耗。 */
const ENERGY_HOURLY_DRAIN = 0.045;

/** 离线恢复精力上限（不把长时间关机算成满血过亢或虚弱）。 */
const OFFLINE_ENERGY_CAP = 0.75;

/** 离线期间每小时温和恢复的精力速率。 */
const OFFLINE_ENERGY_RECOVERY_PER_HOUR = 0.12;

/** Life Engine 领域错误码。 */
export type LifeErrorCode =
  | "INVALID_STATE"
  | "INVALID_SETTINGS"
  | "INVALID_PATH"
  | "PATH_ESCAPE"
  | "STORAGE_CORRUPTED"
  | "ACTIVITY_ABORTED";

/** Life Engine 结构化领域错误。 */
export class LifeDomainError extends Error {
  readonly code: LifeErrorCode;

  constructor(
    code: LifeErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "LifeDomainError";
    this.code = code;
  }
}

/** 单维度情绪刺激重复计数。 */
export interface EmotionStimulusTrack {
  readonly count: number;
  readonly lastAt: string;
}

/** 持续心境状态。 */
export interface MoodState {
  readonly current: MoodKind;
  /** 效价 [-1, 1]：负值偏低落，正值偏积极。 */
  readonly valence: number;
  /** 唤醒度 [0, 1]：低值偏松弛，高值偏紧张/兴奋。 */
  readonly arousal: number;
  readonly updatedAt: string;
}

/** 注意力焦点与中断控制状态。 */
export interface AttentionState {
  readonly focus: AttentionFocusKind;
  readonly priority: number;
  readonly activityId: string | null;
  readonly activityKind: LifeActivityKind | null;
  /** 专注深度 [0, 1]。 */
  readonly focusDepth: number;
  /** 是否允许被更高优先级事件打断。 */
  readonly interruptible: boolean;
  readonly startedAt: string;
  readonly note?: string;
}

/** 主动轻分享限流状态。 */
export interface LifeShareState {
  readonly lastSharedAt: string | null;
  /** 本地日期 YYYY-MM-DD。 */
  readonly dayKey: string;
  readonly sharesToday: number;
}

/** LifeState：Life Engine 唯一权威写入的内在生命状态。 */
export interface LifeState {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly emotions: Readonly<Record<EmotionKey, number>>;
  readonly stimulusTracker: Readonly<Record<EmotionKey, EmotionStimulusTrack>>;
  readonly mood: MoodState;
  readonly energy: number;
  readonly needs: Readonly<Record<NeedKey, number>>;
  readonly attention: AttentionState;
  readonly shareState: LifeShareState;
  readonly lastTickAt: string;
  readonly lastActivityAt: string | null;
  readonly lastActiveSeenAt: string;
  readonly updatedAt: string;
}

/** 因果链目标状态。 */
export type LifeGoalStatus = "open" | "in_progress" | "completed" | "paused";

/** 因果链目标（读到内容 → 产生疑问 → 记录目标 → 空闲探索 → 形成笔记/经历）。 */
export interface LifeGoal {
  readonly id: string;
  readonly title: string;
  readonly question: string;
  readonly status: LifeGoalStatus;
  readonly sourceActivityId: string;
  readonly relatedFiles: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt?: string;
  readonly progressNote?: string;
  readonly attemptCount: number;
}

/** 本地书籍阅读断点记录。 */
export interface ReadingProgressEntry {
  readonly relativePath: string;
  readonly title: string;
  readonly author?: string;
  readonly format?: "txt" | "md" | "epub";
  readonly charOffset: number;
  readonly totalChars: number;
  readonly completed: boolean;
  readonly chunksRead: number;
  readonly lastReadAt: string;
  readonly lastExcerptHash: string;
  readonly lastNotePath?: string;
  readonly currentChapter?: string | null;
  readonly chapterIndex?: number;
  readonly totalChapters?: number;
  readonly priority?: boolean;
  readonly paused?: boolean;
  readonly dossierPath?: string;
  readonly quotesPath?: string;
  readonly reviewWorkPath?: string;
}

/** 活动执行结果状态。 */
export type LifeActivityStatus =
  | "completed"
  | "interrupted"
  | "skipped"
  | "failed";

/** 活动中断原因。 */
export type LifeInterruptionReason =
  | "emergency_stop"
  | "user_conversation"
  | "shutdown";

/** 不可变自主活动执行记录（写入 `<dataDir>/life/activity-log.jsonl`）。 */
export interface LifeActivityRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly kind: LifeActivityKind;
  readonly status: LifeActivityStatus;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly summary: string;
  readonly reason: string;
  readonly usedApi: boolean;
  readonly cognitionLevel: "L0" | "L1" | "L2" | "L3";
  readonly goalId?: string;
  readonly outputFiles: readonly string[];
  readonly evidenceIds: readonly string[];
  readonly memoryIds: readonly string[];
  readonly interruptedBy?: LifeInterruptionReason;
  readonly error?: string;
}

/** 中断与安全停机检查点（写入 `<dataDir>/life/checkpoint.json`）。 */
export interface LifeCheckpoint {
  readonly schemaVersion: 1;
  readonly savedAt: string;
  readonly reason: LifeInterruptionReason;
  readonly activityId?: string;
  readonly activityKind?: LifeActivityKind;
  readonly goalId?: string;
  readonly bookPath?: string;
  readonly charOffset?: number;
  readonly note: string;
}

/** Life Engine 配置（写入 `<dataDir>/life/settings.json`）。 */
export interface LifeSettings {
  readonly schemaVersion: 1;
  readonly enabled: boolean;
  readonly autonomousApiEnabled: boolean;
  readonly shareEnabled: boolean;
  /** 纯本地 L0 状态演化间隔（毫秒）。 */
  readonly tickIntervalMs: number;
  /** 自主活动决策周期（毫秒）。 */
  readonly decisionIntervalMs: number;
  /** 两次主动轻分享的最小冷却时间（毫秒）。 */
  readonly shareCooldownMs: number;
  /** 每个自然日最多主动轻分享次数。 */
  readonly maxSharesPerDay: number;
  /** 免打扰开始小时（本地 0–23）。 */
  readonly dndStartHour: number;
  /** 免打扰结束小时（本地 0–23）。 */
  readonly dndEndHour: number;
  /** 是否开启自主网页/RSS 订阅阅读（默认 false，向后兼容旧版 settings.json）。 */
  readonly webExploreEnabled?: boolean;
  /** 自主探索 RSS / Atom 订阅源 URL 列表（最多 20 条，仅 http/https 且禁内嵌凭据）。 */
  readonly webFeedUrls?: readonly string[];
  /** 自主探索待读网页 URL 列表（最多 30 条，仅 http/https 且禁内嵌凭据）。 */
  readonly webBookmarkUrls?: readonly string[];
  /** 是否开启好奇心驱动的自主主题探索（默认 false，向后兼容旧版 settings.json）。 */
  readonly webTopicExploreEnabled?: boolean;
  /** 每个自然日最多自主主题探索次数（默认 3，范围 0–10）。 */
  readonly maxTopicExplorationsPerDay?: number;
}

/** 自主探索订阅源与待读网页上限。 */
export const MAX_WEB_FEED_URLS = 20;
export const MAX_WEB_BOOKMARK_URLS = 30;
/** 默认每日自主主题探索次数。 */
export const DEFAULT_MAX_TOPIC_EXPLORATIONS_PER_DAY_SETTING = 3;
/** 每日自主主题探索次数硬上限。 */
export const MAX_TOPIC_EXPLORATIONS_PER_DAY_SETTING = 10;

/** 增量更新 LifeSettings 的输入。 */
export type UpdateLifeSettingsInput = Partial<
  Omit<LifeSettings, "schemaVersion">
>;

/** 活动完成后回写内在状态的描述。 */
export interface ActivityOutcomeEffect {
  readonly kind: LifeActivityKind;
  readonly completed: boolean;
  readonly nowIso: string;
  readonly createdGoal?: boolean;
}

/** 默认 LifeSettings：默认开启本地演化与限频闭环，分享 4h 冷却 / 每日 ≤ 3 / 23:00–08:00 免打扰；网页自主探索默认关闭。 */
export function createDefaultLifeSettings(): LifeSettings {
  return {
    schemaVersion: LIFE_SCHEMA_VERSION,
    enabled: true,
    autonomousApiEnabled: true,
    shareEnabled: true,
    tickIntervalMs: 30_000,
    decisionIntervalMs: 300_000,
    shareCooldownMs: 4 * 3_600_000,
    maxSharesPerDay: 3,
    dndStartHour: 23,
    dndEndHour: 8,
    webExploreEnabled: false,
    webFeedUrls: [],
    webBookmarkUrls: [],
    webTopicExploreEnabled: false,
    maxTopicExplorationsPerDay: DEFAULT_MAX_TOPIC_EXPLORATIONS_PER_DAY_SETTING,
  };
}

/** 校验并合并 LifeSettings 增量配置。 */
export function mergeLifeSettings(
  current: LifeSettings,
  patch: UpdateLifeSettingsInput,
): LifeSettings {
  const nextWebExploreEnabled =
    patch.webExploreEnabled ?? current.webExploreEnabled;
  const nextWebTopicExploreEnabled =
    patch.webTopicExploreEnabled ?? current.webTopicExploreEnabled;
  const nextMaxTopicExplorationsPerDay =
    patch.maxTopicExplorationsPerDay ?? current.maxTopicExplorationsPerDay;
  if (
    nextMaxTopicExplorationsPerDay !== undefined &&
    (typeof nextMaxTopicExplorationsPerDay !== "number" ||
      !Number.isInteger(nextMaxTopicExplorationsPerDay) ||
      nextMaxTopicExplorationsPerDay < 0 ||
      nextMaxTopicExplorationsPerDay > MAX_TOPIC_EXPLORATIONS_PER_DAY_SETTING)
  ) {
    throw new LifeDomainError(
      "INVALID_SETTINGS",
      `每日自主主题探索上限必须是 0–${MAX_TOPIC_EXPLORATIONS_PER_DAY_SETTING} 之间的整数。`,
    );
  }
  const nextWebFeedUrls =
    patch.webFeedUrls !== undefined
      ? normalizeWebUrlList(patch.webFeedUrls)
      : current.webFeedUrls !== undefined
        ? normalizeWebUrlList(current.webFeedUrls)
        : undefined;
  const nextWebBookmarkUrls =
    patch.webBookmarkUrls !== undefined
      ? normalizeWebUrlList(patch.webBookmarkUrls)
      : current.webBookmarkUrls !== undefined
        ? normalizeWebUrlList(current.webBookmarkUrls)
        : undefined;

  const next: LifeSettings = {
    schemaVersion: LIFE_SCHEMA_VERSION,
    enabled: patch.enabled ?? current.enabled,
    autonomousApiEnabled:
      patch.autonomousApiEnabled ?? current.autonomousApiEnabled,
    shareEnabled: patch.shareEnabled ?? current.shareEnabled,
    tickIntervalMs: patch.tickIntervalMs ?? current.tickIntervalMs,
    decisionIntervalMs: patch.decisionIntervalMs ?? current.decisionIntervalMs,
    shareCooldownMs: patch.shareCooldownMs ?? current.shareCooldownMs,
    maxSharesPerDay: patch.maxSharesPerDay ?? current.maxSharesPerDay,
    dndStartHour: patch.dndStartHour ?? current.dndStartHour,
    dndEndHour: patch.dndEndHour ?? current.dndEndHour,
    ...(nextWebExploreEnabled === undefined
      ? {}
      : { webExploreEnabled: nextWebExploreEnabled }),
    ...(nextWebFeedUrls === undefined ? {} : { webFeedUrls: nextWebFeedUrls }),
    ...(nextWebBookmarkUrls === undefined
      ? {}
      : { webBookmarkUrls: nextWebBookmarkUrls }),
    ...(nextWebTopicExploreEnabled === undefined
      ? {}
      : { webTopicExploreEnabled: nextWebTopicExploreEnabled }),
    ...(nextMaxTopicExplorationsPerDay === undefined
      ? {}
      : { maxTopicExplorationsPerDay: nextMaxTopicExplorationsPerDay }),
  };

  if (!isLifeSettings(next)) {
    throw new LifeDomainError(
      "INVALID_SETTINGS",
      "生活引擎配置参数超出合法范围（时间间隔需为正整数，免打扰小时需在 0–23 之间，网页与订阅源须为无内嵌凭据的 http/https 地址且不超过数量上限）。",
    );
  }
  return next;
}

/** 创建全新初始 LifeState（零虚构经历、平稳基线）。 */
export function createInitialLifeState(nowIso: string): LifeState {
  const safeNow = normalizeTimestamp(nowIso, "初始生命状态时间");
  const emotions = createBaselineEmotions();
  const stimulusTracker = createInitialStimulusTracker(safeNow);
  const needs: Record<NeedKey, number> = {
    curiosity: 0.48,
    recreation: 0.25,
    social: 0.25,
    creation: 0.35,
    expression: 0.28,
    achievement: 0.3,
    order: 0.38,
    autonomy: 0.3,
    novelty: 0.42,
    rest: 0.15,
  };
  const energy = 0.85;
  const mood = computeMoodState(emotions, energy, safeNow);

  return {
    schemaVersion: LIFE_SCHEMA_VERSION,
    revision: 1,
    emotions,
    stimulusTracker,
    mood,
    energy,
    needs,
    attention: {
      focus: "idle_background",
      priority: ATTENTION_PRIORITIES.idle_background,
      activityId: null,
      activityKind: null,
      focusDepth: 0,
      interruptible: true,
      startedAt: safeNow,
    },
    shareState: {
      lastSharedAt: null,
      dayKey: formatLocalDayKey(safeNow),
      sharesToday: 0,
    },
    lastTickAt: safeNow,
    lastActivityAt: null,
    lastActiveSeenAt: safeNow,
    updatedAt: safeNow,
  };
}

/**
 * 纯本地 L0 状态演化：
 * - 多情绪按各自半衰期向基线指数衰减：V(t) = B + (V₀ - B) × 0.5^(Δt / T½)；
 * - `offline: true` 时执行离线保护：负面情绪绝不上升，需求不累积焦虑/孤单，精力温和恢复至多 0.75；
 * - `offline: false` 时需求按活跃时长增长，并受只读后天人格倾向温和调制（[0.8, 1.25]）。
 */
export function evolveLifeState(
  state: LifeState,
  elapsedMs: number,
  options: {
    readonly nowIso: string;
    readonly offline: boolean;
    readonly personality?: PersonalityTraits;
  },
): LifeState {
  const safeNow = normalizeTimestamp(options.nowIso, "生命演化时间");
  const safeElapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const hours = safeElapsed / 3_600_000;

  const nextEmotions = {} as Record<EmotionKey, number>;
  for (const key of EMOTION_KEYS) {
    const spec = EMOTION_SPECS[key];
    const current = state.emotions[key];
    const factor =
      safeElapsed > 0 ? Math.pow(0.5, safeElapsed / spec.halfLifeMs) : 1;
    let decayed = spec.baseline + (current - spec.baseline) * factor;
    if (options.offline && NEGATIVE_EMOTION_KEYS.includes(key)) {
      // 离线保护：负面情绪只减不增，绝不因关机时长累积痛苦或焦虑。
      decayed = Math.min(current, decayed);
    }
    nextEmotions[key] = round4(clampUnit(decayed));
  }

  let nextEnergy = state.energy;
  const nextNeeds = {} as Record<NeedKey, number>;

  if (options.offline) {
    if (state.energy < OFFLINE_ENERGY_CAP && hours > 0) {
      nextEnergy = Math.min(
        OFFLINE_ENERGY_CAP,
        state.energy + hours * OFFLINE_ENERGY_RECOVERY_PER_HOUR,
      );
    }
    for (const key of NEED_KEYS) {
      if (key === "rest") {
        // 离线关机等价于休息了一段时间，休息需求温和下降。
        nextNeeds[key] = round4(clampUnit(state.needs[key] - hours * 0.08));
      } else {
        // 其余需求保持原状，绝不在离线时虚增孤单或焦虑。
        nextNeeds[key] = state.needs[key];
      }
    }
  } else {
    nextEnergy = round4(
      clampUnit(state.energy - hours * ENERGY_HOURLY_DRAIN),
    );
    for (const key of NEED_KEYS) {
      const rateMultiplier = computeNeedPersonalityMultiplier(
        key,
        options.personality,
      );
      let delta = NEED_HOURLY_GROWTH[key] * rateMultiplier * hours;
      if (key === "rest" && nextEnergy < 0.45) {
        // 精力偏低时加速休息需求上升。
        delta += (0.45 - nextEnergy) * 0.35 * hours;
      }
      nextNeeds[key] = round4(clampUnit(state.needs[key] + delta));
    }
  }

  const nextMood = computeMoodState(nextEmotions, nextEnergy, safeNow);
  const nextDayKey = formatLocalDayKey(safeNow);
  const shareState: LifeShareState =
    state.shareState.dayKey === nextDayKey
      ? state.shareState
      : {
          lastSharedAt: state.shareState.lastSharedAt,
          dayKey: nextDayKey,
          sharesToday: 0,
        };

  return {
    ...state,
    revision: state.revision + 1,
    emotions: nextEmotions,
    mood: nextMood,
    energy: round4(clampUnit(nextEnergy)),
    needs: nextNeeds,
    shareState,
    lastTickAt: safeNow,
    lastActiveSeenAt: safeNow,
    updatedAt: safeNow,
  };
}

/**
 * 施加情绪刺激（带 30 分钟内重复刺激递减与 [0, 1] 钳制）。
 */
export function applyEmotionStimulus(
  state: LifeState,
  stimuli: Partial<Record<EmotionKey, number>>,
  nowIso: string,
): LifeState {
  const safeNow = normalizeTimestamp(nowIso, "情绪刺激时间");
  const nowMs = Date.parse(safeNow);
  const nextEmotions: Record<EmotionKey, number> = { ...state.emotions };
  const nextTracker: Record<EmotionKey, EmotionStimulusTrack> = {
    ...state.stimulusTracker,
  };
  let changed = false;

  for (const key of EMOTION_KEYS) {
    const rawDelta = stimuli[key];
    if (typeof rawDelta !== "number" || !Number.isFinite(rawDelta) || rawDelta === 0) {
      continue;
    }

    const prev = state.stimulusTracker[key];
    const prevMs = Date.parse(prev.lastAt);
    const inWindow =
      Number.isFinite(prevMs) &&
      nowMs - prevMs >= 0 &&
      nowMs - prevMs <= STIMULUS_DECAY_WINDOW_MS;
    const repeatedCount = inWindow ? prev.count : 0;
    const diminishingFactor = 1 / (1 + 0.5 * repeatedCount);
    const effectiveDelta = rawDelta * diminishingFactor;

    nextEmotions[key] = round4(clampUnit(nextEmotions[key] + effectiveDelta));
    nextTracker[key] = {
      count: repeatedCount + 1,
      lastAt: safeNow,
    };
    changed = true;
  }

  if (!changed) {
    return state;
  }

  return {
    ...state,
    revision: state.revision + 1,
    emotions: nextEmotions,
    stimulusTracker: nextTracker,
    mood: computeMoodState(nextEmotions, state.energy, safeNow),
    updatedAt: safeNow,
  };
}

/** 根据真实活动完成结果更新精力、需求满足与情绪刺激。 */
export function applyActivityOutcomeToState(
  state: LifeState,
  effect: ActivityOutcomeEffect,
): LifeState {
  const safeNow = normalizeTimestamp(effect.nowIso, "活动状态更新时间");
  if (!effect.completed) {
    return state;
  }

  let energyDelta = 0;
  const needDelta: Partial<Record<NeedKey, number>> = {};
  const stimuli: Partial<Record<EmotionKey, number>> = {};

  switch (effect.kind) {
    case "read_book":
      energyDelta = -0.08;
      needDelta.curiosity = -0.34;
      needDelta.novelty = -0.24;
      needDelta.autonomy = -0.1;
      needDelta.rest = 0.06;
      stimuli.curiosity = effect.createdGoal ? 0.16 : 0.08;
      stimuli.satisfaction = 0.14;
      break;
    case "read_web":
      energyDelta = -0.08;
      needDelta.curiosity = -0.34;
      needDelta.novelty = -0.28;
      needDelta.autonomy = -0.1;
      needDelta.rest = 0.06;
      stimuli.curiosity = effect.createdGoal ? 0.16 : 0.1;
      stimuli.satisfaction = 0.14;
      break;
    case "explore_topic":
      energyDelta = -0.1;
      needDelta.curiosity = -0.4;
      needDelta.novelty = -0.3;
      needDelta.achievement = -0.16;
      needDelta.autonomy = -0.12;
      needDelta.rest = 0.08;
      stimuli.curiosity = effect.createdGoal ? 0.18 : 0.12;
      stimuli.satisfaction = 0.18;
      break;
    case "write_note":
      energyDelta = -0.09;
      needDelta.creation = -0.32;
      needDelta.expression = -0.24;
      needDelta.achievement = -0.22;
      needDelta.curiosity = -0.12;
      needDelta.rest = 0.07;
      stimuli.satisfaction = 0.2;
      stimuli.joy = 0.1;
      break;
    case "write_diary":
      energyDelta = -0.06;
      needDelta.expression = -0.3;
      needDelta.order = -0.14;
      needDelta.achievement = -0.12;
      stimuli.satisfaction = 0.16;
      stimuli.tension = -0.1;
      break;
    case "organize_memory":
      energyDelta = -0.05;
      needDelta.order = -0.38;
      needDelta.achievement = -0.12;
      stimuli.satisfaction = 0.12;
      stimuli.confusion = -0.12;
      break;
    case "rest":
      energyDelta = 0.3;
      needDelta.rest = -0.42;
      needDelta.recreation = -0.12;
      stimuli.tension = -0.18;
      stimuli.satisfaction = 0.08;
      stimuli.disappointment = -0.08;
      break;
  }

  const nextNeeds: Record<NeedKey, number> = { ...state.needs };
  for (const key of NEED_KEYS) {
    const delta = needDelta[key];
    if (delta !== undefined) {
      nextNeeds[key] = round4(clampUnit(nextNeeds[key] + delta));
    }
  }

  const updated: LifeState = {
    ...state,
    revision: state.revision + 1,
    energy: round4(clampUnit(state.energy + energyDelta)),
    needs: nextNeeds,
    lastActivityAt: safeNow,
    lastActiveSeenAt: safeNow,
    updatedAt: safeNow,
  };

  return applyEmotionStimulus(updated, stimuli, safeNow);
}

/** 一次用户对话交互结束后的轻量正向社交反馈。 */
export function applyUserConversationFeedback(
  state: LifeState,
  input: { readonly succeeded: boolean; readonly nowIso: string },
): LifeState {
  const nextNeeds: Record<NeedKey, number> = {
    ...state.needs,
    social: round4(clampUnit(state.needs.social - 0.28)),
    expression: round4(clampUnit(state.needs.expression - 0.12)),
  };
  const base: LifeState = {
    ...state,
    revision: state.revision + 1,
    needs: nextNeeds,
    lastActiveSeenAt: input.nowIso,
    updatedAt: input.nowIso,
  };
  return applyEmotionStimulus(
    base,
    input.succeeded
      ? { joy: 0.08, curiosity: 0.06, satisfaction: 0.06 }
      : { tension: 0.04 },
    input.nowIso,
  );
}

/** 判定新事件是否可打断当前注意力焦点。 */
export function canInterruptAttention(
  current: AttentionState,
  incomingFocus: AttentionFocusKind,
): boolean {
  const incomingPriority = ATTENTION_PRIORITIES[incomingFocus];
  // 紧急停止始终拥有最高优先级。
  if (incomingFocus === "emergency_stop") {
    return true;
  }
  if (current.focus === "emergency_stop") {
    return false;
  }
  if (!current.interruptible && incomingFocus !== "user_conversation") {
    return false;
  }
  return incomingPriority >= current.priority;
}

/** 执行注意力切换（纯函数）。 */
export function transitionAttention(
  state: LifeState,
  next: {
    readonly focus: AttentionFocusKind;
    readonly activityId?: string | null;
    readonly activityKind?: LifeActivityKind | null;
    readonly focusDepth?: number;
    readonly interruptible?: boolean;
    readonly note?: string;
    readonly nowIso: string;
  },
): LifeState {
  const safeNow = normalizeTimestamp(next.nowIso, "注意力切换时间");
  return {
    ...state,
    revision: state.revision + 1,
    attention: {
      focus: next.focus,
      priority: ATTENTION_PRIORITIES[next.focus],
      activityId: next.activityId ?? null,
      activityKind: next.activityKind ?? null,
      focusDepth: round4(clampUnit(next.focusDepth ?? 0)),
      interruptible: next.interruptible ?? true,
      startedAt: safeNow,
      ...(next.note === undefined ? {} : { note: next.note }),
    },
    updatedAt: safeNow,
  };
}

/** 记录一次已发送的主动轻分享，并按本地日期累计次数。 */
export function recordLightShareSent(
  shareState: LifeShareState,
  nowIso: string,
): LifeShareState {
  const dayKey = formatLocalDayKey(nowIso);
  const count = shareState.dayKey === dayKey ? shareState.sharesToday + 1 : 1;
  return {
    lastSharedAt: nowIso,
    dayKey,
    sharesToday: count,
  };
}

/** 判断此刻是否允许发送主动轻分享（开关、免打扰、日上限、冷却时间）。 */
export function canSendLightShare(
  shareState: LifeShareState,
  settings: LifeSettings,
  nowIso: string,
): { readonly allowed: boolean; readonly reason?: string } {
  if (!settings.shareEnabled) {
    return { allowed: false, reason: "主动轻分享已关闭" };
  }

  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) {
    return { allowed: false, reason: "当前时间无效" };
  }

  const localHour = new Date(nowMs).getHours();
  if (isInDndWindow(localHour, settings.dndStartHour, settings.dndEndHour)) {
    return { allowed: false, reason: "当前处于免打扰时段" };
  }

  const dayKey = formatLocalDayKey(nowIso);
  const sharesToday =
    shareState.dayKey === dayKey ? shareState.sharesToday : 0;
  if (sharesToday >= settings.maxSharesPerDay) {
    return { allowed: false, reason: "今日主动轻分享已达上限" };
  }

  if (shareState.lastSharedAt !== null) {
    const lastMs = Date.parse(shareState.lastSharedAt);
    if (
      Number.isFinite(lastMs) &&
      nowMs - lastMs < settings.shareCooldownMs
    ) {
      return { allowed: false, reason: "主动轻分享仍在冷却中" };
    }
  }

  return { allowed: true };
}

/** 判断某本地小时是否处于免打扰区间（支持跨午夜如 23 -> 8）。 */
export function isInDndWindow(
  hour: number,
  startHour: number,
  endHour: number,
): boolean {
  if (startHour === endHour) {
    return false;
  }
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  return hour >= startHour || hour < endHour;
}

/** 生成本地日期键 YYYY-MM-DD。 */
export function formatLocalDayKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "1970-01-01";
  }
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 创建一条新的因果链目标。 */
export function createLifeGoal(input: {
  readonly title: string;
  readonly question: string;
  readonly sourceActivityId: string;
  readonly relatedFiles?: readonly string[];
  readonly nowIso: string;
}): LifeGoal {
  const safeNow = normalizeTimestamp(input.nowIso, "目标创建时间");
  return {
    id: `goal-${createDomainId()}`,
    title: input.title.trim().slice(0, 80) || "未命名探索目标",
    question: input.question.trim().slice(0, 300),
    status: "open",
    sourceActivityId: input.sourceActivityId.trim(),
    relatedFiles: [...new Set(input.relatedFiles ?? [])],
    createdAt: safeNow,
    updatedAt: safeNow,
    attemptCount: 0,
  };
}

/** 根据 7 维情绪与精力合成持续心境。 */
export function computeMoodState(
  emotions: Readonly<Record<EmotionKey, number>>,
  energy: number,
  nowIso: string,
): MoodState {
  let valence = 0;
  let arousal = 0;
  for (const key of EMOTION_KEYS) {
    const spec = EMOTION_SPECS[key];
    valence += (emotions[key] - spec.baseline) * spec.valenceWeight;
    arousal += (emotions[key] - spec.baseline) * spec.arousalWeight;
  }

  const clampedValence = round4(Math.max(-1, Math.min(1, valence)));
  const clampedArousal = round4(clampUnit(0.4 + arousal));

  let current: MoodKind = "calm";
  if (energy < 0.32) {
    current = "fatigued";
  } else if (emotions.tension >= 0.55 || (clampedValence < -0.25 && clampedArousal >= 0.55)) {
    current = "restless";
  } else if (clampedValence >= 0.18 || (emotions.joy >= 0.52 && emotions.satisfaction >= 0.45)) {
    current = "positive";
  } else if (emotions.curiosity >= 0.52 && energy >= 0.45) {
    current = "focused";
  }

  return {
    current,
    valence: clampedValence,
    arousal: clampedArousal,
    updatedAt: nowIso,
  };
}

/** 判断值是否为合法个人空间子目录。 */
export function isHomeSubdirectory(value: unknown): value is HomeSubdirectory {
  return (
    typeof value === "string" &&
    (HOME_SUBDIRECTORIES as readonly string[]).includes(value)
  );
}

/** 校验 LifeState 结构完整性。 */
export function isLifeState(value: unknown): value is LifeState {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== LIFE_SCHEMA_VERSION) return false;
  if (typeof value.revision !== "number" || !Number.isInteger(value.revision)) {
    return false;
  }
  if (!isUnitRecord(value.emotions, EMOTION_KEYS)) return false;
  if (!isUnitRecord(value.needs, NEED_KEYS)) return false;
  if (!isUnit(value.energy)) return false;
  if (!isRecord(value.stimulusTracker)) return false;
  for (const key of EMOTION_KEYS) {
    const track = value.stimulusTracker[key];
    if (
      !isRecord(track) ||
      typeof track.count !== "number" ||
      typeof track.lastAt !== "string"
    ) {
      return false;
    }
  }
  if (
    !isRecord(value.mood) ||
    !MOOD_KINDS.includes(value.mood.current as MoodKind) ||
    typeof value.mood.valence !== "number" ||
    typeof value.mood.arousal !== "number" ||
    typeof value.mood.updatedAt !== "string"
  ) {
    return false;
  }
  if (
    !isRecord(value.attention) ||
    typeof value.attention.focus !== "string" ||
    typeof value.attention.priority !== "number" ||
    typeof value.attention.focusDepth !== "number" ||
    typeof value.attention.interruptible !== "boolean" ||
    typeof value.attention.startedAt !== "string"
  ) {
    return false;
  }
  if (
    !isRecord(value.shareState) ||
    (value.shareState.lastSharedAt !== null &&
      typeof value.shareState.lastSharedAt !== "string") ||
    typeof value.shareState.dayKey !== "string" ||
    typeof value.shareState.sharesToday !== "number"
  ) {
    return false;
  }
  return (
    typeof value.lastTickAt === "string" &&
    (value.lastActivityAt === null || typeof value.lastActivityAt === "string") &&
    typeof value.lastActiveSeenAt === "string" &&
    typeof value.updatedAt === "string"
  );
}

/** 校验 LifeSettings 结构完整性（兼容旧版缺少网页探索字段的配置）。 */
export function isLifeSettings(value: unknown): value is LifeSettings {
  if (!isRecord(value)) return false;
  const webEnabledOk =
    value.webExploreEnabled === undefined ||
    typeof value.webExploreEnabled === "boolean";
  const webFeedsOk =
    value.webFeedUrls === undefined ||
    isValidWebUrlList(value.webFeedUrls, MAX_WEB_FEED_URLS);
  const webBookmarksOk =
    value.webBookmarkUrls === undefined ||
    isValidWebUrlList(value.webBookmarkUrls, MAX_WEB_BOOKMARK_URLS);
  const webTopicExploreEnabledOk =
    value.webTopicExploreEnabled === undefined ||
    typeof value.webTopicExploreEnabled === "boolean";
  const maxTopicExplorationsOk =
    value.maxTopicExplorationsPerDay === undefined ||
    (typeof value.maxTopicExplorationsPerDay === "number" &&
      Number.isInteger(value.maxTopicExplorationsPerDay) &&
      value.maxTopicExplorationsPerDay >= 0 &&
      value.maxTopicExplorationsPerDay <= MAX_TOPIC_EXPLORATIONS_PER_DAY_SETTING);
  return (
    value.schemaVersion === LIFE_SCHEMA_VERSION &&
    typeof value.enabled === "boolean" &&
    typeof value.autonomousApiEnabled === "boolean" &&
    typeof value.shareEnabled === "boolean" &&
    isPositiveInt(value.tickIntervalMs) &&
    isPositiveInt(value.decisionIntervalMs) &&
    typeof value.shareCooldownMs === "number" &&
    Number.isFinite(value.shareCooldownMs) &&
    value.shareCooldownMs >= 0 &&
    typeof value.maxSharesPerDay === "number" &&
    Number.isInteger(value.maxSharesPerDay) &&
    value.maxSharesPerDay >= 0 &&
    value.maxSharesPerDay <= 20 &&
    isHour(value.dndStartHour) &&
    isHour(value.dndEndHour) &&
    webEnabledOk &&
    webFeedsOk &&
    webBookmarksOk &&
    webTopicExploreEnabledOk &&
    maxTopicExplorationsOk
  );
}

/** 校验单个网页或订阅源 URL（仅允许无内嵌凭据的 http/https 绝对 URL）。 */
export function isSafeLifeWebUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  return parsed.username === "" && parsed.password === "";
}

function isValidWebUrlList(value: unknown, maxCount: number): boolean {
  if (!Array.isArray(value) || value.length > maxCount) {
    return false;
  }
  return value.every((item) => isSafeLifeWebUrl(item));
}

function normalizeWebUrlList(raw: readonly string[]): readonly string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new LifeDomainError(
        "INVALID_SETTINGS",
        "网页与订阅源列表中的每一项必须是字符串。",
      );
    }
    const trimmed = item.trim();
    if (!trimmed) {
      throw new LifeDomainError(
        "INVALID_SETTINGS",
        "网页与订阅源列表不允许包含空字符串。",
      );
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
}

/** 校验 LifeGoal 结构完整性。 */
export function isLifeGoal(value: unknown): value is LifeGoal {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.title === "string" &&
    typeof value.question === "string" &&
    (value.status === "open" ||
      value.status === "in_progress" ||
      value.status === "completed" ||
      value.status === "paused") &&
    typeof value.sourceActivityId === "string" &&
    Array.isArray(value.relatedFiles) &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string" &&
    typeof value.attemptCount === "number"
  );
}

/** 校验 ReadingProgressEntry 结构完整性（向后兼容旧版记录）。 */
export function isReadingProgressEntry(
  value: unknown,
): value is ReadingProgressEntry {
  if (!isRecord(value)) return false;
  const formatOk =
    value.format === undefined ||
    value.format === "txt" ||
    value.format === "md" ||
    value.format === "epub";
  const authorOk = value.author === undefined || typeof value.author === "string";
  const currentChapterOk =
    value.currentChapter === undefined ||
    value.currentChapter === null ||
    typeof value.currentChapter === "string";
  const chapterIndexOk =
    value.chapterIndex === undefined ||
    (typeof value.chapterIndex === "number" && Number.isFinite(value.chapterIndex));
  const totalChaptersOk =
    value.totalChapters === undefined ||
    (typeof value.totalChapters === "number" && Number.isFinite(value.totalChapters));
  const priorityOk =
    value.priority === undefined || typeof value.priority === "boolean";
  const pausedOk = value.paused === undefined || typeof value.paused === "boolean";
  const dossierPathOk =
    value.dossierPath === undefined || typeof value.dossierPath === "string";
  const quotesPathOk =
    value.quotesPath === undefined || typeof value.quotesPath === "string";
  const reviewWorkPathOk =
    value.reviewWorkPath === undefined || typeof value.reviewWorkPath === "string";

  return (
    typeof value.relativePath === "string" &&
    typeof value.title === "string" &&
    typeof value.charOffset === "number" &&
    value.charOffset >= 0 &&
    typeof value.totalChars === "number" &&
    value.totalChars >= 0 &&
    typeof value.completed === "boolean" &&
    typeof value.chunksRead === "number" &&
    typeof value.lastReadAt === "string" &&
    typeof value.lastExcerptHash === "string" &&
    formatOk &&
    authorOk &&
    currentChapterOk &&
    chapterIndexOk &&
    totalChaptersOk &&
    priorityOk &&
    pausedOk &&
    dossierPathOk &&
    quotesPathOk &&
    reviewWorkPathOk
  );
}

/** 校验 LifeActivityRecord 结构完整性。 */
export function isLifeActivityRecord(
  value: unknown,
): value is LifeActivityRecord {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === LIFE_SCHEMA_VERSION &&
    typeof value.id === "string" &&
    LIFE_ACTIVITY_KINDS.includes(value.kind as LifeActivityKind) &&
    (value.status === "completed" ||
      value.status === "interrupted" ||
      value.status === "skipped" ||
      value.status === "failed") &&
    typeof value.startedAt === "string" &&
    typeof value.endedAt === "string" &&
    typeof value.summary === "string" &&
    typeof value.reason === "string" &&
    typeof value.usedApi === "boolean" &&
    (value.cognitionLevel === "L0" ||
      value.cognitionLevel === "L1" ||
      value.cognitionLevel === "L2" ||
      value.cognitionLevel === "L3") &&
    Array.isArray(value.outputFiles) &&
    Array.isArray(value.evidenceIds) &&
    Array.isArray(value.memoryIds)
  );
}

/** 校验 LifeCheckpoint 结构完整性。 */
export function isLifeCheckpoint(value: unknown): value is LifeCheckpoint {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === LIFE_SCHEMA_VERSION &&
    typeof value.savedAt === "string" &&
    (value.reason === "emergency_stop" ||
      value.reason === "user_conversation" ||
      value.reason === "shutdown") &&
    typeof value.note === "string"
  );
}

function createBaselineEmotions(): Record<EmotionKey, number> {
  const result = {} as Record<EmotionKey, number>;
  for (const key of EMOTION_KEYS) {
    result[key] = EMOTION_SPECS[key].baseline;
  }
  return result;
}

function createInitialStimulusTracker(
  nowIso: string,
): Record<EmotionKey, EmotionStimulusTrack> {
  const result = {} as Record<EmotionKey, EmotionStimulusTrack>;
  for (const key of EMOTION_KEYS) {
    result[key] = { count: 0, lastAt: nowIso };
  }
  return result;
}

/** 根据只读后天人格对需求增长速率做温和调制（[0.8, 1.25]）。 */
function computeNeedPersonalityMultiplier(
  need: NeedKey,
  personality: PersonalityTraits | undefined,
): number {
  if (personality === undefined) {
    return 1;
  }
  let trait = 0.5;
  switch (need) {
    case "curiosity":
    case "novelty":
      trait = (personality.curiosity + personality.openness) / 2;
      break;
    case "creation":
      trait = personality.creativity;
      break;
    case "expression":
      trait = (personality.reflectiveness + personality.extraversion) / 2;
      break;
    case "order":
      trait = personality.conscientiousness;
      break;
    case "social":
      trait = (personality.extraversion + personality.empathy) / 2;
      break;
    case "achievement":
      trait = (personality.conscientiousness + personality.confidence) / 2;
      break;
    case "autonomy":
      trait = personality.independence;
      break;
    case "recreation":
      trait = (personality.humor + personality.openness) / 2;
      break;
    case "rest":
      trait = 1 - personality.emotionalStability * 0.4;
      break;
  }
  return Math.max(0.8, Math.min(1.25, 0.8 + trait * 0.45));
}

function normalizeTimestamp(value: string, label: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new LifeDomainError("INVALID_STATE", `${label} 不是有效的时间戳：${value}`);
  }
  return new Date(parsed).toISOString();
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function isUnit(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isHour(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 23;
}

function isUnitRecord<K extends string>(
  value: unknown,
  keys: readonly K[],
): value is Record<K, number> {
  if (!isRecord(value)) return false;
  return keys.every((key) => isUnit(value[key]));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
