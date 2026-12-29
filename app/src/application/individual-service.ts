import {
  DEFAULT_PERSONA,
  LEGACY_DAFEIYU_PERSONA,
  type Persona,
  type PersonaStore,
  type UpdatePersonaInput,
} from "companion-presence";
import type { MemoryService } from "persistent-memory";
import {
  IndividualDomainError,
  MAX_COMPAT_DESCRIPTION_LENGTH,
  MAX_COMPAT_SUMMARY_LENGTH,
  PERSONALITY_EVOLUTION_LIMITS,
  applyIndividualTemplate,
  applyPersonalityRollback,
  computeIndividualTimeView,
  createFreshIndividualState,
  createLegacyDafeiyuOverlay,
  createLegacyImportedIndividualState,
  evaluatePersonalityEvolution,
  getActiveTransientState,
  getSystemTimezone,
  normalizeIndividualTimestamp,
  projectIndividualToPersona,
  renameIndividual,
  setTransientPersonalityState,
  updateIndividualExpressionStyle,
  type IndividualState,
  type IndividualTemplateId,
  type IndividualTimeView,
  type PersonalityAuditRecord,
  type PersonalityEvolutionProposal,
  type TransientPersonalityState,
  type UpdateExpressionStyleInput,
} from "../domain/individual.js";
import type {
  IndividualStateStore,
  PersonalityAuditListOptions,
  PersonalityAuditStore,
} from "../ports/individual-store.js";

/** 默认本地心跳间隔：60 秒（纯本地记录，零模型 API）。 */
const DEFAULT_HEARTBEAT_INTERVAL_MS = 60_000;

/** 供 PromptAssembler、CLI、WebConsoleService 只读消费的个体快照。 */
export interface IndividualSnapshot {
  readonly state: IndividualState;
  readonly timeView: IndividualTimeView;
  readonly activeTransient: TransientPersonalityState | null;
  readonly compatiblePersona: Persona;
}

/** IndividualService 依赖项。 */
export interface IndividualServiceOptions {
  /** 个体状态持久化端口。 */
  readonly stateStore: IndividualStateStore;
  /** 人格审计日志持久化端口。 */
  readonly auditStore: PersonalityAuditStore;
  /** 可选：读取旧 persona.json 原始记录（不存在返回 null，损坏须抛错）。 */
  readonly legacyPersonaLoader?: () => Promise<Persona | null>;
  /** 可选：把兼容投影同步写回旧 persona.json。 */
  readonly legacyPersonaSync?: (persona: Persona) => Promise<void>;
  /** 可选：首次诞生时写入第一条真实出生经历记忆。 */
  readonly memoryService?: Pick<MemoryService, "create">;
  /** 当前时间函数（ISO 字符串）。 */
  readonly now?: () => string;
  /** 当前时区函数。 */
  readonly timezone?: () => string;
  /** 本地心跳间隔（毫秒）；<= 0 表示不自动启动定时器。 */
  readonly heartbeatIntervalMs?: number;
}

/**
 * 个体核心应用服务（IndividualState 的唯一权威写入者）。
 *
 * 所有状态变更均通过内部串行队列执行，保证单实例内无快照覆盖风险：
 * - 空目录首次初始化进入全新诞生模式（未命名、零虚构经历）；
 * - 检测到旧 `persona.json` 时自动兼容引导，保留原文件不破坏；
 * - 三套时间精确区分离线/崩溃/暂停，绝不编造离线经历；
 * - 后天人格变更严格受来源、证据、单次幅度、7天窗口与基线偏离约束并写审计。
 */
export class IndividualService {
  private readonly options: IndividualServiceOptions;
  private queue: Promise<void> = Promise.resolve();
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private paused = false;

  /** 创建 IndividualService。 */
  constructor(options: IndividualServiceOptions) {
    this.options = options;
  }

  /** 获取当前个体状态（首次调用自动幂等初始化或兼容引导）。 */
  async getState(): Promise<IndividualState> {
    return this.runSerialized(async () => {
      return this.ensureInitializedLocked();
    });
  }

  /** 获取包含三套时间与兼容投影的完整只读快照。 */
  async getSnapshot(): Promise<IndividualSnapshot> {
    const state = await this.getState();
    const now = this.now();
    const timeView = computeIndividualTimeView(
      state.timeline,
      now,
      this.timezone(),
      this.paused,
    );
    const activeTransient = getActiveTransientState(state, now);
    const compatiblePersona = projectIndividualToPersona(state);

    return { state, timeView, activeTransient, compatiblePersona };
  }

