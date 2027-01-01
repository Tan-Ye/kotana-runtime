/**
 * 受控桌面 GUI 操作宿主应用服务（Module 4B）。
 *
 * 核心安全与门禁链路：
 * 1. 默认全局关闭（enabled=false），与 `desktop-observer` 只读绑定彻底解耦；
 * 2. 新增写授权强制 `confirm=true` + 三元组（hwnd/pid/processStartTime）+ 非空 allowedActions + 非空 allowedRegions，
 *    且 allowActivate 默认 false（开启需 confirm=true）；
 * 3. T0 preflight（干跑）：检测 WINDOW_BINDING_MISMATCH 立即自动禁用授权；
 * 4. T1 click/scroll：区域白名单 + confirm=true；
 * 5. T2 type_text/hotkey：凭据拦截 + T4 规则拦截 + ApprovalService 审批（ActionPreview kind="desktop"）；
 * 6. T3 submit_key/submit_click：强制 ApprovalService（永不可豁免）+ 审批后二次复验急停/三元组/前景/遮挡；
 * 7. T4 危险热键、risk-policy 不可逆规则与冒充主人：永久硬阻断（零审批、零 SendInput）；
 * 8. 锁顺序严格固定 `withGrantLock(grantId) -> withGlobalWriteLock()`，且绝不在持锁期间等待审批；
 * 9. 每分钟速率上限、连续失败 3 次自动熔断（circuit_open）、三元组失配立即禁用（binding_mismatch），
 *    并可选调用只读 observerPort 记录操作前后帧指纹至不可变回执。
 */
import {
  isPointWithinNormalizedGrantRegions,
  type ChatGuiAllowedActionKind,
} from "../domain/chat-gui-proposal.js";
import type { ApprovalOrigin, ApprovalRequest } from "../domain/approval.js";
import {
  DESKTOP_OPERATOR_SCHEMA_VERSION,
  buildGuiActionPreview,
  classifyGuiAction,
  createDefaultDesktopOperatorSettings,
  describeGuiActionBrief,
  normalizeDesktopOperatorSettings,
  mergeDesktopOperatorSettings,
  sanitizeGuiAuditText,
  validateGuiAllowedActions,
  validateGuiAllowedRegions,
  validateGuiWindowTarget,
  type DesktopOperatorSettings,
  type GuiAction,
  type GuiActionKind,
  type GuiActionReceipt,
  type GuiActionReceiptStatus,
  type GuiAuditKind,
  type GuiAuditRecord,
  type GuiCoordinateSpace,
  type GuiFocusPolicy,
  type GuiFrameFingerprintSnapshot,
  type GuiGrantHealth,
  type GuiPoint,
  type GuiRegionRect,
  type GuiRiskTier,
  type GuiWindowTarget,
  type GuiWriteGrant,
  type UpdateDesktopOperatorSettingsInput,
} from "../domain/desktop-operator.js";
import { ExecutionPausedError } from "../domain/execution-control.js";
import { createDomainId } from "../domain/identity.js";
import type { DesktopObserverPort } from "../ports/desktop-observer.js";
import {
  DESKTOP_OPERATOR_PORT_ERROR_CODES,
  isDesktopOperatorPortError,
  type DesktopOperatorPort,
  type DesktopOperatorPreflightResult,
  type DesktopOperatorWindowState,
} from "../ports/desktop-operator.js";
import type {
  DesktopOperatorStore,
  GuiReceiptListOptions,
} from "../ports/desktop-operator-store.js";
import type { ExecutionControl } from "../ports/execution-control.js";
import type { ApprovalService } from "./approval-service.js";

const PAUSED_MESSAGE =
  "已急停：已停止所有受控 GUI 操作，请先恢复执行。";

const RATE_LIMIT_WINDOW_MS = 60_000;

export interface DesktopOperatorServiceOptions {
  readonly port: DesktopOperatorPort;
  readonly store: DesktopOperatorStore;
  readonly approvalService: Pick<ApprovalService, "request" | "expireRequest">;
  readonly executionControl?: Pick<
    ExecutionControl,
    "isPaused" | "registerRun"
  >;
  /** 可选只读观察端口：用于记录操作前后帧指纹（失败不阻断操作）。 */
  readonly observerPort?: Pick<DesktopObserverPort, "capture">;
  readonly now?: () => string;
}

export interface DesktopOperatorCounters {
  readonly preflights: number;
  readonly completed: number;
  readonly blocked: number;
  readonly failed: number;
  readonly approvalDenied: number;
  readonly rateLimited: number;
  readonly mismatchDisarmed: number;
  readonly circuitOpened: number;
  readonly chatProposalsQueued: number;
  readonly chatProposalsBlocked: number;
}

export interface DesktopOperatorSnapshot {
  readonly settings: DesktopOperatorSettings;
  readonly grants: readonly GuiWriteGrant[];
  readonly recentReceipts: readonly GuiActionReceipt[];
  readonly recentAudits: readonly GuiAuditRecord[];
  readonly counters: DesktopOperatorCounters;
  readonly paused: boolean;
}

export interface AddGuiGrantInput {
  readonly label: string;
  readonly target: GuiWindowTarget;
  readonly allowedActions: readonly GuiActionKind[];
  readonly allowedRegions: readonly GuiRegionRect[];
  readonly coordinateSpace?: GuiCoordinateSpace;
  readonly allowActivate?: boolean;
  readonly observerBindingId?: string;
  readonly enabled?: boolean;
  readonly confirm?: boolean;
}

export interface UpdateGuiGrantPatch {
  readonly label?: string;
  readonly allowedActions?: readonly GuiActionKind[];
  readonly allowedRegions?: readonly GuiRegionRect[];
  readonly coordinateSpace?: GuiCoordinateSpace;
  readonly allowActivate?: boolean;
  readonly observerBindingId?: string | null;
  readonly enabled?: boolean;
}

export interface UpdateGuiGrantOptions {
  readonly confirm?: boolean;
}

export interface PreflightGuiGrantOptions {
  readonly coordinateSpace?: GuiCoordinateSpace;
  readonly point?: GuiPoint;
  readonly signal?: AbortSignal;
}

export interface ExecuteGuiActionInput {
  readonly grantId: string;
  readonly action: GuiAction;
  readonly confirm?: boolean;
  readonly origin?: ApprovalOrigin;
  readonly requesterId?: string;
  readonly taskId?: string;
  /** 强制走审批流（日常对话提案对 T1 也强制审批，永不自动执行）。 */
  readonly forceApproval?: boolean;
  /** 触发来源：显式入口或日常对话提案。 */
  readonly proposalSource?: "explicit" | "chat_proposal";
  /** 关联的用户原话摘要（脱敏后写入审批请求）。 */
  readonly taskText?: string;
  readonly onApprovalRequested?: (request: ApprovalRequest) => void | Promise<void>;
  readonly signal?: AbortSignal;
}

export interface QueueChatGuiProposalInput {
  readonly grantId: string;
  readonly action: GuiAction;
  readonly origin: ApprovalOrigin;
  readonly taskText: string;
  readonly taskId?: string;
  readonly requesterId?: string;
  readonly signal?: AbortSignal;
}

export type QueueChatGuiProposalResult =
  | {
      readonly status: "queued";
      readonly approvalRequest: ApprovalRequest;
      readonly grantId: string;
      readonly grantLabel: string;
      readonly tier: "T1" | "T2";
      readonly actionKind: ChatGuiAllowedActionKind;
      readonly summary: string;
      readonly whenSettled: Promise<GuiActionReceipt>;
    }
  | {
      readonly status: "blocked";
      readonly code: string;
      readonly reason: string;
      readonly grantId?: string;
      readonly actionKind?: string;
      readonly receipt?: GuiActionReceipt;
    };

