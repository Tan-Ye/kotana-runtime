import { useSyncExternalStore } from "react";
import type {
  ActionableError,
  ApprovalRequest,
  BookshelfItemView,
  BookshelfListView,
  DecideSourceRecommendationInputView,
  DecideSourceRecommendationResultView,
  ExploreTopicInputView,
  SourceRecommendationStatus,
  SourceRecommendationView,
  ImportBookInputView,
  UpdateBookStateInputView,
  ArchiveWithSummaryResultView,
  ExperiencePrivacy,
  EnvironmentSettingsView,
  SubjectIsolationAuditRecordView,
  UpdateEnvironmentSettingsInputView,
  WorldStateSnapshotView,
  AddBodyRootInputView,
  BodyActionReceiptView,
  BodyAuthorizedRootView,
  InspectMediaInputView,
  MediaObservationRecordView,
  MultimodalBodySettingsView,
  MultimodalBodySnapshotView,
  UpdateMultimodalBodySettingsInputView,
  BindDesktopWindowInputView,
  DesktopAuditRecordView,
  DesktopBindingView,
  DesktopListWindowsFilterView,
  DesktopListWindowsResultView,
  DesktopObservationRecordView,
  DesktopObserveInputView,
  DesktopObserverSettingsView,
  DesktopObserverSnapshotView,
  DesktopUiaTreeResultView,
  UpdateDesktopBindingPatchView,
  UpdateDesktopObserverSettingsInputView,
  AddGuiGrantInputView,
  DesktopOperatorPreflightResultView,
  DesktopOperatorSettingsView,
  DesktopOperatorSnapshotView,
  GuiActionReceiptStatusView,
  GuiActionReceiptView,
  GuiActionView,
  GuiAuditRecordView,
  GuiWriteGrantView,
  PreflightGuiGrantOptionsView,
  BindQqWindowViewInput,
  QqWindowBindingView,
  QqWindowBridgeAuditRecordView,
  QqWindowBridgeSettingsView,
  QqWindowBridgeSnapshotView,
  QqWindowExchangeRecordView,
  SendQqWindowMessageViewInput,
  UpdateDesktopOperatorSettingsInputView,
  UpdateGuiGrantPatchView,
  UpdateQqWindowBindingViewPatch,
  UpdateQqWindowBridgeSettingsViewInput,
  CreatePersonInputView,
  CreatePersonResultView,
  ExternalChannel,
  PersonDetailSnapshotView,
  PersonProfileView,
  ProactiveConsentStatus,
  ProactiveOutreachPreviewView,
  ProactiveOutreachSendResultView,
  RelationshipAuditRecordView,
  SocialSettingsView,
  UpdatePersonInputView,
  UpdateSocialSettingsInputView,
  GrowthAuditRecordView,
  GrowthGoalCreateInput,
  GrowthReflectionRunOptions,
  GrowthSummaryView,
  GrowthSyncResultView,
  GrowthWorkAdvanceInput,
  GrowthWorkAdvanceResultView,
  HomeFileEntryView,
  HomeFileReadResultView,
  HomeSubdirectory,
  IndividualEvolutionResultView,
  IndividualSnapshotView,
  IndividualStateView,
  IndividualTemplateId,
  InterestItemView,
  LifeActivityRecordView,
  LifeGoalView,
  LifeSettingsView,
  LifeSnapshotView,
  LifeTickResultView,
  LongTermGoalView,
  PersonalityAuditRecordView,
  PersonalWorkView,
  ReflectionPeriod,
  ReflectionReportView,
  ResolveConflictResultView,
  UpdateExpressionStyleInput,
  UpdateLifeSettingsInput,
  UpdateWebExplorerConfigInputView,
  VerifiedSkillView,
  WebExplorerConfigSnapshotView,
  WebExplorerStatusView,
  ApprovalRespondResult,
  BackupInspectionView,
  BackupResultView,
  BudgetConfigUpdateInput,
  BudgetConfigView,
  CapabilitiesView,
  ClearPreviewView,
  ClearResultView,
  CognitionGatewayStatusView,
  CognitionModelRole,
  CognitionRoutingView,
  CollectorStatus,
  DiagnosticsExportView,
  DiagnosticsPreviewView,
  DispatchRecord,
  ExecutionControlView,
  FactLogId,
  InsightReport,
  KotanaPushEvent,
  Memory,
  MemoryType,
  MemoryWriteHint,
  OnboardingStatusView,
  Persona,
  PersonaUpdateInput,
  ProactiveStatus,
  ProviderConfigView,
  RestoreResultView,
  RestoreStrategyView,
  RunLogEvent,
  SelfCheckResultView,
  Session,
  SoftwareScanResult,
  StewardRecord,
  StorageHealthReport,
  StorageLogsClearResult,
  Task,
  UsageExportResult,
  UsagePricingUpdateInput,
  UsagePricingView,
  UsageSummaryView,
  WatchStatus,
  WatchTriggerRecord,
  WatchUpdateInput,
} from "./types";
import type { RuntimeBridge } from "./runtime.ts";

/** 主界面一次加载的全部只读数据。 */
export interface KotanaSnapshot {
  /** 首轮加载是否完成。 */
  readonly ready: boolean;
  /** Provider 的脱敏视图；null 表示未连接。 */
  readonly provider: ProviderConfigView | null;
  readonly tasks: readonly Task[];
  /** 运行日志，最新在前。 */
  readonly logs: readonly RunLogEvent[];
  readonly steward: readonly StewardRecord[];
  /** 派活记录：直接动作、拒绝、桌面任务与 agent 工单都会出现。 */
  readonly dispatches: readonly DispatchRecord[];
  /** 已打开过的派活详情；列表摘要不包含步骤，详情按 ID 缓存。 */
  readonly dispatchDetails: Readonly<Record<string, DispatchRecord | null>>;
  /** 单条详情读取失败的可读原因。 */
  readonly dispatchDetailErrors: Readonly<Record<string, string>>;
  readonly insight: InsightReport | null;
  readonly collector: CollectorStatus | null;
  readonly software: SoftwareScanResult | null;
  /** 软件扫描是否正在进行。 */
  readonly softwareScanning: boolean;
  /** 能力分工与示例话术；打开对话或 Agents 页时按需读取。 */
  readonly capabilities: CapabilitiesView | null;
  readonly capabilitiesLoading: boolean;
  readonly sessions: readonly Session[];
  /** 来自 CLI / QQ / Web 的待审批请求。 */
  readonly approvals: readonly ApprovalRequest[];
  /** 所有入口共享的活动会话 ID；null 表示尚未确定。 */
  readonly activeSessionId: string | null;
  /** 全局急停状态；与 CLI / QQ 共享同一份事实。 */
  readonly executionControl: ExecutionControlView;
  /** 首次使用引导状态；按需读取，不参与首屏刷新。 */
  readonly onboarding: OnboardingStatusView | null;
  /** 今天与近 7 天的真实用量摘要；读取失败时保留上一次数据。 */
  readonly usage: UsageSummaryView | null;
  /** 月度预算水位、分项消耗与认知路由状态。 */
  readonly budgetStatus: CognitionGatewayStatusView | null;
  /** 最近一次启动自检；从未运行时为 null。 */
  readonly doctor: SelfCheckResultView | null;
  /** JSONL 事实日志容量健康报告。 */
  readonly storageHealth: StorageHealthReport | null;
  /** 当前流式生成中的回复片段；落盘并刷新会话后清空。 */
  readonly streamingReply: {
    readonly sessionId: string | null;
    readonly text: string;
  } | null;
  /** 自动派单变更序号；收到 watch.changed 推送时递增，驱动 WatchView 按需刷新。 */
  readonly watchRevision: number;
  readonly memories: readonly Memory[];
  readonly refreshing: boolean;
  readonly refreshedAt: string | null;
  /** Kotana 连接等致命信息。 */
  readonly error: string | null;
  /** 单项数据读取失败的非致命提示。 */
  readonly warnings: readonly string[];
}

