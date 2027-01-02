import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import type {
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
  ApprovalRespondResult,
  ArchiveWithSummaryResultView,
  BackupInspectionView,
  BackupResultView,
  BudgetConfigUpdateInput,
  BudgetConfigView,
  CapabilitiesView,
  ChatSendResult,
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
  ExperiencePrivacy,
  FactLogId,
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
  InsightReport,
  InterestItemView,
  KotanaPushEvent,
  LifeActivityRecordView,
  LifeGoalView,
  LifeSettingsView,
  LifeSnapshotView,
  LifeTickResultView,
  LongTermGoalView,
  Memory,
  MemoryType,
  OnboardingStepKey,
  OnboardingStepStatus,
  OnboardingStatusView,
  Persona,
  PersonaUpdateInput,
  PersonalityAuditRecordView,
  PersonalWorkView,
  ProactiveStatus,
  ReflectionPeriod,
  ReflectionReportView,
  ResolveConflictResultView,
  RestoreResultView,
  RestoreStrategyView,
  RunLogEvent,
  SelfCheckResultView,
  Session,
  SoftwareScanOptions,
  SoftwareScanResult,
  StewardRecord,
  StorageHealthReport,
  StorageLogsClearResult,
  Task,
  UpdateExpressionStyleInput,
  UpdateLifeSettingsInput,
  UsageExportResult,
  UsagePricingUpdateInput,
  UpdateWebExplorerConfigInputView,
  UsagePricingView,
  WebExplorerConfigSnapshotView,
  WebExplorerStatusView,
  UsageSummaryView,
  VerifiedSkillView,
  WatchStatus,
  WatchTriggerRecord,
  WatchUpdateInput,
} from "./types";
import {
  TauriReadOnlyTransport,
  type TauriInvoke,
  type TauriRuntimeMetadata,
} from "./tauri-transport";

/**
 * 主界面与 Tauri 转发壳之间的最小连接面。
 *
 * 查询都通过 Transport；web 不直接读文件。对话发送复用 CLI / QQ 的消息处理，
 * 用量单价由 Runtime 校验后写入；其余写入仍不经过 WebView。
 */