export class DesktopOperatorService {
  private readonly port: DesktopOperatorPort;
  private readonly store: DesktopOperatorStore;
  private readonly approvalService: Pick<
    ApprovalService,
    "request" | "expireRequest"
  >;
  private readonly executionControl:
    | Pick<ExecutionControl, "isPaused" | "registerRun">
    | undefined;
  private readonly observerPort:
    | Pick<DesktopObserverPort, "capture">
    | undefined;
  private readonly now: () => string;

  /** 按 grantId 的写/改串行锁。 */
  private readonly grantLocks = new Map<string, Promise<void>>();
  /** 全局 GUI 写串行锁（避免多窗口同时争抢前台焦点与键鼠输入）。 */
  private globalWriteLock: Promise<void> = Promise.resolve();
  /** grants.json 读-改-写叶子锁（绝不包裹外部端口调用或审批等待，防多 grant 并发覆盖）。 */
  private grantsMutationLock: Promise<void> = Promise.resolve();
  /** 滑动窗口内已发起的写操作时间戳（毫秒）。 */
  private actionTimestamps: number[] = [];

  private readonly counters = {
    preflights: 0,
    completed: 0,
    blocked: 0,
    failed: 0,
    approvalDenied: 0,
    rateLimited: 0,
    mismatchDisarmed: 0,
    circuitOpened: 0,
    chatProposalsQueued: 0,
    chatProposalsBlocked: 0,
  };