/** 一次对话发送的结果：本轮输出、派活结果与刷新后的会话列表。 */
export interface SendMessageResult {
  readonly reply: string;
  readonly dispatch: DispatchRecord | null;
  /** 本轮出现的可操作错误；用于渲染错误卡片。 */
  readonly error: ActionableError | null;
  /** 本轮实际写入的记忆；用于成功后的轻提示。 */
  readonly memoryWritten: readonly MemoryWriteHint[];
  readonly sessions: readonly Session[];
  /** 本轮处理后的活动会话 ID。 */
  readonly activeSessionId: string | null;
}

/** 日志界面最多保留的条数，避免一次渲染整个日志文件。 */
const MAX_LOG_ROWS = 500;

/** 只读数据 store：订阅生命周期事件，读取 Runtime 快照。 */
export class KotanaStore {
  private snapshot: KotanaSnapshot = {
    ready: false,
    provider: null,
    tasks: [],
    logs: [],
    steward: [],
    dispatches: [],
    dispatchDetails: {},
    dispatchDetailErrors: {},
    insight: null,
    collector: null,
    software: null,
    softwareScanning: false,
    capabilities: null,
    capabilitiesLoading: false,
    sessions: [],
    approvals: [],
    activeSessionId: null,
    executionControl: { paused: false },
    onboarding: null,
    usage: null,
    budgetStatus: null,
    doctor: null,
    storageHealth: null,
    streamingReply: null,
    watchRevision: 0,
    memories: [],
    refreshing: false,
    refreshedAt: null,
    error: null,
    warnings: [],
  };
  private readonly listeners = new Set<() => void>();
  private started = false;
  private refreshing = false;
  private softwareLoading = false;
  private collectorLoading = false;
  private insightLoading = false;
  private dispatchesRefreshQueued = false;
  private dispatchesRefreshPromise: Promise<void> | null = null;
  private dispatchesRevision = 0;
  private readonly dispatchDetailLoads = new Map<
    string,
    Promise<DispatchRecord | null>
  >();
  private approvalsLoading = false;
  private capabilitiesLoading = false;
  private sendingMessage = false;
  private lastEventAtMs = 0;
  private sessionRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private dispatchRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingDispatchDetailId: string | null = null;
  private multipleDispatchDetailIds = false;

  private readonly bridge: RuntimeBridge;

  constructor(bridge: RuntimeBridge) {
    this.bridge = bridge;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): KotanaSnapshot => this.snapshot;

  private set(patch: Partial<KotanaSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** 首次挂载：读一次全部只读数据。 */
  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;

    await this.refreshAll();
    this.set({ ready: true });
  }

  /** 重新读取全部只读数据；软件扫描在后台单独进行。 */
  async refreshAll(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    const dispatchesRevision = ++this.dispatchesRevision;
    this.set({ refreshing: true });
    const warnings: string[] = [];

    try {
      const [
      meta,
      tasks,
      logs,
      steward,
      dispatches,
      insight,
      collector,
      sessions,
      approvals,
      memories,
      control,
      usage,
      budgetStatus,
      doctor,
      storageHealth,
    ] = await Promise.all([
      load("运行状态", () => this.bridge.hydrate(), warnings),
      load("任务列表", () => this.bridge.listTasks(), warnings),
      load("运行日志", () => this.bridge.queryLogs(), warnings),
      load("工单记录", () => this.bridge.getStewardHistory(40), warnings),
      load("工单记录", () => this.bridge.listDispatches(40), warnings),
      load("今日采集", () => this.bridge.getInsightDaily(), warnings),
      load("采集器状态", () => this.bridge.getCollectorStatus(), warnings),
      load("会话列表", () => this.bridge.listSessions(), warnings),
      load("待审批", () => this.bridge.listApprovals(), warnings),
      load("长期记忆", () => this.bridge.listMemories(), warnings),
      load("急停状态", () => this.bridge.getExecutionControl(), warnings),
      load("成本与用量", () => this.bridge.getUsageSummary(), warnings),
      load("月度预算", () => this.bridge.getBudgetStatus(), warnings),
      load("启动自检", () => this.bridge.getDoctorSelfCheck(), warnings),
      load("事实日志容量", () => this.bridge.getStorageHealth(), warnings),
    ]);

    this.set({
      ...(meta === undefined ? {} : { provider: meta.provider }),
      ...(meta === undefined ? {} : { activeSessionId: meta.activeSessionId }),
      ...(tasks === undefined ? {} : { tasks }),
      ...(logs === undefined ? {} : { logs: sortLogs(logs) }),
      ...(steward === undefined ? {} : { steward }),
      ...(dispatches === undefined || dispatchesRevision !== this.dispatchesRevision
        ? {}
        : { dispatches }),
      ...(insight === undefined ? {} : { insight }),
      ...(collector === undefined ? {} : { collector }),
      ...(sessions === undefined ? {} : { sessions }),
      ...(approvals === undefined ? {} : { approvals }),
      ...(memories === undefined ? {} : { memories: sortMemories(memories) }),
      ...(control === undefined ? {} : { executionControl: control }),
      ...(usage === undefined ? {} : { usage }),
      ...(budgetStatus === undefined ? {} : { budgetStatus }),
      ...(doctor === undefined ? {} : { doctor }),
      ...(storageHealth === undefined ? {} : { storageHealth }),
      refreshedAt: new Date().toISOString(),
      warnings,
    });
    } finally {
      this.refreshing = false;
      this.set({ refreshing: false });
    }
    void this.loadSoftware(false);
  }

  /** 只刷新成本与用量及月度预算状态；打开用量页时重新读一次，避免依赖首屏快照。 */
  async refreshUsage(): Promise<void> {
    try {
      const [usage, budgetStatus] = await Promise.all([
        this.bridge.getUsageSummary(),
        this.bridge.getBudgetStatus(),
      ]);
      this.set({ usage, budgetStatus });
    } catch (error) {
      this.addWarning(`成本与用量：${describeError(error)}`);
    }
  }

