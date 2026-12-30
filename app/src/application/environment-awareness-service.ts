/**
 * Stage 5.4：环境感知与主客体隔离应用服务（WorldState 唯一权威聚合器）。
 *
 * 职责：
 * 1. 聚合采集器状态、活动分析与 Kotana 自身生命状态，形成严格双栏分离的 `WorldStateSnapshot`；
 * 2. 采集不可用或无数据时，状态严格保持 `unknown`，绝不猜测或编造；
 * 3. 为 `PromptAssembler` 提供主客体分离的环境提示上下文；
 * 4. 为 `LifeEngineService` 提供专注免打扰与 L1 效用环境提示；
 * 5. 记录主客体隔离、专注暂缓分享与环境刷新的不可变审计日志。
 */
import { createDomainId } from "../domain/identity.js";
import {
  ENVIRONMENT_SCHEMA_VERSION,
  EnvironmentDomainError,
  classifyDayPart,
  createDefaultEnvironmentSettings,
  createUnknownOwnerActivityObservation,
  deriveOwnerActivityObservation,
  type CollectorWorldSummary,
  type EnvironmentSettings,
  type SelfActivityObservation,
  type SubjectIsolationAuditKind,
  type SubjectIsolationAuditRecord,
  type SubjectIsolationStats,
  type WorldStateSnapshot,
} from "../domain/environment.js";
import type { EnvironmentDecisionHint } from "../domain/life-decision.js";
import type { ActivityCollector } from "../ports/activity-collector.js";
import type {
  EnvironmentAuditListOptions,
  EnvironmentStore,
} from "../ports/environment-store.js";
import type { ActivityContextService } from "./activity-context-service.js";
import type { EnvironmentPromptContext } from "./prompt-assembler.js";

/** 更新环境感知设置的输入。 */
export interface UpdateEnvironmentSettingsInput {
  readonly enabled?: boolean;
  readonly injectToPrompt?: boolean;
  readonly suppressLightShareWhenOwnerFocused?: boolean;
  readonly focusThresholdMs?: number;
}

/** 构造 EnvironmentAwarenessService 的选项（构造阶段零 I/O）。 */
export interface EnvironmentAwarenessServiceOptions {
  readonly store: EnvironmentStore;
  readonly activityCollector?: Pick<ActivityCollector, "status">;
  readonly activityContext?: Pick<
    ActivityContextService,
    "getDigest" | "getLatestReport"
  >;
  readonly lifeSnapshotReader?: () => Promise<{
    readonly attentionFocus: string;
    readonly activeActivityKind: string | null;
    readonly recentCompletedCount: number;
    readonly recentSummaries: readonly string[];
  }>;
  readonly now?: () => string;
  readonly onError?: (error: unknown) => void;
}

/** 供 LifeEngine 使用的决策与轻分享专注保护提示。 */
export interface LifeEnvironmentDecisionHint extends EnvironmentDecisionHint {
  readonly suppressLightShareWhenOwnerFocused: boolean;
}

/** 环境感知与主客体隔离服务。 */
export class EnvironmentAwarenessService {
  private readonly store: EnvironmentStore;
  private readonly activityCollector:
    | Pick<ActivityCollector, "status">
    | undefined;
  private readonly activityContext:
    | Pick<ActivityContextService, "getDigest" | "getLatestReport">
    | undefined;
  private readonly lifeSnapshotReader:
    | EnvironmentAwarenessServiceOptions["lifeSnapshotReader"]
    | undefined;
  private readonly now: () => string;
  private readonly onError: (error: unknown) => void;

