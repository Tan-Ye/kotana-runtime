/**
 * Life Engine 行为效用评分与探索/利用防死循环决策模型（L1 纯本地规则）。
 *
 * 严格遵循两阶段决策：
 * 1. 硬排除：暂停、预算/API 权限不允许、资源缺失、冷却期内动作直接排除；
 * 2. 效用评分：
 *    效用 = 需求满足 + 兴趣/人格匹配 + 目标推进 + 新鲜感 + 环境适配
 *         - 精力成本 - API 成本 - 时间成本 - 重复惩罚 - 打断成本
 */
import type { PersonalityTraits } from "./individual.js";
import type {
  LifeActivityKind,
  LifeActivityRecord,
  LifeGoal,
  LifeState,
} from "./life.js";

/** 探索/利用策略分带。 */
export type ExplorationBand = "exploit" | "extend" | "explore";

/** 未读本地书籍摘要。 */
export interface UnreadBookCandidate {
  readonly relativePath: string;
  readonly title: string;
  readonly started: boolean;
  readonly priority?: boolean;
}

/** 自主网页与订阅探索目标。 */
export interface WebExploreTarget {
  readonly kind: "feed" | "page";
  readonly url: string;
  readonly label?: string;
}

/** 一个可执行的候选自主活动。 */
export interface DecisionCandidate {
  readonly kind: LifeActivityKind;
  readonly targetId?: string;
  readonly targetLabel?: string;
  readonly goalId?: string;
  readonly estimatedEnergyCost: number;
  readonly estimatedTimeMinutes: number;
  readonly requiresApi: boolean;
  readonly apiCostWeight: number;
  readonly explorationBand: ExplorationBand;
}

/** 效用评分明细。 */
export interface UtilityScoreBreakdown {
  readonly needSatisfaction: number;
  readonly interestMatch: number;
  readonly goalProgress: number;
  readonly novelty: number;
  readonly environmentFit: number;
  readonly energyCost: number;
  readonly apiCost: number;
  readonly timeCost: number;
  readonly repetitionPenalty: number;
  readonly interruptCost: number;
  readonly bandBonus: number;
}

/** 评分后的候选活动。 */
export interface ScoredDecisionCandidate {
  readonly candidate: DecisionCandidate;
  readonly total: number;
  readonly breakdown: UtilityScoreBreakdown;
}

/** 被硬排除的候选活动及原因。 */
export interface ExcludedCandidate {
  readonly kind: LifeActivityKind;
  readonly targetId?: string;
  readonly reason: string;
}

/** 可选的外部环境感知提示（纯只读，严禁混入自身经历）。 */
export interface EnvironmentDecisionHint {
  readonly userPresence: "focused" | "active" | "idle" | "unknown";
  readonly isUserMediaActive: boolean;
  readonly collectorAvailable: boolean;
}

/** 决策输入上下文。 */
export interface DecisionContext {
  readonly state: LifeState;
  readonly nowIso: string;
  readonly paused: boolean;
  /** 由 CognitionGateway.evaluateAccess 预检得到的付费自主推理放行标记。 */
  readonly autonomousApiAllowed: boolean;
  readonly personality?: PersonalityTraits;
  readonly recentActivities: readonly LifeActivityRecord[];
  readonly openGoals: readonly LifeGoal[];
  readonly unreadBooks: readonly UnreadBookCandidate[];
  readonly hasOrganizableMemories: boolean;
  readonly hasDiaryToday: boolean;
  readonly hasActivitiesToday: boolean;
  /** 可选：环境感知提示（未知状态不改变决策）。 */
  readonly environment?: EnvironmentDecisionHint;
  /** 可选：是否启用自主网页与 RSS 订阅探索（默认 false）。 */
  readonly webExploreEnabled?: boolean;
  /** 可选：自主网页探索门禁是否放行。 */
  readonly webExploreAllowed?: boolean;
  /** 可选：待探索的订阅源与网页目标。 */
  readonly webTargets?: readonly WebExploreTarget[];
  /** 可选：是否启用好奇心驱动的自主主题探索（默认 false）。 */
  readonly topicExploreEnabled?: boolean;
  /** 可选：自主主题探索门禁是否放行（搜索或种子外链）。 */
  readonly topicExploreAllowed?: boolean;
  /** 可选：今日剩余自主主题探索次数。 */
  readonly topicExploreDailyRemaining?: number;
  /** 可选：待探索的开放目标摘要。 */
  readonly topicExploreTarget?: {
    readonly goalId: string;
    readonly title: string;
    readonly question: string;
  };
  /** 确定性探索种子（0~1），便于单元测试复现。 */
  readonly explorationSeed?: number;
}