  /** 读取月度预算配置。 */
  getBudgetConfig(): Promise<BudgetConfigView> {
    return this.bridge.getBudgetConfig();
  }

  /** 保存月度预算配置并刷新水位快照。 */
  async updateBudgetConfig(
    input: BudgetConfigUpdateInput,
  ): Promise<BudgetConfigView> {
    const config = await this.bridge.updateBudgetConfig(input);
    await this.refreshUsage();
    return config;
  }

  /** 读取认知模型角色路由配置。 */
  getCognitionRouting(): Promise<CognitionRoutingView> {
    return this.bridge.getCognitionRouting();
  }

  /** 保存认知模型角色路由并刷新状态快照。 */
  async updateCognitionRouting(
    roles: Partial<Record<CognitionModelRole, string | null>>,
  ): Promise<CognitionRoutingView> {
    const routing = await this.bridge.updateCognitionRouting(roles);
    await this.refreshUsage();
    return routing;
  }

  /** 导出最近若干天的原始用量记录。 */
  exportUsage(days = 7): Promise<UsageExportResult> {
    return this.bridge.exportUsage(days);
  }

  /** 读取模型单价配置。 */
  getUsagePricing(): Promise<UsagePricingView> {
    return this.bridge.getUsagePricing();
  }

  /** 保存模型单价并刷新摘要中的金额。 */
  async updateUsagePricing(
    input: UsagePricingUpdateInput,
  ): Promise<UsagePricingView> {
    const pricing = await this.bridge.updateUsagePricing(input);
    await this.refreshUsage();
    return pricing;
  }

  /** 导出本地数据归档；归档格式与校验由 data-backup 包负责。 */
  createBackup(
    outputPath?: string,
    passphrase?: string,
  ): Promise<BackupResultView> {
    return this.bridge.createBackup(outputPath, passphrase);
  }

  /** 检查归档完整性与版本兼容性；加密归档需要口令。 */
  inspectBackup(
    archivePath: string,
    passphrase?: string,
  ): Promise<BackupInspectionView> {
    return this.bridge.inspectBackup(archivePath, passphrase);
  }

  /** 校验后恢复数据；恢复完成后建议重启 Kotana 主程序。 */
  restoreBackup(
    archivePath: string,
    strategy?: RestoreStrategyView,
    passphrase?: string,
  ): Promise<RestoreResultView> {
    return this.bridge.restoreBackup(archivePath, strategy, passphrase);
  }

  /** 预览清除范围；只统计，不删除。 */
  previewClear(): Promise<ClearPreviewView> {
    return this.bridge.previewClear();
  }

  /** 二次确认后清除本地数据。 */
  async clearLocalData(confirmation: string): Promise<ClearResultView> {
    const result = await this.bridge.clearLocalData(confirmation);
    void this.refreshStorageHealth();
    return result;
  }

  /** 读取 JSONL 事实日志容量健康报告。 */
  async refreshStorageHealth(): Promise<StorageHealthReport | null> {
    try {
      const storageHealth = await this.bridge.getStorageHealth();
      this.set({ storageHealth });
      return storageHealth;
    } catch (error) {
      this.addWarning(`事实日志容量：${describeError(error)}`);
      return null;
    }
  }

  /** 选择性清理 JSONL 事实日志并立即更新快照。 */
  async clearFactLogs(ids: readonly FactLogId[]): Promise<StorageLogsClearResult> {
    const result = await this.bridge.clearFactLogs(ids);
    this.set({ storageHealth: result.report });
    return result;
  }

  /** 最近一次收到主程序主动推送事件的时间戳（毫秒）。 */
  getLastPushEventAtMs(): number {
    return this.lastEventAtMs;
  }

  /**
   * 订阅主程序主动推送事件与重连握手事件。
   *
   * 在真实 Tauri 环境替代原来的多路 1s/3s 轮询；卸载时自动清理监听与防抖定时器。
   */
  startEventSubscription(): () => void {
    const unsubscribers: (() => void)[] = [];

    if (this.bridge.subscribeEvents !== undefined) {
      unsubscribers.push(
        this.bridge.subscribeEvents((event) => {
          this.handlePushEvent(event);
        }),
      );
    }

    if (this.bridge.subscribeConnected !== undefined) {
      unsubscribers.push(
        this.bridge.subscribeConnected(() => {
          void this.reconcileLiveState();
        }),
      );
    }

    return () => {
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
      if (this.sessionRefreshTimer !== null) {
        clearTimeout(this.sessionRefreshTimer);
        this.sessionRefreshTimer = null;
      }
      if (this.dispatchRefreshTimer !== null) {
        clearTimeout(this.dispatchRefreshTimer);
        this.dispatchRefreshTimer = null;
      }
      this.pendingDispatchDetailId = null;
      this.multipleDispatchDetailIds = false;
    };
  }

  /** 轻量校对实时状态（重连、窗口切回前台或低频保底触发）。 */
  async reconcileLiveState(): Promise<void> {
    await Promise.allSettled([
      this.refreshApprovals(),
      this.refreshExecutionControl(),
      this.refreshDispatches(),
      this.refreshSessions(),
      this.refreshStorageHealth(),
    ]);
  }

  /** 处理一条主程序主动推送事件（导出供单元测试直接验证）。 */
  handlePushEvent(event: KotanaPushEvent): void {
    this.lastEventAtMs = Date.now();
    const payload =
      typeof event.payload === "object" && event.payload !== null
        ? (event.payload as Record<string, unknown>)
        : {};

    switch (event.topic) {
      case "approvals.changed": {
        if (Array.isArray(payload["items"])) {
          this.set({ approvals: payload["items"] as readonly ApprovalRequest[] });
        } else {
          void this.refreshApprovals();
        }
        break;
      }
      case "execution-control.changed": {
        const status = payload["status"];
        if (
          typeof status === "object" &&
          status !== null &&
          typeof (status as Record<string, unknown>)["paused"] === "boolean"
        ) {
          this.set({ executionControl: status as ExecutionControlView });
        } else {
          void this.refreshExecutionControl();
        }
        break;
      }
      case "storage.warning": {
        const report = payload["report"];
        if (
          typeof report === "object" &&
          report !== null &&
          (report as Record<string, unknown>)["schemaVersion"] === 1 &&
          Array.isArray((report as Record<string, unknown>)["entries"])
        ) {
          this.set({ storageHealth: report as StorageHealthReport });
        } else {
          void this.refreshStorageHealth();
        }
        break;
      }
      case "sessions.changed": {
        const activeSessionId = payload["activeSessionId"];
        if (typeof activeSessionId === "string" && activeSessionId.trim() !== "") {
          this.set({ activeSessionId });
        }
        this.scheduleSessionsRefresh();
        break;
      }
      case "dispatches.changed": {
        const dispatchId = payload["dispatchId"];
        if (typeof dispatchId === "string" && dispatchId.trim() !== "") {
          if (
            this.pendingDispatchDetailId !== null &&
            this.pendingDispatchDetailId !== dispatchId
          ) {
            this.multipleDispatchDetailIds = true;
          } else {
            this.pendingDispatchDetailId = dispatchId;
          }
        } else {
          this.multipleDispatchDetailIds = true;
        }
        this.scheduleDispatchesRefresh();
        break;
      }
      case "watch.changed": {
        this.set({ watchRevision: this.snapshot.watchRevision + 1 });
        break;
      }
      case "chat.stream": {
        const phase = payload["phase"];
        const sessionId =
          typeof payload["sessionId"] === "string" && payload["sessionId"].trim() !== ""
            ? payload["sessionId"]
            : null;
        if (phase === "delta") {
          const delta = payload["delta"];
          if (typeof delta === "string" && delta.length > 0) {
            const current = this.snapshot.streamingReply;
            const sameSession = current !== null && current.sessionId === sessionId;
            this.set({
              streamingReply: {
                sessionId,
                text: sameSession ? current.text + delta : delta,
              },
            });
          }
        } else if (phase === "end" && !this.sendingMessage) {
          this.set({ streamingReply: null });
        }
        break;
      }
    }
  }