  /** 读取当前三套时间视图。 */
  async getTimeView(): Promise<IndividualTimeView> {
    const state = await this.getState();
    return computeIndividualTimeView(
      state.timeline,
      this.now(),
      this.timezone(),
      this.paused,
    );
  }

  /** 返回兼容旧 Persona 契约的只读投影。 */
  async getCompatiblePersona(): Promise<Persona> {
    const state = await this.getState();
    return projectIndividualToPersona(state);
  }

  /**
   * 进程启动钩子：
   * - 执行幂等初始化/兼容引导；
   * - 若上次未正常关机（`activeSessionStartedAt !== null`），保守结算至 `lastHeartbeatAt`；
   * - 计算真实离线间隔并启动本地低频心跳。
   */
  async onRuntimeStart(): Promise<IndividualState> {
    const state = await this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      const nowIso = this.now();
      const nowMs = Date.parse(nowIso);
      const timeline = current.timeline;

      let accumulatedActiveMs = timeline.accumulatedActiveMs;
      let offlineReferenceIso = timeline.lastShutdownAt;

      if (timeline.activeSessionStartedAt !== null) {
        // 上次异常退出未触发 onRuntimeStop：只结算至最近一次已知心跳，绝不算上停机期间。
        const startedMs = Date.parse(timeline.activeSessionStartedAt);
        const heartbeatIso =
          timeline.lastHeartbeatAt ?? timeline.activeSessionStartedAt;
        const heartbeatMs = Date.parse(heartbeatIso);
        if (Number.isFinite(startedMs) && Number.isFinite(heartbeatMs)) {
          accumulatedActiveMs += Math.max(0, heartbeatMs - startedMs);
        }
        offlineReferenceIso = heartbeatIso;
      }

      let lastOfflineGapMs = 0;
      if (offlineReferenceIso !== null) {
        const refMs = Date.parse(offlineReferenceIso);
        if (Number.isFinite(refMs)) {
          lastOfflineGapMs = Math.max(0, nowMs - refMs);
        }
      }

      this.paused = false;
      const next: IndividualState = {
        ...current,
        timeline: {
          ...timeline,
          accumulatedActiveMs,
          activeSessionStartedAt: nowIso,
          lastHeartbeatAt: nowIso,
          lastShutdownAt: offlineReferenceIso,
          lastOfflineGapMs,
          totalBootCount: timeline.totalBootCount + 1,
        },
        // 重启后不把上次遗留的即时状态当作永久人格继承；过期或旧会话态清空。
        personality: {
          ...current.personality,
          transient: getActiveTransientState(current, nowIso),
        },
        revision: current.revision + 1,
        updatedAt: nowIso,
      };

      await this.options.stateStore.save(next);
      return next;
    });

    this.startHeartbeatTimer();
    return state;
  }

  /** 本地心跳：仅更新 `lastHeartbeatAt`，零 API 调用。 */
  async onRuntimeHeartbeat(): Promise<void> {
    if (this.paused) {
      return;
    }

    await this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      if (current.timeline.activeSessionStartedAt === null) {
        return;
      }
      const nowIso = this.now();
      const next: IndividualState = {
        ...current,
        timeline: {
          ...current.timeline,
          lastHeartbeatAt: nowIso,
        },
        updatedAt: nowIso,
      };
      await this.options.stateStore.save(next);
    });
  }

  /** 全局暂停钩子：结算当前活跃段并暂停计时。 */
  async onRuntimePause(): Promise<IndividualState> {
    return this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      this.paused = true;
      const settled = settleActiveSegment(current, this.now(), false);
      if (settled === current) {
        return current;
      }
      await this.options.stateStore.save(settled);
      return settled;
    });
  }

  /** 全局恢复钩子：从当前时刻重新开始活跃计时。 */
  async onRuntimeResume(): Promise<IndividualState> {
    return this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      this.paused = false;
      if (current.timeline.activeSessionStartedAt !== null) {
        return current;
      }
      const nowIso = this.now();
      const next: IndividualState = {
        ...current,
        timeline: {
          ...current.timeline,
          activeSessionStartedAt: nowIso,
          lastHeartbeatAt: nowIso,
        },
        revision: current.revision + 1,
        updatedAt: nowIso,
      };
      await this.options.stateStore.save(next);
      return next;
    });
  }

  /** 进程正常退出钩子：停止心跳定时器并结算活跃段落盘。 */
  async onRuntimeStop(): Promise<IndividualState> {
    this.stopHeartbeatTimer();
    return this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      this.paused = false;
      const settled = settleActiveSegment(current, this.now(), true);
      await this.options.stateStore.save(settled);
      return settled;
    });
  }

  /** 修改个体名称（允许 null 恢复未命名），并保留历史。 */
  async setName(
    name: string | null,
    reason = "用户命名",
  ): Promise<IndividualState> {
    return this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      const next = renameIndividual(current, name, reason, this.now());
      if (next !== current) {
        await this.options.stateStore.save(next);
        await this.syncLegacyPersonaIfConfigured(next);
      }
      return next;
    });
  }

  /** 更新独立语言风格档案。 */
  async updateExpressionStyle(
    patch: UpdateExpressionStyleInput,
  ): Promise<IndividualState> {
    return this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      const next = updateIndividualExpressionStyle(current, patch, this.now());
      await this.options.stateStore.save(next);
      await this.syncLegacyPersonaIfConfigured(next);
      return next;
    });
  }

  /** 切换显式模板（全新诞生 / 大肥鱼历史兼容），不改身份与先天基线。 */
  async applyTemplate(template: IndividualTemplateId): Promise<IndividualState> {
    return this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      const next = applyIndividualTemplate(current, template, this.now());
      await this.options.stateStore.save(next);
      await this.syncLegacyPersonaIfConfigured(next);
      return next;
    });
  }

  /**
   * 兼容旧 `persona.update`：
   * - `name` 路由至个体改名（保留 nameHistory）；
   * - `summary`/`description` 仅修改兼容文本投影层 `compatOverlay`，
   *   绝不覆写先天 baseline 或后天数值 current。
   */
  async updateCompatOverlay(input: UpdatePersonaInput): Promise<IndividualState> {
    return this.runSerialized(async () => {
      let current = await this.ensureInitializedLocked();
      const updatedAt = normalizeIndividualTimestamp(
        input.updatedAt ?? this.now(),
        "兼容人格更新时间",
      );

      if (input.name !== undefined) {
        const trimmedName = input.name.trim();
        if (!trimmedName) {
          throw new IndividualDomainError("INVALID_NAME", "人格名称不能为空。");
        }
        current = renameIndividual(
          current,
          trimmedName,
          "通过兼容人格入口修改名称",
          updatedAt,
        );
      }

      if (input.summary !== undefined || input.description !== undefined) {
        const existingOverlay = current.compatOverlay;
        const fallbackPersona = projectIndividualToPersona(current);
        const summary =
          input.summary === undefined
            ? (existingOverlay?.summary ?? fallbackPersona.summary)
            : input.summary.trim().replace(/\n{3,}/g, "\n\n");
        const description =
          input.description === undefined
            ? (existingOverlay?.description ?? fallbackPersona.description)
            : input.description.trim().replace(/\n{3,}/g, "\n\n");

        if (summary.length > MAX_COMPAT_SUMMARY_LENGTH) {
          throw new IndividualDomainError(
            "INVALID_STYLE",
            `一句话介绍不能超过 ${MAX_COMPAT_SUMMARY_LENGTH} 个字符。`,
          );
        }
        if (description.length > MAX_COMPAT_DESCRIPTION_LENGTH) {
          throw new IndividualDomainError(
            "INVALID_STYLE",
            `人设正文不能超过 ${MAX_COMPAT_DESCRIPTION_LENGTH} 个字符。`,
          );
        }

        current = {
          ...current,
          compatOverlay: {
            ...(existingOverlay?.templateId
              ? { templateId: existingOverlay.templateId }
              : {}),
            ...(current.identity.name !== null ? { name: current.identity.name } : {}),
            summary,
            description,
            updatedAt,
          },
          revision: current.revision + 1,
          updatedAt,
        };
      }

      await this.options.stateStore.save(current);
      await this.syncLegacyPersonaIfConfigured(current);
      return current;
    });
  }

  /**
   * 兼容旧 `persona.reset`：
   * 恢复当前模式默认投影，不重置 individualId、bornAt 与先天 baseline。
   */
  async resetCompatPersona(): Promise<IndividualState> {
    return this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      const updatedAt = this.now();
      let next: IndividualState;

      if (current.identity.originMode === "legacy_dafeiyu") {
        next = applyIndividualTemplate(current, "legacy_dafeiyu", updatedAt);
      } else {
        const clearedName = renameIndividual(
          current,
          null,
          "通过兼容人格入口恢复默认",
          updatedAt,
        );
        next = {
          ...clearedName,
          identity: {
            ...clearedName.identity,
            originMode: "fresh_birth",
          },
          compatOverlay: null,
          revision: Math.max(current.revision + 1, clearedName.revision),
          updatedAt,
        };
      }

      await this.options.stateStore.save(next);
      await this.syncLegacyPersonaIfConfigured(next);
      return next;
    });
  }

  /** 执行一次受约束的后天人格缓变演化并记录审计。 */
  async evolvePersonality(
    proposal: PersonalityEvolutionProposal,
  ): Promise<{
    readonly state: IndividualState;
    readonly audit: PersonalityAuditRecord;
  }> {
    return this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      const nowIso = this.now();
      const sinceIso = new Date(
        Date.parse(nowIso) - PERSONALITY_EVOLUTION_LIMITS.windowMs,
      ).toISOString();
      const recentAudits = await this.options.auditStore.list({ since: sinceIso });
      const { nextState, auditRecord } = evaluatePersonalityEvolution(
        current,
        proposal,
        recentAudits,
        nowIso,
      );

      // 先落审计再更新状态，避免状态已改却丢失可追溯记录。
      await this.options.auditStore.append(auditRecord);
      await this.options.stateStore.save(nextState);
      return { state: nextState, audit: auditRecord };
    });
  }

  /** 回滚指定变更记录到其 before 快照，并写入新的回滚审计。 */
  async rollbackPersonality(input: {
    readonly targetChangeId: string;
    readonly reason: string;
  }): Promise<{
    readonly state: IndividualState;
    readonly audit: PersonalityAuditRecord;
  }> {
    return this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      const target = await this.options.auditStore.getById(input.targetChangeId);
      if (target === null) {
        throw new IndividualDomainError(
          "AUDIT_NOT_FOUND",
          `未找到人格变更审计记录：${input.targetChangeId}`,
        );
      }

      const { nextState, auditRecord } = applyPersonalityRollback(
        current,
        target,
        input.reason,
        this.now(),
      );

      await this.options.auditStore.append(auditRecord);
      await this.options.stateStore.save(nextState);
      return { state: nextState, audit: auditRecord };
    });
  }

  /** 查询后天人格变更与回滚审计列表。 */
  async listPersonalityAudits(
    options?: PersonalityAuditListOptions,
  ): Promise<readonly PersonalityAuditRecord[]> {
    return this.options.auditStore.list(options);
  }

  /** 更新即时状态层（不会影响 baseline / current）。 */
  async setTransientState(
    transient: TransientPersonalityState | null,
  ): Promise<IndividualState> {
    return this.runSerialized(async () => {
      const current = await this.ensureInitializedLocked();
      const next = setTransientPersonalityState(current, transient, this.now());
      await this.options.stateStore.save(next);
      return next;
    });
  }

  /** 兼容旧 PersonaStore 的轻量适配器工厂。 */
  asPersonaStore(): PersonaStore {
    return {
      load: () => this.getCompatiblePersona(),
      save: async (persona) => {
        await this.updateCompatOverlay({
          name: persona.name,
          summary: persona.summary,
          description: persona.description,
          updatedAt: persona.updatedAt,
        });
      },
    };
  }

  /** 幂等初始化：优先读状态文件，其次兼容导入旧 persona.json，最后全新诞生。 */
  private async ensureInitializedLocked(): Promise<IndividualState> {
    const existing = await this.options.stateStore.load();
    if (existing !== null) {
      return existing;
    }

    const legacyPersona = this.options.legacyPersonaLoader
      ? await this.options.legacyPersonaLoader()
      : null;
    const nowIso = this.now();
    const timezone = this.timezone();

    let created =
      legacyPersona !== null
        ? createLegacyImportedIndividualState(legacyPersona, {
            bornAt: nowIso,
            birthTimezone: timezone,
          })
        : createFreshIndividualState({
            bornAt: nowIso,
            birthTimezone: timezone,
          });

    // 首次诞生写入第一条真实经历记忆（不虚构任何过去）。
    if (this.options.memoryService) {
      try {
        const memory = await this.options.memoryService.create({
          type: "event",
          content:
            legacyPersona !== null
              ? `首次建立独立个体身份（从旧人格配置「${legacyPersona.name}」兼容引导），出生时间 ${nowIso}。`
              : `首次启动初始化诞生（全新诞生模式，当前尚未命名），出生时间 ${nowIso}。`,
          tags: ["individual", "birth"],
          metadata: {
            kotana: {
              schemaVersion: 1,
              subjectId: created.identity.individualId,
              subjectType: "self",
              source: "observed",
              confidence: 1,
              importance: 1,
              occurredAt: nowIso,
              evidenceIds: [`birth:${created.identity.individualId}`],
              privacy: "private",
              verification: "confirmed",
              birthRecord: true,
              individualId: created.identity.individualId,
            },
          },
          createdAt: nowIso,
        });
        created = {
          ...created,
          birth: {
            ...created.birth,
            firstExperienceMemoryId: memory.id,
          },
        };
      } catch {
        // 出生记忆写入失败不应阻断个体身份建立；保留 null 待后续诊断。
      }
    }

    await this.options.stateStore.save(created);
    return created;
  }

  /** 可选同步兼容投影至旧 persona.json。 */
  private async syncLegacyPersonaIfConfigured(
    state: IndividualState,
  ): Promise<void> {
    if (!this.options.legacyPersonaSync) {
      return;
    }
    await this.options.legacyPersonaSync(projectIndividualToPersona(state));
  }

  /** 启动本地低频心跳定时器（unref 不阻塞进程退出）。 */
  private startHeartbeatTimer(): void {
    this.stopHeartbeatTimer();
    const interval = this.options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    if (!Number.isFinite(interval) || interval <= 0) {
      return;
    }
    this.heartbeatTimer = setInterval(() => {
      void this.onRuntimeHeartbeat().catch(() => undefined);
    }, interval);
    this.heartbeatTimer.unref?.();
  }

  /** 停止本地心跳定时器。 */
  private stopHeartbeatTimer(): void {
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  /** 内部单队列串行执行。 */
  private runSerialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private now(): string {
    return (this.options.now ?? (() => new Date().toISOString()))();
  }

  private timezone(): string {
    return (this.options.timezone ?? getSystemTimezone)();
  }
}

