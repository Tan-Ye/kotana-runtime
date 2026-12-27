import { basename } from "node:path";
import type { AgentEvent } from "../ports/agent-executor.js";
import type {
  HostActionExecutor,
  HostActionResult,
} from "../ports/host-action-executor.js";
import type {
  DispatchArtifact,
  DispatchRecord,
  DispatchRecordStatus,
  DispatchRecordStore,
  DispatchStepEvent,
  DispatchStepKind,
} from "../ports/dispatch-record-store.js";
import type { ActionableError } from "../domain/actionable-error.js";
import type { MessageOrigin } from "../domain/message.js";
import {
  assessBlockedAction,
  formatBlockedActionNotice,
  type BlockedActionDecision,
} from "../domain/risk-policy.js";
import type { BlockedActionAudit } from "../ports/blocked-action-audit.js";
import {
  RiskAssessmentService,
  type RiskAssessmentResult,
} from "./risk-assessment-service.js";
import {
  approvalRequiredError,
  desktopExecutorUnavailableError,
  executionFailedError,
  executionTimeoutError,
  noCapableExecutorError,
  softwareNotCallableError,
  toActionableError,
} from "./error-catalog.js";
import { sanitizeStepText } from "./step-sanitizer.js";
import type { TaskResultNotification } from "./task-result-notifier.js";
import {
  planDispatch,
  type BlockedActionPlan,
  type DesktopTaskPlan,
  type DispatchPlan,
} from "../message/dispatch-planner.js";
import {
  DispatchRefusalError,
  type DispatchPreparation,
} from "../message/dispatch-preparation.js";
import type { DesktopTaskOutcome, DesktopActionEvent } from "./desktop-task-service.js";
import { buildHostActionPreview, type ActionPreview } from "../domain/action-preview.js";
import {
  ExecutionPausedError,
} from "../domain/execution-control.js";
import type { ExecutionControl } from "../ports/execution-control.js";
import type { RecordDispatchUsageInput } from "usage-metering";
import {
  resolveContract,
  type StewardReport,
  type StewardService,
} from "./steward-service.js";

/** 查到的可启动软件。 */
export interface AppLaunchTarget {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

/** 具名软件启动的解析结果。 */
export type AppLaunchResolution =
  | { readonly ok: true; readonly target: AppLaunchTarget }
  | { readonly ok: false; readonly reason: string };

/** 桌面任务的写操作审批输入。 */
export interface DesktopWriteApprovalRequest {
  /** 桌面任务运行 ID；审批必须绑定到这次运行。 */
  readonly taskId: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** 将要执行的具体内容；审批提示必须据此展示。 */
  readonly preview?: ActionPreview;
}

/** 一次桌面任务的执行输入。 */
export interface DesktopTaskRunInput {
  readonly text: string;
  /** 是否有渠道可以完成写操作确认。 */
  readonly allowWrites: boolean;
  readonly approve?: (
    input: DesktopWriteApprovalRequest,
  ) => Promise<boolean>;
  /** 动作生命周期回调；用于把实际执行的动作写进步骤。 */
  readonly onAction?: (event: DesktopActionEvent) => void;
  readonly notify?: (text: string) => void;
  readonly signal?: AbortSignal;
}

/** 派活记录/步骤/报告变更事件（供值班台事件推送合并刷新）。 */
export interface DispatchChangeEvent {
  readonly dispatchId?: string;
}

/** 派活整体活动状态（供桌宠联动 `busy` / `idle` / `error` 动画）。 */
export type DispatchActivityState = "idle" | "busy" | "error";

/** 派活服务依赖。 */
export interface DispatchServiceOptions {
  readonly hostActions: HostActionExecutor;
  readonly steward: StewardService;
  readonly journal: DispatchRecordStore;
  /** 把任务准备成 agent 工单或桌面任务；只有非直接动作才会调用。 */
  readonly prepareAgentJob: (
    text: string,
    notify: (text: string) => void,
  ) => Promise<DispatchPreparation>;
  /** 执行 Kotana 自己的桌面任务；未提供时桌面任务直接失败。 */
  readonly runDesktopTask?: (
    input: DesktopTaskRunInput,
  ) => Promise<DesktopTaskOutcome>;
  /** 派活时下属的工作目录。 */
  readonly cwd: string;
  /** 被风险策略阻断的操作审计；未提供时不落盘，但阻断仍然生效。 */
  readonly blockedAudit?: BlockedActionAudit;
  /** 组合词表与模型的风险判定；未提供时按 blockedAudit 构造仅词表版本。 */
  readonly riskAssessment?: RiskAssessmentService;
  readonly now?: () => string;
  readonly generateId?: () => string;
  /** 默认执行超时；默认 120 秒。 */
  readonly timeoutMs?: number;
  /** 审计写入等不可忽略错误的观测出口。 */
  readonly onError?: (error: unknown) => void;
  /**
   * 按软件名查「当前是否真的可启动」。
   *
   * 不提供时，所有具名软件启动都会被拒绝；提供时必须只返回已登记
   * 且当前执行器可用的软件，不能把「理论上能调」当成「现在能调」。
   */
  readonly resolveAppLaunch?: (name: string) => Promise<AppLaunchResolution>;
  /**
   * 任务进入终态时的送达出口；由 app 装配到 companion-presence 投递链路。
   *
   * 同一条派活最多触发一次，非终态（如审批中）不会触发。
   */
  readonly notifyTerminal?: (input: TaskResultNotification) => void;
  /** 全局执行控制；提供时派活受急停约束，并登记急停停止逻辑。 */
  readonly control?: ExecutionControl;
  /** 派活终态用量记录；失败只走 onError，不影响派活结果。 */
  readonly recordDispatchUsage?: (
    input: RecordDispatchUsageInput,
  ) => void | Promise<void>;
}

/** 一次派活的进度回调。 */
export interface DispatchRunHooks {
  readonly notify?: (text: string) => void;
  readonly onAgentSelected?: (preparation: DispatchPreparation) => void;
  readonly onEvent?: (event: AgentEvent) => void;
  /** 发起渠道；只用于阻断审计，不改变能力。 */
  readonly channel?: MessageOrigin;
  /** 是否调用模型做风险分类；未提供时按输入内容自动判断。 */
  readonly invokeModelRisk?: boolean;
  /** 消息入口已经完成风险判定时跳过重复判定，避免多一次模型调用。 */
  readonly riskAlreadyAssessed?: boolean;
  /** 桌面写操作审批；未提供时桌面任务只做只读操作。 */
  readonly approveDesktopWrite?: (
    input: DesktopWriteApprovalRequest,
  ) => Promise<boolean>;
}

/** 一次派活的运行状态；blocked 不落派活记录，也不算失败任务。 */
export type DispatchRunStatus = DispatchRecordStatus | "blocked";

/** 一次派活的结果。 */
export interface DispatchRunOutcome {
  readonly id: string;
  readonly plan: DispatchPlan;
  readonly status: DispatchRunStatus;
  readonly preparation?: DispatchPreparation;
  readonly host?: HostActionResult;
  readonly desktop?: DesktopTaskOutcome;
  readonly report?: StewardReport;
  /** 被风险策略直接阻断时的判定结果。 */
  readonly blocked?: BlockedActionDecision;
  /** 旧字段：人类可读的失败原因，保留给日志与旧前端。 */
  readonly error?: string;
  /** 结构化的可操作错误；失败时优先使用。 */
  readonly actionableError?: ActionableError;
}

/** 内部生命周期事件输入；schemaVersion 与时间由服务补齐。 */
interface DispatchEventInput {
  readonly id: string;
  readonly status: DispatchRecordStatus;
  readonly text: string;
  readonly plan?: DispatchPlan;
  readonly agentId?: string;
  readonly capability?: string;
  readonly capabilityLabel?: string;
  readonly agentName?: string;
  readonly preferredAgentId?: string;
  readonly preferredAgentName?: string;
  readonly fallbackReason?: string;
  readonly stewardTaskId?: string;
  readonly cwd?: string;
  readonly message?: string;
  readonly error?: ActionableError;
  readonly durationMs?: number;
  readonly retryOf?: string;
  readonly artifacts?: readonly DispatchArtifact[];
  readonly exitCode?: number | null;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly toolCalls?: readonly Record<string, unknown>[];
  readonly conclusion?: string;
}

/** 后台派活的句柄。 */
export interface DispatchHandle {
  readonly id: string;
  readonly plan: DispatchPlan;
}

/** 结束状态。 */
const TERMINAL_STATUSES = new Set<DispatchRecordStatus>([
  "completed",
  "failed",
  "timed-out",
  "cancelled",
]);

/** 一次运行在内存中的取消与终态仲裁状态。 */
interface DispatchRunState {
  readonly controller: AbortController;
  cancelRequested: boolean;
  /** 取消原因；急停与用户单条取消共用同一字段。 */
  cancelReason?: string;
  /** 取消请求写入与终态落盘的同一条 Promise，供完成路径等待。 */
  cancelPromise?: Promise<CancelRaceResult>;
  finalStatus?: DispatchRecordStatus;
}

interface CancelRaceResult {
  readonly accepted: boolean;
  readonly status: DispatchRecordStatus | null;
}

/** 允许重试的状态；完成的任务不能重试，避免无意义地重复副作用。 */
const RETRYABLE_STATUSES = new Set<DispatchRecordStatus>([
  "failed",
  "timed-out",
  "cancelled",
]);

/**
 * 派活编排服务。
 *
 * 先按规则把任务分成「直接主机动作」与「agent 工单」：
 * 直接动作只调用 host-actions，不启动 task-analyzer 或 software-scanner；
 * 复杂任务才做 agent 选择并把完整执行契约写进工单。
 * 每一步都追加到派活记录，支持状态查询、取消、后台执行与重启恢复。
 */
export class DispatchService {
  private readonly hostActions: HostActionExecutor;
  private readonly steward: StewardService;
  private readonly journal: DispatchRecordStore;
  private readonly prepareAgentJob: DispatchServiceOptions["prepareAgentJob"];
  private readonly runDesktopTask: DispatchServiceOptions["runDesktopTask"];
  private readonly cwd: string;
  private readonly riskAssessment: RiskAssessmentService;
  private readonly now: () => string;
  private readonly generateId: () => string;
  private readonly timeoutMs: number;
  private readonly onError: (error: unknown) => void;
  private readonly resolveAppLaunch: DispatchServiceOptions["resolveAppLaunch"];
  private readonly notifyTerminal?: DispatchServiceOptions["notifyTerminal"];
  private readonly recordDispatchUsage:
    | DispatchServiceOptions["recordDispatchUsage"]
    | undefined;
  private readonly control: ExecutionControl | undefined;
  /** 已经送达终态通知的派活 ID；防止同一条任务重复通知。 */
  private readonly notifiedTerminal = new Set<string>();
  private readonly runs = new Map<string, DispatchRunState>();
  /** 当前执行中的派活数量与活动状态监听者。 */
  private activeRunCount = 0;
  private readonly activityListeners = new Set<(state: DispatchActivityState) => void>();
  private readonly changeListeners = new Set<(event: DispatchChangeEvent) => void>();
  /** 同一失败任务的并发重试共享一个新派活 ID。 */
  private readonly retries = new Map<string, Promise<{ readonly id: string }>>();