  private scheduleSessionsRefresh(): void {
    if (this.sessionRefreshTimer !== null) return;
    this.sessionRefreshTimer = setTimeout(() => {
      this.sessionRefreshTimer = null;
      void this.refreshSessions().catch(() => undefined);
    }, 100);
  }

  private scheduleDispatchesRefresh(): void {
    if (this.dispatchRefreshTimer !== null) return;
    this.dispatchRefreshTimer = setTimeout(() => {
      this.dispatchRefreshTimer = null;
      const detailId =
        !this.multipleDispatchDetailIds ? this.pendingDispatchDetailId : null;
      this.pendingDispatchDetailId = null;
      this.multipleDispatchDetailIds = false;
      void this.refreshDispatches();
      if (detailId !== null && detailId in this.snapshot.dispatchDetails) {
        void this.refreshDispatchDetail(detailId).catch(() => undefined);
      }
    }, 120);
  }

  /** 重新读取最近一次自检结果。 */
  async refreshDoctor(): Promise<SelfCheckResultView | null> {
    try {
      const doctor = await this.bridge.getDoctorSelfCheck();
      this.set({ doctor });
      return doctor;
    } catch (error) {
      this.addWarning(`启动自检：${describeError(error)}`);
      return null;
    }
  }

  /** 重新执行启动自检并更新快照。 */
  async runDoctorSelfCheck(): Promise<SelfCheckResultView> {
    const doctor = await this.bridge.runDoctorSelfCheck();
    this.set({ doctor });
    return doctor;
  }

  /** 预览诊断包内容。 */
  previewDiagnostics(days?: number): Promise<DiagnosticsPreviewView> {
    return this.bridge.previewDiagnostics(days);
  }

  /** 导出诊断包。 */
  exportDiagnostics(days?: number): Promise<DiagnosticsExportView> {
    return this.bridge.exportDiagnostics(days);
  }

  /** 只刷新采集器状态；采集页按秒轮询，不重复拉任务、记忆等大块数据。 */
  async refreshCollector(): Promise<void> {
    if (this.collectorLoading) return;
    this.collectorLoading = true;

    try {
      this.set({ collector: await this.bridge.getCollectorStatus() });
    } catch (error) {
      this.addWarning(`采集器状态：${describeError(error)}`);
    } finally {
      this.collectorLoading = false;
    }
  }

  /** 立即应用控制操作返回的状态，避免再发一次状态请求。 */
  applyCollector(collector: CollectorStatus): void {
    this.set({ collector });
  }

  /** 只刷新今日分析；butler 查询较重，采集页用低于状态轮询的频率调用。 */
  async refreshInsight(): Promise<void> {
    if (this.insightLoading) return;
    this.insightLoading = true;

    try {
      this.set({ insight: await this.bridge.getInsightDaily() });
    } catch (error) {
      this.addWarning(`今日采集：${describeError(error)}`);
    } finally {
      this.insightLoading = false;
    }
  }

  /** 触发一次新的软件扫描。 */
  async scanSoftware(): Promise<void> {
    await this.loadSoftware(true);
  }

  /** 按本地确定性规则搜索记忆；结果不写回快照，避免覆盖列表。 */
  async searchMemories(query: string): Promise<readonly Memory[]> {
    return this.bridge.searchMemories(query);
  }

  /** 修改记忆并立即更新快照。 */
  async updateMemory(
    id: string,
    input: { readonly content?: string; readonly type?: MemoryType; readonly tags?: readonly string[] },
  ): Promise<Memory> {
    const memory = await this.bridge.updateMemory(id, input);
    this.replaceMemory(memory);
    return memory;
  }

  /** 归档记忆；归档后仍保留原文。 */
  async archiveMemory(id: string): Promise<Memory> {
    const memory = await this.bridge.archiveMemory(id);
    this.replaceMemory(memory);
    return memory;
  }

  /** 永久删除记忆；不可恢复。 */
  async deleteMemory(id: string): Promise<boolean> {
    const deleted = await this.bridge.deleteMemory(id);
    if (deleted) {
      this.set({
        memories: this.snapshot.memories.filter((memory) => memory.id !== id),
      });
    }
    return deleted;
  }

  /** 导出全部记忆为 JSON 文本。 */
  exportMemories(): Promise<string> {
    return this.bridge.exportMemories();
  }

  /** 重新读取记忆列表（经历治理写操作后用于同步快照）。 */
  async refreshMemories(): Promise<readonly Memory[]> {
    const memories = await this.bridge.listMemories();
    const sorted = sortMemories(memories);
    this.set({ memories: sorted });
    return sorted;
  }

  listMemoryConflicts(): Promise<readonly Memory[]> {
    return this.bridge.listMemoryConflicts();
  }

  async demoteMemory(
    id: string,
    options?: { readonly weightMultiplier?: number; readonly reason?: string },
  ): Promise<Memory> {
    const updated = await this.bridge.demoteMemory(id, options);
    this.replaceMemory(updated);
    return updated;
  }

  async summarizeArchiveMemories(
    memoryIds: readonly string[],
    options?: { readonly summaryContent?: string; readonly reason?: string },
  ): Promise<ArchiveWithSummaryResultView> {
    const result = await this.bridge.summarizeArchiveMemories(memoryIds, options);
    await this.refreshMemories();
    return result;
  }

  async resolveMemoryConflict(
    winnerId: string,
    loserIds: readonly string[],
    reason?: string,
  ): Promise<ResolveConflictResultView> {
    const result = await this.bridge.resolveMemoryConflict(winnerId, loserIds, reason);
    await this.refreshMemories();
    return result;
  }

  async setMemoryPrivacy(id: string, privacy: ExperiencePrivacy): Promise<Memory> {
    const updated = await this.bridge.setMemoryPrivacy(id, privacy);
    this.replaceMemory(updated);
    return updated;
  }

