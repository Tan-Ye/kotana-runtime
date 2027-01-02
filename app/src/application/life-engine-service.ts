/**
 * Life Engine 应用服务（LifeState 的唯一权威写入者）。
 *
 * 职责：
 * 1. 纯本地 L0 潜意识状态演化（多情绪指数衰减、精力、需求与心境），零 API；
 * 2. 注意力与中断优先级管理（急停 > 用户实时对话 > 在途自主活动 > 空闲）；
 * 3. L1 行为效用评分与探索/利用决策，执行前经 CognitionGateway 预检；
 * 4. 调度 4 类真实闭环活动（阅读续读、写笔记/日记、整理记忆、休息）与因果链目标；
 * 5. 安全停机检查点落盘与离线不累积负面情绪保护；
 * 6. 复用 proactiveDelivery 遵守免打扰/冷却/日上限进行主动轻分享。
 */
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, resolve } from "node:path";
import type { ProactiveDeliveryService } from "companion-presence";
import type { MemoryService } from "persistent-memory";
import {
  MAX_BOOK_FILE_BYTES,
  resolveBookFormat,
} from "../adapters/persistence/book-parser.js";
import {
  computeReadingPercent,
  type BookFormat,
  type BookReadingDossier,
  type BookshelfItemView,
} from "../domain/book-reading.js";
import { createDomainId } from "../domain/identity.js";
import { assessHardBlockAction } from "../domain/risk-policy.js";
import {
  LIFE_SCHEMA_VERSION,
  DEFAULT_MAX_TOPIC_EXPLORATIONS_PER_DAY_SETTING,
  applyActivityOutcomeToState,
  applyUserConversationFeedback,
  canInterruptAttention,
  canSendLightShare,
  createDefaultLifeSettings,
  createInitialLifeState,
  evolveLifeState,
  formatLocalDayKey,
  isInDndWindow,
  mergeLifeSettings,
  recordLightShareSent,
  transitionAttention,
  type HomeSubdirectory,
  type LifeActivityRecord,
  type LifeCheckpoint,
  type LifeGoal,
  type LifeInterruptionReason,
  type LifeSettings,
  type LifeState,
  type ReadingProgressEntry,
  type UpdateLifeSettingsInput,
} from "../domain/life.js";
import {
  evaluateActivityDecision,
  type ActivityDecisionResult,
  type EnvironmentDecisionHint,
  type WebExploreTarget,
} from "../domain/life-decision.js";
import {
  decideSourceRecommendation as applySourceRecommendationDecision,
  mergeSourceRecommendations,
  normalizeRecommendationUrl,
  type RecommendedSourceKind,
  type SourceRecommendation,
  type SourceRecommendationStatus,
} from "../domain/source-recommendation.js";
import { isSafeHttpUrl } from "../domain/topic-exploration.js";
import type { CognitionGateway } from "../ports/cognition-gateway.js";
import type { ExecutionControl } from "../ports/execution-control.js";
import type { HomeFileEntry, HomeSpace } from "../ports/home-space.js";
import type {
  LifeActivityListOptions,
  LifeStore,
} from "../ports/life-store.js";
import type { ExperienceService } from "./experience-service.js";
import type { IndividualService } from "./individual-service.js";
import {
  LIFE_COGNITION_PROFILES,
  executeExploreTopicActivity,
  executeOrganizeMemoryActivity,
  executeReadBookActivity,
  executeReadWebActivity,
  executeRestActivity,
  executeWriteNoteOrDiaryActivity,
  hasOrganizableMemories,
} from "./life-activities.js";
import type { LifePromptContext } from "./prompt-assembler.js";
import type { WebExplorerService } from "./web-explorer-service.js";

/** LifeEngineService 构造选项（构造阶段零 I/O，保持 createRuntime 同步）。 */
export interface LifeEngineServiceOptions {
  readonly lifeStore: LifeStore;
  readonly homeSpace: HomeSpace;
  readonly cognitionGateway: CognitionGateway;
  readonly experienceService: ExperienceService;
  readonly memoryService: Pick<MemoryService, "list">;
  /** 对 IndividualService 仅只读访问，绝不修改 IndividualState。 */
  readonly individualReader: Pick<IndividualService, "getSnapshot">;
  readonly executionControl?: Pick<ExecutionControl, "isPaused"> & {
    readonly registerRun?: (controller: AbortController) => () => void;
  };
  readonly proactiveDelivery?: Pick<ProactiveDeliveryService, "deliver">;
  /** 可选：与人际关系服务共用的主动轻分享门禁与计数钩子。 */
  readonly socialOutreachGate?: {
    readonly evaluateOwnerShare: (
      nowIso: string,
    ) => Promise<{ readonly allowed: boolean; readonly reason?: string }>;
    readonly recordOwnerShareSent: (
      nowIso: string,
      summary: string,
    ) => Promise<void>;
  };
  /** 可选：环境感知决策提示与专注免打扰钩子。 */
  readonly environmentObserver?: {
    readonly getDecisionHint: () => Promise<
      | (EnvironmentDecisionHint & {
          readonly suppressLightShareWhenOwnerFocused: boolean;
        })
      | undefined
    >;
    readonly onShareDeferredForFocus?: (summary: string) => Promise<void> | void;
  };
  readonly now?: () => string;
  readonly onError?: (error: unknown) => void;
  /** 可选：LifeState 每次落盘后的只读通知（供表达路由同步桌宠等外围状态）。 */
  readonly onStateChanged?: (state: LifeState) => void;
  /** 可选：经急停/预算/SSRF 门禁包裹的网页阅读与订阅服务。 */
  readonly webExplorerService?: Pick<
    WebExplorerService,
    "evaluateAccess" | "readFeed" | "readPage"
  > &
    Partial<Pick<WebExplorerService, "search" | "extractLinks">>;
}

/** LifeEngine 完整只读状态快照（供 CLI `/life` 与控制面 `life.get` 使用）。 */
export interface LifeSnapshot {
  readonly running: boolean;
  readonly paused: boolean;
  readonly state: LifeState;
  readonly settings: LifeSettings;
  readonly checkpoint: LifeCheckpoint | null;
  readonly activeGoalsCount: number;
  readonly recentActivitiesCount: number;
}

/** 单次 tick 调度结果。 */
export interface LifeTickResult {
  readonly state: LifeState;
  readonly decision?: ActivityDecisionResult;
  readonly activity?: LifeActivityRecord;
  readonly shared: boolean;
  readonly skippedReason?: string;
}

/** 默认给模型看的近期活动窗口（72 小时）。 */
const PROMPT_ACTIVITY_WINDOW_MS = 72 * 3_600_000;

/** 个人空间单文件只读预览结果（供主界面 `life.home.read` 使用）。 */
export interface HomeFileReadResult {
  readonly relativePath: string;
  readonly subdir: HomeSubdirectory;
  readonly name: string;
  readonly size: number;
  readonly modifiedAt: string;
  readonly previewable: boolean;
  readonly content: string;
  readonly truncated: boolean;
  readonly reason?: string;
}

/** 允许通过只读预览接口返回正文的文本文件扩展名。 */
const PREVIEWABLE_HOME_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".markdown",
  ".json",
  ".jsonl",
  ".csv",
  ".log",
]);

const DEFAULT_HOME_READ_MAX_CHARS = 16_000;
const MIN_HOME_READ_MAX_CHARS = 1_000;
const MAX_HOME_READ_MAX_CHARS = 64_000;

/** 通过 IPC base64 直传导入电子书的体积上限（150 KB，严守主界面单行 256 KB 限制）。 */
const MAX_INLINE_BOOK_UPLOAD_BYTES = 150 * 1024;

/** 系统敏感目录前缀（本地导入硬拦截）。 */
const SENSITIVE_PATH_PATTERNS = [
  /^[a-z]:\\windows(?:\\|$)/iu,
  /^[a-z]:\\program files(?: \(x86\))?(?:\\|$)/iu,
  /^[a-z]:\\programdata(?:\\|$)/iu,
  /^[a-z]:\\system volume information(?:\\|$)/iu,
  /^[a-z]:\\recovery(?:\\|$)/iu,
  /^\/(?:etc|usr|bin|sbin|sys|proc|boot|System|Library)(?:\/|$)/u,
];

/** 凭据/密钥文件名硬拦截。 */
const CREDENTIAL_FILE_PATTERN =
  /(?:^\.env(?:\.|$)|\.key$|\.pem$|\.pfx$|\.p12$|\.kdbx$|^id_rsa|^id_ed25519|credentials)/iu;

/** 书架列表响应。 */
export interface BookshelfListResult {
  readonly booksDir: string;
  readonly books: readonly BookshelfItemView[];
}

/** 导入本地书籍输入（二选一：本地路径或 ≤ 150 KB 的 base64）。 */
export interface ImportBookInput {
  readonly sourcePath?: string;
  readonly fileName?: string;
  readonly contentBase64?: string;
}

/** 更新书架书籍状态输入。 */
export interface UpdateBookStateInput {
  readonly relativePath: string;
  readonly priority?: boolean;
  readonly paused?: boolean;
  readonly resetProgress?: boolean;
}

/** 手动触发自主主题探索的输入。 */
export interface ExploreTopicNowInput {
  readonly topic?: string;
  readonly question?: string;
  readonly goalId?: string;
  readonly seedUrl?: string;
}

/** 裁决候选资料源推荐的输入。 */
export interface DecideSourceRecommendationInput {
  readonly id: string;
  readonly decision: "approve" | "dismiss";
  readonly kind?: RecommendedSourceKind;
  readonly note?: string;
}

/** 裁决候选资料源推荐的结果。 */
export interface DecideSourceRecommendationResult {
  readonly recommendation: SourceRecommendation;
  readonly settings: LifeSettings;
  readonly addedToList: RecommendedSourceKind | null;
}