export interface RuntimeBridge {
  /** 读取 Provider 的脱敏视图。 */
  hydrate(): Promise<TauriRuntimeMetadata>;
  /** 读取任务列表。 */
  listTasks(): Promise<readonly Task[]>;
  /** 读取运行日志。 */
  queryLogs(): Promise<readonly RunLogEvent[]>;
  /** 读取最近的派发记录。 */
  getStewardHistory(limit?: number): Promise<readonly StewardRecord[]>;
  /** 读取派活记录（直接动作、拒绝、桌面任务、agent 工单都会出现）。 */
  listDispatches(limit?: number): Promise<readonly DispatchRecord[]>;
  /** 读取单条派活（含步骤、产物与可操作错误）。 */
  getDispatch(id: string): Promise<DispatchRecord | null>;
  /** 取消一条非终态派活。 */
  cancelDispatch(id: string): Promise<{ readonly canceled: boolean; readonly reason?: string }>;
  /** 重试一条失败/超时/已取消的派活。 */
  retryDispatch(id: string): Promise<DispatchRecord | null>;
  /** 读取自动派单设置与运行状态。 */
  getWatch(): Promise<WatchStatus>;
  /** 修改自动派单设置；开启需要 confirmEnable。 */
  updateWatch(input: WatchUpdateInput): Promise<WatchStatus>;
  /** 读取自动派单触发记录（最新在前）。 */
  listWatchRecords(limit?: number): Promise<readonly WatchTriggerRecord[]>;
  /** 读取全局急停状态。 */
  getExecutionControl(): Promise<ExecutionControlView>;
  /** 一键急停。 */
  pauseExecution(reason?: string): Promise<ExecutionControlView>;
  /** 显式恢复。 */
  resumeExecution(): Promise<ExecutionControlView>;
  /** 读取今天的采集分析。 */
  getInsightDaily(): Promise<InsightReport>;
  /** 读取采集器状态。 */
  getCollectorStatus(): Promise<CollectorStatus>;
  /** 读取会话列表（含消息）。 */
  listSessions(): Promise<readonly Session[]>;
  /** 切换所有入口共享的活动会话。 */
  activateSession(sessionId: string): Promise<Session>;
  /** 读取长期记忆。 */
  listMemories(): Promise<readonly Memory[]>;
  /** 按本地确定性规则搜索记忆。 */
  searchMemories(query: string): Promise<readonly Memory[]>;
  /** 修改记忆内容、分类或标签。 */
  updateMemory(
    id: string,
    input: { readonly content?: string; readonly type?: MemoryType; readonly tags?: readonly string[] },
  ): Promise<Memory>;
  /** 归档一条记忆。 */
  archiveMemory(id: string): Promise<Memory>;
  /** 永久删除一条记忆。 */
  deleteMemory(id: string): Promise<boolean>;
  /** 导出全部记忆为 JSON 文本。 */
  exportMemories(): Promise<string>;
  /** 列出存在冲突的记忆。 */
  listMemoryConflicts(): Promise<readonly Memory[]>;
  /** 一级遗忘：降低记忆检索权重。 */
  demoteMemory(
    id: string,
    options?: { readonly weightMultiplier?: number; readonly reason?: string },
  ): Promise<Memory>;
  /** 二级遗忘：归档摘要（含仅存本机条目时强制纯本地生成）。 */
  summarizeArchiveMemories(
    memoryIds: readonly string[],
    options?: { readonly summaryContent?: string; readonly reason?: string },
  ): Promise<ArchiveWithSummaryResultView>;
  /** 裁决冲突记忆。 */
  resolveMemoryConflict(
    winnerId: string,
    loserIds: readonly string[],
    reason?: string,
  ): Promise<ResolveConflictResultView>;
  /** 设置记忆隐私级别。 */
  setMemoryPrivacy(id: string, privacy: ExperiencePrivacy): Promise<Memory>;
  /** 三级遗忘：二次确认物理删除并清理派生向量缓存。 */
  deleteMemoryConfirmed(id: string): Promise<boolean>;
  /** 读取持续个体身份与三层人格快照。 */
  getIndividual(): Promise<IndividualSnapshotView>;
  /** 查询后天人格变更与回滚审计列表。 */
  listIndividualAudits(options?: {
    readonly limit?: number;
    readonly since?: string;
  }): Promise<readonly PersonalityAuditRecordView[]>;
  /** 设置个体称呼。 */
  setIndividualName(name: string | null, reason?: string): Promise<IndividualStateView>;
  /** 更新独立语言风格档案。 */
  updateIndividualStyle(input: UpdateExpressionStyleInput): Promise<IndividualStateView>;
  /** 切换显式兼容模板。 */
  applyIndividualTemplate(template: IndividualTemplateId): Promise<IndividualStateView>;
  /** 二次确认回滚指定后天人格变更。 */
  rollbackPersonality(
    targetChangeId: string,
    reason?: string,
  ): Promise<IndividualEvolutionResultView>;
  /** 读取生命引擎快照。 */
  getLife(): Promise<LifeSnapshotView>;
  /** 读取近期自主活动记录。 */
  listLifeActivities(options?: {
    readonly limit?: number;
    readonly since?: string;
  }): Promise<readonly LifeActivityRecordView[]>;
  /** 读取因果链探索目标。 */
  listLifeGoals(): Promise<readonly LifeGoalView[]>;
  /** 浏览个人空间文件列表。 */
  listHomeSpace(subdir?: HomeSubdirectory): Promise<readonly HomeFileEntryView[]>;
  /** 只读预览个人空间单个文本文件。 */
  readHomeFile(relativePath: string, maxChars?: number): Promise<HomeFileReadResultView>;
  /** 读取融合进度与文学档案的书架列表。 */
  listBookshelf(): Promise<BookshelfListView>;
  /** 导入本地电子书到个人书架。 */
  importBook(input: ImportBookInputView): Promise<BookshelfItemView>;
  /** 更新书架书籍状态（优先/暂缓/重置）。 */
  updateBookState(input: UpdateBookStateInputView): Promise<BookshelfItemView>;
  /** 立即阅读指定书籍或当前优先书籍一节。 */
  readBookNow(relativePath?: string): Promise<LifeTickResultView>;
  /** 立即围绕指定主题或开放疑问执行一次自主资料探索。 */
  exploreTopicNow(input?: ExploreTopicInputView): Promise<LifeTickResultView>;
  /** 列出自主探索发现的候选资料源推荐。 */
  listSourceRecommendations(
    status?: SourceRecommendationStatus,
  ): Promise<readonly SourceRecommendationView[]>;
  /** 确认加入或忽略一条候选资料源推荐。 */
  decideSourceRecommendation(
    input: DecideSourceRecommendationInputView,
  ): Promise<DecideSourceRecommendationResultView>;
  /** 更新生命引擎设置。 */
  updateLifeSettings(patch: UpdateLifeSettingsInput): Promise<LifeSettingsView>;
  /** 触发一次 L0/L1 演进或自主调度。 */
  tickLife(allowActivity?: boolean): Promise<LifeTickResultView>;
  /** 读取网络探索只读诊断状态（不含密钥）。 */
  getWebStatus(): Promise<WebExplorerStatusView>;
  /** 读取网络探索宿主配置快照（不含密钥原文）。 */
  getWebConfig(): Promise<WebExplorerConfigSnapshotView>;
  /** 保存并热生效网络探索非敏感宿主配置。 */
  updateWebConfig(
    patch: UpdateWebExplorerConfigInputView,
  ): Promise<WebExplorerConfigSnapshotView>;
  /** 读取成长与反思汇总指标。 */
  getGrowthSummary(): Promise<GrowthSummaryView>;
  /** 列出兴趣状态机条目。 */
  listGrowthInterests(): Promise<readonly InterestItemView[]>;
  /** 列出跨日长期目标。 */
  listGrowthGoals(): Promise<readonly LongTermGoalView[]>;
  /** 列出个人作品。 */
  listGrowthWorks(): Promise<readonly PersonalWorkView[]>;
  /** 列出实证技能台账。 */
  listGrowthSkills(): Promise<readonly VerifiedSkillView[]>;
  /** 列出周期反思报告。 */
  listGrowthReflections(options?: {
    readonly period?: ReflectionPeriod;
    readonly limit?: number;
  }): Promise<readonly ReflectionReportView[]>;
  /** 列出成长审计记录。 */
  listGrowthAudits(options?: {
    readonly limit?: number;
    readonly since?: string;
  }): Promise<readonly GrowthAuditRecordView[]>;
  /** 从已完成活动同步兴趣与技能。 */
  syncGrowth(): Promise<GrowthSyncResultView>;
  /** 触发日/周/月周期反思。 */
  runGrowthReflection(
    period: ReflectionPeriod,
    options?: GrowthReflectionRunOptions,
  ): Promise<ReflectionReportView>;
  /** 创建跨日长期目标。 */
  createGrowthGoal(input: GrowthGoalCreateInput): Promise<LongTermGoalView>;
  /** 创建或推进个人作品新版本。 */
  advanceGrowthWork(
    input: GrowthWorkAdvanceInput,
  ): Promise<GrowthWorkAdvanceResultView>;
  listRelations(): Promise<readonly PersonProfileView[]>;
  getRelationDetail(
    personId: string,
    interactionLimit?: number,
  ): Promise<PersonDetailSnapshotView>;
  getRelationsSettings(): Promise<SocialSettingsView>;
  updateRelationsSettings(
    patch: UpdateSocialSettingsInputView,
  ): Promise<SocialSettingsView>;
  listRelationsAudits(options?: {
    readonly personId?: string;
    readonly limit?: number;
  }): Promise<readonly RelationshipAuditRecordView[]>;
  createRelationPerson(
    input: CreatePersonInputView,
  ): Promise<CreatePersonResultView>;
  updateRelationPerson(
    input: UpdatePersonInputView,
  ): Promise<PersonProfileView>;
  setRelationConsent(
    personId: string,
    consent: ProactiveConsentStatus,
    note?: string,
  ): Promise<PersonProfileView>;
  setRelationStopChat(
    personId: string,
    active: boolean,
    options?: { readonly durationMs?: number | null; readonly reason?: string },
  ): Promise<PersonProfileView>;
  bindRelationIdentity(
    personId: string,
    channel: ExternalChannel,
    externalId: string,
  ): Promise<PersonProfileView>;
  previewRelationOutreach(
    personId: string,
    text: string,
  ): Promise<ProactiveOutreachPreviewView>;
  sendRelationOutreach(
    personId: string,
    text: string,
  ): Promise<ProactiveOutreachSendResultView>;
  getEnvironment(): Promise<WorldStateSnapshotView>;
  refreshEnvironment(): Promise<WorldStateSnapshotView>;
  updateEnvironmentSettings(
    patch: UpdateEnvironmentSettingsInputView,
  ): Promise<EnvironmentSettingsView>;
  listEnvironmentAudits(options?: {
    readonly limit?: number;
    readonly since?: string;
  }): Promise<readonly SubjectIsolationAuditRecordView[]>;
  getMultimodal(): Promise<MultimodalBodySnapshotView>;
  updateMultimodalSettings(
    patch: UpdateMultimodalBodySettingsInputView,
  ): Promise<MultimodalBodySettingsView>;
  inspectImage(
    input: InspectMediaInputView,
  ): Promise<MediaObservationRecordView>;
  inspectAudio(
    input: InspectMediaInputView,
  ): Promise<MediaObservationRecordView>;
  addBodyRoot(input: AddBodyRootInputView): Promise<BodyAuthorizedRootView>;
  removeBodyRoot(rootId: string): Promise<{ readonly removed: boolean }>;
  executeBodyAction(
    action: Readonly<Record<string, unknown>>,
    confirm: boolean,
  ): Promise<BodyActionReceiptView>;
  getDesktop(): Promise<DesktopObserverSnapshotView>;
  listDesktopWindows(
    filter?: DesktopListWindowsFilterView,
  ): Promise<DesktopListWindowsResultView>;
  listDesktopObservations(options?: {
    readonly bindingId?: string;
    readonly limit?: number;
  }): Promise<readonly DesktopObservationRecordView[]>;
  listDesktopAudits(limit?: number): Promise<readonly DesktopAuditRecordView[]>;
  updateDesktopSettings(
    patch: UpdateDesktopObserverSettingsInputView,
  ): Promise<DesktopObserverSettingsView>;
  addDesktopBinding(
    input: BindDesktopWindowInputView,
  ): Promise<DesktopBindingView>;
  updateDesktopBinding(
    bindingId: string,
    patch: UpdateDesktopBindingPatchView,
  ): Promise<DesktopBindingView>;
  removeDesktopBinding(
    bindingId: string,
  ): Promise<{ readonly removed: boolean }>;
  observeDesktopBinding(
    bindingId: string,
    options?: DesktopObserveInputView,
  ): Promise<DesktopObservationRecordView>;
  inspectDesktopUia(
    bindingId: string,
    options?: {
      readonly maxDepth?: number;
      readonly maxNodes?: number;
      readonly includeOffscreen?: boolean;
    },
  ): Promise<DesktopUiaTreeResultView>;
  getGui(): Promise<DesktopOperatorSnapshotView>;
  updateGuiSettings(
    patch: UpdateDesktopOperatorSettingsInputView,
  ): Promise<DesktopOperatorSettingsView>;
  addGuiGrant(input: AddGuiGrantInputView): Promise<GuiWriteGrantView>;
  updateGuiGrant(
    grantId: string,
    patch: UpdateGuiGrantPatchView,
    confirm?: boolean,
  ): Promise<GuiWriteGrantView>;
  removeGuiGrant(grantId: string): Promise<{ readonly removed: boolean }>;
  preflightGuiGrant(
    grantId: string,
    options?: PreflightGuiGrantOptionsView,
  ): Promise<DesktopOperatorPreflightResultView>;
  executeGuiAction(
    grantId: string,
    action: GuiActionView,
    confirm?: boolean,
  ): Promise<GuiActionReceiptView>;
  listGuiReceipts(options?: {
    readonly grantId?: string;
    readonly status?: GuiActionReceiptStatusView;
    readonly limit?: number;
  }): Promise<readonly GuiActionReceiptView[]>;
  listGuiAudits(limit?: number): Promise<readonly GuiAuditRecordView[]>;
  getQqWin(): Promise<QqWindowBridgeSnapshotView>;
  listQqWinWindows(): Promise<DesktopListWindowsResultView>;
  updateQqWinSettings(
    patch: UpdateQqWindowBridgeSettingsViewInput,
  ): Promise<QqWindowBridgeSettingsView>;
  setQqWinBinding(input: BindQqWindowViewInput): Promise<QqWindowBindingView>;
  updateQqWinBinding(
    patch: UpdateQqWindowBindingViewPatch,
    confirm?: boolean,
  ): Promise<QqWindowBindingView>;
  clearQqWinBinding(confirm: true): Promise<{ readonly cleared: boolean }>;
  pollQqWin(forceVision?: boolean): Promise<QqWindowExchangeRecordView>;
  sendQqWinMessage(
    input: SendQqWindowMessageViewInput,
  ): Promise<QqWindowExchangeRecordView>;
  listQqWinExchanges(
    limit?: number,
  ): Promise<readonly QqWindowExchangeRecordView[]>;
  listQqWinAudits(
    limit?: number,
  ): Promise<readonly QqWindowBridgeAuditRecordView[]>;
  /** 读取人格。 */
  getPersona(): Promise<Persona>;
  /** 修改人格并立即持久化。 */
  updatePersona(input: PersonaUpdateInput): Promise<Persona>;
  /** 恢复默认人格。 */
  resetPersona(): Promise<Persona>;
  /** 读取主动关心设置与运行状态。 */
  getProactive(): Promise<ProactiveStatus>;
  /** 开启/关闭主动关心或修改间隔。 */
  updateProactive(input: {
    readonly enabled?: boolean;
    readonly intervalMinutes?: number;
  }): Promise<ProactiveStatus>;
  /** 立即主动发起一次关心。 */
  triggerProactive(): Promise<{ readonly text: string }>;
  /** 读取 Kotana 缓存的软件扫描结果；从未扫描时为 null。 */
  listSoftware(): Promise<SoftwareScanResult | null>;
  /** 触发一次软件扫描。 */
  scanSoftware(options?: SoftwareScanOptions): Promise<SoftwareScanResult>;
  /** 读取能力分工、真实示例话术与可启动软件摘要。 */
  getCapabilities(): Promise<CapabilitiesView>;
  /** 读取所有渠道等待中的审批请求。 */
  listApprovals(): Promise<readonly ApprovalRequest[]>;
  /** 批准或拒绝一条待审批请求。 */
  respondApproval(id: string, approved: boolean): Promise<ApprovalRespondResult>;
  /** 读取首次使用引导状态。 */
  getOnboarding(): Promise<OnboardingStatusView>;
  /** 明确开始引导。 */
  startOnboarding(): Promise<OnboardingStatusView>;
  /** 跳过或恢复一个可选步骤。 */
  markOnboardingStep(
    step: OnboardingStepKey,
    status: OnboardingStepStatus,
  ): Promise<OnboardingStatusView>;
  /** 稍后再说。 */
  dismissOnboarding(): Promise<OnboardingStatusView>;
  /** 重新打开引导。 */
  resetOnboarding(): Promise<OnboardingStatusView>;
  /** 读取今天与近 7 天的调用、token 与派活分布。 */
  getUsageSummary(): Promise<UsageSummaryView>;
  /** 导出最近若干天的原始用量记录。 */
  exportUsage(days?: number): Promise<UsageExportResult>;
  /** 读取模型单价配置。 */
  getUsagePricing(): Promise<UsagePricingView>;
  /** 保存模型单价配置。 */
  updateUsagePricing(input: UsagePricingUpdateInput): Promise<UsagePricingView>;
  /** 读取月度预算水位、分项消耗与认知路由状态。 */
  getBudgetStatus(): Promise<CognitionGatewayStatusView>;
  /** 读取月度预算配置。 */
  getBudgetConfig(): Promise<BudgetConfigView>;
  /** 更新月度预算配置。 */
  updateBudgetConfig(input: BudgetConfigUpdateInput): Promise<BudgetConfigView>;
  /** 读取认知模型角色路由配置。 */
  getCognitionRouting(): Promise<CognitionRoutingView>;
  /** 更新认知模型角色路由配置。 */
  updateCognitionRouting(
    roles: Partial<Record<CognitionModelRole, string | null>>,
  ): Promise<CognitionRoutingView>;
  /** 导出本地数据归档；传入口令时加密。 */
  createBackup(outputPath?: string, passphrase?: string): Promise<BackupResultView>;
  /** 检查归档完整性与版本兼容性；加密归档需要口令。 */
  inspectBackup(archivePath: string, passphrase?: string): Promise<BackupInspectionView>;
  /** 校验后恢复数据；加密归档需要口令。 */
  restoreBackup(
    archivePath: string,
    strategy?: RestoreStrategyView,
    passphrase?: string,
  ): Promise<RestoreResultView>;
  /** 预览清除范围。 */
  previewClear(): Promise<ClearPreviewView>;
  /** 二次确认后清除本地数据。 */
  clearLocalData(confirmation: string): Promise<ClearResultView>;
  /** 读取 JSONL 事实日志容量健康报告。 */
  getStorageHealth(): Promise<StorageHealthReport>;
  /** 选择性清理 JSONL 事实日志。 */
  clearFactLogs(ids: readonly FactLogId[]): Promise<StorageLogsClearResult>;
  /** 订阅主程序主动推送事件（返回取消订阅函数）。 */
  subscribeEvents?(listener: (event: KotanaPushEvent) => void): () => void;
  /** 订阅主程序握手连接/重连事件（返回取消订阅函数）。 */
  subscribeConnected?(listener: () => void): () => void;
  /** 读取最近一次启动自检结果。 */
  getDoctorSelfCheck(): Promise<SelfCheckResultView | null>;
  /** 重新执行启动自检。 */
  runDoctorSelfCheck(): Promise<SelfCheckResultView>;
  /** 预览诊断包内容。 */
  previewDiagnostics(days?: number): Promise<DiagnosticsPreviewView>;
  /** 导出诊断包。 */
  exportDiagnostics(days?: number): Promise<DiagnosticsExportView>;
  /** 发送一条对话消息，返回本轮处理输出与产生的派活记录。 */
  sendMessage(text: string): Promise<ChatSendResult>;
}