  async deleteMemoryConfirmed(id: string): Promise<boolean> {
    const deleted = await this.bridge.deleteMemoryConfirmed(id);
    if (deleted) {
      this.set({
        memories: this.snapshot.memories.filter((memory) => memory.id !== id),
      });
    }
    return deleted;
  }

  getIndividual(): Promise<IndividualSnapshotView> {
    return this.bridge.getIndividual();
  }

  listIndividualAudits(options?: {
    readonly limit?: number;
    readonly since?: string;
  }): Promise<readonly PersonalityAuditRecordView[]> {
    return this.bridge.listIndividualAudits(options);
  }

  setIndividualName(name: string | null, reason?: string): Promise<IndividualStateView> {
    return this.bridge.setIndividualName(name, reason);
  }

  updateIndividualStyle(input: UpdateExpressionStyleInput): Promise<IndividualStateView> {
    return this.bridge.updateIndividualStyle(input);
  }

  applyIndividualTemplate(template: IndividualTemplateId): Promise<IndividualStateView> {
    return this.bridge.applyIndividualTemplate(template);
  }

  rollbackPersonality(
    targetChangeId: string,
    reason?: string,
  ): Promise<IndividualEvolutionResultView> {
    return this.bridge.rollbackPersonality(targetChangeId, reason);
  }

  getLife(): Promise<LifeSnapshotView> {
    return this.bridge.getLife();
  }

  listLifeActivities(options?: {
    readonly limit?: number;
    readonly since?: string;
  }): Promise<readonly LifeActivityRecordView[]> {
    return this.bridge.listLifeActivities(options);
  }

  listLifeGoals(): Promise<readonly LifeGoalView[]> {
    return this.bridge.listLifeGoals();
  }

  listHomeSpace(subdir?: HomeSubdirectory): Promise<readonly HomeFileEntryView[]> {
    return this.bridge.listHomeSpace(subdir);
  }

  readHomeFile(relativePath: string, maxChars?: number): Promise<HomeFileReadResultView> {
    return this.bridge.readHomeFile(relativePath, maxChars);
  }

  listBookshelf(): Promise<BookshelfListView> {
    return this.bridge.listBookshelf();
  }

  importBook(input: ImportBookInputView): Promise<BookshelfItemView> {
    return this.bridge.importBook(input);
  }

  updateBookState(input: UpdateBookStateInputView): Promise<BookshelfItemView> {
    return this.bridge.updateBookState(input);
  }

  readBookNow(relativePath?: string): Promise<LifeTickResultView> {
    return this.bridge.readBookNow(relativePath);
  }

  exploreTopicNow(input?: ExploreTopicInputView): Promise<LifeTickResultView> {
    return this.bridge.exploreTopicNow(input);
  }

  listSourceRecommendations(
    status?: SourceRecommendationStatus,
  ): Promise<readonly SourceRecommendationView[]> {
    return this.bridge.listSourceRecommendations(status);
  }

  decideSourceRecommendation(
    input: DecideSourceRecommendationInputView,
  ): Promise<DecideSourceRecommendationResultView> {
    return this.bridge.decideSourceRecommendation(input);
  }

  updateLifeSettings(patch: UpdateLifeSettingsInput): Promise<LifeSettingsView> {
    return this.bridge.updateLifeSettings(patch);
  }

  tickLife(allowActivity = true): Promise<LifeTickResultView> {
    return this.bridge.tickLife(allowActivity);
  }

  getWebStatus(): Promise<WebExplorerStatusView> {
    return this.bridge.getWebStatus();
  }

  getWebConfig(): Promise<WebExplorerConfigSnapshotView> {
    return this.bridge.getWebConfig();
  }

  updateWebConfig(
    patch: UpdateWebExplorerConfigInputView,
  ): Promise<WebExplorerConfigSnapshotView> {
    return this.bridge.updateWebConfig(patch);
  }

  getGrowthSummary(): Promise<GrowthSummaryView> {
    return this.bridge.getGrowthSummary();
  }

  listGrowthInterests(): Promise<readonly InterestItemView[]> {
    return this.bridge.listGrowthInterests();
  }

  listGrowthGoals(): Promise<readonly LongTermGoalView[]> {
    return this.bridge.listGrowthGoals();
  }

  listGrowthWorks(): Promise<readonly PersonalWorkView[]> {
    return this.bridge.listGrowthWorks();
  }

  listGrowthSkills(): Promise<readonly VerifiedSkillView[]> {
    return this.bridge.listGrowthSkills();
  }

  listGrowthReflections(options?: {
    readonly period?: ReflectionPeriod;
    readonly limit?: number;
  }): Promise<readonly ReflectionReportView[]> {
    return this.bridge.listGrowthReflections(options);
  }

  listGrowthAudits(options?: {
    readonly limit?: number;
    readonly since?: string;
  }): Promise<readonly GrowthAuditRecordView[]> {
    return this.bridge.listGrowthAudits(options);
  }

  syncGrowth(): Promise<GrowthSyncResultView> {
    return this.bridge.syncGrowth();
  }

  runGrowthReflection(
    period: ReflectionPeriod,
    options?: GrowthReflectionRunOptions,
  ): Promise<ReflectionReportView> {
    return this.bridge.runGrowthReflection(period, options);
  }

  createGrowthGoal(input: GrowthGoalCreateInput): Promise<LongTermGoalView> {
    return this.bridge.createGrowthGoal(input);
  }

  advanceGrowthWork(
    input: GrowthWorkAdvanceInput,
  ): Promise<GrowthWorkAdvanceResultView> {
    return this.bridge.advanceGrowthWork(input);
  }

  listRelations(): Promise<readonly PersonProfileView[]> {
    return this.bridge.listRelations();
  }

  getRelationDetail(
    personId: string,
    interactionLimit?: number,
  ): Promise<PersonDetailSnapshotView> {
    return this.bridge.getRelationDetail(personId, interactionLimit);
  }

  getRelationsSettings(): Promise<SocialSettingsView> {
    return this.bridge.getRelationsSettings();
  }

  updateRelationsSettings(
    patch: UpdateSocialSettingsInputView,
  ): Promise<SocialSettingsView> {
    return this.bridge.updateRelationsSettings(patch);
  }

  listRelationsAudits(options?: {
    readonly personId?: string;
    readonly limit?: number;
  }): Promise<readonly RelationshipAuditRecordView[]> {
    return this.bridge.listRelationsAudits(options);
  }

  createRelationPerson(
    input: CreatePersonInputView,
  ): Promise<CreatePersonResultView> {
    return this.bridge.createRelationPerson(input);
  }

  updateRelationPerson(
    input: UpdatePersonInputView,
  ): Promise<PersonProfileView> {
    return this.bridge.updateRelationPerson(input);
  }

  setRelationConsent(
    personId: string,
    consent: ProactiveConsentStatus,
    note?: string,
  ): Promise<PersonProfileView> {
    return this.bridge.setRelationConsent(personId, consent, note);
  }