/** Life Engine 应用服务。 */
export class LifeEngineService {
  private readonly lifeStore: LifeStore;
  private readonly homeSpace: HomeSpace;
  private readonly cognitionGateway: CognitionGateway;
  private readonly experienceService: ExperienceService;
  private readonly memoryService: Pick<MemoryService, "list">;
  private readonly individualReader: Pick<IndividualService, "getSnapshot">;
  private readonly executionControl:
    | LifeEngineServiceOptions["executionControl"]
    | undefined;
  private readonly proactiveDelivery:
    | Pick<ProactiveDeliveryService, "deliver">
    | undefined;
  private readonly socialOutreachGate:
    | LifeEngineServiceOptions["socialOutreachGate"]
    | undefined;
  private readonly environmentObserver:
    | LifeEngineServiceOptions["environmentObserver"]
    | undefined;
  private readonly now: () => string;
  private readonly onError: (error: unknown) => void;
  private readonly onStateChanged: ((state: LifeState) => void) | undefined;
  private readonly webExplorerService:
    | LifeEngineServiceOptions["webExplorerService"]
    | undefined;

  private queue: Promise<void> = Promise.resolve();
  private running = false;
  private initialized = false;
  private paused = false;
  private inUserConversation = false;
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  private decisionTimer: ReturnType<typeof setInterval> | undefined;
  private activeController: AbortController | null = null;
  private activeInterruptReason: LifeInterruptionReason | null = null;
  private activeActivityMeta: {
    readonly id: string;
    readonly kind: LifeActivityRecord["kind"];
    goalId?: string;
    bookPath?: string;
    charOffset?: number;
    webTarget?: string;
  } | null = null;
  /** 记录每个网页/订阅源目标最近一次尝试时间戳（ms），避免多源时第 1 项饥饿后续目标。 */
  private readonly lastWebTargetAttemptAt = new Map<string, number>();
  /** 记录每个开放疑问目标最近一次主题探索尝试时间戳（ms），避免单一目标长期独占。 */
  private readonly lastTopicExploreAttemptAt = new Map<string, number>();
  private cachedSettings: LifeSettings = createDefaultLifeSettings();

  constructor(options: LifeEngineServiceOptions) {
    this.lifeStore = options.lifeStore;
    this.homeSpace = options.homeSpace;
    this.cognitionGateway = options.cognitionGateway;
    this.experienceService = options.experienceService;
    this.memoryService = options.memoryService;
    this.individualReader = options.individualReader;
    this.executionControl = options.executionControl;
    this.proactiveDelivery = options.proactiveDelivery;
    this.socialOutreachGate = options.socialOutreachGate;
    this.environmentObserver = options.environmentObserver;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onError = options.onError ?? (() => undefined);
    this.onStateChanged = options.onStateChanged;
    this.webExplorerService = options.webExplorerService;
  }

  /** 启动生命引擎：初始化个人空间 8 目录、按离线保护演化并开启本地定时器。 */
  async start(): Promise<LifeState> {
    const state = await this.runSerialized(async () => {
      this.paused = this.executionControl?.isPaused() ?? false;
      const loaded = await this.ensureInitializedLocked();
      const nowIso = this.now();
      const elapsedMs = computeElapsedMs(loaded.lastActiveSeenAt, nowIso);
      const personality = await this.readPersonalitySafely();

      // 启动时经过离线间隔：执行离线保护（负面情绪只减不增、不累积孤单焦虑）。
      const evolved = this.cognitionGateway.runLocal("L0", () =>
        evolveLifeState(loaded, elapsedMs, {
          nowIso,
          offline: elapsedMs > 0,
          ...(personality === undefined ? {} : { personality }),
        }),
      );
      const nextAttention = this.paused
        ? transitionAttention(evolved, {
            focus: "emergency_stop",
            note: "重启时仍处于暂停状态",
            nowIso,
          })
        : transitionAttention(evolved, {
            focus: "idle_background",
            nowIso,
          });
      await this.persistState(nextAttention);
      this.running = true;
      return nextAttention;
    });

    this.restartTimers();
    return state;
  }

  /** 安全停机：停止定时器、取消在途活动、保存检查点与 LifeState。 */
  async stop(): Promise<void> {
    this.stopTimers();
    this.running = false;
    await this.abortActiveActivity("shutdown", "安全停机保存现场");

    await this.runSerialized(async () => {
      if (!this.initialized) {
        return;
      }
      const current = await this.ensureInitializedLocked();
      const nowIso = this.now();
      const settled = transitionAttention(
        {
          ...current,
          lastActiveSeenAt: nowIso,
          updatedAt: nowIso,
        },
        {
          focus: this.paused ? "emergency_stop" : "idle_background",
          nowIso,
        },
      );
      await this.persistState(settled);
    });
  }

  /** 急停联动：立即中止在途自主活动并保存检查点，返回中止数量。 */
  async onRuntimePause(reason = "用户急停"): Promise<number> {
    this.paused = true;
    const aborted = await this.abortActiveActivity("emergency_stop", reason);

    await this.runSerialized(async () => {
      if (!this.initialized && (await this.lifeStore.loadState()) === null) {
        return;
      }
      const current = await this.ensureInitializedLocked();
      const next = transitionAttention(current, {
        focus: "emergency_stop",
        note: reason,
        nowIso: this.now(),
      });
      await this.persistState(next);
    });

    return aborted;
  }

  /** 解除暂停联动：恢复注意力为空闲态，等待后续调度。 */
  async onRuntimeResume(): Promise<void> {
    this.paused = false;
    await this.runSerialized(async () => {
      if (!this.initialized && (await this.lifeStore.loadState()) === null) {
        return;
      }
      const current = await this.ensureInitializedLocked();
      if (current.attention.focus === "emergency_stop") {
        const next = transitionAttention(current, {
          focus: this.inUserConversation ? "user_conversation" : "idle_background",
          nowIso: this.now(),
        });
        await this.persistState(next);
      }
    });
  }

  /** 用户开始实时对话：抢占注意力并立即优雅打断可中断的在途自主活动。 */
  async beginUserInteraction(): Promise<void> {
    this.inUserConversation = true;
    await this.abortActiveActivity("user_conversation", "用户发起实时对话，让出注意力");

    await this.runSerialized(async () => {
      if (!this.initialized && (await this.lifeStore.loadState()) === null) {
        return;
      }
      const current = await this.ensureInitializedLocked();
      if (canInterruptAttention(current.attention, "user_conversation")) {
        const next = transitionAttention(current, {
          focus: "user_conversation",
          nowIso: this.now(),
        });
        await this.persistState(next);
      }
    });
  }

  /** 用户对话结束：施加正向社交反馈并释放注意力。 */
  async endUserInteraction(outcome: { readonly succeeded: boolean }): Promise<void> {
    this.inUserConversation = false;
    await this.runSerialized(async () => {
      if (!this.initialized && (await this.lifeStore.loadState()) === null) {
        return;
      }
      const current = await this.ensureInitializedLocked();
      const updated = applyUserConversationFeedback(current, {
        succeeded: outcome.succeeded,
        nowIso: this.now(),
      });
      const next =
        updated.attention.focus === "user_conversation"
          ? transitionAttention(updated, {
              focus: this.paused ? "emergency_stop" : "idle_background",
              nowIso: this.now(),
            })
          : updated;
      await this.persistState(next);
    });
  }