  constructor(options: DispatchServiceOptions) {
    this.hostActions = options.hostActions;
    this.steward = options.steward;
    this.journal = options.journal;
    this.prepareAgentJob = options.prepareAgentJob;
    this.runDesktopTask = options.runDesktopTask;
    this.cwd = options.cwd;
    this.now = options.now ?? (() => new Date().toISOString());
    this.generateId =
      options.generateId ??
      (() =>
        `dispatch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.onError = options.onError ?? (() => undefined);
    this.riskAssessment =
      options.riskAssessment ??
      new RiskAssessmentService({
        ...(options.blockedAudit === undefined
          ? {}
          : { audit: options.blockedAudit }),
        now: this.now,
        onError: this.onError,
      });
    this.resolveAppLaunch = options.resolveAppLaunch;
    this.notifyTerminal = options.notifyTerminal;
    this.recordDispatchUsage = options.recordDispatchUsage;
    this.control = options.control;
    // 急停由执行控制服务统一发起；派活服务只负责把任务落到终态。
    this.control?.registerStopHandler((reason) => this.stopAll(reason));
  }

  /**
   * 在消息入口预先判定并记录阻断。
   *
   * 返回完整判定结果，调用方可以据此决定是否已经调用过模型、后续是否
   * 还要重复判定；风险判定本身由 RiskAssessmentService 统一完成。
   */
  assessRisk(
    text: string,
    channel?: MessageOrigin,
    options: { readonly invokeModel?: boolean } = {},
  ): Promise<RiskAssessmentResult> {
    return this.riskAssessment.assess(text, {
      channel: channel ?? "unknown",
      ...(options.invokeModel === undefined
        ? {}
        : { invokeModel: options.invokeModel }),
    });
  }

  /** 只关心是否阻断时的便捷入口。 */
  async assessAndBlock(
    text: string,
    channel?: MessageOrigin,
    options: { readonly invokeModel?: boolean } = {},
  ): Promise<BlockedActionDecision | null> {
    return (await this.assessRisk(text, channel, options)).decision;
  }

  /** 注册当前运行；重复调用返回同一控制器，避免后台 start 与执行路径分叉。 */
  private registerRun(id: string): DispatchRunState {
    const existing = this.runs.get(id);

    if (existing !== undefined) {
      return existing;
    }

    const state: DispatchRunState = {
      controller: new AbortController(),
      cancelRequested: false,
    };
    this.runs.set(id, state);
    return state;
  }

  /** 把上次进程遗留的未完成派活标记为失败。 */
  recover(): Promise<number> {
    return this.journal.recoverInterrupted();
  }

  /** 急停期间拒绝新任务；领域错误由消息入口转换成统一文案。 */
  private assertAccepting(): void {
    if (this.control?.isPaused() === true) {
      throw new ExecutionPausedError();
    }
  }

  /** 订阅派活活动状态变化（首个任务开始发 `busy`，全部结束后发 `idle`/`error`）。 */
  onActivityChange(listener: (state: DispatchActivityState) => void): () => void {
    this.activityListeners.add(listener);
    return () => {
      this.activityListeners.delete(listener);
    };
  }

  /** 订阅派活记录、步骤或报告变更；返回取消订阅函数。 */
  onChange(listener: (event: DispatchChangeEvent) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private emitChange(event: DispatchChangeEvent): void {
    for (const listener of this.changeListeners) {
      try {
        listener(event);
      } catch (error) {
        this.onError(error);
      }
    }
  }

  private emitActivity(state: DispatchActivityState): void {
    for (const listener of this.activityListeners) {
      try {
        listener(state);
      } catch (error) {
        this.onError(error);
      }
    }
  }

  /** 前台执行一条任务，返回结果；失败收敛成 status，不向调用方抛异常。 */
  async run(
    text: string,
    hooks: DispatchRunHooks = {},
  ): Promise<DispatchRunOutcome> {
    this.assertAccepting();
    const id = this.generateId();

    if (hooks.riskAlreadyAssessed !== true) {
      const assessment = await this.assessRisk(text, hooks.channel, {
        ...(hooks.invokeModelRisk === undefined
          ? {}
          : { invokeModel: hooks.invokeModelRisk }),
      });

      if (assessment.decision !== null) {
        return {
          id,
          plan: blockedPlan(text, assessment.decision),
          status: "blocked",
          blocked: assessment.decision,
        };
      }
    }

    const run = this.registerRun(id);
    // 前台调用方的返回值就是结果，不再重复走陪伴投递。
    return this.execute(
      id,
      planDispatch(text),
      text,
      hooks,
      undefined,
      run.controller,
      false,
    );
  }

  /** 启动后台任务，立即返回句柄；结果写入派活记录。 */
  async start(
    text: string,
    options: {
      readonly retryOf?: string;
      readonly channel?: MessageOrigin;
      readonly invokeModelRisk?: boolean;
      readonly riskAlreadyAssessed?: boolean;
    } = {},
  ): Promise<DispatchHandle> {
    this.assertAccepting();
    const id = this.generateId();
    if (options.riskAlreadyAssessed !== true) {
      const assessment = await this.assessRisk(text, options.channel, {
        ...(options.invokeModelRisk === undefined
          ? {}
          : { invokeModel: options.invokeModelRisk }),
      });

      if (assessment.decision !== null) {
        return { id, plan: blockedPlan(text, assessment.decision) };
      }
    }

    const plan = planDispatch(text);
    const run = this.registerRun(id);

    // 后台任务没有调用方等待；错误已经写进记录，这里只需吞掉 Promise 拒绝。
    const hooks: DispatchRunHooks = {
      ...(options.channel === undefined ? {} : { channel: options.channel }),
      riskAlreadyAssessed: true,
    };
    // 后台任务没有调用方等待，终态必须通过陪伴投递链路送达。
    void this.execute(
      id,
      plan,
      text,
      hooks,
      options.retryOf,
      run.controller,
      true,
    ).catch(() => undefined);

    return { id, plan };
  }

  /**
   * 重试一条已经结束的失败任务。
   *
   * 只允许 failed / timed-out / cancelled；新记录使用新 id，并带上 `retryOf`，
   * 保留原记录用于审计。任务文本完全复用，不接受额外参数，避免变成任意命令执行。
   */
  async retry(id: string): Promise<{ readonly id: string }> {
    const existing = this.retries.get(id);

    if (existing !== undefined) {
      return existing;
    }

    const pending = this.retryOnce(id);
    this.retries.set(id, pending);

    try {
      return await pending;
    } finally {
      if (this.retries.get(id) === pending) {
        this.retries.delete(id);
      }
    }
  }

  /** 执行一次重试；并发调用由 retry() 共享同一个 Promise。 */
  private async retryOnce(id: string): Promise<{ readonly id: string }> {
    const record = await this.journal.get(id);

    if (record === null) {
      throw new Error(`没有这条工单：${id}`);
    }

    if (!RETRYABLE_STATUSES.has(record.status)) {
      throw new Error(`只有失败、超时或已取消的工单可以重试；当前状态：${record.status}`);
    }

    const active = await this.journal.findActiveRetry(id);
    if (active !== null) {
      return { id: active.id };
    }

    const handle = await this.start(record.text, { retryOf: id });

    // 重试时风险判定可能改变；阻断不会生成新记录，不能让调用方等待一条
    // 永远不存在的记录。
    if (handle.plan.kind === "blocked") {
      throw new DispatchRefusalError(
        formatBlockedActionNotice(handle.plan.decision),
      );
    }

    await this.waitForRecord(handle.id);
    return { id: handle.id };
  }

  /** 等待后台重试的首条事件落盘，避免第二次点击看不到正在启动的重试。 */
  private async waitForRecord(id: string): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if ((await this.journal.get(id)) !== null) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  /** 读取一条派活记录。 */
  status(id: string): Promise<DispatchRecord | null> {
    return this.journal.get(id);
  }

  /** 读取最近的派活记录。 */
  list(limit = 20): Promise<readonly DispatchRecord[]> {
    return this.journal.list(limit);
  }

  /**
   * 急停：停止所有运行中与排队中的任务，并让它们落到明确终态。
   *
   * 先取消内存中正在运行的控制器，再把存储里所有非终态记录补成已取消；
   * 已完成步骤保持原样，不会留下卡住不动的僵尸记录。
   */
  async stopAll(reason = "用户急停"): Promise<number> {
    const ids = new Set<string>(this.runs.keys());

    for (const record of await this.journal.listActive()) {
      ids.add(record.id);
    }

    let stopped = 0;

    for (const id of ids) {
      const result = await this.cancel(id, reason);

      if (result.canceled) {
        stopped += 1;
      }
    }

    return stopped;
  }

  /** 取消一条派活；先持久化取消请求，再通知当前执行器终止。 */
  async cancel(
    id: string,
    reason = "用户取消",
  ): Promise<{ readonly canceled: boolean; readonly reason?: string }> {
    const run = this.runs.get(id);

    if (run !== undefined) {
      if (run.cancelPromise !== undefined) {
        const existing = await run.cancelPromise;
        return existing.accepted
          ? { canceled: false, reason: "取消请求已提交" }
          : { canceled: false, reason: `工单已结束（${existing.status ?? "unknown"}）` };
      }

      run.cancelRequested = true;
      run.cancelReason = reason;
      // 先把取消请求落盘；只有审计成功后才通知执行器停止。
      run.cancelPromise = this.requestCancellation(id, undefined, reason);
      const result = await run.cancelPromise;

      if (result.accepted) {
        run.controller.abort(reason);
        return { canceled: true };
      }

      return { canceled: false, reason: `工单已结束（${result.status ?? "unknown"}）` };
    }

    const record = await this.journal.get(id);

    if (record === null) {
      return { canceled: false, reason: "没有这条工单" };
    }

    if (TERMINAL_STATUSES.has(record.status)) {
      return { canceled: false, reason: `工单已结束（${record.status}）` };
    }

    const result = await this.requestCancellation(id, record.text, reason);

    if (!result.accepted) {
      return { canceled: false, reason: `工单已结束（${result.status ?? "unknown"}）` };
    }

    await this.append({
      id,
      status: "cancelled",
      text: record.text,
      message: reason,
    });
    this.publishTerminal(
      {
        id,
        plan: planDispatch(record.text),
        status: "cancelled",
        error: reason,
      },
      record.text,
    );
    return { canceled: true };
  }

  /** 在存储端口内登记取消请求，避免与终态写入竞态。 */
  private requestCancellation(
    id: string,
    text?: string,
    reason = "用户取消",
  ): Promise<CancelRaceResult> {
    const event = {
      schemaVersion: 1 as const,
      id,
      status: "cancellation-requested" as const,
      at: this.now(),
      text: text ?? "",
      message: reason,
    };

    return this.journal.requestCancellation(event).then((requested) => {
      if (requested.accepted) {
        this.emitChange({ dispatchId: id });
      }
      return {
        accepted: requested.accepted,
        status: requested.status,
      };
    });
  }

  /** 按计划执行并逐条写入生命周期。 */
  private async execute(
    id: string,
    plan: DispatchPlan,
    text: string,
    hooks: DispatchRunHooks,
    retryOf?: string,
    controller?: AbortController,
    notifyOnTerminal = true,
  ): Promise<DispatchRunOutcome> {
    const outcome = await this.executePlan(
      id,
      plan,
      text,
      hooks,
      retryOf,
      controller,
    );

    if (notifyOnTerminal) {
      this.publishTerminal(outcome, text);
    }

    return outcome;
  }

  /** 按计划执行并逐条写入生命周期。 */
  private async executePlan(
    id: string,
    plan: DispatchPlan,
    text: string,
    hooks: DispatchRunHooks,
    retryOf?: string,
    controller?: AbortController,
  ): Promise<DispatchRunOutcome> {
    // 阻断发生在任何生命周期事件之前：不写派活记录，也不算失败任务。
    if (plan.kind === "blocked") {
      await this.riskAssessment.record(
        text,
        plan.decision,
        "rule",
        hooks.channel ?? "unknown",
      );
      return {
        id,
        plan,
        status: "blocked",
        blocked: plan.decision,
      };
    }

    await this.append({
      id,
      status: "submitted",
      text,
      plan,
      ...(retryOf === undefined ? {} : { retryOf }),
    });
    await this.append({ id, status: "planned", text, plan });

    const executionController = controller ?? new AbortController();
    const run = this.runs.get(id) ?? {
      controller: executionController,
      cancelRequested: false,
    };
    this.runs.set(id, run);

    // 取消可能早于执行进入主流程，补读持久化请求。
    const current = await this.journal.get(id);
    if (current?.status === "cancellation-requested") {
      run.cancelRequested = true;
      executionController.abort("用户取消");
      const status = await this.append({
        id,
        status: "cancelled",
        text,
        plan,
        message: "用户取消",
      });
      this.runs.delete(id);
      return { id, plan, status };
    }

    this.activeRunCount += 1;
    if (this.activeRunCount === 1) {
      this.emitActivity("busy");
    }
    let finalState: DispatchActivityState = "idle";

    try {
      let outcome: DispatchRunOutcome;

      if (plan.kind === "direct-action") {
        outcome = await this.executeDirectAction(id, plan, text, hooks, executionController);
      } else if (plan.kind === "app-launch") {
        outcome = await this.executeAppLaunch(id, plan, text, hooks, executionController);
      } else if (plan.kind === "desktop-task") {
        outcome = await this.executeDesktopTask(id, plan, text, hooks, executionController);
      } else {
        outcome = await this.executeAgentJob(id, plan, text, hooks, executionController);
      }

      const reconciled = await this.reconcileOutcome(outcome);
      if (reconciled.status === "failed") {
        finalState = "error";
      }
      return reconciled;
    } catch (error) {
      finalState = "error";
      const message = error instanceof Error ? error.message : String(error);
      const actionable = toActionableError(error, { dispatchId: id });
      const status = await this.append({
        id,
        status: "failed",
        text,
        plan,
        message,
        error: actionable,
      });

      return {
        id,
        plan,
        status,
        ...(status === "failed" ? { error: message, actionableError: actionable } : {}),
      };
    } finally {
      this.runs.delete(id);
      this.activeRunCount = Math.max(0, this.activeRunCount - 1);
      if (this.activeRunCount === 0) {
        this.emitActivity(finalState);
      }
    }
  }

  /**
   * 终态送达：同一条派活只触发一次，非终态与阻断不通知。
   *
   * 实际投递交给 companion-presence 的投递链路；这里只负责生成一次性事实。
   */
  private publishTerminal(outcome: DispatchRunOutcome, text: string): void {
    if (this.notifyTerminal === undefined) {
      return;
    }

    if (outcome.status === "blocked" || !TERMINAL_STATUSES.has(outcome.status)) {
      return;
    }

    if (this.notifiedTerminal.has(outcome.id)) {
      return;
    }

    this.notifiedTerminal.add(outcome.id);

    const error = outcome.actionableError?.message ?? outcome.error;
    const input: TaskResultNotification = {
      id: outcome.id,
      status: outcome.status,
      text,
      ...(outcome.report === undefined
        ? {}
        : {
            speech: outcome.report.speech,
            ...(outcome.report.conclusion === undefined
              ? {}
              : { conclusion: outcome.report.conclusion }),
          }),
      ...(error === undefined ? {} : { error }),
    };

    try {
      this.notifyTerminal(input);
    } catch (notifyError) {
      this.onError(notifyError);
    }
  }

  /** 以持久化日志为准修正取消/终态竞态下返回给调用方的状态。 */
  private async reconcileOutcome(
    outcome: DispatchRunOutcome,
  ): Promise<DispatchRunOutcome> {
    const record = await this.journal.get(outcome.id);

    if (record === null || record.status === outcome.status) {
      return outcome;
    }

    return {
      ...outcome,
      status: record.status,
      ...(record.status === "cancelled"
        ? { error: "用户取消" }
        : {}),
    };
  }

  /**
   * 对外动作的确认：有交互渠道时展示目标与地址，用户放行后才执行。
   *
   * 没有确认回调的场景（无头自动化）保持原有行为，预览仍写入步骤供回看。
   */
  private async approveHostAction(
    id: string,
    preview: ActionPreview,
    action: {
      readonly action: string;
      readonly target?: string;
      readonly path?: string;
    },
    hooks: DispatchRunHooks,
  ): Promise<boolean> {
    const approve = hooks.approveDesktopWrite;

    if (approve === undefined) {
      return true;
    }

    return approve({
      taskId: id,
      tool: preview.action,
      arguments: {
        target: action.target,
        ...(action.path === undefined ? {} : { path: action.path }),
        ...(preview.address === undefined ? {} : { address: preview.address }),
      },
      preview,
    });
  }

  /** 判断任务是否已经收到取消请求；用于阻止取消竞态下启动新的外部副作用。 */
  private async shouldStopBeforeExecution(id: string): Promise<boolean> {
    if (this.runs.get(id)?.cancelRequested === true) return true;
    const record = await this.journal.get(id);
    return record?.status === "cancellation-requested" || record?.status === "cancelled";
  }

  /** 记录取消终态并返回统一结果。 */
  private async cancelledOutcome(
    id: string,
    plan: DispatchPlan,
    text: string,
  ): Promise<DispatchRunOutcome> {
    const status = await this.append({
      id,
      status: "cancelled",
      text,
      plan,
      message: "用户取消",
    });
    return { id, plan, status, error: "用户取消" };
  }

  /** 直接动作：只调用宿主机动作执行器。 */
  private async executeDirectAction(
    id: string,
    plan: Extract<DispatchPlan, { kind: "direct-action" }>,
    text: string,
    hooks: DispatchRunHooks,
    controller: AbortController,
  ): Promise<DispatchRunOutcome> {
    await this.append({ id, status: "dispatched", text, plan });
    await this.append({ id, status: "running", text, plan });
    const preview = buildHostActionPreview(plan.action);
    await this.recordStep(id, {
      kind: "tool_call",
      title: preview.summary,
      detail: preview.detail,
    });

    hooks.notify?.(`直接执行：${buildHostActionPreview(plan.action).summary}\n`);
    if (await this.shouldStopBeforeExecution(id)) {
      return this.cancelledOutcome(id, plan, text);
    }

    // 有交互渠道时，对外动作必须先让用户看到目标与地址再执行。
    if (!(await this.approveHostAction(id, preview, plan.action, hooks))) {
      await this.recordStep(id, {
        kind: "status",
        title: "用户拒绝执行",
        detail: preview.detail,
      });
      const persisted = await this.append({
        id,
        status: "cancelled",
        text,
        plan,
        message: "用户拒绝执行",
      });
      return { id, plan, status: persisted, error: "用户拒绝执行" };
    }

    const host = await this.hostActions.run(plan.action, {
      signal: controller.signal,
    });
    const status = hostStatus(host);
    const actionable =
      status === "failed"
        ? executionFailedError(host.error?.message ?? "直接动作执行失败", id)
        : undefined;

    await this.recordStep(id, {
      kind: status === "failed" ? "status" : "tool_result",
      title: host.ok ? `已完成：${preview.summary}` : `失败：${preview.summary}`,
      detail: host.error?.message ?? preview.detail,
    });
    const persistedStatus = await this.append({
      id,
      status,
      text,
      plan,
      ...(host.error === undefined ? {} : { message: host.error.message }),
      ...(actionable === undefined ? {} : { error: actionable }),
      ...(host.program === undefined ? {} : { conclusion: host.program }),
      ...(host.pid === undefined ? {} : { stdout: `pid=${host.pid}` }),
    });

    return {
      id,
      plan,
      status: persistedStatus,
      host,
      ...(persistedStatus === "failed" && host.error !== undefined
        ? { error: host.error.message }
        : {}),
      ...(persistedStatus === "failed" && actionable !== undefined
        ? { actionableError: actionable }
        : {}),
    };
  }

  /** 具名软件：先查可调用清单，不在名单里直接拒绝，不派给执行者。 */
  private async executeAppLaunch(
    id: string,
    plan: Extract<DispatchPlan, { kind: "app-launch" }>,
    text: string,
    hooks: DispatchRunHooks,
    controller: AbortController,
  ): Promise<DispatchRunOutcome> {
    const resolved =
      this.resolveAppLaunch === undefined
        ? {
            ok: false as const,
            reason: `当前没有可用的软件清单，无法确认「${plan.target}」是否可启动。`,
          }
        : await this.resolveAppLaunch(plan.target);

    if (!resolved.ok) {
      // 拒绝发生在派发之前：不调用 host-actions，也不启动任何 agent。
      const actionable = softwareNotCallableError(plan.target, resolved.reason);
      const persistedStatus = await this.append({
        id,
        status: "failed",
        text,
        plan,
        message: resolved.reason,
        error: actionable,
      });

      return {
        id,
        plan,
        status: persistedStatus,
        ...(persistedStatus === "failed"
          ? { error: resolved.reason, actionableError: actionable }
          : {}),
      };
    }

    await this.append({ id, status: "dispatched", text, plan });
    await this.append({ id, status: "running", text, plan });
    const launchAction = {
      action: "app.launch" as const,
      target: resolved.target.id,
      path: resolved.target.path,
      risk: "low" as const,
    };
    const preview = buildHostActionPreview(launchAction);
    await this.recordStep(id, {
      kind: "tool_call",
      title: preview.summary,
      detail: preview.detail,
    });

    hooks.notify?.(`直接执行：${preview.summary}\n`);
    if (await this.shouldStopBeforeExecution(id)) {
      return this.cancelledOutcome(id, plan, text);
    }

    if (!(await this.approveHostAction(id, preview, launchAction, hooks))) {
      await this.recordStep(id, {
        kind: "status",
        title: "用户拒绝执行",
        detail: preview.detail,
      });
      const rejected = await this.append({
        id,
        status: "cancelled",
        text,
        plan,
        message: "用户拒绝执行",
      });
      return { id, plan, status: rejected, error: "用户拒绝执行" };
    }

    const host = await this.hostActions.run(
      launchAction,
      { signal: controller.signal },
    );
    const status = hostStatus(host);
    const actionable =
      status === "failed"
        ? executionFailedError(host.error?.message ?? "启动软件失败", id)
        : undefined;

    await this.recordStep(id, {
      kind: status === "failed" ? "status" : "tool_result",
      title: host.ok ? `已完成：${preview.summary}` : `失败：${preview.summary}`,
      detail: host.error?.message ?? preview.detail,
    });
    const persistedStatus = await this.append({
      id,
      status,
      text,
      plan,
      ...(host.error === undefined ? {} : { message: host.error.message }),
      ...(actionable === undefined ? {} : { error: actionable }),
      ...(host.program === undefined ? {} : { conclusion: host.program }),
      ...(host.pid === undefined ? {} : { stdout: `pid=${host.pid}` }),
    });

    return {
      id,
      plan,
      status: persistedStatus,
      host,
      ...(persistedStatus === "failed" && host.error !== undefined
        ? { error: host.error.message }
        : {}),
      ...(persistedStatus === "failed" && actionable !== undefined
        ? { actionableError: actionable }
        : {}),
    };
  }

  /**
   * Kotana 自己的桌面任务。
   *
   * 只经 agent-desktop 的白名单结构化工具执行，不接受 shell 字符串；
   * 写操作是否放行由渠道是否提供审批回调决定。
   */
  private async executeDesktopTask(
    id: string,
    plan: DesktopTaskPlan,
    text: string,
    hooks: DispatchRunHooks,
    controller: AbortController,
  ): Promise<DispatchRunOutcome> {
    // 防御性重复判定：即使规划阶段漏掉，也不创建派活记录或询问审批。
    const blocked = assessBlockedAction(text);

    if (blocked !== null) {
      await this.riskAssessment.record(
        text,
        blocked,
        "rule",
        hooks.channel ?? "unknown",
      );
      return { id, plan, status: "blocked", blocked };
    }

    if (this.runDesktopTask === undefined) {
      const message = "桌面工具还没准备好，Kotana 暂时无法自己执行桌面任务。";
      const actionable = desktopExecutorUnavailableError();
      const persistedStatus = await this.append({
        id,
        status: "failed",
        text,
        plan,
        message,
        error: actionable,
      });
      return {
        id,
        plan,
        status: persistedStatus,
        ...(persistedStatus === "failed"
          ? { error: message, actionableError: actionable }
          : {}),
      };
    }

    await this.append({ id, status: "dispatched", text, plan });
    await this.append({ id, status: "running", text, plan });
    await this.recordStep(id, {
      kind: "status",
      title: `开始处理桌面任务：${plan.capability === "im.send" ? "发送消息" : "桌面操作"}`,
    });

    hooks.notify?.(
      `Kotana 正在通过内置桌面工具 agent-desktop 执行「${plan.capability === "im.send" ? "发送消息" : "桌面操作"}」。\n`,
    );

    if (await this.shouldStopBeforeExecution(id)) {
      return this.cancelledOutcome(id, plan, text);
    }
    const allowWrites = hooks.approveDesktopWrite !== undefined;
    // 把每个桌面动作（含预览）顺序写入步骤，任务结束后可回看实际做了什么。
    let actionChain: Promise<void> = Promise.resolve();
    const onAction = (event: DesktopActionEvent): void => {
      actionChain = actionChain.then(async () => {
        if (event.phase === "start") {
          await this.recordStep(id, {
            kind: "tool_call",
            title: event.preview.summary,
            detail: event.preview.detail,
          });
          return;
        }

        if (event.phase === "done") {
          await this.recordStep(id, {
            kind: "tool_result",
            title: `已完成：${event.preview.summary}`,
            detail: event.preview.detail,
          });
          return;
        }

        await this.recordStep(id, {
          kind: "status",
          title: `失败：${event.preview.summary}`,
          detail:
            event.errorCode === undefined
              ? event.preview.detail
              : `${event.preview.detail}\n错误：${event.errorCode}`,
        });
      });
    };
    const outcome = await this.runDesktopTask({
      text,
      allowWrites,
      ...(hooks.approveDesktopWrite === undefined
        ? {}
        : { approve: hooks.approveDesktopWrite }),
      ...(hooks.notify === undefined ? {} : { notify: hooks.notify }),
      onAction,
      signal: controller.signal,
    });
    await actionChain;
    const status = desktopStatus(outcome);
    const message =
      outcome.status === "done" ? outcome.text : outcome.error ?? outcome.text;
    const actionable =
      status === "failed"
        ? toActionableError(new Error(message), { dispatchId: id })
        : undefined;

    await this.recordStep(id, {
      kind: status === "failed" ? "status" : "final",
      title: status === "failed" ? "桌面任务失败" : "桌面任务结束",
      detail: message,
    });
    const persistedStatus = await this.append({
      id,
      status,
      text,
      plan,
      ...(outcome.status === "done"
        ? { conclusion: outcome.text }
        : { message: message.slice(0, 500) }),
      ...(actionable === undefined ? {} : { error: actionable }),
    });

    return {
      id,
      plan,
      status: persistedStatus,
      desktop: outcome,
      ...(persistedStatus === "failed" ? { error: message } : {}),
      ...(persistedStatus === "failed" && actionable !== undefined
        ? { actionableError: actionable }
        : {}),
    };
  }
  /** agent 工单：先做派活准备，再把完整执行契约交给管家。 */
  private async executeAgentJob(
    id: string,
    plan: Extract<DispatchPlan, { kind: "agent-job" }>,
    text: string,
    hooks: DispatchRunHooks,
    controller: AbortController,
  ): Promise<DispatchRunOutcome> {
    let preparation: DispatchPreparation;

    try {
      preparation = await this.prepareAgentJob(
        text,
        hooks.notify ?? (() => undefined),
      );
    } catch (error) {
      if (error instanceof DispatchRefusalError) {
        // 没有执行者具备所需能力：明确拒绝，不退回 dsh 硬试。
        const actionable =
          error.actionable ?? noCapableExecutorError(error.message);
        const persistedStatus = await this.append({
          id,
          status: "failed",
          text,
          plan,
          message: error.message,
          error: actionable,
        });

        return {
          id,
          plan,
          status: persistedStatus,
          ...(persistedStatus === "failed"
            ? { error: error.message, actionableError: actionable }
            : {}),
        };
      }

      throw error;
    }
    // 能力路由判定为 Kotana 自执行的桌面任务。
    if (preparation.kind === "desktop") {
      return this.executeDesktopTask(
        id,
        {
          kind: "desktop-task",
          prompt: text,
          capability: preparation.capability,
          risk: "medium",
        },
        text,
        hooks,
        controller,
      );
    }

    hooks.onAgentSelected?.(preparation);

    const contract = resolveContract(this.cwd, {
      timeoutMs: this.timeoutMs,
    });
    await this.append({
      id,
      status: "dispatched",
      text,
      plan,
      agentId: preparation.agentId,
      capability: preparation.capability,
      capabilityLabel: preparation.capabilityLabel,
      agentName: preparation.agentName,
      cwd: contract.cwd,
      ...(preparation.fallbackReason === undefined
        ? {}
        : {
            fallbackReason: preparation.fallbackReason,
            ...(preparation.preferredAgentId === undefined
              ? {}
              : { preferredAgentId: preparation.preferredAgentId }),
            ...(preparation.preferredAgentName === undefined
              ? {}
              : { preferredAgentName: preparation.preferredAgentName }),
          }),
    });

    const task = this.steward.submit({
      text,
      context: {
        agentId: preparation.agentId,
        ...(preparation.agentRole === undefined
          ? {}
          : { agentRole: preparation.agentRole }),
        toolCatalog: preparation.toolCatalog,
      },
    });
    await this.append({
      id,
      status: "running",
      text,
      plan,
      agentId: preparation.agentId,
      stewardTaskId: task.id,
      cwd: contract.cwd,
    });

    if (await this.shouldStopBeforeExecution(id)) {
      return this.cancelledOutcome(id, plan, text);
    }
    // 步骤事件按顺序落盘；外部回调照常实时触发，不等待磁盘。
    let stepChain: Promise<void> = Promise.resolve();
    const onEvent = (event: AgentEvent): void => {
      stepChain = stepChain
        .then(() => this.recordAgentEventStep(id, event))
        .catch(() => undefined);
      hooks.onEvent?.(event);
    };

    const report = await this.steward.dispatch(task, {
      contract,
      signal: controller.signal,
      onEvent,
    });
    await stepChain;

    const status = reportStatus(report.outcome);
    const durationMs = report.durationMs;
    const artifacts = parseArtifacts(report.text, report.conclusion);
    const actionable = this.reportError(id, status, report, durationMs);

    await this.recordStep(id, {
      kind: "final",
      title: `验收结论：${status}`,
      ...(report.conclusion === undefined ? {} : { detail: report.conclusion }),
      durationMs,
    });
    const persistedStatus = await this.append({
      id,
      status,
      text,
      plan,
      agentId: preparation.agentId,
      stewardTaskId: task.id,
      cwd: contract.cwd,
      ...(report.exitCode === undefined ? {} : { exitCode: report.exitCode }),
      ...(report.stdout === undefined ? {} : { stdout: report.stdout }),
      ...(report.stderr === undefined ? {} : { stderr: report.stderr }),
      ...(report.toolCalls === undefined ? {} : { toolCalls: report.toolCalls }),
      ...(report.conclusion === undefined
        ? {}
        : { conclusion: report.conclusion }),
      durationMs,
      ...(artifacts.length === 0 ? {} : { artifacts }),
      ...(actionable === undefined ? {} : { error: actionable }),
      ...(report.outcome === "done" || report.outcome === "needs-approval"
        ? {}
        : { message: report.text.slice(0, 500) }),
    });
    await this.journal.appendReport(this.now(), report);
    this.emitChange({ dispatchId: id });
    await this.recordUsage({
      id,
      agentId: preparation.agentId,
      agentName: preparation.agentName,
      capability: preparation.capability,
      durationMs,
      degraded: preparation.fallbackReason !== undefined,
      ...(preparation.preferredAgentId === undefined
        ? {}
        : { preferredAgentId: preparation.preferredAgentId }),
      ...(preparation.preferredAgentName === undefined
        ? {}
        : { preferredAgentName: preparation.preferredAgentName }),
      ...(preparation.fallbackReason === undefined
        ? {}
        : { fallbackReason: preparation.fallbackReason }),
      status,
      at: this.now(),
    });

    return {
      id,
      plan,
      status: persistedStatus,
      preparation,
      report,
      ...(persistedStatus === "failed" && actionable !== undefined
        ? { actionableError: actionable }
        : {}),
    };
  }



  /** 记录派活用量；计量失败不能改变派活结果。 */
  private async recordUsage(
    input: RecordDispatchUsageInput,
  ): Promise<void> {
    if (this.recordDispatchUsage === undefined) {
      return;
    }

    try {
      await this.recordDispatchUsage(input);
    } catch (error) {
      this.onError(error);
    }
  }

  /** 把验收结论映射成可操作错误；只对失败类结论生成。 */
  private reportError(
    id: string,
    status: DispatchRecordStatus,
    report: StewardReport,
    durationMs: number | undefined,
  ): ActionableError | undefined {
    if (status === "timed-out") {
      return executionTimeoutError(id, durationMs);
    }

    if (status === "needs-approval") {
      return approvalRequiredError(report.text);
    }

    if (status === "completed" || status === "cancelled") {
      return undefined;
    }

    return report.error ?? executionFailedError(report.text || "执行者没有完成", id);
  }

  /** 把 AgentEvent 转成步骤事件并落盘。 */
  private async recordAgentEventStep(
    id: string,
    event: AgentEvent,
  ): Promise<void> {
    const raw = event.raw;
    const kind = event.kind;
    const toolName = readRawText(raw, ["tool", "name", "toolName"]);

    await this.recordStep(id, {
      kind,
      at: event.at,
      title: stepTitle(kind, toolName),
      ...(toolName === undefined ? {} : { toolName }),
      ...(readRawText(raw, ["toolCallId", "tool_call_id", "id"]) === undefined
        ? {}
        : {
            toolCallId: readRawText(raw, [
              "toolCallId",
              "tool_call_id",
              "id",
            ]) as string,
          }),
      ...(stepDetail(kind, raw) === undefined
        ? {}
        : { detail: stepDetail(kind, raw) as string }),
      ...(readRawNumber(raw, ["durationMs", "duration_ms"]) === undefined
        ? {}
        : {
            durationMs: readRawNumber(raw, [
              "durationMs",
              "duration_ms",
            ]) as number,
          }),
    });
  }

  /** 追加一条步骤事件；失败只影响记录，不影响任务本身。 */
  private async recordStep(
    id: string,
    step: {
      readonly kind: DispatchStepKind;
      readonly title: string;
      readonly at?: string;
      readonly detail?: string;
      readonly toolName?: string;
      readonly toolCallId?: string;
      readonly durationMs?: number;
    },
  ): Promise<void> {
    const event: DispatchStepEvent = {
      schemaVersion: 1,
      dispatchId: id,
      at: step.at ?? this.now(),
      kind: step.kind,
      title: sanitizeStepText(step.title, 120),
      ...(step.detail === undefined
        ? {}
        : { detail: sanitizeStepText(step.detail) }),
      ...(step.toolName === undefined
        ? {}
        : { toolName: sanitizeStepText(step.toolName, 80) }),
      ...(step.toolCallId === undefined ? {} : { toolCallId: step.toolCallId }),
      ...(step.durationMs === undefined ? {} : { durationMs: step.durationMs }),
    };

    await this.journal.appendStep(event).catch(() => undefined);
    this.emitChange({ dispatchId: id });
  }

  /**
   * 追加生命周期事件；终态通过存储端口仲裁，避免取消与完成竞态覆盖。
   * 返回实际状态，调用方可把用户看到的结果与持久化事实保持一致。
   */
  private async append(event: DispatchEventInput): Promise<DispatchRecordStatus> {
    const run = this.runs.get(event.id);
    const current = await this.journal.get(event.id);

    if (
      current?.status === "cancellation-requested" &&
      !isTerminalStatus(event.status)
    ) {
      return current.status;
    }

    const actual =
      (run?.cancelRequested === true || current?.status === "cancellation-requested") &&
      isTerminalStatus(event.status)
        ? {
            ...event,
            status: "cancelled" as const,
            message: run?.cancelReason ?? event.message ?? "用户取消",
          }
        : event;

    if (isTerminalStatus(actual.status)) {
      let result = await this.journal.tryAppendTerminal({
        schemaVersion: 1,
        at: this.now(),
        ...actual,
        status: actual.status as TerminalDispatchStatus,
      });
      // 若 cancel() 在 journal.get 与 tryAppendTerminal 之间写入了 cancellation-requested，
      // 非 cancelled 终态会被仲裁拒绝；此时必须补写 cancelled 终态，避免工单永久卡在取消中。
      if (
        !result.applied &&
        result.status === "cancellation-requested" &&
        actual.status !== "cancelled"
      ) {
        result = await this.journal.tryAppendTerminal({
          schemaVersion: 1,
          at: this.now(),
          ...actual,
          status: "cancelled",
          message: run?.cancelReason ?? actual.message ?? "用户取消",
        });
      }
      const status = result.status ?? actual.status;
      if (run !== undefined) {
        run.finalStatus = status;
      }
      this.emitChange({ dispatchId: event.id });
      return status;
    }

    await this.journal.append({
      schemaVersion: 1,
      at: this.now(),
      ...actual,
    });
    if (run !== undefined) {
      run.finalStatus = actual.status;
    }
    this.emitChange({ dispatchId: event.id });
    return actual.status;
  }
}

type TerminalDispatchStatus = "completed" | "failed" | "timed-out" | "cancelled";

function isTerminalStatus(status: DispatchRecordStatus): status is TerminalDispatchStatus {
  return TERMINAL_STATUSES.has(status);
}

/** 宿主机动作结果映射成派活状态。 */
function hostStatus(result: HostActionResult): DispatchRecordStatus {
  if (result.ok) {
    return "completed";
  }

  return result.error?.code === "CANCELLED" ? "cancelled" : "failed";
}

/** 下属验收结论映射成派活状态。 */
function reportStatus(outcome: StewardReport["outcome"]): DispatchRecordStatus {
  switch (outcome) {
    case "done":
      return "completed";
    case "needs-approval":
      return "needs-approval";
    case "timed-out":
      return "timed-out";
    case "cancelled":
      return "cancelled";
    case "failed":
      return "failed";
  }
}

/** 桌面任务结束状态映射成派活状态。 */
function desktopStatus(outcome: DesktopTaskOutcome): DispatchRecordStatus {
  switch (outcome.status) {
    case "done":
      return "completed";
    case "cancelled":
      return "cancelled";
    case "failed":
    case "max-rounds":
    case "blocked":
      // blocked 已在进入桌面任务前处理；这里只做类型收敛，不会落成失败任务。
      return "failed";
  }
}

/** 步骤标题；只给时间线一行摘要。 */
function stepTitle(kind: DispatchStepKind, toolName: string | undefined): string {
  switch (kind) {
    case "tool_call":
      return toolName === undefined ? "工具调用" : `工具调用：${toolName}`;
    case "tool_result":
      return toolName === undefined ? "工具结果" : `工具结果：${toolName}`;
    case "thinking":
      return "思考";
    case "text":
      return "输出片段";
    case "final":
      return "最终回传";
    case "status":
      return "状态更新";
  }
}

/** 从 AgentEvent.raw 里取一段可读摘要。 */
function stepDetail(
  kind: DispatchStepKind,
  raw: Record<string, unknown>,
): string | undefined {
  switch (kind) {
    case "tool_call":
      return serialize(raw["arguments"] ?? raw["args"] ?? raw["input"]);
    case "tool_result":
      return readRawText(raw, ["output", "result", "text", "content"]);
    case "thinking":
    case "text":
      return readRawText(raw, ["text", "content", "message", "delta"]);
    case "final":
      return readRawText(raw, ["text", "content", "message"]);
    case "status":
      return readRawText(raw, ["message", "status", "text"]);
  }
}

/** 读取 raw 中第一个非空字符串字段。 */
function readRawText(
  raw: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = raw[key];

    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }

  return undefined;
}

/** 读取 raw 中第一个有限数字字段。 */
function readRawNumber(
  raw: Record<string, unknown>,
  keys: readonly string[],
): number | undefined {
  for (const key of keys) {
    const value = raw[key];

    if (typeof value === "number" && Number.isFinite(value)) {
      return Math.max(0, value);
    }
  }

  return undefined;
}

/** 把任意值序列化成一段可读文本；无法序列化时退回 String。 */
function serialize(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === "string") {
    return value.trim() === "" ? undefined : value.trim();
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 从回传文本里解析 `产物：<路径>` 行。 */
function parseArtifacts(
  text: string,
  conclusion: string | undefined,
): readonly DispatchArtifact[] {
  const sources = [text, conclusion ?? ""];
  const artifacts: DispatchArtifact[] = [];
  const seen = new Set<string>();

  for (const source of sources) {
    for (const line of source.split(/\r?\n/u)) {
      const match = /^\s*产物[：:]\s*(.+)$/u.exec(line);

      if (match === null) {
        continue;
      }

      for (const part of match[1]!.split(/[、；;]/u)) {
        const path = part.trim();

        if (path === "" || seen.has(path)) {
          continue;
        }

        seen.add(path);
        artifacts.push({
          label: basename(path) || path,
          path,
          kind: isDirectoryPath(path) ? "directory" : "file",
        });
      }
    }
  }

  return artifacts;
}

/** 把风险判定结果收敛成阻断计划，供 run/start 在写入记录前返回。 */
function blockedPlan(
  text: string,
  decision: BlockedActionDecision,
): BlockedActionPlan {
  return { kind: "blocked", prompt: text.trim(), decision };
}

/** 简单判断路径是否目录；没有扩展名或以分隔符结尾时按目录处理。 */
function isDirectoryPath(path: string): boolean {
  if (/[\\/]$/u.test(path)) {
    return true;
  }

  const name = basename(path);
  return name !== "" && !name.includes(".");
}