  setRelationStopChat(
    personId: string,
    active: boolean,
    options?: { readonly durationMs?: number | null; readonly reason?: string },
  ): Promise<PersonProfileView> {
    return this.bridge.setRelationStopChat(personId, active, options);
  }

  bindRelationIdentity(
    personId: string,
    channel: ExternalChannel,
    externalId: string,
  ): Promise<PersonProfileView> {
    return this.bridge.bindRelationIdentity(personId, channel, externalId);
  }

  previewRelationOutreach(
    personId: string,
    text: string,
  ): Promise<ProactiveOutreachPreviewView> {
    return this.bridge.previewRelationOutreach(personId, text);
  }

  sendRelationOutreach(
    personId: string,
    text: string,
  ): Promise<ProactiveOutreachSendResultView> {
    return this.bridge.sendRelationOutreach(personId, text);
  }

  getEnvironment(): Promise<WorldStateSnapshotView> {
    return this.bridge.getEnvironment();
  }

  refreshEnvironment(): Promise<WorldStateSnapshotView> {
    return this.bridge.refreshEnvironment();
  }

  updateEnvironmentSettings(
    patch: UpdateEnvironmentSettingsInputView,
  ): Promise<EnvironmentSettingsView> {
    return this.bridge.updateEnvironmentSettings(patch);
  }

  listEnvironmentAudits(options?: {
    readonly limit?: number;
    readonly since?: string;
  }): Promise<readonly SubjectIsolationAuditRecordView[]> {
    return this.bridge.listEnvironmentAudits(options);
  }

  getMultimodal(): Promise<MultimodalBodySnapshotView> {
    return this.bridge.getMultimodal();
  }

  updateMultimodalSettings(
    patch: UpdateMultimodalBodySettingsInputView,
  ): Promise<MultimodalBodySettingsView> {
    return this.bridge.updateMultimodalSettings(patch);
  }

  inspectImage(
    input: InspectMediaInputView,
  ): Promise<MediaObservationRecordView> {
    return this.bridge.inspectImage(input);
  }

  inspectAudio(
    input: InspectMediaInputView,
  ): Promise<MediaObservationRecordView> {
    return this.bridge.inspectAudio(input);
  }

  addBodyRoot(input: AddBodyRootInputView): Promise<BodyAuthorizedRootView> {
    return this.bridge.addBodyRoot(input);
  }

  removeBodyRoot(rootId: string): Promise<{ readonly removed: boolean }> {
    return this.bridge.removeBodyRoot(rootId);
  }

  executeBodyAction(
    action: Readonly<Record<string, unknown>>,
    confirm: boolean,
  ): Promise<BodyActionReceiptView> {
    return this.bridge.executeBodyAction(action, confirm);
  }

  getDesktop(): Promise<DesktopObserverSnapshotView> {
    return this.bridge.getDesktop();
  }

  listDesktopWindows(
    filter?: DesktopListWindowsFilterView,
  ): Promise<DesktopListWindowsResultView> {
    return this.bridge.listDesktopWindows(filter);
  }

  listDesktopObservations(options?: {
    readonly bindingId?: string;
    readonly limit?: number;
  }): Promise<readonly DesktopObservationRecordView[]> {
    return this.bridge.listDesktopObservations(options);
  }

  listDesktopAudits(limit?: number): Promise<readonly DesktopAuditRecordView[]> {
    return this.bridge.listDesktopAudits(limit);
  }

  updateDesktopSettings(
    patch: UpdateDesktopObserverSettingsInputView,
  ): Promise<DesktopObserverSettingsView> {
    return this.bridge.updateDesktopSettings(patch);
  }

  addDesktopBinding(
    input: BindDesktopWindowInputView,
  ): Promise<DesktopBindingView> {
    return this.bridge.addDesktopBinding(input);
  }

  updateDesktopBinding(
    bindingId: string,
    patch: UpdateDesktopBindingPatchView,
  ): Promise<DesktopBindingView> {
    return this.bridge.updateDesktopBinding(bindingId, patch);
  }

  removeDesktopBinding(
    bindingId: string,
  ): Promise<{ readonly removed: boolean }> {
    return this.bridge.removeDesktopBinding(bindingId);
  }

  observeDesktopBinding(
    bindingId: string,
    options?: DesktopObserveInputView,
  ): Promise<DesktopObservationRecordView> {
    return this.bridge.observeDesktopBinding(bindingId, options);
  }

  inspectDesktopUia(
    bindingId: string,
    options?: {
      readonly maxDepth?: number;
      readonly maxNodes?: number;
      readonly includeOffscreen?: boolean;
    },
  ): Promise<DesktopUiaTreeResultView> {
    return this.bridge.inspectDesktopUia(bindingId, options);
  }

  getGui(): Promise<DesktopOperatorSnapshotView> {
    return this.bridge.getGui();
  }

  updateGuiSettings(
    patch: UpdateDesktopOperatorSettingsInputView,
  ): Promise<DesktopOperatorSettingsView> {
    return this.bridge.updateGuiSettings(patch);
  }

  addGuiGrant(input: AddGuiGrantInputView): Promise<GuiWriteGrantView> {
    return this.bridge.addGuiGrant(input);
  }

  updateGuiGrant(
    grantId: string,
    patch: UpdateGuiGrantPatchView,
    confirm?: boolean,
  ): Promise<GuiWriteGrantView> {
    return this.bridge.updateGuiGrant(grantId, patch, confirm);
  }

  removeGuiGrant(grantId: string): Promise<{ readonly removed: boolean }> {
    return this.bridge.removeGuiGrant(grantId);
  }

  preflightGuiGrant(
    grantId: string,
    options?: PreflightGuiGrantOptionsView,
  ): Promise<DesktopOperatorPreflightResultView> {
    return this.bridge.preflightGuiGrant(grantId, options);
  }

  executeGuiAction(
    grantId: string,
    action: GuiActionView,
    confirm?: boolean,
  ): Promise<GuiActionReceiptView> {
    return this.bridge.executeGuiAction(grantId, action, confirm);
  }

  listGuiReceipts(options?: {
    readonly grantId?: string;
    readonly status?: GuiActionReceiptStatusView;
    readonly limit?: number;
  }): Promise<readonly GuiActionReceiptView[]> {
    return this.bridge.listGuiReceipts(options);
  }

  listGuiAudits(limit?: number): Promise<readonly GuiAuditRecordView[]> {
    return this.bridge.listGuiAudits(limit);
  }

  getQqWin(): Promise<QqWindowBridgeSnapshotView> {
    return this.bridge.getQqWin();
  }

  listQqWinWindows(): Promise<DesktopListWindowsResultView> {
    return this.bridge.listQqWinWindows();
  }

  updateQqWinSettings(
    patch: UpdateQqWindowBridgeSettingsViewInput,
  ): Promise<QqWindowBridgeSettingsView> {
    return this.bridge.updateQqWinSettings(patch);
  }