  /** 执行一次完整的 L0 状态演化与可选的 L1 自主活动调度周期。 */
  async tick(
    options: {
      readonly allowActivity?: boolean;
      readonly explorationSeed?: number;
    } = {},
  ): Promise<LifeTickResult> {
    // 第 1 阶段：在串行临界区内完成纯本地 L0 状态演化。
    const phase1 = await this.runSerialized(async () => {
      const state = await this.ensureInitializedLocked();
      const nowIso = this.now();
      const elapsedMs = computeElapsedMs(state.lastTickAt, nowIso);
      const personality = await this.readPersonalitySafely();
      const evolved = this.cognitionGateway.runLocal("L0", () =>
        evolveLifeState(state, elapsedMs, {
          nowIso,
          offline: false,
          ...(personality === undefined ? {} : { personality }),
        }),
      );
      await this.persistState(evolved);
      return {
        state: evolved,
        settings: this.cachedSettings,
        personality,
        nowIso,
      };
    });

    const isPaused = this.paused || (this.executionControl?.isPaused() ?? false);
    if (isPaused) {
      return { state: phase1.state, shared: false, skippedReason: "系统处于暂停状态" };
    }
    if (this.inUserConversation) {
      return { state: phase1.state, shared: false, skippedReason: "正在响应用户对话" };
    }
    if (!phase1.settings.enabled) {
      return { state: phase1.state, shared: false, skippedReason: "自主生活循环已关闭" };
    }
    if (options.allowActivity === false) {
      return { state: phase1.state, shared: false };
    }
    if (this.activeController !== null) {
      return { state: phase1.state, shared: false, skippedReason: "已有在途自主活动" };
    }

    // 第 2 阶段：无副作用预检预算/权限，并执行纯本地 L1 效用决策。
    const localDayStart = new Date(Date.parse(phase1.nowIso));
    localDayStart.setHours(0, 0, 0, 0);
    const [
      goals,
      progressList,
      dossiers,
      books,
      recentActivities,
      todayActivities,
      memories,
    ] = await Promise.all([
      this.lifeStore.loadGoals(),
      this.lifeStore.loadReadingProgress(),
      this.loadDossiersSafe(),
      this.homeSpace.listBooks(),
      this.lifeStore.listActivities({ limit: 30 }),
      this.lifeStore.listActivities({
        since: localDayStart.toISOString(),
        limit: 500,
      }),
      this.memoryService.list({ status: "active" }),
    ]);

    const readAccess = phase1.settings.autonomousApiEnabled
      ? await this.cognitionGateway.evaluateAccess(LIFE_COGNITION_PROFILES.read_book)
      : { allowed: false };
    const autonomousApiAllowed =
      phase1.settings.autonomousApiEnabled && readAccess.allowed;

    const progressMap = new Map(progressList.map((entry) => [entry.relativePath, entry]));
    const unreadBooks = books
      .filter((book) => {
        const p = progressMap.get(book.relativePath);
        return !p?.completed && !p?.paused;
      })
      .map((book) => {
        const p = progressMap.get(book.relativePath);
        return {
          relativePath: book.relativePath,
          title: book.title,
          started: (p?.charOffset ?? 0) > 0,
          ...(p?.priority ? { priority: true } : {}),
        };
      });
    const dayKey = formatLocalDayKey(phase1.nowIso);
    const hasDiaryToday = todayActivities.some(
      (item) =>
        item.kind === "write_diary" &&
        item.status === "completed" &&
        formatLocalDayKey(item.endedAt) === dayKey,
    );
    const hasActivitiesToday = todayActivities.some(
      (item) =>
        item.status === "completed" &&
        item.kind !== "rest" &&
        formatLocalDayKey(item.endedAt) === dayKey,
    );
    const nowMs = Date.parse(phase1.nowIso);
    const environmentHint = await this.environmentObserver
      ?.getDecisionHint()
      .catch(() => undefined);

    const webExploreEnabled =
      phase1.settings.webExploreEnabled === true &&
      this.webExplorerService !== undefined;
    const readWebUrls = new Set(
      progressList
        .filter((entry) => entry.relativePath.startsWith("web:") && entry.completed)
        .map((entry) => entry.relativePath.slice("web:".length)),
    );
    const webTargets: WebExploreTarget[] = [];
    if (webExploreEnabled) {
      const sortedFeeds = [...(phase1.settings.webFeedUrls ?? [])].sort(
        (a, b) =>
          (this.lastWebTargetAttemptAt.get(`feed:${a}`) ?? -1) -
          (this.lastWebTargetAttemptAt.get(`feed:${b}`) ?? -1),
      );
      for (const feedUrl of sortedFeeds) {
        webTargets.push({ kind: "feed", url: feedUrl });
      }
      const sortedPages = (phase1.settings.webBookmarkUrls ?? [])
        .filter((pageUrl) => !readWebUrls.has(pageUrl))
        .sort(
          (a, b) =>
            (this.lastWebTargetAttemptAt.get(`page:${a}`) ?? -1) -
            (this.lastWebTargetAttemptAt.get(`page:${b}`) ?? -1),
        );
      for (const pageUrl of sortedPages) {
        webTargets.push({ kind: "page", url: pageUrl });
      }
    }
    const webExploreAllowed =
      webExploreEnabled && webTargets.length > 0 && autonomousApiAllowed
        ? (
            await this.webExplorerService!.evaluateAccess("read", {
              initiator: "autonomous",
              purpose: LIFE_COGNITION_PROFILES.read_web.purpose,
              category: "learning",
            }).catch(() => ({ allowed: false }))
          ).allowed
        : false;

    const topicExploreEnabled =
      phase1.settings.webTopicExploreEnabled === true &&
      this.webExplorerService !== undefined;
    const maxTopicPerDay =
      phase1.settings.maxTopicExplorationsPerDay ??
      DEFAULT_MAX_TOPIC_EXPLORATIONS_PER_DAY_SETTING;
    const topicExploresToday = todayActivities.filter(
      (item) =>
        item.kind === "explore_topic" &&
        item.status === "completed" &&
        formatLocalDayKey(item.endedAt) === dayKey,
    ).length;
    const topicExploreDailyRemaining = Math.max(0, maxTopicPerDay - topicExploresToday);
    const openGoalsList = goals.filter(
      (goal) => goal.status === "open" || goal.status === "in_progress",
    );
    const sortedOpenGoals = [...openGoalsList].sort(
      (a, b) =>
        (this.lastTopicExploreAttemptAt.get(a.id) ?? -1) -
        (this.lastTopicExploreAttemptAt.get(b.id) ?? -1),
    );
    const chosenTopicGoal = sortedOpenGoals[0];
    let topicExploreAllowed = false;
    if (
      topicExploreEnabled &&
      topicExploreDailyRemaining > 0 &&
      chosenTopicGoal !== undefined &&
      autonomousApiAllowed
    ) {
      const canSearch =
        this.webExplorerService!.search !== undefined &&
        (
          await this.webExplorerService!.evaluateAccess("search", {
            initiator: "autonomous",
            purpose: LIFE_COGNITION_PROFILES.explore_topic.purpose,
            category: "learning",
          }).catch(() => ({ allowed: false }))
        ).allowed;
      const seedCandidates = phase1.settings.webBookmarkUrls ?? [];
      const canSeedLinks =
        !canSearch &&
        this.webExplorerService!.extractLinks !== undefined &&
        seedCandidates.length > 0 &&
        (
          await this.webExplorerService!.evaluateAccess("links", {
            initiator: "autonomous",
            purpose: LIFE_COGNITION_PROFILES.explore_topic.purpose,
            category: "learning",
          }).catch(() => ({ allowed: false }))
        ).allowed;
      topicExploreAllowed = canSearch || canSeedLinks;
    }

    const decision = this.cognitionGateway.runLocal("L1", () =>
      evaluateActivityDecision({
        state: phase1.state,
        nowIso: phase1.nowIso,
        paused: isPaused,
        autonomousApiAllowed,
        ...(phase1.personality === undefined
          ? {}
          : { personality: phase1.personality }),
        recentActivities,
        openGoals: openGoalsList,
        unreadBooks,
        hasOrganizableMemories: hasOrganizableMemories(memories, nowMs),
        hasDiaryToday,
        hasActivitiesToday,
        ...(environmentHint === undefined
          ? {}
          : {
              environment: {
                userPresence: environmentHint.userPresence,
                isUserMediaActive: environmentHint.isUserMediaActive,
                collectorAvailable: environmentHint.collectorAvailable,
              },
            }),
        ...(webExploreEnabled
          ? {
              webExploreEnabled: true,
              webExploreAllowed,
              webTargets,
            }
          : {}),
        ...(topicExploreEnabled
          ? {
              topicExploreEnabled: true,
              topicExploreAllowed,
              topicExploreDailyRemaining,
              ...(chosenTopicGoal === undefined
                ? {}
                : {
                    topicExploreTarget: {
                      goalId: chosenTopicGoal.id,
                      title: chosenTopicGoal.title,
                      question: chosenTopicGoal.question,
                    },
                  }),
            }
          : {}),
        ...(options.explorationSeed === undefined
          ? {}
          : { explorationSeed: options.explorationSeed }),
      }),
    );

    if (decision.chosen === null) {
      return {
        state: phase1.state,
        decision,
        shared: false,
        skippedReason: decision.reason,
      };
    }

    // 第 3 阶段：在串行临界区内原子复检暂停/对话/并发槽位后再占位执行（不持锁跑活动）。
    const activityId = `life-${createDomainId()}`;
    const chosen = decision.chosen;
    const controller = new AbortController();
    const slot = await this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      const pausedNow = this.paused || (this.executionControl?.isPaused() ?? false);
      if (pausedNow) {
        return { ok: false as const, state: current, skippedReason: "系统处于暂停状态" };
      }
      if (this.inUserConversation) {
        return { ok: false as const, state: current, skippedReason: "正在响应用户对话" };
      }
      if (this.activeController !== null) {
        return { ok: false as const, state: current, skippedReason: "已有在途自主活动" };
      }
      this.activeController = controller;
      this.activeInterruptReason = null;
      this.activeActivityMeta = {
        id: activityId,
        kind: chosen.kind,
        ...(chosen.goalId === undefined ? {} : { goalId: chosen.goalId }),
        ...(chosen.kind === "read_book" && chosen.targetId !== undefined
          ? { bookPath: chosen.targetId }
          : {}),
      };
      await this.persistState(
        transitionAttention(current, {
          focus: "active_autonomous_activity",
          activityId,
          activityKind: chosen.kind,
          focusDepth: chosen.kind === "rest" ? 0.3 : 0.7,
          interruptible: true,
          note: decision.reason,
          nowIso: phase1.nowIso,
        }),
      );
      return { ok: true as const };
    });

    if (!slot.ok) {
      return {
        state: slot.state,
        decision,
        shared: false,
        skippedReason: slot.skippedReason,
      };
    }

    const unregisterRun = this.executionControl?.registerRun?.(controller);

    const activityDeps = {
      homeSpace: this.homeSpace,
      cognitionGateway: this.cognitionGateway,
      experienceService: this.experienceService,
      memoryService: this.memoryService,
      getIndividualId: async () =>
        (await this.individualReader.getSnapshot()).state.identity.individualId,
      ...(this.webExplorerService === undefined
        ? {}
        : { webExplorerService: this.webExplorerService }),
    };

    let resultRecord: LifeActivityRecord;
    let shareCandidate: string | undefined;
    let createdGoal = false;

    try {
      let executed;
      if (chosen.kind === "read_book") {
        executed = await executeReadBookActivity(activityDeps, {
          activityId,
          startedAt: phase1.nowIso,
          endedAt: () => this.now(),
          reason: decision.reason,
          bookPath: chosen.targetId!,
          progressList,
          dossiers,
          goals,
          signal: controller.signal,
          onCheckpoint: async (bookPath, charOffset) => {
            if (this.activeActivityMeta !== null) {
              this.activeActivityMeta.bookPath = bookPath;
              this.activeActivityMeta.charOffset = charOffset;
            }
          },
        });
      } else if (chosen.kind === "read_web") {
        const rawTarget = chosen.targetId ?? "";
        const targetKind: "feed" | "page" = rawTarget.startsWith("feed:")
          ? "feed"
          : "page";
        const targetUrl = rawTarget.startsWith("feed:")
          ? rawTarget.slice("feed:".length)
          : rawTarget.startsWith("page:")
            ? rawTarget.slice("page:".length)
            : rawTarget;
        this.lastWebTargetAttemptAt.set(
          `${targetKind}:${targetUrl}`,
          Date.parse(phase1.nowIso),
        );
        if (this.activeActivityMeta !== null) {
          this.activeActivityMeta.webTarget = `${targetKind}:${targetUrl}`;
        }
        executed = await executeReadWebActivity(activityDeps, {
          activityId,
          startedAt: phase1.nowIso,
          endedAt: () => this.now(),
          reason: decision.reason,
          targetKind,
          targetUrl,
          progressList,
          goals,
          signal: controller.signal,
          onCheckpoint: async (currentArticleUrl) => {
            if (this.activeActivityMeta !== null) {
              this.activeActivityMeta.webTarget = currentArticleUrl;
            }
          },
        });
      } else if (chosen.kind === "explore_topic") {
        const goal = goals.find((item) => item.id === chosen.goalId);
        const topic = goal?.title ?? chosen.targetLabel ?? "自主主题探索";
        const question = goal?.question ?? "";
        if (goal !== undefined) {
          this.lastTopicExploreAttemptAt.set(goal.id, Date.parse(phase1.nowIso));
        }
        const seedUrls = phase1.settings.webBookmarkUrls ?? [];
        const existingSettingsUrls = [
          ...(phase1.settings.webFeedUrls ?? []),
          ...(phase1.settings.webBookmarkUrls ?? []),
        ];
        const existingRecommendations = await this.loadSourceRecommendationsSafe();
        executed = await executeExploreTopicActivity(activityDeps, {
          activityId,
          startedAt: phase1.nowIso,
          endedAt: () => this.now(),
          reason: decision.reason,
          topic,
          question,
          ...(goal === undefined ? {} : { goalId: goal.id }),
          seedUrls,
          progressList,
          goals,
          existingSettingsUrls,
          existingRecommendations,
          signal: controller.signal,
          onCheckpoint: async (currentTarget) => {
            if (this.activeActivityMeta !== null) {
              this.activeActivityMeta.webTarget = currentTarget;
            }
          },
        });
      } else if (chosen.kind === "write_note" || chosen.kind === "write_diary") {
        executed = await executeWriteNoteOrDiaryActivity(activityDeps, {
          activityId,
          kind: chosen.kind,
          startedAt: phase1.nowIso,
          endedAt: () => this.now(),
          reason: decision.reason,
          state: phase1.state,
          goals,
          recentActivities,
          ...(chosen.goalId === undefined ? {} : { targetGoalId: chosen.goalId }),
          signal: controller.signal,
          onCheckpoint: async (goalId) => {
            if (this.activeActivityMeta !== null && goalId !== undefined) {
              this.activeActivityMeta.goalId = goalId;
            }
          },
        });
      } else if (chosen.kind === "organize_memory") {
        executed = await executeOrganizeMemoryActivity(activityDeps, {
          activityId,
          startedAt: phase1.nowIso,
          endedAt: () => this.now(),
          reason: decision.reason,
          autonomousApiEnabled: autonomousApiAllowed,
          signal: controller.signal,
        });
      } else {
        executed = executeRestActivity({
          activityId,
          startedAt: phase1.nowIso,
          endedAt: this.now(),
          reason: decision.reason,
        });
      }

      if (executed.updatedProgress !== undefined) {
        await this.lifeStore.saveReadingProgress(executed.updatedProgress);
      }
      if (executed.updatedDossiers !== undefined) {
        await this.saveDossiersSafe(executed.updatedDossiers);
      }
      if (executed.updatedGoals !== undefined) {
        await this.lifeStore.saveGoals(executed.updatedGoals);
      }
      if (
        executed.createdRecommendations !== undefined &&
        executed.createdRecommendations.length > 0
      ) {
        const createdRecs = executed.createdRecommendations;
        await this.runSerialized(async () => {
          const latest = await this.loadSourceRecommendationsSafe();
          await this.saveSourceRecommendationsSafe(
            mergeSourceRecommendations(latest, createdRecs),
          );
        });
      }
      createdGoal = executed.createdGoal !== undefined;
      resultRecord = executed.record;
      shareCandidate = executed.shareCandidate;
    } catch (error) {
      const endedAt = this.now();
      const interrupted =
        controller.signal.aborted || isAbortError(error);
      if (interrupted) {
        const interruptReason = this.activeInterruptReason ?? "shutdown";
        resultRecord = {
          schemaVersion: LIFE_SCHEMA_VERSION,
          id: activityId,
          kind: chosen.kind,
          status: "interrupted",
          startedAt: phase1.nowIso,
          endedAt,
          summary: `活动因 ${interruptReason} 中断，已保留现场检查点`,
          reason: decision.reason,
          usedApi: false,
          cognitionLevel: chosen.requiresApi ? "L3" : "L1",
          ...(chosen.goalId === undefined ? {} : { goalId: chosen.goalId }),
          outputFiles: [],
          evidenceIds: [],
          memoryIds: [],
          interruptedBy: interruptReason,
        };
      } else {
        this.onError(error);
        resultRecord = {
          schemaVersion: LIFE_SCHEMA_VERSION,
          id: activityId,
          kind: chosen.kind,
          status: "failed",
          startedAt: phase1.nowIso,
          endedAt,
          summary: `活动执行失败：${error instanceof Error ? error.message : String(error)}`,
          reason: decision.reason,
          usedApi: chosen.requiresApi,
          cognitionLevel: chosen.requiresApi ? "L3" : "L1",
          outputFiles: [],
          evidenceIds: [],
          memoryIds: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
    } finally {
      unregisterRun?.();
      this.activeController = null;
      this.activeActivityMeta = null;
      this.activeInterruptReason = null;
    }

    // 第 4 阶段：追加不可变活动记录，回写 LifeState 并按需发送轻分享。
    await this.lifeStore.appendActivity(resultRecord);
    if (resultRecord.status === "completed") {
      await this.lifeStore.clearCheckpoint().catch(() => undefined);
    }

    let shared = false;
    const finalState = await this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      const finishedAt = resultRecord.endedAt;
      let next = applyActivityOutcomeToState(current, {
        kind: resultRecord.kind,
        completed: resultRecord.status === "completed",
        nowIso: finishedAt,
        createdGoal,
      });

      if (
        resultRecord.status === "completed" &&
        shareCandidate !== undefined &&
        this.proactiveDelivery !== undefined &&
        !this.paused &&
        !this.inUserConversation
      ) {
        const check = canSendLightShare(
          next.shareState,
          this.cachedSettings,
          finishedAt,
        );
        const socialCheck =
          check.allowed && this.socialOutreachGate !== undefined
            ? await this.socialOutreachGate
                .evaluateOwnerShare(finishedAt)
                .catch(() => ({ allowed: true }))
            : { allowed: check.allowed };
        const ownerFocusedSuppress =
          check.allowed &&
          socialCheck.allowed &&
          environmentHint?.suppressLightShareWhenOwnerFocused === true &&
          environmentHint.userPresence === "focused";
        if (ownerFocusedSuppress) {
          await Promise.resolve(
            this.environmentObserver?.onShareDeferredForFocus?.(
              `检测到用户专注中，已暂缓主动轻分享：${shareCandidate.slice(0, 60)}`,
            ),
          ).catch((error: unknown) => this.onError(error));
        }
        if (check.allowed && socialCheck.allowed && !ownerFocusedSuppress) {
          try {
            await this.proactiveDelivery.deliver(shareCandidate);
            next = {
              ...next,
              shareState: recordLightShareSent(next.shareState, finishedAt),
            };
            await this.socialOutreachGate
              ?.recordOwnerShareSent(finishedAt, shareCandidate.slice(0, 80))
              .catch((error: unknown) => this.onError(error));
            shared = true;
          } catch (error) {
            // 轻分享渠道不可用不应影响主活动闭环完成。
            this.onError(error);
          }
        }
      }

      if (next.attention.activityId === activityId) {
        next = transitionAttention(next, {
          focus: this.paused
            ? "emergency_stop"
            : this.inUserConversation
              ? "user_conversation"
              : "idle_background",
          nowIso: finishedAt,
        });
      }

      await this.persistState(next);
      return next;
    });

    return {
      state: finalState,
      decision,
      activity: resultRecord,
      shared,
    };
  }

  /** 获取完整只读快照。 */
  async getSnapshot(): Promise<LifeSnapshot> {
    const state = await this.runSerialized(() => this.ensureInitializedLocked());
    const [goals, activities, checkpoint] = await Promise.all([
      this.lifeStore.loadGoals(),
      this.lifeStore.listActivities({ limit: 50 }),
      this.lifeStore.loadCheckpoint(),
    ]);
    return {
      running: this.running,
      paused: this.paused || (this.executionControl?.isPaused() ?? false),
      state,
      settings: this.cachedSettings,
      checkpoint,
      activeGoalsCount: goals.filter(
        (goal) => goal.status === "open" || goal.status === "in_progress",
      ).length,
      recentActivitiesCount: activities.length,
    };
  }

  /** 读取活动日志。 */
  async listActivities(
    options?: LifeActivityListOptions,
  ): Promise<readonly LifeActivityRecord[]> {
    return this.lifeStore.listActivities(options);
  }

  /** 读取全部因果链目标。 */
  async listGoals(): Promise<readonly LifeGoal[]> {
    return this.lifeStore.loadGoals();
  }

  /** 读取本地书籍阅读进度。 */
  async listReadingProgress(): Promise<readonly ReadingProgressEntry[]> {
    return this.lifeStore.loadReadingProgress();
  }

  /** 读取融合书目、进度与文学档案的完整书架列表。 */
  async listBookshelf(): Promise<BookshelfListResult> {
    await this.homeSpace.ensureLayout();
    const [books, progressList, dossiers] = await Promise.all([
      this.homeSpace.listBooks(),
      this.lifeStore.loadReadingProgress(),
      this.loadDossiersSafe(),
    ]);
    const progressMap = new Map(progressList.map((entry) => [entry.relativePath, entry]));
    const dossierMap = new Map(dossiers.map((entry) => [entry.relativePath, entry]));

    const items: BookshelfItemView[] = books.map((book) =>
      buildBookshelfItemView(
        book,
        progressMap.get(book.relativePath),
        dossierMap.get(book.relativePath),
      ),
    );
    items.sort(compareBookshelfItems);

    return {
      booksDir: this.homeSpace.getBooksDirectoryPath?.() ?? "home/Books",
      books: items,
    };
  }

  /** 安全导入本地电子书（支持本机路径 ≤ 30 MB 或 base64 轻量上传 ≤ 150 KB）。 */
  async importBook(input: ImportBookInput): Promise<BookshelfItemView> {
    if (!this.homeSpace.saveBookFile) {
      throw new Error("当前个人空间适配器不支持导入电子书");
    }

    const sourcePathRaw = input.sourcePath?.trim();
    const contentBase64 = input.contentBase64?.trim();
    const hasPath = Boolean(sourcePathRaw);
    const hasBase64 = Boolean(contentBase64);
    if (hasPath === hasBase64) {
      throw new Error("请提供 sourcePath（本地文件路径）或 fileName + contentBase64（小文件直传）之一");
    }

    let fileName: string;
    let data: Buffer;

    if (hasPath && sourcePathRaw) {
      const cleanedPath = stripSurroundingQuotes(sourcePathRaw);
      if (!isAbsolute(cleanedPath)) {
        throw new Error("请输入完整的绝对文件路径，例如 D:\\Books\\novel.epub");
      }
      const absPath = resolve(cleanedPath);
      assertSafeImportSourcePath(absPath);

      const info = await lstat(absPath).catch(() => null);
      if (!info) {
        throw new Error(`未找到文件：${absPath}`);
      }
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error("只允许导入普通本地文件，不支持目录或符号链接");
      }
      const realAbsPath = await realpath(absPath);
      assertSafeImportSourcePath(realAbsPath);
      fileName = basename(absPath);
      const format = resolveBookFormat(extname(fileName));
      const realFormat = resolveBookFormat(extname(basename(realAbsPath)));
      if (format === null || realFormat === null) {
        throw new Error("仅支持导入 .epub、.txt、.md 或 .markdown 电子书");
      }
      if (info.size === 0) {
        throw new Error("文件内容为空，无法导入");
      }
      if (info.size > MAX_BOOK_FILE_BYTES) {
        throw new Error(
          `电子书文件过大（最大支持 ${Math.round(MAX_BOOK_FILE_BYTES / 1024 / 1024)} MB），请先拆分或压缩后重试`,
        );
      }
      data = await readFile(realAbsPath);
    } else {
      const rawName = input.fileName?.trim() ?? "";
      if (!rawName) {
        throw new Error("直传电子书时必须提供 fileName");
      }
      const format = resolveBookFormat(extname(rawName));
      if (format === null) {
        throw new Error("仅支持导入 .epub、.txt、.md 或 .markdown 电子书");
      }
      fileName = basename(rawName.replaceAll("\\", "/"));
      if (CREDENTIAL_FILE_PATTERN.test(fileName)) {
        throw new Error("已拦截疑似凭据文件，不允许导入书架");
      }
      data = Buffer.from(contentBase64!, "base64");
      if (data.byteLength === 0) {
        throw new Error("上传的文件内容为空");
      }
      if (data.byteLength > MAX_INLINE_BOOK_UPLOAD_BYTES) {
        throw new Error(
          "当前界面直传仅支持 150 KB 以内的小文件；大文件请使用「本机路径导入」或直接放进 Books/ 目录后刷新",
        );
      }
    }

    const saved = await this.homeSpace.saveBookFile({ fileName, data });
    return buildBookshelfItemView(saved, undefined, undefined);
  }

  /** 更新书籍状态：设为优先在读、暂缓/继续或重置阅读进度与档案。 */
  async updateBookState(input: UpdateBookStateInput): Promise<BookshelfItemView> {
    return this.runSerialized(async () => {
      const relativePath = input.relativePath.trim().replaceAll("\\", "/");
      if (!relativePath) {
        throw new Error("relativePath 不能为空");
      }

      const books = await this.homeSpace.listBooks();
      const book = books.find((item) => item.relativePath === relativePath);
      if (!book) {
        throw new Error(`书架中未找到该书籍：${relativePath}`);
      }

      const nowIso = this.now();
      const [progressList, dossiers] = await Promise.all([
        this.lifeStore.loadReadingProgress(),
        this.loadDossiersSafe(),
      ]);

      let nextProgress = [...progressList];
      let nextDossiers = [...dossiers];
      const existingIdx = nextProgress.findIndex(
        (entry) => entry.relativePath === relativePath,
      );
      const existing = existingIdx >= 0 ? nextProgress[existingIdx] : undefined;

      if (input.priority === true) {
        // 设为优先在读时取消其他书的优先标记。
        nextProgress = nextProgress.map((entry) =>
          entry.relativePath === relativePath || !entry.priority
            ? entry
            : { ...entry, priority: false },
        );
      }

      let updatedEntry: ReadingProgressEntry = existing ?? {
        relativePath: book.relativePath,
        title: book.title,
        ...(book.author ? { author: book.author } : {}),
        ...(book.format ? { format: book.format } : {}),
        charOffset: 0,
        totalChars: 0,
        completed: false,
        chunksRead: 0,
        lastReadAt: nowIso,
        lastExcerptHash: "",
      };

      if (input.resetProgress === true) {
        updatedEntry = {
          relativePath: book.relativePath,
          title: book.title,
          ...(book.author ? { author: book.author } : {}),
          ...(book.format ? { format: book.format } : {}),
          charOffset: 0,
          totalChars: existing?.totalChars ?? 0,
          completed: false,
          chunksRead: 0,
          lastReadAt: nowIso,
          lastExcerptHash: "",
          currentChapter: null,
          ...(updatedEntry.priority !== undefined
            ? { priority: updatedEntry.priority }
            : {}),
          ...(updatedEntry.paused !== undefined ? { paused: updatedEntry.paused } : {}),
        };
        nextDossiers = nextDossiers.filter(
          (entry) => entry.relativePath !== relativePath,
        );
      }

      if (input.priority !== undefined) {
        updatedEntry = {
          ...updatedEntry,
          priority: input.priority,
          ...(input.priority ? { paused: false } : {}),
        };
      }
      if (input.paused !== undefined) {
        updatedEntry = {
          ...updatedEntry,
          paused: input.paused,
          ...(input.paused ? { priority: false } : {}),
        };
      }

      const updatedIdx = nextProgress.findIndex(
        (entry) => entry.relativePath === relativePath,
      );
      if (updatedIdx >= 0) {
        nextProgress[updatedIdx] = updatedEntry;
      } else {
        nextProgress.push(updatedEntry);
      }

      await this.lifeStore.saveReadingProgress(nextProgress);
      if (input.resetProgress === true) {
        await this.saveDossiersSafe(nextDossiers);
      }

      const matchingDossier = nextDossiers.find(
        (entry) => entry.relativePath === relativePath,
      );
      return buildBookshelfItemView(book, updatedEntry, matchingDossier);
    });
  }

  /** 立即阅读指定书籍（或当前优先/在读书籍）的一节。 */
  async readBookNow(
    input: { readonly relativePath?: string } = {},
  ): Promise<LifeTickResult> {
    const controller = new AbortController();
    const activityId = `life-${createDomainId()}`;

    // 在临界区内原子完成前置校验与槽位占位，防止双击或后台 tick 并发覆写。
    const slot = await this.runSerialized(async () => {
      const state = await this.ensureInitializedLocked();
      const nowIso = this.now();
      const isPaused = this.paused || (this.executionControl?.isPaused() ?? false);
      if (isPaused) {
        return { ok: false as const, state, skippedReason: "系统处于暂停状态" };
      }
      if (this.inUserConversation) {
        return { ok: false as const, state, skippedReason: "正在响应用户对话" };
      }
      if (this.activeController !== null) {
        return { ok: false as const, state, skippedReason: "已有在途自主活动" };
      }
      this.activeController = controller;
      this.activeInterruptReason = null;
      this.activeActivityMeta = { id: activityId, kind: "read_book" };
      return { ok: true as const, state, nowIso };
    });

    if (!slot.ok) {
      return {
        state: slot.state,
        shared: false,
        skippedReason: slot.skippedReason,
      };
    }

    const phase1 = { state: slot.state, nowIso: slot.nowIso };
    let unregisterRun: (() => void) | undefined;

    try {
      const [goals, progressList, dossiers, books] = await Promise.all([
        this.lifeStore.loadGoals(),
        this.lifeStore.loadReadingProgress(),
        this.loadDossiersSafe(),
        this.homeSpace.listBooks(),
      ]);
      if (books.length === 0) {
        return {
          state: phase1.state,
          shared: false,
          skippedReason: "书架还没有书籍，请先导入 .epub、.txt 或 .md",
        };
      }

      const progressMap = new Map(progressList.map((entry) => [entry.relativePath, entry]));
      let targetBook = input.relativePath
        ? books.find((item) => item.relativePath === input.relativePath!.trim().replaceAll("\\", "/"))
        : undefined;
      if (input.relativePath && !targetBook) {
        throw new Error(`书架中未找到该书籍：${input.relativePath}`);
      }
      if (!targetBook) {
        const unread = books.filter(
          (item) => !progressMap.get(item.relativePath)?.completed && !progressMap.get(item.relativePath)?.paused,
        );
        targetBook =
          unread.find((item) => progressMap.get(item.relativePath)?.priority) ??
          unread.find((item) => (progressMap.get(item.relativePath)?.charOffset ?? 0) > 0) ??
          unread[0];
      }
      if (!targetBook) {
        return {
          state: phase1.state,
          shared: false,
          skippedReason: "书架里的书都已读完或暂缓",
        };
      }
      if (progressMap.get(targetBook.relativePath)?.completed) {
        return {
          state: phase1.state,
          shared: false,
          skippedReason: `《${targetBook.title}》已经读完，如需重读请先重置进度`,
        };
      }

      unregisterRun = this.executionControl?.registerRun?.(controller);
      if (this.activeActivityMeta !== null) {
        this.activeActivityMeta.bookPath = targetBook.relativePath;
      }

      const reason = `手动触发阅读《${targetBook.title}》`;
      await this.runSerialized(async () => {
        const current = await this.ensureInitializedLocked();
        await this.persistState(
          transitionAttention(current, {
            focus: "active_autonomous_activity",
            activityId,
            activityKind: "read_book",
            focusDepth: 0.75,
            interruptible: true,
            note: reason,
            nowIso: phase1.nowIso,
          }),
        );
      });

      const activityDeps = {
        homeSpace: this.homeSpace,
        cognitionGateway: this.cognitionGateway,
        experienceService: this.experienceService,
        memoryService: this.memoryService,
        getIndividualId: async () =>
          (await this.individualReader.getSnapshot()).state.identity.individualId,
        ...(this.webExplorerService === undefined
          ? {}
          : { webExplorerService: this.webExplorerService }),
      };

      let resultRecord: LifeActivityRecord;
      let createdGoal = false;
      try {
        const executed = await executeReadBookActivity(activityDeps, {
          activityId,
          startedAt: phase1.nowIso,
          endedAt: () => this.now(),
          reason,
          bookPath: targetBook.relativePath,
          progressList,
          dossiers,
          goals,
          signal: controller.signal,
          manual: true,
          onCheckpoint: async (bookPath, charOffset) => {
            if (this.activeActivityMeta !== null) {
              this.activeActivityMeta.bookPath = bookPath;
              this.activeActivityMeta.charOffset = charOffset;
            }
          },
        });
        if (executed.updatedProgress !== undefined) {
          await this.lifeStore.saveReadingProgress(executed.updatedProgress);
        }
        if (executed.updatedDossiers !== undefined) {
          await this.saveDossiersSafe(executed.updatedDossiers);
        }
        if (executed.updatedGoals !== undefined) {
          await this.lifeStore.saveGoals(executed.updatedGoals);
        }
        createdGoal = executed.createdGoal !== undefined;
        resultRecord = executed.record;
      } catch (error) {
        const endedAt = this.now();
        const interrupted = controller.signal.aborted || isAbortError(error);
        resultRecord = interrupted
          ? {
              schemaVersion: LIFE_SCHEMA_VERSION,
              id: activityId,
              kind: "read_book",
              status: "interrupted",
              startedAt: phase1.nowIso,
              endedAt,
              summary: `活动因 ${this.activeInterruptReason ?? "shutdown"} 中断，已保留现场检查点`,
              reason,
              usedApi: false,
              cognitionLevel: "L3",
              outputFiles: [],
              evidenceIds: [],
              memoryIds: [],
              interruptedBy: this.activeInterruptReason ?? "shutdown",
            }
          : {
              schemaVersion: LIFE_SCHEMA_VERSION,
              id: activityId,
              kind: "read_book",
              status: "failed",
              startedAt: phase1.nowIso,
              endedAt,
              summary: `阅读失败：${error instanceof Error ? error.message : String(error)}`,
              reason,
              usedApi: true,
              cognitionLevel: "L3",
              outputFiles: [],
              evidenceIds: [],
              memoryIds: [],
              error: error instanceof Error ? error.message : String(error),
            };
      }

      await this.lifeStore.appendActivity(resultRecord);
      if (resultRecord.status === "completed") {
        await this.lifeStore.clearCheckpoint().catch(() => undefined);
      }

      const finalState = await this.runSerialized(async () => {
        const current = await this.ensureInitializedLocked();
        let next = applyActivityOutcomeToState(current, {
          kind: "read_book",
          completed: resultRecord.status === "completed",
          nowIso: resultRecord.endedAt,
          createdGoal,
        });
        if (next.attention.activityId === activityId) {
          next = transitionAttention(next, {
            focus: this.paused
              ? "emergency_stop"
              : this.inUserConversation
                ? "user_conversation"
                : "idle_background",
            nowIso: resultRecord.endedAt,
          });
        }
        await this.persistState(next);
        return next;
      });

      return {
        state: finalState,
        activity: resultRecord,
        shared: false,
        ...(resultRecord.status === "skipped"
          ? { skippedReason: resultRecord.reason }
          : {}),
      };
    } finally {
      unregisterRun?.();
      this.activeController = null;
      this.activeActivityMeta = null;
      this.activeInterruptReason = null;
    }
  }

  /** 手动立即围绕指定主题或开放疑问目标执行一次自主资料探索。 */
  async exploreTopicNow(
    input: ExploreTopicNowInput = {},
  ): Promise<LifeTickResult> {
    if (input.seedUrl !== undefined && input.seedUrl.trim() !== "") {
      if (!isSafeHttpUrl(input.seedUrl)) {
        throw new Error("seedUrl 必须是无内嵌凭据的 http/https 绝对地址");
      }
    }
    const controller = new AbortController();
    const activityId = `life-${createDomainId()}`;

    // 在临界区内原子完成前置校验与槽位占位，防止双击或后台 tick 并发覆写。
    const slot = await this.runSerialized(async () => {
      const state = await this.ensureInitializedLocked();
      const nowIso = this.now();
      const isPaused = this.paused || (this.executionControl?.isPaused() ?? false);
      if (isPaused) {
        return { ok: false as const, state, skippedReason: "系统处于暂停状态" };
      }
      if (this.inUserConversation) {
        return { ok: false as const, state, skippedReason: "正在响应用户对话" };
      }
      if (this.activeController !== null) {
        return { ok: false as const, state, skippedReason: "已有在途自主活动" };
      }
      this.activeController = controller;
      this.activeInterruptReason = null;
      this.activeActivityMeta = {
        id: activityId,
        kind: "explore_topic",
        ...(input.goalId === undefined ? {} : { goalId: input.goalId }),
      };
      return { ok: true as const, state, nowIso };
    });

    if (!slot.ok) {
      return {
        state: slot.state,
        shared: false,
        skippedReason: slot.skippedReason,
      };
    }

    const phase1 = { state: slot.state, nowIso: slot.nowIso };
    let unregisterRun: (() => void) | undefined;

    try {
      if (this.webExplorerService === undefined) {
        return {
          state: phase1.state,
          shared: false,
          skippedReason: "未接入网页探索服务",
        };
      }

      const [goals, progressList, existingRecommendations] = await Promise.all([
        this.lifeStore.loadGoals(),
        this.lifeStore.loadReadingProgress(),
        this.loadSourceRecommendationsSafe(),
      ]);

      const requestedGoal = input.goalId
        ? goals.find((item) => item.id === input.goalId!.trim())
        : undefined;
      if (input.goalId && !requestedGoal) {
        throw new Error(`未找到指定的探索目标：${input.goalId}`);
      }
      const fallbackGoal =
        requestedGoal ??
        (!input.topic?.trim() && !input.question?.trim()
          ? goals.find((item) => item.status === "open" || item.status === "in_progress")
          : undefined);

      const topic = input.topic?.trim() || fallbackGoal?.title || "";
      const question = input.question?.trim() || fallbackGoal?.question || "";
      if (!topic && !question) {
        return {
          state: phase1.state,
          shared: false,
          skippedReason: "请指定探索主题或先建立一个待求证疑问目标",
        };
      }

      const seedUrls = input.seedUrl?.trim()
        ? [input.seedUrl.trim(), ...(this.cachedSettings.webBookmarkUrls ?? [])]
        : (this.cachedSettings.webBookmarkUrls ?? []);

      unregisterRun = this.executionControl?.registerRun?.(controller);
      const reason = `手动触发主题探索「${topic || question.slice(0, 24)}」`;
      await this.runSerialized(async () => {
        const current = await this.ensureInitializedLocked();
        await this.persistState(
          transitionAttention(current, {
            focus: "active_autonomous_activity",
            activityId,
            activityKind: "explore_topic",
            focusDepth: 0.75,
            interruptible: true,
            note: reason,
            nowIso: phase1.nowIso,
          }),
        );
      });

      const activityDeps = {
        homeSpace: this.homeSpace,
        cognitionGateway: this.cognitionGateway,
        experienceService: this.experienceService,
        memoryService: this.memoryService,
        getIndividualId: async () =>
          (await this.individualReader.getSnapshot()).state.identity.individualId,
        webExplorerService: this.webExplorerService,
      };

      let resultRecord: LifeActivityRecord;
      let createdGoal = false;
      try {
        const executed = await executeExploreTopicActivity(activityDeps, {
          activityId,
          startedAt: phase1.nowIso,
          endedAt: () => this.now(),
          reason,
          topic: topic || question.slice(0, 32),
          question,
          ...(fallbackGoal === undefined ? {} : { goalId: fallbackGoal.id }),
          seedUrls,
          progressList,
          goals,
          existingSettingsUrls: [
            ...(this.cachedSettings.webFeedUrls ?? []),
            ...(this.cachedSettings.webBookmarkUrls ?? []),
          ],
          existingRecommendations,
          signal: controller.signal,
          manual: true,
          onCheckpoint: async (currentTarget) => {
            if (this.activeActivityMeta !== null) {
              this.activeActivityMeta.webTarget = currentTarget;
            }
          },
        });
        if (executed.updatedProgress !== undefined) {
          await this.lifeStore.saveReadingProgress(executed.updatedProgress);
        }
        if (executed.updatedGoals !== undefined) {
          await this.lifeStore.saveGoals(executed.updatedGoals);
        }
        if (
          executed.createdRecommendations !== undefined &&
          executed.createdRecommendations.length > 0
        ) {
          const createdRecs = executed.createdRecommendations;
          await this.runSerialized(async () => {
            const latest = await this.loadSourceRecommendationsSafe();
            await this.saveSourceRecommendationsSafe(
              mergeSourceRecommendations(latest, createdRecs),
            );
          });
        }
        createdGoal = executed.createdGoal !== undefined;
        resultRecord = executed.record;
      } catch (error) {
        const endedAt = this.now();
        const interrupted = controller.signal.aborted || isAbortError(error);
        resultRecord = interrupted
          ? {
              schemaVersion: LIFE_SCHEMA_VERSION,
              id: activityId,
              kind: "explore_topic",
              status: "interrupted",
              startedAt: phase1.nowIso,
              endedAt,
              summary: `活动因 ${this.activeInterruptReason ?? "shutdown"} 中断，已保留现场检查点`,
              reason,
              usedApi: false,
              cognitionLevel: "L3",
              ...(fallbackGoal === undefined ? {} : { goalId: fallbackGoal.id }),
              outputFiles: [],
              evidenceIds: [],
              memoryIds: [],
              interruptedBy: this.activeInterruptReason ?? "shutdown",
            }
          : {
              schemaVersion: LIFE_SCHEMA_VERSION,
              id: activityId,
              kind: "explore_topic",
              status: "failed",
              startedAt: phase1.nowIso,
              endedAt,
              summary: `主题探索失败：${error instanceof Error ? error.message : String(error)}`,
              reason,
              usedApi: true,
              cognitionLevel: "L3",
              ...(fallbackGoal === undefined ? {} : { goalId: fallbackGoal.id }),
              outputFiles: [],
              evidenceIds: [],
              memoryIds: [],
              error: error instanceof Error ? error.message : String(error),
            };
      }

      await this.lifeStore.appendActivity(resultRecord);
      if (resultRecord.status === "completed") {
        await this.lifeStore.clearCheckpoint().catch(() => undefined);
      }

      const finalState = await this.runSerialized(async () => {
        const current = await this.ensureInitializedLocked();
        let next = applyActivityOutcomeToState(current, {
          kind: "explore_topic",
          completed: resultRecord.status === "completed",
          nowIso: resultRecord.endedAt,
          createdGoal,
        });
        if (next.attention.activityId === activityId) {
          next = transitionAttention(next, {
            focus: this.paused
              ? "emergency_stop"
              : this.inUserConversation
                ? "user_conversation"
                : "idle_background",
            nowIso: resultRecord.endedAt,
          });
        }
        await this.persistState(next);
        return next;
      });

      return {
        state: finalState,
        activity: resultRecord,
        shared: false,
        ...(resultRecord.status === "skipped"
          ? { skippedReason: resultRecord.reason }
          : {}),
      };
    } finally {
      unregisterRun?.();
      this.activeController = null;
      this.activeActivityMeta = null;
      this.activeInterruptReason = null;
    }
  }

  /** 列出自主探索发现的候选资料源推荐（pending 排在前面，其次按更新时间倒序）。 */
  async listSourceRecommendations(
    options: { readonly status?: SourceRecommendationStatus } = {},
  ): Promise<readonly SourceRecommendation[]> {
    const all = await this.loadSourceRecommendationsSafe();
    const filtered =
      options.status === undefined
        ? all
        : all.filter((item) => item.status === options.status);
    return [...filtered].sort((a, b) => {
      const aPending = a.status === "pending" ? 0 : 1;
      const bPending = b.status === "pending" ? 0 : 1;
      if (aPending !== bPending) return aPending - bPending;
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
  }

  /** 对待确认的候选资料源执行用户审批（批准后才写入常驻订阅源或待读网页）。 */
  async decideSourceRecommendation(
    input: DecideSourceRecommendationInput,
  ): Promise<DecideSourceRecommendationResult> {
    return this.runSerialized(async () => {
      await this.ensureInitializedLocked();
      const targetId = input.id.trim();
      if (!targetId) {
        throw new Error("候选资料源 ID 不能为空");
      }
      const list = await this.loadSourceRecommendationsSafe();
      const index = list.findIndex((item) => item.id === targetId);
      if (index < 0) {
        throw new Error(`未找到候选资料源记录：${targetId}`);
      }
      const currentEntry = list[index]!;
      const nowIso = this.now();
      const updatedEntry = applySourceRecommendationDecision(currentEntry, {
        decision: input.decision,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.note === undefined ? {} : { note: input.note }),
        nowIso,
      });

      let nextSettings = this.cachedSettings;
      let addedToList: RecommendedSourceKind | null = null;
      if (input.decision === "approve") {
        const targetKind = updatedEntry.kind;
        const canonicalUrl = normalizeRecommendationUrl(updatedEntry.url);
        const existingList =
          targetKind === "feed"
            ? (this.cachedSettings.webFeedUrls ?? [])
            : (this.cachedSettings.webBookmarkUrls ?? []);
        const alreadyPresent = existingList.some((raw) => {
          try {
            return normalizeRecommendationUrl(raw) === canonicalUrl;
          } catch {
            return raw.trim() === updatedEntry.url.trim();
          }
        });
        if (!alreadyPresent) {
          const patch =
            targetKind === "feed"
              ? { webFeedUrls: [...existingList, updatedEntry.url] }
              : { webBookmarkUrls: [...existingList, updatedEntry.url] };
          nextSettings = mergeLifeSettings(this.cachedSettings, patch);
          await this.lifeStore.saveSettings(nextSettings);
          this.cachedSettings = nextSettings;
        }
        addedToList = targetKind;
      }

      const nextList = [...list];
      nextList[index] = updatedEntry;
      await this.saveSourceRecommendationsSafe(nextList);

      return {
        recommendation: updatedEntry,
        settings: nextSettings,
        addedToList,
      };
    });
  }

  /** 浏览个人空间 `<dataDir>/home/`。 */
  async listHomeSpace(
    subdir?: HomeSubdirectory,
  ): Promise<readonly HomeFileEntry[]> {
    return this.homeSpace.listDirectory(subdir);
  }

  /** 只读预览 `<dataDir>/home/` 内的单个文件，严格复用沙盒路径校验。 */
  async readHomeFile(
    relativePath: string,
    maxChars = DEFAULT_HOME_READ_MAX_CHARS,
  ): Promise<HomeFileReadResult> {
    const normalized = relativePath.trim().replace(/\\/gu, "/");
    if (!normalized) {
      throw new Error("relativePath 必须是非空字符串");
    }

    const entries = await this.homeSpace.listDirectory();
    const entry = entries.find((item) => item.relativePath === normalized);
    if (entry === undefined) {
      // 未在清单内时仍经由 homeSpace.readTextFile 触发标准沙盒路径/逃逸校验与可读错误。
      await this.homeSpace.readTextFile(normalized, 1);
      throw new Error(`未找到个人空间文件：${normalized}`);
    }

    const ext = extname(entry.name).toLowerCase();
    if (!PREVIEWABLE_HOME_EXTENSIONS.has(ext)) {
      return {
        relativePath: entry.relativePath,
        subdir: entry.subdir,
        name: entry.name,
        size: entry.size,
        modifiedAt: entry.modifiedAt,
        previewable: false,
        content: "",
        truncated: false,
        reason: "当前文件为非文本格式，仅展示元信息。",
      };
    }

    const safeLimit = Math.min(
      MAX_HOME_READ_MAX_CHARS,
      Math.max(
        MIN_HOME_READ_MAX_CHARS,
        Number.isFinite(maxChars)
          ? Math.floor(maxChars)
          : DEFAULT_HOME_READ_MAX_CHARS,
      ),
    );
    const raw = await this.homeSpace.readTextFile(
      entry.relativePath,
      safeLimit + 1,
    );
    const truncated = raw.length > safeLimit;

    return {
      relativePath: entry.relativePath,
      subdir: entry.subdir,
      name: entry.name,
      size: entry.size,
      modifiedAt: entry.modifiedAt,
      previewable: true,
      content: truncated ? raw.slice(0, safeLimit) : raw,
      truncated,
    };
  }

  /** 校验并更新 LifeSettings，动态调整定时器。 */
  async updateSettings(patch: UpdateLifeSettingsInput): Promise<LifeSettings> {
    const updated = await this.runSerialized(async () => {
      await this.ensureInitializedLocked();
      const next = mergeLifeSettings(this.cachedSettings, patch);
      await this.lifeStore.saveSettings(next);
      this.cachedSettings = next;
      return next;
    });
    if (this.running) {
      this.restartTimers();
    }
    return updated;
  }

  /**
   * 统一门禁下的环境/感知类主动轻通知投递（如桌面绑定窗口变化通知）。
   *
   * 依次校验：急停、用户实时对话、投递通道、免打扰时段、人际外联门禁、用户专注免打扰。
   * 任何异常均捕获返回 `{ delivered: false, reason }`，绝不影响调用方主流程。
   */
  async tryDeliverAmbientNotice(input: {
    readonly text: string;
    readonly summary?: string;
    readonly nowIso?: string;
  }): Promise<{ readonly delivered: boolean; readonly reason?: string }> {
    const text = input.text.trim();
    if (!text) {
      return { delivered: false, reason: "通知正文为空" };
    }
    if (this.paused || (this.executionControl?.isPaused() ?? false)) {
      return { delivered: false, reason: "系统处于急停暂停状态" };
    }
    if (this.inUserConversation) {
      return { delivered: false, reason: "正在响应用户实时对话" };
    }
    if (this.proactiveDelivery === undefined) {
      return { delivered: false, reason: "未配置主动投递渠道" };
    }

    const nowIso = input.nowIso ?? this.now();
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(nowMs)) {
      return { delivered: false, reason: "通知时间戳无效" };
    }

    const settings = await this.runSerialized(async () => {
      await this.ensureInitializedLocked();
      return this.cachedSettings;
    }).catch(() => this.cachedSettings);

    const localHour = new Date(nowMs).getHours();
    if (isInDndWindow(localHour, settings.dndStartHour, settings.dndEndHour)) {
      return { delivered: false, reason: "当前处于免打扰时段" };
    }

    if (this.socialOutreachGate !== undefined) {
      const socialCheck = await this.socialOutreachGate
        .evaluateOwnerShare(nowIso)
        .catch(() => ({ allowed: true } as { readonly allowed: boolean; readonly reason?: string }));
      if (!socialCheck.allowed) {
        return {
          delivered: false,
          reason: socialCheck.reason ?? "人际外联门禁已暂缓",
        };
      }
    }

    const environmentHint = await this.environmentObserver
      ?.getDecisionHint()
      .catch(() => undefined);
    if (
      environmentHint?.suppressLightShareWhenOwnerFocused === true &&
      environmentHint.userPresence === "focused"
    ) {
      const summary = input.summary ?? text.slice(0, 60);
      await Promise.resolve(
        this.environmentObserver?.onShareDeferredForFocus?.(
          `检测到用户专注中，已暂缓主动轻通知：${summary}`,
        ),
      ).catch((error: unknown) => this.onError(error));
      return { delivered: false, reason: "用户当前处于专注状态" };
    }

    try {
      await this.proactiveDelivery.deliver(text);
      await this.socialOutreachGate
        ?.recordOwnerShareSent(nowIso, input.summary ?? text.slice(0, 80))
        .catch((error: unknown) => this.onError(error));
      return { delivered: true };
    } catch (error) {
      this.onError(error);
      return {
        delivered: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** 生成供 PromptAssembler 注入的只读近期真实生活上下文。 */
  async getPromptContext(): Promise<LifePromptContext | undefined> {
    if (!this.initialized && (await this.lifeStore.loadState()) === null) {
      return undefined;
    }
    const state = await this.runSerialized(() => this.ensureInitializedLocked());
    const nowIso = this.now();
    const sinceIso = new Date(
      Date.parse(nowIso) - PROMPT_ACTIVITY_WINDOW_MS,
    ).toISOString();
    const [activities, goals, progressList, dossiers] = await Promise.all([
      this.lifeStore.listActivities({ since: sinceIso, limit: 20 }),
      this.lifeStore.loadGoals(),
      this.lifeStore.loadReadingProgress(),
      this.loadDossiersSafe(),
    ]);

    const completed = activities
      .filter((item) => item.status === "completed")
      .slice(-10)
      .map((item) => ({
        endedAt: item.endedAt,
        kind: item.kind,
        summary: item.summary,
        outputFiles: item.outputFiles,
      }));
    const openGoals = goals
      .filter((goal) => goal.status === "open" || goal.status === "in_progress")
      .slice(0, 5)
      .map((goal) => ({
        title: goal.title,
        question: goal.question,
        status: goal.status,
      }));

    const dossierMap = new Map(dossiers.map((item) => [item.relativePath, item]));
    const readingEntries = progressList.filter(
      (entry) => !entry.relativePath.startsWith("web:") && entry.chunksRead > 0,
    );
    const activeBook = [...readingEntries]
      .filter((entry) => !entry.completed)
      .sort((a, b) => {
        if (Boolean(a.priority) !== Boolean(b.priority)) return a.priority ? -1 : 1;
        return Date.parse(b.lastReadAt) - Date.parse(a.lastReadAt);
      })[0];
    const finishedBook = [...readingEntries]
      .filter((entry) => entry.completed)
      .sort((a, b) => Date.parse(b.lastReadAt) - Date.parse(a.lastReadAt))[0];
    const pickedBooks = [activeBook, finishedBook].filter(
      (item): item is ReadingProgressEntry => item !== undefined,
    );
    const readingBooks = pickedBooks.map((entry) => {
      const dossier = dossierMap.get(entry.relativePath);
      const lastQuote = dossier?.favoriteQuotes.at(-1);
      const chars = dossier?.characters
        .slice(0, 5)
        .map((c) => `${c.name}（${c.note}）`)
        .join("；");
      return {
        title: entry.title,
        ...(entry.author ? { author: entry.author } : {}),
        progressPercent: computeReadingPercent(
          entry.charOffset,
          entry.totalChars,
          entry.completed,
        ),
        completed: entry.completed,
        ...(entry.currentChapter ? { currentChapter: entry.currentChapter } : {}),
        ...(dossier?.runningSummary
          ? { runningSummary: dossier.runningSummary.slice(0, 260) }
          : {}),
        ...(chars ? { charactersSummary: chars } : {}),
        ...(lastQuote ? { recentQuote: lastQuote.quote.slice(0, 120) } : {}),
      };
    });

    const recentExplorations = activities
      .filter((item) => item.status === "completed" && item.kind === "explore_topic")
      .slice(-3)
      .map((item) => ({
        endedAt: item.endedAt,
        summary: item.summary,
        outputFiles: item.outputFiles,
      }));

    return {
      mood: state.mood.current,
      energy: state.energy,
      attentionFocus: state.attention.focus,
      openGoals,
      recentActivities: completed,
      ...(readingBooks.length > 0 ? { readingBooks } : {}),
      ...(recentExplorations.length > 0 ? { recentExplorations } : {}),
    };
  }

  private async loadDossiersSafe(): Promise<readonly BookReadingDossier[]> {
    if (!this.lifeStore.loadBookDossiers) return [];
    return this.lifeStore.loadBookDossiers();
  }

  private async saveDossiersSafe(
    dossiers: readonly BookReadingDossier[],
  ): Promise<void> {
    if (!this.lifeStore.saveBookDossiers) return;
    await this.lifeStore.saveBookDossiers(dossiers);
  }

  private async loadSourceRecommendationsSafe(): Promise<
    readonly SourceRecommendation[]
  > {
    if (!this.lifeStore.loadSourceRecommendations) return [];
    return this.lifeStore.loadSourceRecommendations();
  }

  private async saveSourceRecommendationsSafe(
    items: readonly SourceRecommendation[],
  ): Promise<void> {
    if (!this.lifeStore.saveSourceRecommendations) return;
    await this.lifeStore.saveSourceRecommendations(items);
  }

  /** 幂等初始化 `<dataDir>/home/`、`settings.json` 与 `state.json`。 */
  private async ensureInitializedLocked(): Promise<LifeState> {
    await this.homeSpace.ensureLayout();
    const storedSettings = await this.lifeStore.loadSettings();
    if (storedSettings !== null) {
      this.cachedSettings = storedSettings;
    } else {
      this.cachedSettings = createDefaultLifeSettings();
      await this.lifeStore.saveSettings(this.cachedSettings);
    }

    const storedState = await this.lifeStore.loadState();
    if (storedState !== null) {
      this.initialized = true;
      return storedState;
    }

    const fresh = createInitialLifeState(this.now());
    await this.persistState(fresh);
    this.initialized = true;
    return fresh;
  }

  /** 持久化最新 LifeState 并安全通知只读监听者。 */
  private async persistState(state: LifeState): Promise<void> {
    await this.lifeStore.saveState(state);
    if (this.onStateChanged) {
      try {
        this.onStateChanged(state);
      } catch {
        // 表达层等外围订阅者异常不得影响 LifeState 持久化。
      }
    }
  }

  private async abortActiveActivity(
    reason: LifeInterruptionReason,
    note: string,
  ): Promise<number> {
    const controller = this.activeController;
    if (controller === null || controller.signal.aborted) {
      return 0;
    }

    this.activeInterruptReason = reason;
    const meta = this.activeActivityMeta;
    const checkpoint: LifeCheckpoint = {
      schemaVersion: LIFE_SCHEMA_VERSION,
      savedAt: this.now(),
      reason,
      ...(meta === null
        ? {}
        : {
            activityId: meta.id,
            activityKind: meta.kind,
            ...(meta.goalId === undefined ? {} : { goalId: meta.goalId }),
            ...(meta.bookPath === undefined ? {} : { bookPath: meta.bookPath }),
            ...(meta.charOffset === undefined
              ? {}
              : { charOffset: meta.charOffset }),
          }),
      note:
        meta?.webTarget !== undefined ? `${note}（网页目标：${meta.webTarget}）` : note,
    };

    try {
      await this.lifeStore.saveCheckpoint(checkpoint);
    } catch (error) {
      this.onError(error);
    }

    controller.abort(reason);
    return 1;
  }

  private async readPersonalitySafely() {
    try {
      return (await this.individualReader.getSnapshot()).state.personality
        .current;
    } catch {
      return undefined;
    }
  }

  private restartTimers(): void {
    this.stopTimers();
    if (!this.running) return;

    const tickMs = Math.max(5_000, this.cachedSettings.tickIntervalMs);
    this.tickTimer = setInterval(() => {
      void this.tick({ allowActivity: false }).catch((error) => this.onError(error));
    }, tickMs);
    this.tickTimer.unref?.();

    const decisionMs = Math.max(30_000, this.cachedSettings.decisionIntervalMs);
    this.decisionTimer = setInterval(() => {
      void this.tick({ allowActivity: true }).catch((error) => this.onError(error));
    }, decisionMs);
    this.decisionTimer.unref?.();
  }

  private stopTimers(): void {
    if (this.tickTimer !== undefined) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
    if (this.decisionTimer !== undefined) {
      clearInterval(this.decisionTimer);
      this.decisionTimer = undefined;
    }
  }

  private runSerialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function computeElapsedMs(previousIso: string, nowIso: string): number {
  const prevMs = Date.parse(previousIso);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(prevMs) || !Number.isFinite(nowMs)) {
    return 0;
  }
  return Math.max(0, nowMs - prevMs);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function stripSurroundingQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function assertSafeImportSourcePath(absPath: string): void {
  const fileName = basename(absPath);
  if (CREDENTIAL_FILE_PATTERN.test(fileName)) {
    throw new Error("已拦截疑似凭据或密钥文件，不允许导入书架");
  }
  if (SENSITIVE_PATH_PATTERNS.some((pattern) => pattern.test(absPath))) {
    throw new Error("不允许从系统核心目录导入文件");
  }
  const hardBlock = assessHardBlockAction(`读取并导入 ${absPath}`);
  if (hardBlock !== null) {
    throw new Error(hardBlock.reason);
  }
}

function buildBookshelfItemView(
  book: {
    readonly relativePath: string;
    readonly title: string;
    readonly author?: string;
    readonly format?: BookFormat;
    readonly size: number;
    readonly modifiedAt: string;
  },
  progress: ReadingProgressEntry | undefined,
  dossier: BookReadingDossier | undefined,
): BookshelfItemView {
  const inferredFormat =
    progress?.format ??
    book.format ??
    resolveBookFormat(extname(book.relativePath)) ??
    "txt";
  const charOffset = progress?.charOffset ?? 0;
  const totalChars = progress?.totalChars ?? 0;
  const completed = progress?.completed ?? false;
  const author = progress?.author ?? dossier?.author ?? book.author;
  const reviewWorkPath = progress?.reviewWorkPath ?? dossier?.reviewWorkPath;

  return {
    relativePath: book.relativePath,
    title: progress?.title ?? dossier?.title ?? book.title,
    ...(author ? { author } : {}),
    format: inferredFormat,
    size: book.size,
    modifiedAt: book.modifiedAt,
    charOffset,
    totalChars,
    progressPercent: computeReadingPercent(charOffset, totalChars, completed),
    currentChapter: progress?.currentChapter ?? dossier?.lastChapter ?? null,
    ...(progress?.chapterIndex !== undefined
      ? { chapterIndex: progress.chapterIndex }
      : {}),
    ...(progress?.totalChapters !== undefined
      ? { totalChapters: progress.totalChapters }
      : {}),
    chunksRead: progress?.chunksRead ?? dossier?.chunksRead ?? 0,
    completed,
    priority: progress?.priority === true,
    paused: progress?.paused === true,
    ...(progress?.lastReadAt ? { lastReadAt: progress.lastReadAt } : {}),
    ...(progress?.lastNotePath ? { lastNotePath: progress.lastNotePath } : {}),
    ...(progress?.dossierPath ? { dossierPath: progress.dossierPath } : {}),
    ...(progress?.quotesPath ? { quotesPath: progress.quotesPath } : {}),
    ...(reviewWorkPath ? { reviewWorkPath } : {}),
    ...(dossier?.runningSummary ? { runningSummary: dossier.runningSummary } : {}),
    charactersCount: dossier?.characters.length ?? 0,
    themesCount: dossier?.themes.length ?? 0,
    quotesCount: dossier?.favoriteQuotes.length ?? 0,
  };
}

function compareBookshelfItems(
  a: BookshelfItemView,
  b: BookshelfItemView,
): number {
  if (a.priority !== b.priority) return a.priority ? -1 : 1;
  const rank = (item: BookshelfItemView): number => {
    if (item.paused) return 3;
    if (item.completed) return 2;
    if (item.chunksRead > 0 || item.charOffset > 0) return 0;
    return 1;
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (a.lastReadAt && b.lastReadAt && a.lastReadAt !== b.lastReadAt) {
    return Date.parse(b.lastReadAt) - Date.parse(a.lastReadAt);
  }
  return a.title.localeCompare(b.title);
}