/** 创建基于 Tauri IPC（或显式传入的独立检视调用桥）的只读连接。 */
export function createRuntimeBridge(customInvoke?: TauriInvoke): RuntimeBridge {
  const invoke: TauriInvoke =
    customInvoke ??
    ((command, args) =>
      tauriInvoke(command, args as Record<string, unknown> | undefined));
  const transport = new TauriReadOnlyTransport({ invoke });

  return {
    hydrate: () => transport.hydrate(),
    listTasks: () => transport.listTasks(),
    queryLogs: () => transport.queryLogs(),
    getStewardHistory: (limit) => transport.getStewardHistory(limit),
    listDispatches: (limit) => transport.listDispatches(limit),
    getDispatch: (id) => transport.getDispatch(id),
    cancelDispatch: (id) => transport.cancelDispatch(id),
    retryDispatch: (id) => transport.retryDispatch(id),
    getWatch: () => transport.getWatch(),
    updateWatch: (input) => transport.updateWatch(input),
    listWatchRecords: (limit) => transport.listWatchRecords(limit),
    getExecutionControl: () => transport.getExecutionControl(),
    pauseExecution: (reason) => transport.pauseExecution(reason),
    resumeExecution: () => transport.resumeExecution(),
    getInsightDaily: () => transport.getInsightDaily(),
    getCollectorStatus: () => transport.getCollectorStatus(),
    listSessions: () => transport.listSessions(),
    activateSession: (sessionId) => transport.activateSession(sessionId),
    listMemories: () => transport.listMemories(),
    searchMemories: (query) => transport.searchMemories(query),
    updateMemory: (id, input) => transport.updateMemory(id, input),
    archiveMemory: (id) => transport.archiveMemory(id),
    deleteMemory: (id) => transport.deleteMemory(id),
    exportMemories: () => transport.exportMemories(),
    listMemoryConflicts: () => transport.listMemoryConflicts(),
    demoteMemory: (id, options) => transport.demoteMemory(id, options),
    summarizeArchiveMemories: (memoryIds, options) =>
      transport.summarizeArchiveMemories(memoryIds, options),
    resolveMemoryConflict: (winnerId, loserIds, reason) =>
      transport.resolveMemoryConflict(winnerId, loserIds, reason),
    setMemoryPrivacy: (id, privacy) => transport.setMemoryPrivacy(id, privacy),
    deleteMemoryConfirmed: (id) => transport.deleteMemoryConfirmed(id),
    getIndividual: () => transport.getIndividual(),
    listIndividualAudits: (options) => transport.listIndividualAudits(options),
    setIndividualName: (name, reason) => transport.setIndividualName(name, reason),
    updateIndividualStyle: (input) => transport.updateIndividualStyle(input),
    applyIndividualTemplate: (template) => transport.applyIndividualTemplate(template),
    rollbackPersonality: (targetChangeId, reason) =>
      transport.rollbackPersonality(targetChangeId, reason),
    getLife: () => transport.getLife(),
    listLifeActivities: (options) => transport.listLifeActivities(options),
    listLifeGoals: () => transport.listLifeGoals(),
    listHomeSpace: (subdir) => transport.listHomeSpace(subdir),
    readHomeFile: (relativePath, maxChars) =>
      transport.readHomeFile(relativePath, maxChars),
    listBookshelf: () => transport.listBookshelf(),
    importBook: (input) => transport.importBook(input),
    updateBookState: (input) => transport.updateBookState(input),
    readBookNow: (relativePath) => transport.readBookNow(relativePath),
    exploreTopicNow: (input) => transport.exploreTopicNow(input),
    listSourceRecommendations: (status) =>
      transport.listSourceRecommendations(status),
    decideSourceRecommendation: (input) =>
      transport.decideSourceRecommendation(input),
    updateLifeSettings: (patch) => transport.updateLifeSettings(patch),
    tickLife: (allowActivity) => transport.tickLife(allowActivity),
    getWebStatus: () => transport.getWebStatus(),
    getWebConfig: () => transport.getWebConfig(),
    updateWebConfig: (patch) => transport.updateWebConfig(patch),
    getGrowthSummary: () => transport.getGrowthSummary(),
    listGrowthInterests: () => transport.listGrowthInterests(),
    listGrowthGoals: () => transport.listGrowthGoals(),
    listGrowthWorks: () => transport.listGrowthWorks(),
    listGrowthSkills: () => transport.listGrowthSkills(),
    listGrowthReflections: (options) => transport.listGrowthReflections(options),
    listGrowthAudits: (options) => transport.listGrowthAudits(options),
    syncGrowth: () => transport.syncGrowth(),
    runGrowthReflection: (period, options) =>
      transport.runGrowthReflection(period, options),
    createGrowthGoal: (input) => transport.createGrowthGoal(input),
    advanceGrowthWork: (input) => transport.advanceGrowthWork(input),
    listRelations: () => transport.listRelations(),
    getRelationDetail: (personId, interactionLimit) =>
      transport.getRelationDetail(personId, interactionLimit),
    getRelationsSettings: () => transport.getRelationsSettings(),
    updateRelationsSettings: (patch) => transport.updateRelationsSettings(patch),
    listRelationsAudits: (options) => transport.listRelationsAudits(options),
    createRelationPerson: (input) => transport.createRelationPerson(input),
    updateRelationPerson: (input) => transport.updateRelationPerson(input),
    setRelationConsent: (personId, consent, note) =>
      transport.setRelationConsent(personId, consent, note),
    setRelationStopChat: (personId, active, options) =>
      transport.setRelationStopChat(personId, active, options),
    bindRelationIdentity: (personId, channel, externalId) =>
      transport.bindRelationIdentity(personId, channel, externalId),
    previewRelationOutreach: (personId, text) =>
      transport.previewRelationOutreach(personId, text),
    sendRelationOutreach: (personId, text) =>
      transport.sendRelationOutreach(personId, text),
    getEnvironment: () => transport.getEnvironment(),
    refreshEnvironment: () => transport.refreshEnvironment(),
    updateEnvironmentSettings: (patch) =>
      transport.updateEnvironmentSettings(patch),
    listEnvironmentAudits: (options) => transport.listEnvironmentAudits(options),
    getMultimodal: () => transport.getMultimodal(),
    updateMultimodalSettings: (patch) =>
      transport.updateMultimodalSettings(patch),
    inspectImage: (input) => transport.inspectImage(input),
    inspectAudio: (input) => transport.inspectAudio(input),
    addBodyRoot: (input) => transport.addBodyRoot(input),
    removeBodyRoot: (rootId) => transport.removeBodyRoot(rootId),
    executeBodyAction: (action, confirm) =>
      transport.executeBodyAction(action, confirm),
    getDesktop: () => transport.getDesktop(),
    listDesktopWindows: (filter) => transport.listDesktopWindows(filter),
    listDesktopObservations: (options) =>
      transport.listDesktopObservations(options),
    listDesktopAudits: (limit) => transport.listDesktopAudits(limit),
    updateDesktopSettings: (patch) => transport.updateDesktopSettings(patch),
    addDesktopBinding: (input) => transport.addDesktopBinding(input),
    updateDesktopBinding: (bindingId, patch) =>
      transport.updateDesktopBinding(bindingId, patch),
    removeDesktopBinding: (bindingId) =>
      transport.removeDesktopBinding(bindingId),
    observeDesktopBinding: (bindingId, options) =>
      transport.observeDesktopBinding(bindingId, options),
    inspectDesktopUia: (bindingId, options) =>
      transport.inspectDesktopUia(bindingId, options),
    getGui: () => transport.getGui(),
    updateGuiSettings: (patch) => transport.updateGuiSettings(patch),
    addGuiGrant: (input) => transport.addGuiGrant(input),
    updateGuiGrant: (grantId, patch, confirm) =>
      transport.updateGuiGrant(grantId, patch, confirm),
    removeGuiGrant: (grantId) => transport.removeGuiGrant(grantId),
    preflightGuiGrant: (grantId, options) =>
      transport.preflightGuiGrant(grantId, options),
    executeGuiAction: (grantId, action, confirm) =>
      transport.executeGuiAction(grantId, action, confirm),
    listGuiReceipts: (options) => transport.listGuiReceipts(options),
    listGuiAudits: (limit) => transport.listGuiAudits(limit),
    getQqWin: () => transport.getQqWin(),
    listQqWinWindows: () => transport.listQqWinWindows(),
    updateQqWinSettings: (patch) => transport.updateQqWinSettings(patch),
    setQqWinBinding: (input) => transport.setQqWinBinding(input),
    updateQqWinBinding: (patch, confirm) =>
      transport.updateQqWinBinding(patch, confirm),
    clearQqWinBinding: (confirm) => transport.clearQqWinBinding(confirm),
    pollQqWin: (forceVision) => transport.pollQqWin(forceVision),
    sendQqWinMessage: (input) => transport.sendQqWinMessage(input),
    listQqWinExchanges: (limit) => transport.listQqWinExchanges(limit),
    listQqWinAudits: (limit) => transport.listQqWinAudits(limit),
    getPersona: () => transport.getPersona(),
    updatePersona: (input) => transport.updatePersona(input),
    resetPersona: () => transport.resetPersona(),
    getProactive: () => transport.getProactive(),
    updateProactive: (input) => transport.updateProactive(input),
    triggerProactive: () => transport.triggerProactive(),
    listSoftware: () => transport.listSoftware(),
    scanSoftware: (options) => transport.scanSoftware(options),
    getCapabilities: () => transport.getCapabilities(),
    listApprovals: () => transport.listApprovals(),
    respondApproval: (id, approved) => transport.respondApproval(id, approved),
    getOnboarding: () => transport.getOnboarding(),
    startOnboarding: () => transport.startOnboarding(),
    markOnboardingStep: (step, status) =>
      transport.markOnboardingStep(step, status),
    dismissOnboarding: () => transport.dismissOnboarding(),
    resetOnboarding: () => transport.resetOnboarding(),
    getUsageSummary: () => transport.getUsageSummary(),
    exportUsage: (days) => transport.exportUsage(days),
    getUsagePricing: () => transport.getUsagePricing(),
    updateUsagePricing: (input) => transport.updateUsagePricing(input),
    getBudgetStatus: () => transport.getBudgetStatus(),
    getBudgetConfig: () => transport.getBudgetConfig(),
    updateBudgetConfig: (input) => transport.updateBudgetConfig(input),
    getCognitionRouting: () => transport.getCognitionRouting(),
    updateCognitionRouting: (roles) => transport.updateCognitionRouting(roles),
    createBackup: (outputPath, passphrase) =>
      transport.createBackup(outputPath, passphrase),
    inspectBackup: (archivePath, passphrase) =>
      transport.inspectBackup(archivePath, passphrase),
    restoreBackup: (archivePath, strategy, passphrase) =>
      transport.restoreBackup(archivePath, strategy, passphrase),
    previewClear: () => transport.previewClear(),
    clearLocalData: (confirmation) => transport.clearLocalData(confirmation),
    getStorageHealth: () => transport.getStorageHealth(),
    clearFactLogs: (ids) => transport.clearFactLogs(ids),
    ...(customInvoke === undefined
      ? {
          subscribeEvents: (listener: (event: KotanaPushEvent) => void) =>
            subscribeTauriEvent<KotanaPushEvent>("kotana:event", listener),
          subscribeConnected: (listener: () => void) =>
            subscribeTauriEvent<unknown>("kotana:connected", () => listener()),
        }
      : {}),
    getDoctorSelfCheck: () => transport.getDoctorSelfCheck(),
    runDoctorSelfCheck: () => transport.runDoctorSelfCheck(),
    previewDiagnostics: (days) => transport.previewDiagnostics(days),
    exportDiagnostics: (days) => transport.exportDiagnostics(days),
    sendMessage: (text) => transport.sendMessage(text),
  };
}

/**
 * 安全订阅 Tauri 事件；兼容卸载发生在 `listen()` Promise 解决之前的情况。
 */
function subscribeTauriEvent<T>(
  eventName: string,
  handler: (payload: T) => void,
): () => void {
  let disposed = false;
  let unlisten: (() => void) | null = null;

  void tauriListen<T>(eventName, (event) => {
    if (!disposed) {
      handler(event.payload);
    }
  })
    .then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    })
    .catch(() => {
      // 非 Tauri 或事件权限不可用时退回兜底刷新，不阻断页面运行。
    });

  return () => {
    disposed = true;
    unlisten?.();
    unlisten = null;
  };
}