  setQqWinBinding(input: BindQqWindowViewInput): Promise<QqWindowBindingView> {
    return this.bridge.setQqWinBinding(input);
  }

  updateQqWinBinding(
    patch: UpdateQqWindowBindingViewPatch,
    confirm?: boolean,
  ): Promise<QqWindowBindingView> {
    return this.bridge.updateQqWinBinding(patch, confirm);
  }

  clearQqWinBinding(confirm: true): Promise<{ readonly cleared: boolean }> {
    return this.bridge.clearQqWinBinding(confirm);
  }

  pollQqWin(forceVision?: boolean): Promise<QqWindowExchangeRecordView> {
    return this.bridge.pollQqWin(forceVision);
  }

  sendQqWinMessage(
    input: SendQqWindowMessageViewInput,
  ): Promise<QqWindowExchangeRecordView> {
    return this.bridge.sendQqWinMessage(input);
  }

  listQqWinExchanges(
    limit?: number,
  ): Promise<readonly QqWindowExchangeRecordView[]> {
    return this.bridge.listQqWinExchanges(limit);
  }

  listQqWinAudits(
    limit?: number,
  ): Promise<readonly QqWindowBridgeAuditRecordView[]> {
    return this.bridge.listQqWinAudits(limit);
  }

  /** 读取人格。 */
  getPersona(): Promise<Persona> {
    return this.bridge.getPersona();
  }

  /** 保存人格。 */
  updatePersona(input: PersonaUpdateInput): Promise<Persona> {
    return this.bridge.updatePersona(input);
  }

  /** 恢复默认人格。 */
  resetPersona(): Promise<Persona> {
    return this.bridge.resetPersona();
  }

  /** 读取主动关心设置。 */
  getProactive(): Promise<ProactiveStatus> {
    return this.bridge.getProactive();
  }

  /** 修改主动关心设置。 */
  updateProactive(input: {
    readonly enabled?: boolean;
    readonly intervalMinutes?: number;
  }): Promise<ProactiveStatus> {
    return this.bridge.updateProactive(input);
  }

  /** 手动触发一次主动关心。 */
  triggerProactive(): Promise<{ readonly text: string }> {
    return this.bridge.triggerProactive();
  }

  /** 用返回的完整记忆替换列表中的同 ID 项。 */
  private replaceMemory(memory: Memory): void {
    this.set({
      memories: sortMemories([
        ...this.snapshot.memories.filter((item) => item.id !== memory.id),
        memory,
      ]),
    });
  }

  /** 发送一条消息，并把共享消息链路写入的会话与派活记录重新读回来。 */
  async sendMessage(text: string): Promise<SendMessageResult> {
    this.sendingMessage = true;
    this.set({ streamingReply: null });
    try {
      const result = await this.bridge.sendMessage(text);
      const dispatchesRevision = ++this.dispatchesRevision;
      const [sessions, dispatches, meta] = await Promise.all([
        this.bridge.listSessions(),
        this.bridge.listDispatches(40),
        this.bridge.hydrate(),
      ]);
      this.set({
        sessions,
        streamingReply: null,
        ...(dispatchesRevision === this.dispatchesRevision ? { dispatches } : {}),
        provider: meta.provider,
        activeSessionId: meta.activeSessionId,
      });
      return {
        reply: result.text,
        dispatch: result.dispatch,
        error: result.error ?? null,
        memoryWritten: result.memoryWritten ?? [],
        sessions,
        activeSessionId: meta.activeSessionId,
      };
    } catch (error) {
      this.set({ streamingReply: null });
      throw error;
    } finally {
      this.sendingMessage = false;
    }
  }

  /**
   * 只刷新派活与验收报告；有非终态任务时按秒轮询。
   *
   * 派活状态与步骤都在同一个 JSONL 里，重读成本低；并发刷新会合并，
   * 但操作完成后到来的刷新请求会排队，保证调用方不会拿到旧快照。
   */
  async refreshDispatches(): Promise<void> {
    this.dispatchesRefreshQueued = true;
    if (this.dispatchesRefreshPromise !== null) {
      return this.dispatchesRefreshPromise;
    }

    const promise = (async () => {
      while (this.dispatchesRefreshQueued) {
        this.dispatchesRefreshQueued = false;
        await this.refreshDispatchesOnce();
      }
    })();
    const tracked = promise.finally(() => {
      if (this.dispatchesRefreshPromise === tracked) {
        this.dispatchesRefreshPromise = null;
      }
    });
    this.dispatchesRefreshPromise = tracked;
    return tracked;
  }

  private async refreshDispatchesOnce(): Promise<void> {
    const dispatchesRevision = ++this.dispatchesRevision;

    try {
      const [dispatches, steward] = await Promise.all([
        this.bridge.listDispatches(40),
        this.bridge.getStewardHistory(40),
      ]);
      if (dispatchesRevision === this.dispatchesRevision) {
        this.set({ dispatches, steward });
      }
    } catch (error) {
      this.addWarning(`派活记录：${describeError(error)}`);
    }
  }

  /** 只刷新全局急停状态；主界面顶部按钮与横幅按秒同步。 */
  async refreshExecutionControl(): Promise<void> {
    try {
      this.set({ executionControl: await this.bridge.getExecutionControl() });
    } catch (error) {
      this.addWarning(`急停状态：${describeError(error)}`);
    }
  }

  /** 一键急停：立即刷新派活记录，展示被停止任务的终态。 */
  async pauseExecution(reason = "主界面急停"): Promise<ExecutionControlView> {
    const control = await this.bridge.pauseExecution(reason);
    this.set({ executionControl: control });
    await this.refreshDispatches();
    return control;
  }

  /** 显式恢复；恢复后立即可以接受新任务。 */
  async resumeExecution(): Promise<ExecutionControlView> {
    const control = await this.bridge.resumeExecution();
    this.set({ executionControl: control });
    return control;
  }

  /** 只刷新待审批列表；任意渠道发起后都应尽快出现在收件箱。 */
  async refreshApprovals(): Promise<void> {
    if (this.approvalsLoading) return;
    this.approvalsLoading = true;

    try {
      this.set({ approvals: await this.bridge.listApprovals() });
    } catch (error) {
      this.addWarning(`待审批：${describeError(error)}`);
    } finally {
      this.approvalsLoading = false;
    }
  }

  /** 批准或拒绝一条请求，并立即读回最新列表。 */
  async respondApproval(
    id: string,
    approved: boolean,
  ): Promise<ApprovalRespondResult> {
    const result = await this.bridge.respondApproval(id, approved);
    await this.refreshApprovals();
    return result;
  }

  /** 读取首次使用引导状态；只在需要展示引导时调用。 */
  async refreshOnboarding(): Promise<OnboardingStatusView | null> {
    try {
      const onboarding = await this.bridge.getOnboarding();
      this.set({ onboarding });
      return onboarding;
    } catch (error) {
      this.addWarning(`首次引导：${describeError(error)}`);
      return null;
    }
  }