/** 决策输出结果。 */
export interface ActivityDecisionResult {
  readonly chosen: DecisionCandidate | null;
  readonly scores: readonly ScoredDecisionCandidate[];
  readonly excluded: readonly ExcludedCandidate[];
  readonly strategyBand: ExplorationBand | "rest_fallback";
  readonly reason: string;
}

/** 最低可执行效用阈值；低于该值时保持 idle 或休息，不空转。 */
const MIN_UTILITY_THRESHOLD = 0.08;

/** 各活动默认最小冷却时间（毫秒），防止紧邻周期机械重复。 */
const ACTIVITY_COOLDOWN_MS: Readonly<Record<LifeActivityKind, number>> = {
  read_book: 15 * 60_000,
  read_web: 30 * 60_000,
  explore_topic: 60 * 60_000,
  write_note: 20 * 60_000,
  write_diary: 6 * 3_600_000,
  organize_memory: 2 * 3_600_000,
  rest: 30 * 60_000,
};

/** 滑动窗口内计入重复惩罚的最近活动条数。 */
const REPETITION_WINDOW_SIZE = 6;

/** 执行一次完整的 L1 行为效用决策。 */
export function evaluateActivityDecision(
  context: DecisionContext,
): ActivityDecisionResult {
  const excluded: ExcludedCandidate[] = [];
  const rawBand = pickExplorationBand(context.explorationSeed, context.nowIso);

  if (context.paused) {
    return {
      chosen: null,
      scores: [],
      excluded: [{ kind: "rest", reason: "当前已暂停运行，不启动新自主活动" }],
      strategyBand: "rest_fallback",
      reason: "系统处于暂停状态",
    };
  }

  const nowMs = Date.parse(context.nowIso);
  const completedRecent = context.recentActivities
    .filter((item) => item.status === "completed")
    .slice(-REPETITION_WINDOW_SIZE);
  // 网页探索在 skipped（无新条目）与 failed（404/门禁/超时）时同样进入冷却，避免高频空刷外网。
  const recentWebAttempts = context.recentActivities.filter(
    (item) =>
      item.kind === "read_web" &&
      (item.status === "completed" ||
        item.status === "skipped" ||
        item.status === "failed"),
  );
  const recentTopicExploreAttempts = context.recentActivities.filter(
    (item) =>
      item.kind === "explore_topic" &&
      (item.status === "completed" ||
        item.status === "skipped" ||
        item.status === "failed"),
  );

  // 1. 生成候选池
  const candidates: DecisionCandidate[] = [];

  // 1a. 阅读本地书籍
  if (context.unreadBooks.length === 0) {
    excluded.push({ kind: "read_book", reason: "个人空间 Books/ 下没有未读完的书籍" });
  } else if (!context.autonomousApiAllowed) {
    excluded.push({ kind: "read_book", reason: "预算水位受限或未启用自主推理" });
  } else if (isInCooldown("read_book", completedRecent, nowMs)) {
    excluded.push({ kind: "read_book", reason: "阅读活动仍在冷却期内" });
  } else {
    const priorityBook = context.unreadBooks.find((book) => book.priority === true);
    const startedBook =
      priorityBook ?? context.unreadBooks.find((book) => book.started);
    const freshBook = context.unreadBooks.find(
      (book) => !book.started && book.relativePath !== startedBook?.relativePath,
    );
    if (startedBook !== undefined) {
      candidates.push({
        kind: "read_book",
        targetId: startedBook.relativePath,
        targetLabel: startedBook.priority
          ? `优先在读《${startedBook.title}》`
          : startedBook.title,
        estimatedEnergyCost: 0.08,
        estimatedTimeMinutes: 10,
        requiresApi: true,
        apiCostWeight: 0.14,
        explorationBand: "exploit",
      });
    }
    if (freshBook !== undefined) {
      candidates.push({
        kind: "read_book",
        targetId: freshBook.relativePath,
        targetLabel: freshBook.title,
        estimatedEnergyCost: 0.09,
        estimatedTimeMinutes: 10,
        requiresApi: true,
        apiCostWeight: 0.14,
        explorationBand: "explore",
      });
    }
  }

  // 1b. 写思考笔记（优先推进开放/进行中的因果链目标）
  const activeGoal = context.openGoals.find(
    (goal) => goal.status === "in_progress" || goal.status === "open",
  );
  if (!context.autonomousApiAllowed) {
    excluded.push({ kind: "write_note", reason: "预算水位受限或未启用自主推理" });
  } else if (isInCooldown("write_note", completedRecent, nowMs)) {
    excluded.push({ kind: "write_note", reason: "笔记活动仍在冷却期内" });
  } else if (activeGoal === undefined && context.recentActivities.length === 0) {
    excluded.push({ kind: "write_note", reason: "当前没有待推进的疑问目标或近期阅读材料" });
  } else {
    candidates.push({
      kind: "write_note",
      ...(activeGoal === undefined
        ? {}
        : {
            targetId: activeGoal.id,
            targetLabel: activeGoal.title,
            goalId: activeGoal.id,
          }),
      estimatedEnergyCost: 0.09,
      estimatedTimeMinutes: 12,
      requiresApi: true,
      apiCostWeight: 0.15,
      explorationBand: activeGoal !== undefined ? "exploit" : "extend",
    });
  }

  // 1c. 写个人日记
  if (!context.autonomousApiAllowed) {
    excluded.push({ kind: "write_diary", reason: "预算水位受限或未启用自主推理" });
  } else if (context.hasDiaryToday) {
    excluded.push({ kind: "write_diary", reason: "今日日记已记录" });
  } else if (!context.hasActivitiesToday) {
    excluded.push({ kind: "write_diary", reason: "今日尚未发生可供记录的真实活动" });
  } else if (isInCooldown("write_diary", completedRecent, nowMs)) {
    excluded.push({ kind: "write_diary", reason: "日记活动仍在冷却期内" });
  } else {
    candidates.push({
      kind: "write_diary",
      targetId: `diary:${context.nowIso.slice(0, 10)}`,
      targetLabel: "今日个人日记",
      estimatedEnergyCost: 0.06,
      estimatedTimeMinutes: 8,
      requiresApi: true,
      apiCostWeight: 0.12,
      explorationBand: "extend",
    });
  }

  // 1d. 整理记忆（纯本地零 API 优先，不受预算限制）
  if (!context.hasOrganizableMemories) {
    excluded.push({ kind: "organize_memory", reason: "当前没有待降权或待归档的旧记忆" });
  } else if (isInCooldown("organize_memory", completedRecent, nowMs)) {
    excluded.push({ kind: "organize_memory", reason: "整理记忆仍在冷却期内" });
  } else {
    candidates.push({
      kind: "organize_memory",
      targetLabel: "整理旧记忆与降权归档",
      estimatedEnergyCost: 0.05,
      estimatedTimeMinutes: 5,
      requiresApi: false,
      apiCostWeight: 0,
      explorationBand: "extend",
    });
  }

  // 1e. 休息（纯本地零 API）
  if (
    context.state.energy >= 0.85 &&
    context.state.needs.rest < 0.35 &&
    context.state.emotions.tension < 0.45
  ) {
    excluded.push({ kind: "rest", reason: "当前精力充沛且无明显紧张情绪" });
  } else if (
    isInCooldown("rest", completedRecent, nowMs) &&
    context.state.energy >= 0.25
  ) {
    excluded.push({ kind: "rest", reason: "刚休息过且精力尚未见底" });
  } else {
    candidates.push({
      kind: "rest",
      targetLabel: "休息恢复",
      estimatedEnergyCost: 0,
      estimatedTimeMinutes: 5,
      requiresApi: false,
      apiCostWeight: 0,
      explorationBand: "extend",
    });
  }

  // 1f. 网页与订阅阅读（仅在显式开启 webExploreEnabled 时参与决策）
  if (context.webExploreEnabled === true) {
    const webTargets = context.webTargets ?? [];
    if (webTargets.length === 0) {
      excluded.push({ kind: "read_web", reason: "尚未配置订阅源或待读网页" });
    } else if (!context.autonomousApiAllowed || context.webExploreAllowed === false) {
      excluded.push({
        kind: "read_web",
        reason: "预算水位受限或网页探索被门禁拦截",
      });
    } else if (isInCooldown("read_web", recentWebAttempts, nowMs)) {
      excluded.push({ kind: "read_web", reason: "网页探索仍在冷却期内" });
    } else {
      const feedTarget = webTargets.find((item) => item.kind === "feed");
      const pageTarget = webTargets.find((item) => item.kind === "page");
      if (feedTarget !== undefined) {
        candidates.push({
          kind: "read_web",
          targetId: `feed:${feedTarget.url}`,
          targetLabel: feedTarget.label ?? feedTarget.url,
          estimatedEnergyCost: 0.08,
          estimatedTimeMinutes: 10,
          requiresApi: true,
          apiCostWeight: 0.15,
          explorationBand: "explore",
        });
      }
      if (pageTarget !== undefined) {
        candidates.push({
          kind: "read_web",
          targetId: `page:${pageTarget.url}`,
          targetLabel: pageTarget.label ?? pageTarget.url,
          estimatedEnergyCost: 0.08,
          estimatedTimeMinutes: 10,
          requiresApi: true,
          apiCostWeight: 0.15,
          explorationBand: "explore",
        });
      }
    }
  }

  // 1g. 好奇心驱动的自主主题探索（仅在显式开启 topicExploreEnabled 时参与决策）
  if (context.topicExploreEnabled === true) {
    const remaining = context.topicExploreDailyRemaining ?? 0;
    const target = context.topicExploreTarget;
    if (remaining <= 0) {
      excluded.push({ kind: "explore_topic", reason: "今日自主主题探索次数已达上限" });
    } else if (target === undefined) {
      excluded.push({ kind: "explore_topic", reason: "当前没有待求证的开放疑问目标" });
    } else if (!context.autonomousApiAllowed || context.topicExploreAllowed === false) {
      excluded.push({
        kind: "explore_topic",
        reason: "预算水位受限或主题探索被门禁拦截",
      });
    } else if (isInCooldown("explore_topic", recentTopicExploreAttempts, nowMs)) {
      excluded.push({ kind: "explore_topic", reason: "自主主题探索仍在冷却期内" });
    } else {
      candidates.push({
        kind: "explore_topic",
        targetId: target.goalId,
        targetLabel: `探索：${target.title}`,
        goalId: target.goalId,
        estimatedEnergyCost: 0.1,
        estimatedTimeMinutes: 14,
        requiresApi: true,
        apiCostWeight: 0.17,
        explorationBand: "explore",
      });
    }
  }

  if (candidates.length === 0) {
    return {
      chosen: null,
      scores: [],
      excluded,
      strategyBand: "rest_fallback",
      reason: "当前没有符合条件的自主活动，保持安静待机",
    };
  }

  // 2. 效用评分
  const scored: ScoredDecisionCandidate[] = candidates.map((candidate) =>
    scoreCandidate(candidate, context, completedRecent, rawBand),
  );
  scored.sort((a, b) => b.total - a.total);

  const top = scored[0]!;
  if (top.total < MIN_UTILITY_THRESHOLD) {
    return {
      chosen: null,
      scores: scored,
      excluded,
      strategyBand: "rest_fallback",
      reason: `最高效用分（${top.total.toFixed(3)}）低于执行阈值，保持安静待机`,
    };
  }

  return {
    chosen: top.candidate,
    scores: scored,
    excluded,
    strategyBand: top.candidate.kind === "rest" ? "rest_fallback" : rawBand,
    reason: `选中「${top.candidate.targetLabel ?? top.candidate.kind}」，效用分 ${top.total.toFixed(3)}`,
  };
}