  constructor(options: DesktopOperatorServiceOptions) {
    this.port = options.port;
    this.store = options.store;
    this.approvalService = options.approvalService;
    this.executionControl = options.executionControl;
    this.observerPort = options.observerPort;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 共享全局 GUI 写串行锁（供 QQ 窗口桥接等受控自动写操作避免争抢焦点与输入）。 */
  async runWithGlobalWriteLock<T>(task: () => Promise<T>): Promise<T> {
    return this.withGlobalWriteLock(task);
  }

  /** 读取完整状态快照。 */
  async getSnapshot(): Promise<DesktopOperatorSnapshot> {
    const [settings, grants, recentReceipts, recentAudits] = await Promise.all([
      this.getSettings(),
      this.store.listGrants(),
      this.store.listReceipts({ limit: 30 }),
      this.store.listAudits(40),
    ]);
    return {
      settings,
      grants,
      recentReceipts,
      recentAudits,
      counters: { ...this.counters },
      paused: this.executionControl?.isPaused() ?? false,
    };
  }

  async getSettings(): Promise<DesktopOperatorSettings> {
    const stored = await this.store.loadSettings();
    if (stored !== null) {
      return normalizeDesktopOperatorSettings(stored, this.now());
    }
    const defaults = createDefaultDesktopOperatorSettings(this.now());
    await this.store.saveSettings(defaults);
    return defaults;
  }

  async updateSettings(
    patch: UpdateDesktopOperatorSettingsInput,
  ): Promise<DesktopOperatorSettings> {
    const current = await this.getSettings();
    const next = mergeDesktopOperatorSettings(current, patch, this.now());
    await this.store.saveSettings(next);
    await this.appendAudit(
      "settings.updated",
      `更新受控 GUI 设置（enabled=${next.enabled}, allowChatProposals=${next.allowChatProposals}, maxPerMin=${next.maxActionsPerMinute}, maxFailures=${next.maxConsecutiveFailures}, maxText=${next.maxTextLength}, fingerprints=${next.captureFrameFingerprints}）`,
    );
    return next;
  }

  async listGrants(): Promise<readonly GuiWriteGrant[]> {
    return this.store.listGrants();
  }

  async listReceipts(
    options?: GuiReceiptListOptions,
  ): Promise<readonly GuiActionReceipt[]> {
    return this.store.listReceipts(options);
  }

  async listAudits(limit = 50): Promise<readonly GuiAuditRecord[]> {
    return this.store.listAudits(limit);
  }

  /** 新增显式确认的强绑定写授权（与只读绑定彻底解耦）。 */
  async addGrant(input: AddGuiGrantInput): Promise<GuiWriteGrant> {
    if (this.executionControl?.isPaused()) {
      throw new ExecutionPausedError(PAUSED_MESSAGE);
    }
    if (input.confirm !== true) {
      throw new Error("新增桌面 GUI 写授权需要显式确认（confirm=true）");
    }
    const label = input.label.trim();
    if (!label) {
      throw new Error("写授权标签 label 不能为空");
    }
    const target = validateGuiWindowTarget(input.target);
    const allowedActions = validateGuiAllowedActions(input.allowedActions);
    const allowedRegions = validateGuiAllowedRegions(input.allowedRegions);
    const coordinateSpace: GuiCoordinateSpace =
      input.coordinateSpace === "window" ? "window" : "client";
    const allowActivate = input.allowActivate === true;

    const preflight = await this.withAbortControl(undefined, (signal) =>
      this.port.preflight(target, {
        coordinateSpace,
        allowedRegions,
        signal,
      }),
    );

    const win = preflight.window;
    const normalizedTarget: GuiWindowTarget = {
      hwnd: win.hwnd,
      pid: win.pid,
      processStartTime: win.processStartTime,
    };
    const nowIso = this.now();
    const observerBindingId = input.observerBindingId?.trim() || undefined;
    const grant: GuiWriteGrant = {
      id: `gui-${createDomainId().slice(0, 8)}`,
      label,
      target: normalizedTarget,
      allowedActions,
      allowedRegions,
      coordinateSpace,
      allowActivate,
      ...(observerBindingId === undefined ? {} : { observerBindingId }),
      enabled: input.enabled ?? true,
      health: windowStateToHealth(win.state),
      consecutiveFailures: 0,
      windowTitleSnapshot: win.title,
      processNameSnapshot: win.processName,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.withGrantsMutationLock(async () => {
      const existing = await this.store.listGrants();
      const duplicate = existing.find(
        (item) =>
          item.target.hwnd.toLowerCase() === normalizedTarget.hwnd.toLowerCase() &&
          item.target.pid === normalizedTarget.pid &&
          item.target.processStartTime === normalizedTarget.processStartTime,
      );
      if (duplicate !== undefined) {
        throw new Error(
          `该窗口三元组已存在写授权（grantId=${duplicate.id}, label=${duplicate.label}）`,
        );
      }
      await this.store.saveGrants([...existing, grant]);
    });

    await this.appendAudit(
      "grant.added",
      `新增 GUI 写授权：${grant.label}（${win.processName} ${win.hwnd} pid=${win.pid}, allowActivate=${grant.allowActivate}, actions=${allowedActions.join(",")}）`,
      grant.id,
    );
    return grant;
  }

  /** 更新写授权（禁止篡改三元组；禁止原地复活 binding_mismatch；开启 allowActivate 或解除熔断需 confirm=true）。 */
  async updateGrant(
    grantId: string,
    patch: UpdateGuiGrantPatch,
    options?: UpdateGuiGrantOptions,
  ): Promise<GuiWriteGrant> {
    return this.withGrantLock(grantId, async () => {
      const { next, resettingCircuit } = await this.withGrantsMutationLock(
        async () => {
          const grants = await this.store.listGrants();
          const index = grants.findIndex((item) => item.id === grantId);
          if (index === -1) {
            throw new Error(`未找到 GUI 写授权：${grantId}`);
          }
          const current = grants[index]!;
          const label =
            patch.label === undefined ? current.label : patch.label.trim();
          if (!label) {
            throw new Error("写授权标签 label 不能为空");
          }

          if (patch.enabled === true && current.health === "binding_mismatch") {
            throw new Error(
              "该写授权已因窗口三元组失配被永久禁用，禁止原地重新启用；请移除后对目标窗口重新授权。",
            );
          }

          const enablingAllowActivate =
            patch.allowActivate === true && !current.allowActivate;
          if (enablingAllowActivate && options?.confirm !== true) {
            throw new Error(
              "开启 allowActivate（允许主动置前窗口）必须显式确认（confirm=true）",
            );
          }

          const isResettingCircuit =
            patch.enabled === true && current.health === "circuit_open";
          if (isResettingCircuit && options?.confirm !== true) {
            throw new Error(
              "重新启用已熔断（circuit_open）的写授权必须显式确认（confirm=true）",
            );
          }

          const allowedActions =
            patch.allowedActions === undefined
              ? current.allowedActions
              : validateGuiAllowedActions(patch.allowedActions);
          const allowedRegions =
            patch.allowedRegions === undefined
              ? current.allowedRegions
              : validateGuiAllowedRegions(patch.allowedRegions);
          const coordinateSpace =
            patch.coordinateSpace ?? current.coordinateSpace;
          const allowActivate = patch.allowActivate ?? current.allowActivate;
          const enabled = patch.enabled ?? current.enabled;
          const nowIso = this.now();

          const nextBase: GuiWriteGrant = {
            ...current,
            label,
            allowedActions,
            allowedRegions,
            coordinateSpace,
            allowActivate,
            enabled,
            ...(isResettingCircuit
              ? { health: "active" as const, consecutiveFailures: 0 }
              : {}),
            updatedAt: nowIso,
          };

          let updatedGrant: GuiWriteGrant;
          if (isResettingCircuit) {
            const { lastFailureReason: _cleared, ...withoutReason } = nextBase;
            updatedGrant = withoutReason;
          } else {
            updatedGrant = nextBase;
          }

          if (patch.observerBindingId === null) {
            const { observerBindingId: _removed, ...withoutObs } = updatedGrant;
            updatedGrant = withoutObs;
          } else if (patch.observerBindingId !== undefined) {
            const trimmedObs = patch.observerBindingId.trim();
            if (trimmedObs) {
              updatedGrant = { ...updatedGrant, observerBindingId: trimmedObs };
            } else {
              const { observerBindingId: _removed, ...withoutObs } =
                updatedGrant;
              updatedGrant = withoutObs;
            }
          }

          const updated = [...grants];
          updated[index] = updatedGrant;
          await this.store.saveGrants(updated);
          return { next: updatedGrant, resettingCircuit: isResettingCircuit };
        },
      );

      await this.appendAudit(
        "grant.updated",
        `更新 GUI 写授权：${next.label}（enabled=${next.enabled}, allowActivate=${next.allowActivate}${resettingCircuit ? ", 已重置熔断" : ""}）`,
        next.id,
      );
      return next;
    });
  }

  /** 移除写授权（与同 grantId 操作串行）。 */
  async removeGrant(grantId: string): Promise<boolean> {
    return this.withGrantLock(grantId, async () => {
      const removed = await this.withGrantsMutationLock(async () => {
        const grants = await this.store.listGrants();
        const target = grants.find((item) => item.id === grantId);
        if (target === undefined) {
          return undefined;
        }
        await this.store.saveGrants(
          grants.filter((item) => item.id !== grantId),
        );
        return target;
      });
      if (removed === undefined) {
        return false;
      }
      await this.appendAudit(
        "grant.removed",
        `移除 GUI 写授权：${removed.label}`,
        grantId,
      );
      return true;
    });
  }

  /** T0 只读预检（干跑）：检测三元组失配时立即自动禁用对应写授权。 */
  async preflightGrant(
    grantId: string,
    options?: PreflightGuiGrantOptions,
  ): Promise<DesktopOperatorPreflightResult> {
    if (this.executionControl?.isPaused()) {
      throw new ExecutionPausedError(PAUSED_MESSAGE);
    }

    const grant = await this.requireGrant(grantId);
    const coordinateSpace = options?.coordinateSpace ?? grant.coordinateSpace;

    try {
      const result = await this.withAbortControl(options?.signal, (signal) =>
        this.port.preflight(grant.target, {
          coordinateSpace,
          ...(options?.point === undefined ? {} : { point: options.point }),
          allowedRegions: grant.allowedRegions,
          signal,
        }),
      );
      this.counters.preflights += 1;
      await this.appendAudit(
        "preflight.checked",
        `预检 GUI 授权「${grant.label}」：operable=${result.operable}, isForeground=${result.isForeground}${result.blockers.length > 0 ? `, blockers=${result.blockers.join(",")}` : ""}`,
        grant.id,
      );
      return result;
    } catch (error) {
      if (
        isDesktopOperatorPortError(error) &&
        error.code === DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH
      ) {
        await this.withGrantLock(grant.id, () =>
          this.disarmGrantMismatch(grant.id, error.message),
        );
      }
      throw error;
    }
  }

  /** 记录日常对话提案在进入审批队列前被拦截的审计事件。 */
  async recordChatProposalBlocked(
    reason: string,
    grantId?: string,
  ): Promise<void> {
    this.counters.chatProposalsBlocked += 1;
    await this.appendAudit(
      "chat_proposal.blocked",
      `日常对话 GUI 提案已拦截：${sanitizeGuiAuditText(reason, 220)}`,
      grantId,
    );
  }

  /**
   * 将日常对话提出的 T1/T2 动作非阻塞入队至统一审批流。
   *
   * 强边界：
   * - 禁远程 QQ 来源、禁全局急停态、禁双开关任一关闭；
   * - 永久禁止 T3（submit_key / submit_click）对话提案；
   * - 强制走 ApprovalService 审批（含 T1 click/scroll），审批落盘即返回，绝不阻塞 chat.send；
   * - 用户批准后在后台由 executeAction 固定写锁与锁内二次复验执行。
   */
  async queueChatProposal(
    input: QueueChatGuiProposalInput,
  ): Promise<QueueChatGuiProposalResult> {
    const block = async (
      code: string,
      reason: string,
      opts?: { readonly grantId?: string; readonly actionKind?: string; readonly receipt?: GuiActionReceipt },
    ): Promise<QueueChatGuiProposalResult> => {
      await this.recordChatProposalBlocked(
        `${code}：${reason}`,
        opts?.grantId ?? input.grantId,
      );
      return {
        status: "blocked",
        code,
        reason,
        ...(opts?.grantId === undefined ? {} : { grantId: opts.grantId }),
        ...(opts?.actionKind === undefined ? {} : { actionKind: opts.actionKind }),
        ...(opts?.receipt === undefined ? {} : { receipt: opts.receipt }),
      };
    };

    if (input.origin === "qq") {
      return block(
        "REMOTE_ORIGIN_FORBIDDEN",
        "日常对话 GUI 提案仅支持本机入口，不允许从 QQ 远程发起。",
        { actionKind: input.action.kind },
      );
    }

    if (this.executionControl?.isPaused()) {
      return block("PAUSED", PAUSED_MESSAGE, { actionKind: input.action.kind });
    }

    const settings = await this.getSettings();
    if (!settings.enabled || !settings.allowChatProposals) {
      return block(
        "CHAT_PROPOSALS_DISABLED",
        "尚未同时开启受控操作总开关与日常对话提案开关（enabled / allowChatProposals）。",
        { actionKind: input.action.kind },
      );
    }

    if (
      input.action.kind === "submit_key" ||
      input.action.kind === "submit_click"
    ) {
      return block(
        "CHAT_PROPOSAL_T3_FORBIDDEN",
        "日常对话禁止提案 T3 提交动作（submit_key / submit_click）。",
        { actionKind: input.action.kind },
      );
    }

    const grants = await this.store.listGrants();
    const grant = grants.find((item) => item.id === input.grantId);
    if (grant === undefined) {
      return block(
        "GRANT_NOT_FOUND",
        `未找到对应的操作许可：${input.grantId}`,
        { actionKind: input.action.kind },
      );
    }

    if (
      !grant.enabled ||
      grant.health === "binding_mismatch" ||
      grant.health === "circuit_open" ||
      grant.health !== "active"
    ) {
      return block(
        "GRANT_NOT_ACTIVE",
        `操作许可「${grant.label}」当前不可用（enabled=${grant.enabled}, health=${grant.health}）。`,
        { grantId: grant.id, actionKind: input.action.kind },
      );
    }

    if (!grant.allowedActions.includes(input.action.kind)) {
      return block(
        "ACTION_NOT_ALLOWED",
        `操作许可「${grant.label}」不允许动作 ${input.action.kind}。`,
        { grantId: grant.id, actionKind: input.action.kind },
      );
    }

    let classification: ReturnType<typeof classifyGuiAction>;
    try {
      classification = classifyGuiAction(input.action, {
        maxTextLength: settings.maxTextLength,
      });
    } catch (error) {
      return block(
        "INVALID_ACTION",
        error instanceof Error ? error.message : String(error),
        { grantId: grant.id, actionKind: input.action.kind },
      );
    }

    if (classification.outcome === "block") {
      const receipt = await this.recordReceipt({
        id: `guir-${createDomainId().slice(0, 12)}`,
        grant,
        actionKind: input.action.kind,
        tier: "T4",
        status: classification.status,
        summary: `对话提案被安全规则拦截：${sanitizeGuiAuditText(classification.reason, 200)}`,
        focusPolicy: grant.allowActivate
          ? "allow_activate"
          : "require_foreground",
        errorCode:
          classification.status === "blocked_credential"
            ? "CREDENTIAL_BLOCKED"
            : "T4_BLOCKED",
        errorMessage: sanitizeGuiAuditText(classification.reason, 200),
        startedMs: Date.now(),
        auditKind: "action.blocked",
      });
      return block(
        classification.status === "blocked_credential"
          ? "CREDENTIAL_BLOCKED"
          : "T4_BLOCKED",
        classification.reason,
        { grantId: grant.id, actionKind: input.action.kind, receipt },
      );
    }

    if (
      (input.action.kind === "click" || input.action.kind === "scroll") &&
      !isPointWithinNormalizedGrantRegions(
        input.action.point,
        grant.allowedRegions,
      )
    ) {
      return block(
        "OUT_OF_ALLOWED_REGION",
        `坐标点不在操作许可「${grant.label}」的允许区域内。`,
        { grantId: grant.id, actionKind: input.action.kind },
      );
    }

    if (this.isRateLimited(settings.maxActionsPerMinute)) {
      this.counters.rateLimited += 1;
      return block(
        "RATE_LIMITED",
        `超出每分钟操作上限（${settings.maxActionsPerMinute}/min）。`,
        { grantId: grant.id, actionKind: input.action.kind },
      );
    }

    const tier = classification.tier as "T1" | "T2";
    const actionKind = input.action.kind as ChatGuiAllowedActionKind;

    let resolveRegistered!: (request: ApprovalRequest) => void;
    const approvalRegisteredPromise = new Promise<ApprovalRequest>((resolve) => {
      resolveRegistered = resolve;
    });

    const executionPromise = this.executeAction({
      grantId: grant.id,
      action: input.action,
      origin: input.origin,
      forceApproval: true,
      proposalSource: "chat_proposal",
      taskText: input.taskText,
      ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
      ...(input.requesterId === undefined
        ? {}
        : { requesterId: input.requesterId }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      onApprovalRequested: (request) => {
        resolveRegistered(request);
      },
    });
    // 后台等待审批结果时防止产生未捕获 Promise 拒绝。
    executionPromise.catch(() => undefined);

    const raced = await Promise.race([
      approvalRegisteredPromise.then((request) => ({
        kind: "registered" as const,
        request,
      })),
      executionPromise.then((receipt) => ({
        kind: "settled" as const,
        receipt,
      })),
    ]);

    if (raced.kind === "registered") {
      const summary =
        raced.request.preview?.summary ?? describeGuiActionBrief(input.action);
      this.counters.chatProposalsQueued += 1;
      await this.appendAudit(
        "chat_proposal.queued",
        `日常对话提案已入审批队列（${tier} ${actionKind}，id=${raced.request.id}）：${summary}`,
        grant.id,
      );
      return {
        status: "queued",
        approvalRequest: raced.request,
        grantId: grant.id,
        grantLabel: grant.label,
        tier,
        actionKind,
        summary,
        whenSettled: executionPromise,
      };
    }

    return block(
      raced.receipt.errorCode ?? raced.receipt.status.toUpperCase(),
      raced.receipt.errorMessage ?? raced.receipt.summary,
      { grantId: grant.id, actionKind, receipt: raced.receipt },
    );
  }

  /** 执行受控 GUI 写动作（T1–T4 全门禁 + 审批闭环 + 不可变回执）。 */
  async executeAction(input: ExecuteGuiActionInput): Promise<GuiActionReceipt> {
    const startedMs = Date.now();
    const receiptId = `guir-${createDomainId().slice(0, 12)}`;
    const origin: ApprovalOrigin = input.origin ?? "cli";
    const { action } = input;

    // 1. 查授权 + 读取设置 + 严格校验动作参数与风险分级（参数结构非法直接抛错）
    const grant = await this.requireGrant(input.grantId);
    const settings = await this.getSettings();
    const focusPolicy: GuiFocusPolicy = grant.allowActivate
      ? "allow_activate"
      : "require_foreground";
    const classification = classifyGuiAction(action, {
      maxTextLength: settings.maxTextLength,
    });
    const brief = describeGuiActionBrief(action);

    // 2. 前置快速拦截（不持写锁、不发审批）
    if (this.executionControl?.isPaused()) {
      return this.recordReceipt({
        id: receiptId,
        grant,
        actionKind: action.kind,
        tier: classification.tier,
        status: "blocked_paused",
        summary: `急停状态拦截 GUI 动作：${brief}`,
        focusPolicy,
        errorCode: "PAUSED",
        errorMessage: PAUSED_MESSAGE,
        startedMs,
        auditKind: "action.blocked",
      });
    }

    if (!settings.enabled) {
      return this.recordReceipt({
        id: receiptId,
        grant,
        actionKind: action.kind,
        tier: classification.tier,
        status: "blocked_disabled",
        summary: `全局总开关未开启，已拦截 GUI 动作：${brief}`,
        focusPolicy,
        errorCode: "GUI_DISABLED",
        errorMessage: "受控 GUI 操作全局开关未开启（enabled=false）",
        startedMs,
        auditKind: "action.blocked",
      });
    }

    if (
      !grant.enabled ||
      grant.health === "binding_mismatch" ||
      grant.health === "circuit_open"
    ) {
      return this.recordReceipt({
        id: receiptId,
        grant,
        actionKind: action.kind,
        tier: classification.tier,
        status: "blocked_grant_disabled",
        summary: `写授权「${grant.label}」未启用或已禁用（health=${grant.health}），已拦截：${brief}`,
        focusPolicy,
        errorCode: grant.health === "active" ? "GRANT_DISABLED" : grant.health.toUpperCase(),
        errorMessage:
          grant.health === "binding_mismatch"
            ? "窗口三元组已失配并自动禁用"
            : grant.health === "circuit_open"
              ? "授权已因连续失败自动熔断"
              : "该写授权已手动禁用",
        startedMs,
        auditKind: "action.blocked",
      });
    }

    if (classification.outcome === "block") {
      return this.recordReceipt({
        id: receiptId,
        grant,
        actionKind: action.kind,
        tier: "T4",
        status: classification.status,
        summary: `${classification.status === "blocked_credential" ? "凭据拦截" : "T4 硬阻断"}：${sanitizeGuiAuditText(classification.reason, 200)}`,
        focusPolicy,
        errorCode:
          classification.status === "blocked_credential"
            ? "CREDENTIAL_BLOCKED"
            : "T4_BLOCKED",
        errorMessage: sanitizeGuiAuditText(classification.reason, 200),
        startedMs,
        auditKind: "action.blocked",
      });
    }

    if (!grant.allowedActions.includes(action.kind)) {
      return this.recordReceipt({
        id: receiptId,
        grant,
        actionKind: action.kind,
        tier: classification.tier,
        status: "blocked_action_not_allowed",
        summary: `动作 ${action.kind} 不在授权「${grant.label}」允许列表内`,
        focusPolicy,
        errorCode: "ACTION_NOT_ALLOWED",
        errorMessage: `授权仅允许：${grant.allowedActions.join(", ")}`,
        startedMs,
        auditKind: "action.blocked",
      });
    }

    const forceApproval = input.forceApproval === true;
    const requiresApproval = classification.requiresApproval || forceApproval;
    const requiresConfirm = !forceApproval && classification.requiresConfirm;

    if (requiresConfirm && input.confirm !== true) {
      return this.recordReceipt({
        id: receiptId,
        grant,
        actionKind: action.kind,
        tier: classification.tier,
        status: "blocked_confirm_required",
        summary: `${classification.tier} 动作需要显式 confirm=true：${brief}`,
        focusPolicy,
        errorCode: "CONFIRM_REQUIRED",
        errorMessage: "该动作需要显式确认（confirm=true）",
        startedMs,
        auditKind: "action.blocked",
      });
    }

    if (this.isRateLimited(settings.maxActionsPerMinute)) {
      this.counters.rateLimited += 1;
      return this.recordReceipt({
        id: receiptId,
        grant,
        actionKind: action.kind,
        tier: classification.tier,
        status: "blocked_rate_limited",
        summary: `超出每分钟操作速率上限（${settings.maxActionsPerMinute}/min），已拦截：${brief}`,
        focusPolicy,
        errorCode: "RATE_LIMITED",
        errorMessage: `每分钟最多允许 ${settings.maxActionsPerMinute} 次 GUI 写操作`,
        startedMs,
        auditKind: "action.blocked",
      });
    }

    // 3. T2 / T3 或强制审批的对话提案走统一 ApprovalService（绝不在持锁期间等待审批）
    let approvalId: string | undefined;
    let approvalStatus: "approved" | "rejected" | "expired" | undefined;
    if (requiresApproval) {
      const preview = buildGuiActionPreview(grant, action, classification.tier);
      const isChatProposal = input.proposalSource === "chat_proposal";
      const safeTaskText = input.taskText
        ? sanitizeGuiAuditText(input.taskText, 300)
        : undefined;
      const pending = await this.approvalService.request(
        {
          origin,
          ...(input.requesterId === undefined
            ? {}
            : { requesterId: input.requesterId }),
          ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
          title: isChatProposal
            ? `[对话提案] ${classification.tier} 桌面操作：${action.kind}`
            : `${classification.tier} 桌面 GUI 操作：${action.kind}`,
          detail: preview.detail,
          ...(safeTaskText === undefined ? {} : { taskText: safeTaskText }),
          toolName: `gui.${action.kind}`,
          argsPreview: sanitizeGuiAuditText(preview.content ?? brief, 300),
          preview,
          timeoutMs: settings.approvalTimeoutMs,
        },
        input.onApprovalRequested,
      );
      approvalId = pending.id;

      // 挂接急停与外部取消信号：等待审批期间若触发急停/取消，立即收敛为 expired
      const abortController = new AbortController();
      const detachRun = this.executionControl?.registerRun(abortController);
      const onAbort = (): void => {
        void this.approvalService
          .expireRequest(pending.id, "shutdown")
          .catch(() => undefined);
      };
      abortController.signal.addEventListener("abort", onAbort, { once: true });
      if (input.signal) {
        if (input.signal.aborted) {
          onAbort();
        } else {
          input.signal.addEventListener("abort", onAbort, { once: true });
        }
      }

      let outcome;
      try {
        outcome = await pending.result;
      } finally {
        abortController.signal.removeEventListener("abort", onAbort);
        input.signal?.removeEventListener("abort", onAbort);
        detachRun?.();
      }

      approvalStatus = outcome.status;
      if (!outcome.approved) {
        this.counters.approvalDenied += 1;
        const pausedNow = this.executionControl?.isPaused() ?? false;
        const status: GuiActionReceiptStatus = pausedNow
          ? "blocked_paused"
          : outcome.status === "rejected"
            ? "approval_rejected"
            : "approval_expired";
        return this.recordReceipt({
          id: receiptId,
          grant,
          actionKind: action.kind,
          tier: classification.tier,
          status,
          summary: pausedNow
            ? `等待审批期间触发急停，已中止：${brief}`
            : outcome.status === "rejected"
              ? `审批已拒绝：${brief}`
              : `审批已过期：${brief}`,
          focusPolicy,
          approvalId,
          approvalStatus,
          errorCode: pausedNow
            ? "PAUSED"
            : outcome.status === "rejected"
              ? "APPROVAL_REJECTED"
              : "APPROVAL_EXPIRED",
          startedMs,
          auditKind: pausedNow ? "action.blocked" : "action.approval_denied",
        });
      }
    }

    // 4. 固定锁顺序获取写串行锁：withGrantLock(grantId) -> withGlobalWriteLock()
    return this.withGrantLock(grant.id, () =>
      this.withGlobalWriteLock(async () => {
        // 4.1 锁内二次检查急停与外部取消
        if (this.executionControl?.isPaused() || input.signal?.aborted) {
          return this.recordReceipt({
            id: receiptId,
            grant,
            actionKind: action.kind,
            tier: classification.tier,
            status: "blocked_paused",
            summary: `执行前复验发现急停或已取消，已拦截：${brief}`,
            focusPolicy,
            approvalId,
            approvalStatus,
            errorCode: "PAUSED",
            errorMessage: PAUSED_MESSAGE,
            startedMs,
            auditKind: "action.blocked",
          });
        }

        // 4.2 锁内重读最新 settings 与 grant（防止审批等待期间被关闭/删除/熔断/失配）
        const latestSettings = await this.getSettings();
        const latestGrants = await this.store.listGrants();
        const latestGrant = latestGrants.find((item) => item.id === grant.id);
        if (latestGrant === undefined) {
          return this.recordReceipt({
            id: receiptId,
            grant,
            actionKind: action.kind,
            tier: classification.tier,
            status: "blocked_reverify_failed",
            summary: `执行前复验失败：写授权「${grant.label}」已被移除`,
            focusPolicy,
            approvalId,
            approvalStatus,
            errorCode: "GRANT_REMOVED",
            errorMessage: "审批期间写授权已被移除",
            startedMs,
            auditKind: "action.blocked",
          });
        }
        // 防止审批等待期间把 require_foreground 静默升权为 allow_activate
        const effectiveAllowActivate =
          grant.allowActivate && latestGrant.allowActivate;
        const latestFocusPolicy: GuiFocusPolicy = effectiveAllowActivate
          ? "allow_activate"
          : "require_foreground";

        if (!latestSettings.enabled) {
          return this.recordReceipt({
            id: receiptId,
            grant: latestGrant,
            actionKind: action.kind,
            tier: classification.tier,
            status: "blocked_disabled",
            summary: `执行前复验发现全局开关已关闭，已拦截：${brief}`,
            focusPolicy: latestFocusPolicy,
            approvalId,
            approvalStatus,
            errorCode: "GUI_DISABLED",
            startedMs,
            auditKind: "action.blocked",
          });
        }

        if (
          input.proposalSource === "chat_proposal" &&
          !latestSettings.allowChatProposals
        ) {
          return this.recordReceipt({
            id: receiptId,
            grant: latestGrant,
            actionKind: action.kind,
            tier: classification.tier,
            status: "blocked_disabled",
            summary: `执行前复验发现日常对话提案开关已关闭，已拦截：${brief}`,
            focusPolicy: latestFocusPolicy,
            approvalId,
            approvalStatus,
            errorCode: "CHAT_PROPOSALS_DISABLED",
            startedMs,
            auditKind: "action.blocked",
          });
        }

        if (
          !latestGrant.enabled ||
          latestGrant.health === "binding_mismatch" ||
          latestGrant.health === "circuit_open" ||
          !latestGrant.allowedActions.includes(action.kind)
        ) {
          return this.recordReceipt({
            id: receiptId,
            grant: latestGrant,
            actionKind: action.kind,
            tier: classification.tier,
            status: "blocked_grant_disabled",
            summary: `执行前复验发现写授权状态已变更（enabled=${latestGrant.enabled}, health=${latestGrant.health}），已拦截`,
            focusPolicy: latestFocusPolicy,
            approvalId,
            approvalStatus,
            errorCode: "GRANT_CHANGED",
            startedMs,
            auditKind: "action.blocked",
          });
        }

        if (this.isRateLimited(latestSettings.maxActionsPerMinute)) {
          this.counters.rateLimited += 1;
          return this.recordReceipt({
            id: receiptId,
            grant: latestGrant,
            actionKind: action.kind,
            tier: classification.tier,
            status: "blocked_rate_limited",
            summary: `执行前复验超出速率上限（${latestSettings.maxActionsPerMinute}/min），已拦截：${brief}`,
            focusPolicy: latestFocusPolicy,
            approvalId,
            approvalStatus,
            errorCode: "RATE_LIMITED",
            startedMs,
            auditKind: "action.blocked",
          });
        }

        return this.withAbortControl(input.signal, async (signal) => {
          // 4.3 T3 及所有日常对话提案在审批通过后强制锁内二次复验（三元组、状态、区域、前景与遮挡）
          if (
            classification.tier === "T3" ||
            input.proposalSource === "chat_proposal"
          ) {
            const reverifyError = await this.reverifyLockedAction(
              latestGrant,
              effectiveAllowActivate,
              action,
              signal,
            );
            if (reverifyError !== null) {
              if (reverifyError.kind === "binding_mismatch") {
                await this.disarmGrantMismatch(
                  latestGrant.id,
                  reverifyError.message,
                );
                return this.recordReceipt({
                  id: receiptId,
                  grant: latestGrant,
                  actionKind: action.kind,
                  tier: classification.tier,
                  status: "binding_mismatch",
                  summary: `${classification.tier} 审批后复验发现窗口三元组失配，已自动禁用操作许可：${brief}`,
                  focusPolicy: latestFocusPolicy,
                  approvalId,
                  approvalStatus,
                  errorCode:
                    DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH,
                  errorMessage: sanitizeGuiAuditText(reverifyError.message, 200),
                  startedMs,
                  auditKind: "action.failed",
                });
              }

              // 1A 默认 require_foreground 下，用户在主界面点「批准」时目标窗口自然不在前台；
              // 仍照常写 blocked_reverify_failed 回执与审计并零注入拦截，但不累计连续失败熔断，
              // 避免因切窗口审批而误触 circuit_open（遮挡/越界/失配等仍按原规则计数或永久禁用）。
              if (
                reverifyError.code !==
                DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_NOT_FOREGROUND
              ) {
                await this.recordGrantFailure(
                  latestGrant.id,
                  latestSettings.maxConsecutiveFailures,
                  reverifyError.code,
                  reverifyError.message,
                );
              }
              return this.recordReceipt({
                id: receiptId,
                grant: latestGrant,
                actionKind: action.kind,
                tier: classification.tier,
                status: "blocked_reverify_failed",
                summary: `${classification.tier} 审批后二次复验未通过（${reverifyError.code}）：${sanitizeGuiAuditText(reverifyError.message, 160)}`,
                focusPolicy: latestFocusPolicy,
                approvalId,
                approvalStatus,
                errorCode: reverifyError.code,
                errorMessage: sanitizeGuiAuditText(reverifyError.message, 200),
                startedMs,
                auditKind: "action.blocked",
              });
            }
          }

          // 4.4 可选操作前帧指纹采集（失败不阻断操作）
          const beforeFp = latestSettings.captureFrameFingerprints
            ? await this.captureFrameFingerprint(
                latestGrant,
                actionCoordinateSpace(action, latestGrant),
                signal,
              )
            : undefined;

          // 4.5 记录速率窗口并执行原子操作
          this.recordActionTimestamp();
          try {
            await this.dispatchPortAction(
              latestGrant,
              action,
              latestFocusPolicy,
              classification.normalizedKey,
              signal,
            );
          } catch (error) {
            const errorCode = isDesktopOperatorPortError(error)
              ? error.code
              : DESKTOP_OPERATOR_PORT_ERROR_CODES.HELPER_EXECUTION_FAILED;
            const errorMessage = sanitizeGuiAuditText(
              error instanceof Error ? error.message : String(error),
              200,
            );

            if (
              errorCode ===
              DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH
            ) {
              await this.disarmGrantMismatch(latestGrant.id, errorMessage);
              return this.recordReceipt({
                id: receiptId,
                grant: latestGrant,
                actionKind: action.kind,
                tier: classification.tier,
                status: "binding_mismatch",
                summary: `执行时窗口三元组失配，已自动禁用授权：${brief}`,
                focusPolicy: latestFocusPolicy,
                approvalId,
                approvalStatus,
                errorCode,
                errorMessage,
                beforeFrameFingerprint: beforeFp,
                startedMs,
                auditKind: "action.failed",
              });
            }

            await this.recordGrantFailure(
              latestGrant.id,
              latestSettings.maxConsecutiveFailures,
              errorCode,
              errorMessage,
            );
            return this.recordReceipt({
              id: receiptId,
              grant: latestGrant,
              actionKind: action.kind,
              tier: classification.tier,
              status: "failed",
              summary: `受控 GUI 动作失败（${errorCode}）：${brief}`,
              focusPolicy: latestFocusPolicy,
              approvalId,
              approvalStatus,
              errorCode,
              errorMessage,
              beforeFrameFingerprint: beforeFp,
              startedMs,
              auditKind: "action.failed",
            });
          }

          // 4.6 可选操作后帧指纹采集（失败不阻断操作）
          const afterFp = latestSettings.captureFrameFingerprints
            ? await this.captureFrameFingerprint(
                latestGrant,
                actionCoordinateSpace(action, latestGrant),
                signal,
              )
            : undefined;
          const frameChanged =
            beforeFp !== undefined && afterFp !== undefined
              ? beforeFp.sha256 !== afterFp.sha256
              : undefined;

          await this.recordGrantSuccess(latestGrant.id);
          return this.recordReceipt({
            id: receiptId,
            grant: latestGrant,
            actionKind: action.kind,
            tier: classification.tier,
            status: "completed",
            summary: `已完成受控 GUI 动作：${brief}`,
            focusPolicy: latestFocusPolicy,
            approvalId,
            approvalStatus,
            beforeFrameFingerprint: beforeFp,
            afterFrameFingerprint: afterFp,
            frameChanged,
            startedMs,
            auditKind: "action.completed",
          });
        });
      }),
    );
  }

  private async reverifyLockedAction(
    grant: GuiWriteGrant,
    effectiveAllowActivate: boolean,
    action: GuiAction,
    signal: AbortSignal,
  ): Promise<
    | { readonly kind: "binding_mismatch"; readonly message: string }
    | {
        readonly kind: "blocked";
        readonly code: string;
        readonly message: string;
      }
    | null
  > {
    const coordinateSpace = actionCoordinateSpace(action, grant);
    const point =
      action.kind === "click" ||
      action.kind === "scroll" ||
      action.kind === "submit_click"
        ? action.point
        : undefined;
    let preflight: DesktopOperatorPreflightResult;
    try {
      preflight = await this.port.preflight(grant.target, {
        coordinateSpace,
        ...(point === undefined ? {} : { point }),
        allowedRegions: grant.allowedRegions,
        signal,
      });
    } catch (error) {
      if (
        isDesktopOperatorPortError(error) &&
        error.code === DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH
      ) {
        return { kind: "binding_mismatch", message: error.message };
      }
      const code = isDesktopOperatorPortError(error)
        ? error.code
        : DESKTOP_OPERATOR_PORT_ERROR_CODES.HELPER_EXECUTION_FAILED;
      return {
        kind: "blocked",
        code,
        message: error instanceof Error ? error.message : String(error),
      };
    }

    if (preflight.inAllowedRegion === false) {
      return {
        kind: "blocked",
        code: DESKTOP_OPERATOR_PORT_ERROR_CODES.OUT_OF_ALLOWED_REGION,
        message: "目标坐标点不在允许区域白名单内",
      };
    }

    if (!effectiveAllowActivate) {
      if (!preflight.isForeground) {
        return {
          kind: "blocked",
          code: DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_NOT_FOREGROUND,
          message: "require_foreground 模式下目标窗口当前不在前台",
        };
      }
      if (preflight.occluded === true) {
        return {
          kind: "blocked",
          code: DESKTOP_OPERATOR_PORT_ERROR_CODES.TARGET_OCCLUDED,
          message: "目标坐标点被其他窗口遮挡",
        };
      }
      if (!preflight.operable) {
        return {
          kind: "blocked",
          code: preflight.blockers[0] ?? "PREFLIGHT_NOT_OPERABLE",
          message: `预检不可操作：${preflight.blockers.join(", ") || "unknown"}`,
        };
      }
      return null;
    }

    // allow_activate 模式使用白名单放行 blocker：仅允许非前台（以及未置前前的遮挡提示）
    if (preflight.isForeground && preflight.occluded === true) {
      return {
        kind: "blocked",
        code: DESKTOP_OPERATOR_PORT_ERROR_CODES.TARGET_OCCLUDED,
        message: "目标坐标点被其他窗口遮挡",
      };
    }
    const disallowedBlockers = preflight.blockers.filter((b) => {
      if (b === DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_NOT_FOREGROUND) {
        return false;
      }
      if (
        !preflight.isForeground &&
        b === DESKTOP_OPERATOR_PORT_ERROR_CODES.TARGET_OCCLUDED
      ) {
        return false;
      }
      return true;
    });
    if (disallowedBlockers.length > 0) {
      return {
        kind: "blocked",
        code: disallowedBlockers[0]!,
        message: `窗口状态或预检未通过：${disallowedBlockers.join(", ")}`,
      };
    }

    return null;
  }

  private async dispatchPortAction(
    grant: GuiWriteGrant,
    action: GuiAction,
    focusPolicy: GuiFocusPolicy,
    normalizedKey: Parameters<DesktopOperatorPort["pressKey"]>[1]["key"] | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const coordinateSpace = actionCoordinateSpace(action, grant);
    switch (action.kind) {
      case "click":
      case "submit_click":
        await this.port.click(grant.target, {
          point: action.point,
          allowedRegions: grant.allowedRegions,
          button: action.button ?? "left",
          clickCount: action.clickCount ?? 1,
          coordinateSpace,
          focusPolicy,
          signal,
        });
        return;
      case "scroll":
        await this.port.scroll(grant.target, {
          point: action.point,
          allowedRegions: grant.allowedRegions,
          deltaY: action.deltaY,
          deltaX: action.deltaX ?? 0,
          coordinateSpace,
          focusPolicy,
          signal,
        });
        return;
      case "type_text":
        await this.port.typeText(grant.target, {
          text: action.text,
          focusPolicy,
          signal,
        });
        return;
      case "hotkey":
      case "submit_key":
        if (normalizedKey === undefined) {
          throw new Error(`缺失已校验的按键名：${action.key}`);
        }
        await this.port.pressKey(grant.target, {
          key: normalizedKey,
          focusPolicy,
          signal,
        });
        return;
    }
  }

  private async captureFrameFingerprint(
    grant: GuiWriteGrant,
    coordinateSpace: GuiCoordinateSpace,
    signal: AbortSignal,
  ): Promise<GuiFrameFingerprintSnapshot | undefined> {
    if (!this.observerPort) return undefined;
    try {
      const captured = await this.observerPort.capture(grant.target, {
        coordinateSpace,
        includeBase64: false,
        signal,
      });
      return {
        sha256: captured.fingerprint.sha256,
        dHash: captured.fingerprint.dHash,
        capturedAt: captured.capturedAt,
      };
    } catch {
      return undefined;
    }
  }

  private async requireGrant(grantId: string): Promise<GuiWriteGrant> {
    const grants = await this.store.listGrants();
    const grant = grants.find((item) => item.id === grantId);
    if (grant === undefined) {
      throw new Error(`未找到 GUI 写授权：${grantId}`);
    }
    return grant;
  }

  private async disarmGrantMismatch(
    grantId: string,
    reason: string,
  ): Promise<void> {
    const label = await this.withGrantsMutationLock(async () => {
      const grants = await this.store.listGrants();
      const index = grants.findIndex((item) => item.id === grantId);
      if (index === -1) return undefined;
      const current = grants[index]!;
      const nowIso = this.now();
      const next: GuiWriteGrant = {
        ...current,
        enabled: false,
        health: "binding_mismatch",
        lastFailureReason: sanitizeGuiAuditText(reason, 200),
        updatedAt: nowIso,
      };
      const updated = [...grants];
      updated[index] = next;
      await this.store.saveGrants(updated);
      return current.label;
    });
    if (label === undefined) return;
    this.counters.mismatchDisarmed += 1;
    await this.appendAudit(
      "grant.mismatch_disarmed",
      `窗口三元组失配，已自动禁用写授权：${label}（${sanitizeGuiAuditText(reason, 120)}）`,
      grantId,
    );
  }

  private async recordGrantFailure(
    grantId: string,
    maxConsecutiveFailures: number,
    errorCode: string,
    reason: string,
  ): Promise<void> {
    const tripped = await this.withGrantsMutationLock(async () => {
      const grants = await this.store.listGrants();
      const index = grants.findIndex((item) => item.id === grantId);
      if (index === -1) return undefined;
      const current = grants[index]!;
      const consecutiveFailures = current.consecutiveFailures + 1;
      const shouldTripCircuit = consecutiveFailures >= maxConsecutiveFailures;
      const nextHealth: GuiGrantHealth = shouldTripCircuit
        ? "circuit_open"
        : errorCodeToHealth(errorCode, current.health);
      const nowIso = this.now();
      const next: GuiWriteGrant = {
        ...current,
        enabled: shouldTripCircuit ? false : current.enabled,
        health: nextHealth,
        consecutiveFailures,
        lastFailureReason: sanitizeGuiAuditText(reason, 200),
        updatedAt: nowIso,
      };
      const updated = [...grants];
      updated[index] = next;
      await this.store.saveGrants(updated);
      return shouldTripCircuit
        ? { label: current.label, consecutiveFailures }
        : undefined;
    });
    if (tripped !== undefined) {
      this.counters.circuitOpened += 1;
      await this.appendAudit(
        "grant.circuit_opened",
        `连续失败 ${tripped.consecutiveFailures} 次，已自动熔断禁用写授权：${tripped.label}`,
        grantId,
      );
    }
  }

  private async recordGrantSuccess(grantId: string): Promise<void> {
    await this.withGrantsMutationLock(async () => {
      const grants = await this.store.listGrants();
      const index = grants.findIndex((item) => item.id === grantId);
      if (index === -1) return;
      const current = grants[index]!;
      const nowIso = this.now();
      const { lastFailureReason: _cleared, ...withoutReason } = current;
      const next: GuiWriteGrant = {
        ...withoutReason,
        health: "active",
        consecutiveFailures: 0,
        lastExecutedAt: nowIso,
        updatedAt: nowIso,
      };
      const updated = [...grants];
      updated[index] = next;
      await this.store.saveGrants(updated);
    });
  }

  private async recordReceipt(input: {
    readonly id: string;
    readonly grant: GuiWriteGrant;
    readonly actionKind: GuiActionKind;
    readonly tier: GuiRiskTier;
    readonly status: GuiActionReceiptStatus;
    readonly summary: string;
    readonly focusPolicy: GuiFocusPolicy;
    readonly approvalId?: string | undefined;
    readonly approvalStatus?: "approved" | "rejected" | "expired" | undefined;
    readonly errorCode?: string | undefined;
    readonly errorMessage?: string | undefined;
    readonly beforeFrameFingerprint?: GuiFrameFingerprintSnapshot | undefined;
    readonly afterFrameFingerprint?: GuiFrameFingerprintSnapshot | undefined;
    readonly frameChanged?: boolean | undefined;
    readonly startedMs: number;
    readonly auditKind: GuiAuditKind;
  }): Promise<GuiActionReceipt> {
    if (input.status === "completed") {
      this.counters.completed += 1;
    } else if (
      input.status === "failed" ||
      input.status === "binding_mismatch"
    ) {
      this.counters.failed += 1;
    } else if (
      input.status !== "approval_rejected" &&
      input.status !== "approval_expired"
    ) {
      this.counters.blocked += 1;
    }

    const executedAt = this.now();
    const receipt: GuiActionReceipt = {
      schemaVersion: DESKTOP_OPERATOR_SCHEMA_VERSION,
      id: input.id,
      grantId: input.grant.id,
      grantLabel: input.grant.label,
      target: input.grant.target,
      actionKind: input.actionKind,
      tier: input.tier,
      status: input.status,
      summary: sanitizeGuiAuditText(input.summary, 280),
      focusPolicy: input.focusPolicy,
      ...(input.approvalId === undefined ? {} : { approvalId: input.approvalId }),
      ...(input.approvalStatus === undefined
        ? {}
        : { approvalStatus: input.approvalStatus }),
      ...(input.errorCode === undefined ? {} : { errorCode: input.errorCode }),
      ...(input.errorMessage === undefined
        ? {}
        : { errorMessage: sanitizeGuiAuditText(input.errorMessage, 240) }),
      ...(input.beforeFrameFingerprint === undefined
        ? {}
        : { beforeFrameFingerprint: input.beforeFrameFingerprint }),
      ...(input.afterFrameFingerprint === undefined
        ? {}
        : { afterFrameFingerprint: input.afterFrameFingerprint }),
      ...(input.frameChanged === undefined
        ? {}
        : { frameChanged: input.frameChanged }),
      durationMs: Math.max(0, Date.now() - input.startedMs),
      executedAt,
    };

    await this.store.appendReceipt(receipt);
    await this.appendAudit(
      input.auditKind,
      receipt.summary,
      input.grant.id,
      receipt.id,
    );
    return receipt;
  }

  private async appendAudit(
    kind: GuiAuditKind,
    summary: string,
    grantId?: string,
    receiptId?: string,
  ): Promise<void> {
    const record: GuiAuditRecord = {
      schemaVersion: DESKTOP_OPERATOR_SCHEMA_VERSION,
      id: `guia-${createDomainId().slice(0, 12)}`,
      kind,
      summary: sanitizeGuiAuditText(summary, 320),
      ...(grantId === undefined ? {} : { grantId }),
      ...(receiptId === undefined ? {} : { receiptId }),
      createdAt: this.now(),
    };
    await this.store.appendAudit(record);
  }

  private pruneRateWindow(nowMs: number): void {
    const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
    this.actionTimestamps = this.actionTimestamps.filter((ts) => ts > cutoff);
  }

  private isRateLimited(maxActionsPerMinute: number): boolean {
    const nowMs = Date.parse(this.now());
    const effectiveMs = Number.isFinite(nowMs) ? nowMs : Date.now();
    this.pruneRateWindow(effectiveMs);
    return this.actionTimestamps.length >= maxActionsPerMinute;
  }

  private recordActionTimestamp(): void {
    const nowMs = Date.parse(this.now());
    const effectiveMs = Number.isFinite(nowMs) ? nowMs : Date.now();
    this.pruneRateWindow(effectiveMs);
    this.actionTimestamps.push(effectiveMs);
  }

  private async withGrantLock<T>(
    grantId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = this.grantLocks.get(grantId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => current);
    this.grantLocks.set(grantId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.grantLocks.get(grantId) === tail) {
        this.grantLocks.delete(grantId);
      }
    }
  }

  private async withGlobalWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.globalWriteLock;
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.globalWriteLock = prev.then(() => current);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async withGrantsMutationLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.grantsMutationLock;
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.grantsMutationLock = prev.then(() => current);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private async withAbortControl<T>(
    external: AbortSignal | undefined,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const onExternalAbort = (): void => controller.abort(external?.reason);
    if (external) {
      if (external.aborted) {
        controller.abort(external.reason);
      } else {
        external.addEventListener("abort", onExternalAbort, { once: true });
      }
    }
    const detach = this.executionControl?.registerRun(controller);
    try {
      return await fn(controller.signal);
    } finally {
      detach?.();
      external?.removeEventListener("abort", onExternalAbort);
    }
  }
}

function actionCoordinateSpace(
  action: GuiAction,
  grant: GuiWriteGrant,
): GuiCoordinateSpace {
  if (
    action.kind === "click" ||
    action.kind === "scroll" ||
    action.kind === "submit_click"
  ) {
    return action.coordinateSpace ?? grant.coordinateSpace;
  }
  return grant.coordinateSpace;
}

function windowStateToHealth(state: DesktopOperatorWindowState): GuiGrantHealth {
  switch (state) {
    case "minimized":
      return "minimized";
    case "hidden":
      return "hidden";
    case "cloaked":
      return "cloaked";
    default:
      return "active";
  }
}

function errorCodeToHealth(
  code: string,
  fallback: GuiGrantHealth,
): GuiGrantHealth {
  switch (code) {
    case DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_NOT_FOUND:
      return "window_not_found";
    case DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_MINIMIZED:
      return "minimized";
    case DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_HIDDEN:
      return "hidden";
    case DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_CLOAKED:
      return "cloaked";
    default:
      return fallback;
  }
}