  /** 明确开始引导；写入 started 后重启仍能继续。 */
  async startOnboarding(): Promise<OnboardingStatusView> {
    const onboarding = await this.bridge.startOnboarding();
    this.set({ onboarding });
    return onboarding;
  }

  /** 跳过或恢复一个可选步骤。 */
  async markOnboardingStep(
    step: "agent",
    status: "pending" | "skipped",
  ): Promise<OnboardingStatusView> {
    const onboarding = await this.bridge.markOnboardingStep(step, status);
    this.set({ onboarding });
    return onboarding;
  }

  /** 稍后再说：关闭引导。 */
  async dismissOnboarding(): Promise<OnboardingStatusView> {
    const onboarding = await this.bridge.dismissOnboarding();
    this.set({ onboarding });
    return onboarding;
  }

  /** 重新打开引导：清除关闭与跳过状态。 */
  async resetOnboarding(): Promise<OnboardingStatusView> {
    const onboarding = await this.bridge.resetOnboarding();
    this.set({ onboarding });
    return onboarding;
  }

  /** 取消一条正在运行的派活，并立即读回最新状态。 */
  async cancelDispatch(id: string): Promise<{ canceled: boolean; reason?: string }> {
    const result = await this.bridge.cancelDispatch(id);
    await this.refreshDispatches();
    await this.refreshDispatchDetail(id).catch(() => undefined);
    return result;
  }

  /** 重试一条失败/超时/已取消的派活，返回新记录。 */
  async retryDispatch(id: string): Promise<DispatchRecord | null> {
    const record = await this.bridge.retryDispatch(id);
    await this.refreshDispatches();
    if (record !== null) {
      this.set({
        dispatchDetails: {
          ...this.snapshot.dispatchDetails,
          [record.id]: record,
        },
      });
    }
    return record;
  }

  /**
   * 读取能力分工与示例话术。
   *
   * 会触发一次 agent 扫描与软件清单扫描，所以只在打开对话 / Agents 页时按需调用；
   * 不放进 `refreshAll`，避免首屏被扫描拖慢。
   */
  async refreshCapabilities(): Promise<void> {
    if (this.capabilitiesLoading) return;
    this.capabilitiesLoading = true;
    this.set({ capabilitiesLoading: true });

    try {
      this.set({ capabilities: await this.bridge.getCapabilities() });
    } catch (error) {
      this.addWarning(`能力分工：${describeError(error)}`);
    } finally {
      this.capabilitiesLoading = false;
      this.set({ capabilitiesLoading: false });
    }
  }

  /** 读取自动派活设置；由自动派活页按需调用。 */
  getWatch(): Promise<WatchStatus> {
    return this.bridge.getWatch();
  }

  /** 保存自动派活设置；开启时携带显式确认。 */
  updateWatch(input: WatchUpdateInput): Promise<WatchStatus> {
    return this.bridge.updateWatch(input);
  }

  /** 读取自动派活触发记录。 */
  listWatchRecords(limit?: number): Promise<readonly WatchTriggerRecord[]> {
    return this.bridge.listWatchRecords(limit);
  }

  /** 读取并缓存单条派活详情；同一 ID 的并发读取合并成一个请求。 */
  refreshDispatchDetail(id: string): Promise<DispatchRecord | null> {
    const existing = this.dispatchDetailLoads.get(id);
    if (existing !== undefined) {
      return existing;
    }

    const request = this.bridge
      .getDispatch(id)
      .then((record) => {
        const { [id]: _ignored, ...dispatchDetailErrors } =
          this.snapshot.dispatchDetailErrors;
        this.set({
          dispatchDetails: {
            ...this.snapshot.dispatchDetails,
            [id]: record,
          },
          dispatchDetailErrors,
        });
        return record;
      })
      .catch((error) => {
        const message = describeError(error);
        this.set({
          dispatchDetails: {
            ...this.snapshot.dispatchDetails,
            [id]: null,
          },
          dispatchDetailErrors: {
            ...this.snapshot.dispatchDetailErrors,
            [id]: message,
          },
        });
        this.addWarning(`派活详情：${message}`);
        throw error;
      })
      .finally(() => {
        if (this.dispatchDetailLoads.get(id) === request) {
          this.dispatchDetailLoads.delete(id);
        }
      });

    this.dispatchDetailLoads.set(id, request);
    return request;
  }

  /** 兼容旧调用方：读取单条派活详情但不改变方法语义。 */
  getDispatch(id: string): Promise<DispatchRecord | null> {
    return this.refreshDispatchDetail(id);
  }

  /** 刷新会话列表；主动问候追加到活动会话后，主界面靠这里显示为站内消息。 */
  async refreshSessions(): Promise<void> {
    const sessions = await this.bridge.listSessions();
    this.set({ sessions });
  }

  /** 切换所有入口共享的活动会话，并刷新会话列表。 */
  async activateSession(sessionId: string): Promise<Session> {
    const session = await this.bridge.activateSession(sessionId);
    const sessions = await this.bridge.listSessions();
    this.set({ sessions, activeSessionId: session.id });
    return session;
  }

  /** 读取宿主缓存的扫描结果；没有缓存或强制刷新时真正扫描一次。 */
  private async loadSoftware(force: boolean): Promise<void> {
    if (this.softwareLoading) return;
    this.softwareLoading = true;
    this.set({ softwareScanning: true });

    try {
      let result = force ? null : await this.bridge.listSoftware();
      if (result === null) {
        // 首次扫描带上不可调用条目，界面需要展示“已安装但不能派活”的软件。
        result = await this.bridge.scanSoftware({ includeUncallable: true });
      }
      this.set({ software: result });
    } catch (error) {
      this.addWarning(`软件扫描：${describeError(error)}`);
    } finally {
      this.softwareLoading = false;
      this.set({ softwareScanning: false });
    }
  }

  /** 追加一条非致命提示，重复内容只保留一条。 */
  private addWarning(message: string): void {
    if (this.snapshot.warnings.includes(message)) return;
    this.set({ warnings: [...this.snapshot.warnings, message] });
  }
}

/** 订阅 store 的 React hook。 */
export function useKotanaSnapshot(store: KotanaStore): KotanaSnapshot {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

/** 读取单项数据；失败时记录提示并返回 undefined，保留上一次的数据。 */
async function load<T>(
  label: string,
  run: () => Promise<T>,
  warnings: string[],
): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    warnings.push(`${label}：${describeError(error)}`);
    return undefined;
  }
}

/** 日志按时间倒序，只保留最近若干条。 */
function sortLogs(logs: readonly RunLogEvent[]): readonly RunLogEvent[] {
  return [...logs]
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
    .slice(0, MAX_LOG_ROWS);
}

/** 记忆按最近更新时间倒序。 */
function sortMemories(memories: readonly Memory[]): readonly Memory[] {
  return [...memories].sort((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );
}

/** 把异常转成可以展示的一句话。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "发生了未知错误。重试一次；如果还不行，打开运行日志看看原因。";
}