  private totalOwnerObservations = 0;
  private preventedSelfContaminations = 0;
  private deferredSharesDueToFocus = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: EnvironmentAwarenessServiceOptions) {
    this.store = options.store;
    this.activityCollector = options.activityCollector;
    this.activityContext = options.activityContext;
    this.lifeSnapshotReader = options.lifeSnapshotReader;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onError = options.onError ?? (() => undefined);
  }

  /** 读取当前环境感知设置。 */
  async getSettings(): Promise<EnvironmentSettings> {
    const saved = await this.store.loadSettings();
    return saved ?? createDefaultEnvironmentSettings(this.now());
  }

  /** 更新环境感知设置并记录审计。 */
  async updateSettings(
    patch: UpdateEnvironmentSettingsInput,
  ): Promise<EnvironmentSettings> {
    return this.runSerialized(async () => {
      const nowIso = this.now();
      const current =
        (await this.store.loadSettings()) ??
        createDefaultEnvironmentSettings(nowIso);
      const focusThresholdMs =
        patch.focusThresholdMs !== undefined
          ? patch.focusThresholdMs
          : current.focusThresholdMs;

      if (!Number.isFinite(focusThresholdMs) || focusThresholdMs < 60_000) {
        throw new EnvironmentDomainError(
          "INVALID_INPUT",
          "专注时长阈值不能少于 60000 毫秒（1 分钟）",
        );
      }

      const next: EnvironmentSettings = {
        schemaVersion: ENVIRONMENT_SCHEMA_VERSION,
        enabled: patch.enabled ?? current.enabled,
        injectToPrompt: patch.injectToPrompt ?? current.injectToPrompt,
        suppressLightShareWhenOwnerFocused:
          patch.suppressLightShareWhenOwnerFocused ??
          current.suppressLightShareWhenOwnerFocused,
        focusThresholdMs: Math.round(focusThresholdMs),
        updatedAt: nowIso,
      };
      await this.store.saveSettings(next);
      await this.appendAuditLocked({
        kind: "settings.updated",
        actor: "environment",
        summary: "更新环境感知与主客体隔离设置",
        detail: {
          enabled: next.enabled,
          injectToPrompt: next.injectToPrompt,
          suppressLightShareWhenOwnerFocused:
            next.suppressLightShareWhenOwnerFocused,
          focusThresholdMs: next.focusThresholdMs,
        },
        at: nowIso,
      });
      return next;
    });
  }

  /** 查询主客体隔离审计记录。 */
  async listAudits(
    options: EnvironmentAuditListOptions = {},
  ): Promise<readonly SubjectIsolationAuditRecord[]> {
    return this.store.listAudits(options);
  }

  /** 获取当前完整的 WorldState 双栏快照（任何外部采集失败只记 unknown，绝不抛错）。 */
  async observe(
    options: { readonly forceRefresh?: boolean } = {},
  ): Promise<WorldStateSnapshot> {
    const nowIso = this.now();
    const timezone = resolveTimezone();
    const dayPart = classifyDayPart(nowIso);
    const settings = await this.getSettings();
    const selfActivity = await this.readSelfActivity();

    if (!settings.enabled) {
      return {
        schemaVersion: ENVIRONMENT_SCHEMA_VERSION,
        observedAt: nowIso,
        timezone,
        dayPart,
        collector: {
          available: false,
          running: false,
          paused: false,
          probeState: "disabled",
          todayTotal: 0,
          diagnostic: "环境感知已关闭",
        },
        ownerActivity: createUnknownOwnerActivityObservation(),
        selfActivity,
        isolationStats: await this.readIsolationStats(),
        settings,
      };
    }

    const [collector, ownerActivity] = await Promise.all([
      this.readCollectorSummary(),
      this.readOwnerActivity(nowIso, settings.focusThresholdMs),
    ]);

    if (ownerActivity.presence !== "unknown") {
      this.totalOwnerObservations += 1;
    }

    if (options.forceRefresh) {
      await this.runSerialized(() =>
        this.appendAuditLocked({
          kind: "snapshot.refreshed",
          actor: "environment",
          summary: `刷新环境观测（用户状态：${ownerActivity.presence}，采集器：${collector.probeState}）`,
          detail: {
            presence: ownerActivity.presence,
            primaryCategory: ownerActivity.primaryCategory,
            mediaActive: ownerActivity.mediaActive,
            collectorRunning: collector.running,
          },
          at: nowIso,
        }),
      ).catch((error) => this.onError(error));
    }

    return {
      schemaVersion: ENVIRONMENT_SCHEMA_VERSION,
      observedAt: nowIso,
      timezone,
      dayPart,
      collector,
      ownerActivity,
      selfActivity,
      isolationStats: await this.readIsolationStats(),
      settings,
    };
  }

  /** 生成供 PromptAssembler 注入的只读环境上下文（关闭时返回 undefined）。 */
  async getPromptContext(): Promise<EnvironmentPromptContext | undefined> {
    const settings = await this.getSettings();
    if (!settings.enabled || !settings.injectToPrompt) {
      return undefined;
    }

    const snapshot = await this.observe();
    return {
      dayPart: snapshot.dayPart,
      collectorAvailable: snapshot.collector.available,
      collectorRunning: snapshot.collector.running,
      ownerPresence: snapshot.ownerActivity.presence,
      ownerPrimaryCategory: snapshot.ownerActivity.primaryCategory,
      ownerMediaActive: snapshot.ownerActivity.mediaActive,
      ownerTopActivities: snapshot.ownerActivity.topActivities.map(
        (item) =>
          `${item.name}（${Math.max(1, Math.round(item.durationMs / 60_000))} 分钟）`,
      ),
      ...(snapshot.ownerActivity.digest
        ? { ownerDigest: snapshot.ownerActivity.digest }
        : {}),
    };
  }

  /** 生成供 LifeEngine L1 效用决策与轻分享专注保护使用的提示。 */
  async getDecisionHint(): Promise<LifeEnvironmentDecisionHint | undefined> {
    const settings = await this.getSettings();
    if (!settings.enabled) {
      return undefined;
    }

    const snapshot = await this.observe();
    return {
      userPresence: snapshot.ownerActivity.presence,
      isUserMediaActive: snapshot.ownerActivity.mediaActive,
      collectorAvailable: snapshot.collector.available,
      suppressLightShareWhenOwnerFocused:
        settings.suppressLightShareWhenOwnerFocused,
    };
  }

  /** 记录一次主客体隔离拦截事件。 */
  async recordSubjectIsolationEvent(
    summary: string,
    detail?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    this.preventedSelfContaminations += 1;
    await this.runSerialized(() =>
      this.appendAuditLocked({
        kind: "subject.isolated",
        actor: "owner",
        summary,
        ...(detail ? { detail } : {}),
        at: this.now(),
      }),
    ).catch((error) => this.onError(error));
  }

  /** 记录一次因用户专注而暂缓主动轻分享的事件。 */
  async recordShareDeferredForFocus(summary: string): Promise<void> {
    this.deferredSharesDueToFocus += 1;
    await this.runSerialized(() =>
      this.appendAuditLocked({
        kind: "share.deferred_owner_focused",
        actor: "self",
        summary,
        at: this.now(),
      }),
    ).catch((error) => this.onError(error));
  }

  private async readCollectorSummary(): Promise<CollectorWorldSummary> {
    if (!this.activityCollector) {
      return {
        available: false,
        running: false,
        paused: false,
        probeState: "unavailable",
        todayTotal: 0,
        diagnostic: "未接入行为采集工具",
      };
    }

    try {
      const status = await this.activityCollector.status();
      const probeState =
        status.probeState ?? (status.running ? "running" : "stopped");
      const available =
        probeState === "running" || probeState === "stopped";
      return {
        available,
        running: status.running,
        paused: status.paused,
        probeState,
        todayTotal: status.todayTotal,
        ...(status.lastEventAt ? { lastEventAt: status.lastEventAt } : {}),
        ...(status.probeError ? { diagnostic: status.probeError } : {}),
      };
    } catch (error) {
      this.onError(error);
      return {
        available: false,
        running: false,
        paused: false,
        probeState: "unreachable",
        todayTotal: 0,
        diagnostic: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async readOwnerActivity(nowIso: string, focusThresholdMs: number) {
    if (!this.activityContext) {
      return createUnknownOwnerActivityObservation();
    }

    const targetMs = Date.parse(nowIso);
    try {
      const [report, digest] = await Promise.all([
        this.activityContext.getLatestReport(
          Number.isFinite(targetMs) ? targetMs : undefined,
        ),
        this.activityContext.getDigest(
          Number.isFinite(targetMs) ? targetMs : undefined,
        ),
      ]);
      if (!report && !digest) {
        return createUnknownOwnerActivityObservation();
      }
      return deriveOwnerActivityObservation({
        ...(report ? { analysis: report.analysis } : {}),
        ...(digest ? { digest } : {}),
        nowIso,
        focusThresholdMs,
      });
    } catch (error) {
      this.onError(error);
      return createUnknownOwnerActivityObservation();
    }
  }

  private async readSelfActivity(): Promise<SelfActivityObservation> {
    if (!this.lifeSnapshotReader) {
      return {
        actor: "self",
        attentionFocus: "unknown",
        activeActivityKind: null,
        recentCompletedCount: 0,
        recentSummaries: [],
      };
    }

    try {
      const snap = await this.lifeSnapshotReader();
      return {
        actor: "self",
        attentionFocus: snap.attentionFocus,
        activeActivityKind: snap.activeActivityKind,
        recentCompletedCount: snap.recentCompletedCount,
        recentSummaries: snap.recentSummaries,
      };
    } catch (error) {
      this.onError(error);
      return {
        actor: "self",
        attentionFocus: "unknown",
        activeActivityKind: null,
        recentCompletedCount: 0,
        recentSummaries: [],
      };
    }
  }

  private async readIsolationStats(): Promise<SubjectIsolationStats> {
    const audits = await this.store.listAudits({ limit: 500 }).catch(() => []);
    const isolatedAudits = audits.filter((a) => a.kind === "subject.isolated").length;
    const deferredAudits = audits.filter(
      (a) => a.kind === "share.deferred_owner_focused",
    ).length;
    return {
      totalOwnerObservations: this.totalOwnerObservations,
      preventedSelfContaminations: Math.max(
        this.preventedSelfContaminations,
        isolatedAudits,
      ),
      deferredSharesDueToFocus: Math.max(
        this.deferredSharesDueToFocus,
        deferredAudits,
      ),
    };
  }

  private async appendAuditLocked(input: {
    readonly kind: SubjectIsolationAuditKind;
    readonly actor: "owner" | "self" | "environment";
    readonly summary: string;
    readonly detail?: Readonly<Record<string, unknown>>;
    readonly at: string;
  }): Promise<void> {
    await this.store.appendAudit({
      schemaVersion: ENVIRONMENT_SCHEMA_VERSION,
      id: `env-audit-${createDomainId()}`,
      at: input.at,
      kind: input.kind,
      actor: input.actor,
      summary: input.summary,
      ...(input.detail ? { detail: input.detail } : {}),
    });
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

function resolveTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
  } catch {
    return "local";
  }
}