/** 结算当前活跃运行段并清空 activeSessionStartedAt。 */
function settleActiveSegment(
  state: IndividualState,
  nowIso: string,
  markShutdown: boolean,
): IndividualState {
  const startedIso = state.timeline.activeSessionStartedAt;
  if (startedIso === null && !markShutdown) {
    return state;
  }

  const nowMs = Date.parse(nowIso);
  let elapsedMs = 0;
  if (startedIso !== null) {
    const startedMs = Date.parse(startedIso);
    if (Number.isFinite(startedMs)) {
      elapsedMs = Math.max(0, nowMs - startedMs);
    }
  }

  return {
    ...state,
    timeline: {
      ...state.timeline,
      accumulatedActiveMs: state.timeline.accumulatedActiveMs + elapsedMs,
      activeSessionStartedAt: null,
      lastHeartbeatAt: nowIso,
      ...(markShutdown ? { lastShutdownAt: nowIso } : {}),
    },
    revision: state.revision + 1,
    updatedAt: nowIso,
  };
}

/**
 * 由 IndividualService 驱动的兼容 PersonaService 适配器。
 *
 * 与 `companion-presence` 的 `PersonaService` 保持完全一致的公开方法签名，
 * 保证 `ProactiveService`、`/persona` 与 `web-console` `persona.*` 共享单一事实源。
 */
export class IndividualBackedPersonaService {
  private readonly individualService: IndividualService;

  constructor(individualService: IndividualService) {
    this.individualService = individualService;
  }

  async get(): Promise<Persona> {
    return this.individualService.getCompatiblePersona();
  }

  async update(input: UpdatePersonaInput): Promise<Persona> {
    const state = await this.individualService.updateCompatOverlay(input);
    return projectIndividualToPersona(state);
  }

  async reset(): Promise<Persona> {
    const state = await this.individualService.resetCompatPersona();
    return projectIndividualToPersona(state);
  }
}

export {
  DEFAULT_PERSONA,
  LEGACY_DAFEIYU_PERSONA,
  createLegacyDafeiyuOverlay,
};