/** 70% 利用 / 20% 延伸 / 10% 探索策略分带。 */
export function pickExplorationBand(
  explorationSeed: number | undefined,
  nowIso: string,
): ExplorationBand {
  const value =
    explorationSeed !== undefined && Number.isFinite(explorationSeed)
      ? Math.abs(explorationSeed) % 1
      : deterministicHashUnit(nowIso.slice(0, 16));
  if (value < 0.7) return "exploit";
  if (value < 0.9) return "extend";
  return "explore";
}

function scoreCandidate(
  candidate: DecisionCandidate,
  context: DecisionContext,
  completedRecent: readonly LifeActivityRecord[],
  strategyBand: ExplorationBand,
): ScoredDecisionCandidate {
  const { state, personality } = context;
  const localHour = new Date(Date.parse(context.nowIso)).getHours();
  const isNight = localHour >= 23 || localHour < 7;

  let needSatisfaction = 0;
  let interestMatch = 0;
  let goalProgress = 0;
  let novelty = 0;
  let environmentFit = 0;

  switch (candidate.kind) {
    case "read_book": {
      const isPriority =
        candidate.targetId !== undefined &&
        context.unreadBooks.some(
          (book) =>
            book.relativePath === candidate.targetId && book.priority === true,
        );
      needSatisfaction = state.needs.curiosity * 0.55 + state.needs.novelty * 0.25;
      interestMatch = personality
        ? (personality.curiosity + personality.openness) * 0.14
        : 0.14;
      goalProgress =
        (candidate.explorationBand === "exploit" ? 0.16 : 0.08) +
        (isPriority ? 0.18 : 0);
      novelty = candidate.explorationBand === "explore" ? 0.18 : 0.06;
      environmentFit = state.energy >= 0.45 ? 0.08 : -0.14;
      break;
    }
    case "read_web":
      needSatisfaction = state.needs.curiosity * 0.52 + state.needs.novelty * 0.32;
      interestMatch = personality
        ? (personality.curiosity + personality.openness) * 0.14
        : 0.14;
      goalProgress = 0.08;
      novelty = 0.2;
      environmentFit = state.energy >= 0.45 ? 0.08 : -0.14;
      break;
    case "explore_topic":
      needSatisfaction =
        state.needs.curiosity * 0.58 +
        state.needs.novelty * 0.28 +
        state.needs.achievement * 0.14;
      interestMatch = personality
        ? (personality.curiosity + personality.openness) * 0.16
        : 0.16;
      goalProgress = 0.3;
      novelty = 0.24;
      environmentFit = state.energy >= 0.45 ? 0.08 : -0.16;
      break;
    case "write_note":
      needSatisfaction =
        state.needs.creation * 0.4 +
        state.needs.expression * 0.3 +
        state.needs.achievement * 0.15;
      interestMatch = personality
        ? (personality.creativity + personality.reflectiveness) * 0.14
        : 0.14;
      goalProgress = candidate.goalId !== undefined ? 0.34 : 0.06;
      novelty = 0.08;
      environmentFit = state.energy >= 0.45 ? 0.06 : -0.14;
      break;
    case "write_diary":
      needSatisfaction =
        state.needs.expression * 0.38 + state.needs.order * 0.22;
      interestMatch = personality
        ? personality.reflectiveness * 0.22
        : 0.12;
      goalProgress = 0.1;
      novelty = 0.06;
      // 傍晚到睡前更契合写日记。
      environmentFit = localHour >= 18 || localHour <= 1 ? 0.18 : 0.04;
      break;
    case "organize_memory":
      needSatisfaction = state.needs.order * 0.65 + state.needs.achievement * 0.12;
      interestMatch = personality
        ? personality.conscientiousness * 0.22
        : 0.12;
      goalProgress = 0.08;
      novelty = 0.02;
      environmentFit = !context.autonomousApiAllowed ? 0.2 : 0.05;
      break;
    case "rest":
      needSatisfaction =
        state.needs.rest * 0.62 +
        Math.max(0, 0.6 - state.energy) * 0.75 +
        state.emotions.tension * 0.35;
      interestMatch = 0.05;
      goalProgress = 0;
      novelty = 0;
      environmentFit =
        (isNight ? 0.18 : 0.02) +
        (state.energy < 0.32 ? 0.28 : 0) +
        (state.mood.current === "fatigued" ? 0.22 : 0);
      break;
  }

  // 环境感知温和适配：用户空闲时适合安静阅读/整理，用户专注时避免打扰倾向。
  if (context.environment?.userPresence === "idle") {
    if (
      candidate.kind === "read_book" ||
      candidate.kind === "read_web" ||
      candidate.kind === "explore_topic" ||
      candidate.kind === "organize_memory"
    ) {
      environmentFit += 0.05;
    }
  } else if (context.environment?.userPresence === "focused") {
    if (candidate.kind === "write_note" || candidate.kind === "write_diary") {
      environmentFit += 0.03;
    }
  }

  // 低精力时显著放大高耗能活动的精力成本。
  const fatigueMultiplier = state.energy < 0.35 ? 2.8 : state.energy < 0.55 ? 1.5 : 1;
  const energyCost = round4(candidate.estimatedEnergyCost * fatigueMultiplier);
  const apiCost = candidate.requiresApi ? candidate.apiCostWeight : 0;
  const timeCost = round4(candidate.estimatedTimeMinutes * 0.004);

  // 防死循环：滑动窗口内同类活动越多惩罚越大；紧邻上一条同类型再加额外重罚。
  const sameKindCount = completedRecent.filter(
    (item) => item.kind === candidate.kind,
  ).length;
  const lastCompleted = completedRecent[completedRecent.length - 1];
  const consecutivePenalty =
    lastCompleted?.kind === candidate.kind && candidate.kind !== "read_book"
      ? 0.22
      : lastCompleted?.kind === candidate.kind
        ? 0.12
        : 0;
  const repetitionPenalty = round4(sameKindCount * 0.11 + consecutivePenalty);

  // 打断成本：目前只在空闲决策阶段调用，保留字段便于后续拓展。
  const interruptCost =
    state.attention.focus === "active_autonomous_activity" ? 0.2 : 0;

  // 70/20/10 策略分带温和加权，避免兴趣彻底封闭。
  const bandBonus = candidate.explorationBand === strategyBand ? 0.08 : 0;

  const breakdown: UtilityScoreBreakdown = {
    needSatisfaction: round4(needSatisfaction),
    interestMatch: round4(interestMatch),
    goalProgress: round4(goalProgress),
    novelty: round4(novelty),
    environmentFit: round4(environmentFit),
    energyCost,
    apiCost: round4(apiCost),
    timeCost,
    repetitionPenalty,
    interruptCost,
    bandBonus,
  };

  const total = round4(
    breakdown.needSatisfaction +
      breakdown.interestMatch +
      breakdown.goalProgress +
      breakdown.novelty +
      breakdown.environmentFit -
      breakdown.energyCost -
      breakdown.apiCost -
      breakdown.timeCost -
      breakdown.repetitionPenalty -
      breakdown.interruptCost +
      breakdown.bandBonus,
  );

  return { candidate, total, breakdown };
}

function isInCooldown(
  kind: LifeActivityKind,
  recentCompleted: readonly LifeActivityRecord[],
  nowMs: number,
): boolean {
  const cooldownMs = ACTIVITY_COOLDOWN_MS[kind];
  if (cooldownMs <= 0 || !Number.isFinite(nowMs)) {
    return false;
  }
  for (let i = recentCompleted.length - 1; i >= 0; i -= 1) {
    const item = recentCompleted[i]!;
    if (item.kind !== kind) continue;
    const endedMs = Date.parse(item.endedAt);
    if (Number.isFinite(endedMs) && nowMs - endedMs >= 0 && nowMs - endedMs < cooldownMs) {
      return true;
    }
    break;
  }
  return false;
}

function deterministicHashUnit(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0x1_0000_0000;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
