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
  FactLogId,
  InsightReport,
  Memory,
  MemoryType,
  OnboardingStepKey,
  OnboardingStepStatus,
  OnboardingStatusView,
  Persona,
  PersonaUpdateInput,
  ProactiveStatus,
  ProviderConfigView,
  RestoreResultView,
  RestoreStrategyView,
  RunLogEvent,
  RunLogFilter,
  RuntimeState,
  SelfCheckResultView,
  Session,
  SoftwareScanOptions,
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

/**
 * 主界面的查询与对话发送面。
 *
 * 主界面主要展示数据：这里声明读取任务记录、采集状态、分析结果、运行日志、
 * 记忆和会话的方法；对话发送 `chat.send` 复用 CLI / QQ 的消息处理链路，
 * 会话切换 `session.activate` 写入所有入口共享的活动会话。
 * 其它写入方法不进入 WebView——Tauri 壳与 Kotana 接口层两侧都有同一份
 * 白名单，未列出的请求会直接被拒绝。
 */

/** Tauri invoke 的最小类型，避免 UI 直接依赖 Tauri 包。 */
export type TauriInvoke = <T>(
  command: string,
  args?: Readonly<Record<string, unknown>>,
) => Promise<T>;

/** Kotana 侧返回的 UI 元数据。 */
export interface TauriRuntimeMetadata {
  readonly provider: ProviderConfigView;
  /** 所有入口共享的活动会话 ID；未选择时为 null。 */
  readonly activeSessionId: string | null;
  /** 语义记忆检索的启用状态与配置错误。 */
  readonly embedding?: {
    readonly enabled: boolean;
    readonly model: string | null;
    readonly error: string | null;
  };
}

/** 查询与对话发送 Transport 的完整方法面。 */
export interface ReadOnlyRuntimeTransport {
  hydrate(): Promise<TauriRuntimeMetadata>;
  getProviderConfig(): ProviderConfigView;
  getState(): Promise<RuntimeState>;
  listSessions(): Promise<readonly Session[]>;
  getSession(sessionId: string): Promise<Session | null>;
  /** 切换所有入口共享的活动会话；只接受存在且 active 的会话。 */
  activateSession(sessionId: string): Promise<Session>;
  listTasks(): Promise<readonly Task[]>;
  getTask(taskId: string): Promise<Task>;
  listMemories(): Promise<readonly Memory[]>;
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
  listMemoryConflicts(): Promise<readonly Memory[]>;
  demoteMemory(id: string, options?: { readonly weightMultiplier?: number; readonly reason?: string }): Promise<Memory>;
  summarizeArchiveMemories(memoryIds: readonly string[], options?: { readonly summaryContent?: string; readonly reason?: string }): Promise<ArchiveWithSummaryResultView>;
  resolveMemoryConflict(winnerId: string, loserIds: readonly string[], reason?: string): Promise<ResolveConflictResultView>;
  setMemoryPrivacy(id: string, privacy: ExperiencePrivacy): Promise<Memory>;
  deleteMemoryConfirmed(id: string): Promise<boolean>;
  getIndividual(): Promise<IndividualSnapshotView>;
  listIndividualAudits(options?: { readonly limit?: number; readonly since?: string }): Promise<readonly PersonalityAuditRecordView[]>;
  setIndividualName(name: string | null, reason?: string): Promise<IndividualStateView>;
  updateIndividualStyle(input: UpdateExpressionStyleInput): Promise<IndividualStateView>;
  applyIndividualTemplate(template: IndividualTemplateId): Promise<IndividualStateView>;
  rollbackPersonality(targetChangeId: string, reason?: string): Promise<IndividualEvolutionResultView>;
  getLife(): Promise<LifeSnapshotView>;
  listLifeActivities(options?: { readonly limit?: number; readonly since?: string }): Promise<readonly LifeActivityRecordView[]>;
  listLifeGoals(): Promise<readonly LifeGoalView[]>;
  listHomeSpace(subdir?: HomeSubdirectory): Promise<readonly HomeFileEntryView[]>;
  readHomeFile(relativePath: string, maxChars?: number): Promise<HomeFileReadResultView>;
  listBookshelf(): Promise<BookshelfListView>;
  importBook(input: ImportBookInputView): Promise<BookshelfItemView>;
  updateBookState(input: UpdateBookStateInputView): Promise<BookshelfItemView>;
  readBookNow(relativePath?: string): Promise<LifeTickResultView>;
  exploreTopicNow(input?: ExploreTopicInputView): Promise<LifeTickResultView>;
  listSourceRecommendations(
    status?: SourceRecommendationStatus,
  ): Promise<readonly SourceRecommendationView[]>;
  decideSourceRecommendation(
    input: DecideSourceRecommendationInputView,
  ): Promise<DecideSourceRecommendationResultView>;
  updateLifeSettings(patch: UpdateLifeSettingsInput): Promise<LifeSettingsView>;
  tickLife(allowActivity?: boolean): Promise<LifeTickResultView>;
  getWebStatus(): Promise<WebExplorerStatusView>;
  getWebConfig(): Promise<WebExplorerConfigSnapshotView>;
  updateWebConfig(
    patch: UpdateWebExplorerConfigInputView,
  ): Promise<WebExplorerConfigSnapshotView>;
  getGrowthSummary(): Promise<GrowthSummaryView>;
  listGrowthInterests(): Promise<readonly InterestItemView[]>;
  listGrowthGoals(): Promise<readonly LongTermGoalView[]>;
  listGrowthWorks(): Promise<readonly PersonalWorkView[]>;
  listGrowthSkills(): Promise<readonly VerifiedSkillView[]>;
  listGrowthReflections(options?: { readonly period?: ReflectionPeriod; readonly limit?: number }): Promise<readonly ReflectionReportView[]>;
  listGrowthAudits(options?: { readonly limit?: number; readonly since?: string }): Promise<readonly GrowthAuditRecordView[]>;
  syncGrowth(): Promise<GrowthSyncResultView>;
  runGrowthReflection(period: ReflectionPeriod, options?: GrowthReflectionRunOptions): Promise<ReflectionReportView>;
  createGrowthGoal(input: GrowthGoalCreateInput): Promise<LongTermGoalView>;
  advanceGrowthWork(input: GrowthWorkAdvanceInput): Promise<GrowthWorkAdvanceResultView>;
  listRelations(): Promise<readonly PersonProfileView[]>;
  getRelationDetail(personId: string, interactionLimit?: number): Promise<PersonDetailSnapshotView>;
  getRelationsSettings(): Promise<SocialSettingsView>;
  updateRelationsSettings(patch: UpdateSocialSettingsInputView): Promise<SocialSettingsView>;
  listRelationsAudits(options?: { readonly personId?: string; readonly limit?: number }): Promise<readonly RelationshipAuditRecordView[]>;
  createRelationPerson(input: CreatePersonInputView): Promise<CreatePersonResultView>;
  updateRelationPerson(input: UpdatePersonInputView): Promise<PersonProfileView>;
  setRelationConsent(personId: string, consent: ProactiveConsentStatus, note?: string): Promise<PersonProfileView>;
  setRelationStopChat(personId: string, active: boolean, options?: { readonly durationMs?: number | null; readonly reason?: string }): Promise<PersonProfileView>;
  bindRelationIdentity(personId: string, channel: ExternalChannel, externalId: string): Promise<PersonProfileView>;
  previewRelationOutreach(personId: string, text: string): Promise<ProactiveOutreachPreviewView>;
  sendRelationOutreach(personId: string, text: string): Promise<ProactiveOutreachSendResultView>;
  getEnvironment(): Promise<WorldStateSnapshotView>;
  refreshEnvironment(): Promise<WorldStateSnapshotView>;
  updateEnvironmentSettings(patch: UpdateEnvironmentSettingsInputView): Promise<EnvironmentSettingsView>;
  listEnvironmentAudits(options?: { readonly limit?: number; readonly since?: string }): Promise<readonly SubjectIsolationAuditRecordView[]>;
  getMultimodal(): Promise<MultimodalBodySnapshotView>;
  updateMultimodalSettings(patch: UpdateMultimodalBodySettingsInputView): Promise<MultimodalBodySettingsView>;
  inspectImage(input: InspectMediaInputView): Promise<MediaObservationRecordView>;
  inspectAudio(input: InspectMediaInputView): Promise<MediaObservationRecordView>;
  addBodyRoot(input: AddBodyRootInputView): Promise<BodyAuthorizedRootView>;
  removeBodyRoot(rootId: string): Promise<{ readonly removed: boolean }>;
  executeBodyAction(action: Readonly<Record<string, unknown>>, confirm: boolean): Promise<BodyActionReceiptView>;
  getDesktop(): Promise<DesktopObserverSnapshotView>;
  listDesktopWindows(filter?: DesktopListWindowsFilterView): Promise<DesktopListWindowsResultView>;
  listDesktopObservations(options?: { readonly bindingId?: string; readonly limit?: number }): Promise<readonly DesktopObservationRecordView[]>;
  listDesktopAudits(limit?: number): Promise<readonly DesktopAuditRecordView[]>;
  updateDesktopSettings(patch: UpdateDesktopObserverSettingsInputView): Promise<DesktopObserverSettingsView>;
  addDesktopBinding(input: BindDesktopWindowInputView): Promise<DesktopBindingView>;
  updateDesktopBinding(bindingId: string, patch: UpdateDesktopBindingPatchView): Promise<DesktopBindingView>;
  removeDesktopBinding(bindingId: string): Promise<{ readonly removed: boolean }>;
  observeDesktopBinding(bindingId: string, options?: DesktopObserveInputView): Promise<DesktopObservationRecordView>;
  inspectDesktopUia(bindingId: string, options?: { readonly maxDepth?: number; readonly maxNodes?: number; readonly includeOffscreen?: boolean }): Promise<DesktopUiaTreeResultView>;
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
  queryLogs(filter?: RunLogFilter): Promise<readonly RunLogEvent[]>;
  getStewardHistory(limit?: number): Promise<readonly StewardRecord[]>;
  /** 读取派活记录（直接动作、拒绝、桌面任务、agent 工单都会出现）。 */
  listDispatches(limit?: number): Promise<readonly DispatchRecord[]>;
  /** 读取单条派活（含步骤、产物与可操作错误）。 */
  getDispatch(id: string): Promise<DispatchRecord | null>;
  /** 取消一条非终态派活。 */
  cancelDispatch(id: string): Promise<{ readonly canceled: boolean; readonly reason?: string }>;
  /** 重试一条失败/超时/已取消的派活，返回新记录。 */
  retryDispatch(id: string): Promise<DispatchRecord | null>;
  /** 读取全局急停状态；与 CLI / QQ 共享同一份事实。 */
  getExecutionControl(): Promise<ExecutionControlView>;
  /** 一键急停：停止所有运行/排队任务并暂停接受新任务。 */
  pauseExecution(reason?: string): Promise<ExecutionControlView>;
  /** 显式恢复：重新接受新任务。 */
  resumeExecution(): Promise<ExecutionControlView>;
  getInsightDaily(dateMs?: number): Promise<InsightReport>;
  getInsightRange(from: number, to: number): Promise<InsightReport>;
  getCollectorStatus(): Promise<CollectorStatus>;
  /** 读取 Kotana 缓存的上一次软件扫描结果；从未扫描时为 null。 */
  listSoftware(): Promise<SoftwareScanResult | null>;
  /** 触发一次软件扫描，并缓存结果。 */
  scanSoftware(options?: SoftwareScanOptions): Promise<SoftwareScanResult>;
  /** 读取能力分工、示例话术与可启动软件摘要。 */
  getCapabilities(): Promise<CapabilitiesView>;
  /** 读取所有渠道等待中的审批请求。 */
  listApprovals(): Promise<readonly ApprovalRequest[]>;
  /** 批准或拒绝一条待审批请求；后到者返回 already-handled。 */
  respondApproval(
    id: string,
    approved: boolean,
  ): Promise<ApprovalRespondResult>;
  /** 读取首次使用引导状态；步骤由真实检测校正。 */
  getOnboarding(): Promise<OnboardingStatusView>;
  /** 明确开始引导；重启后仍能继续走完剩余步骤。 */
  startOnboarding(): Promise<OnboardingStatusView>;
  /** 跳过或恢复一个可选步骤。 */
  markOnboardingStep(
    step: OnboardingStepKey,
    status: OnboardingStepStatus,
  ): Promise<OnboardingStatusView>;
  /** 稍后再说：关闭引导，重启后不再自动弹出。 */
  dismissOnboarding(): Promise<OnboardingStatusView>;
  /** 重新打开引导：清除关闭与跳过状态。 */
  resetOnboarding(): Promise<OnboardingStatusView>;
  /** 读取今天与近 7 天的模型调用、token 与派活分布。 */
  getUsageSummary(): Promise<UsageSummaryView>;
  /** 导出指定天数的原始用量 JSONL。 */
  exportUsage(days?: number): Promise<UsageExportResult>;
  /** 读取模型单价配置。 */
  getUsagePricing(): Promise<UsagePricingView>;
  /** 整体替换模型单价配置。 */
  updateUsagePricing(input: UsagePricingUpdateInput): Promise<UsagePricingView>;
  /** 导出本地数据归档；不传路径时写到数据目录的 backups/。 */
  createBackup(outputPath?: string): Promise<BackupResultView>;
  /** 检查归档完整性与版本兼容性，并列出冲突。 */
  inspectBackup(archivePath: string): Promise<BackupInspectionView>;
  /** 校验后恢复；冲突时需由用户选择 merge 或 overwrite。 */
  restoreBackup(
    archivePath: string,
    strategy?: RestoreStrategyView,
  ): Promise<RestoreResultView>;
  /** 预览清除范围；只统计，不删除。 */
  previewClear(): Promise<ClearPreviewView>;
  /** 二次确认后清除本地数据。 */
  clearLocalData(confirmation: string): Promise<ClearResultView>;
  /** 读取 JSONL 事实日志容量健康报告。 */
  getStorageHealth(): Promise<StorageHealthReport>;
  /** 按白名单标识选择性清理 JSONL 事实日志（需要 confirm=true 二次确认）。 */
  clearFactLogs(ids: readonly FactLogId[]): Promise<StorageLogsClearResult>;
  /** 读取最近一次启动自检结果；从未运行时为 null。 */
  getDoctorSelfCheck(): Promise<SelfCheckResultView | null>;
  /** 重新执行一次启动自检并保存结果。 */
  runDoctorSelfCheck(): Promise<SelfCheckResultView>;
  /** 预览诊断包内容；不写文件。 */
  previewDiagnostics(days?: number): Promise<DiagnosticsPreviewView>;
  /** 生成诊断包并返回实际路径。 */
  exportDiagnostics(days?: number): Promise<DiagnosticsExportView>;
  /** 发送一条对话消息，返回本轮处理输出与产生的派活记录。 */
  sendMessage(text: string): Promise<ChatSendResult>;
}

/** Tauri Transport 配置。 */
export interface TauriTransportOptions {
  /** Tauri 的 invoke 实现。 */
  readonly invoke: TauriInvoke;
  /** 首屏元数据；通常由 hydrate() 读取。 */
  readonly metadata?: Partial<TauriRuntimeMetadata>;
}

/**
 * 通过 Tauri IPC 读取 Kotana 数据的 Transport。
 *
 * WebView 不直接读文件，也不直接调工具：每个请求都是 `{method, payload}`
 * 交给 Tauri 壳，壳校验白名单后通过 stdin/stdout 转给启动它的 Kotana 进程。
 */
export class TauriReadOnlyTransport implements ReadOnlyRuntimeTransport {
  /** Tauri invoke 实现。 */
  private readonly invoke: TauriInvoke;
  /** 当前首屏元数据缓存。 */
  private metadata: TauriRuntimeMetadata;

  /** 创建 Transport。 */
  constructor(options: TauriTransportOptions) {
    this.invoke = options.invoke;
    this.metadata = {
      provider: options.metadata?.provider ?? emptyProviderConfig(),
      activeSessionId: options.metadata?.activeSessionId ?? null,
    };
  }

  /** 从 Kotana 读取 Provider 的脱敏视图。 */
  async hydrate(): Promise<TauriRuntimeMetadata> {
    const metadata = await this.invoke<TauriRuntimeMetadata>("kotana_request", {
      method: "metadata.get",
      payload: null,
    });
    this.metadata = metadata;
    return metadata;
  }

  getProviderConfig(): ProviderConfigView {
    return this.metadata.provider;
  }

  getState(): Promise<RuntimeState> {
    return this.request("state.get", null);
  }

  listSessions(): Promise<readonly Session[]> {
    return this.request("session.list", null);
  }

  getSession(sessionId: string): Promise<Session | null> {
    return this.request("session.get", { sessionId });
  }

  activateSession(sessionId: string): Promise<Session> {
    return this.request("session.activate", { sessionId });
  }

  listTasks(): Promise<readonly Task[]> {
    return this.request("task.list", null);
  }

  getTask(taskId: string): Promise<Task> {
    return this.request("task.get", { taskId });
  }

  listMemories(): Promise<readonly Memory[]> {
    return this.request("memory.list", null);
  }

  searchMemories(query: string): Promise<readonly Memory[]> {
    return this.request("memory.search", { query, options: null });
  }

  updateMemory(
    id: string,
    input: { readonly content?: string; readonly type?: MemoryType; readonly tags?: readonly string[] },
  ): Promise<Memory> {
    return this.request("memory.update", { id, ...input });
  }

  archiveMemory(id: string): Promise<Memory> {
    return this.request("memory.archive", { id });
  }

  deleteMemory(id: string): Promise<boolean> {
    return this.request("memory.delete", { id });
  }

  exportMemories(): Promise<string> {
    return this.request("memory.export", null);
  }

  listMemoryConflicts(): Promise<readonly Memory[]> {
    return this.request("memory.conflicts.list", null);
  }

  demoteMemory(id: string, options?: { readonly weightMultiplier?: number; readonly reason?: string }): Promise<Memory> {
    return this.request("memory.demote", { id, ...(options ?? {}) });
  }

  summarizeArchiveMemories(memoryIds: readonly string[], options?: { readonly summaryContent?: string; readonly reason?: string }): Promise<ArchiveWithSummaryResultView> {
    return this.request("memory.summarizeArchive", { memoryIds, ...(options ?? {}) });
  }

  resolveMemoryConflict(winnerId: string, loserIds: readonly string[], reason?: string): Promise<ResolveConflictResultView> {
    return this.request("memory.resolveConflict", { winnerId, loserIds, ...(reason === undefined ? {} : { reason }) });
  }

  setMemoryPrivacy(id: string, privacy: ExperiencePrivacy): Promise<Memory> {
    return this.request("memory.privacy.set", { id, privacy });
  }

  deleteMemoryConfirmed(id: string): Promise<boolean> {
    return this.request("memory.deleteConfirmed", { id, confirm: true });
  }

  getIndividual(): Promise<IndividualSnapshotView> {
    return this.request("individual.get", null);
  }

  listIndividualAudits(options?: { readonly limit?: number; readonly since?: string }): Promise<readonly PersonalityAuditRecordView[]> {
    return this.request("individual.audit.list", options ?? null);
  }

  setIndividualName(name: string | null, reason?: string): Promise<IndividualStateView> {
    return this.request("individual.name.set", { name, ...(reason === undefined ? {} : { reason }) });
  }

  updateIndividualStyle(input: UpdateExpressionStyleInput): Promise<IndividualStateView> {
    return this.request("individual.style.update", input);
  }

  applyIndividualTemplate(template: IndividualTemplateId): Promise<IndividualStateView> {
    return this.request("individual.template.apply", { template });
  }

  rollbackPersonality(targetChangeId: string, reason?: string): Promise<IndividualEvolutionResultView> {
    return this.request("individual.personality.rollback", { targetChangeId, confirm: true, ...(reason === undefined ? {} : { reason }) });
  }

  getLife(): Promise<LifeSnapshotView> {
    return this.request("life.get", null);
  }

  listLifeActivities(options?: { readonly limit?: number; readonly since?: string }): Promise<readonly LifeActivityRecordView[]> {
    return this.request("life.activities.list", options ?? null);
  }

  listLifeGoals(): Promise<readonly LifeGoalView[]> {
    return this.request("life.goals.list", null);
  }

  listHomeSpace(subdir?: HomeSubdirectory): Promise<readonly HomeFileEntryView[]> {
    return this.request("life.home.list", subdir === undefined ? null : { subdir });
  }

  readHomeFile(relativePath: string, maxChars?: number): Promise<HomeFileReadResultView> {
    return this.request("life.home.read", { relativePath, ...(maxChars === undefined ? {} : { maxChars }) });
  }

  listBookshelf(): Promise<BookshelfListView> {
    return this.request("life.books.list", null);
  }

  importBook(input: ImportBookInputView): Promise<BookshelfItemView> {
    return this.request("life.books.import", input);
  }

  updateBookState(input: UpdateBookStateInputView): Promise<BookshelfItemView> {
    return this.request("life.books.update", input);
  }

  readBookNow(relativePath?: string): Promise<LifeTickResultView> {
    return this.request("life.books.readNow", relativePath ? { relativePath } : null);
  }

  exploreTopicNow(input?: ExploreTopicInputView): Promise<LifeTickResultView> {
    return this.request("life.explore.run", input ?? {});
  }

  listSourceRecommendations(
    status?: SourceRecommendationStatus,
  ): Promise<readonly SourceRecommendationView[]> {
    return this.request("life.sources.list", status ? { status } : null);
  }

  decideSourceRecommendation(
    input: DecideSourceRecommendationInputView,
  ): Promise<DecideSourceRecommendationResultView> {
    return this.request("life.sources.decide", input);
  }

  updateLifeSettings(patch: UpdateLifeSettingsInput): Promise<LifeSettingsView> {
    return this.request("life.settings.update", patch);
  }

  tickLife(allowActivity = true): Promise<LifeTickResultView> {
    return this.request("life.tick", { allowActivity });
  }

  getGrowthSummary(): Promise<GrowthSummaryView> {
    return this.request("growth.get", null);
  }

  listGrowthInterests(): Promise<readonly InterestItemView[]> {
    return this.request("growth.interests.list", null);
  }

  listGrowthGoals(): Promise<readonly LongTermGoalView[]> {
    return this.request("growth.goals.list", null);
  }

  listGrowthWorks(): Promise<readonly PersonalWorkView[]> {
    return this.request("growth.works.list", null);
  }

  listGrowthSkills(): Promise<readonly VerifiedSkillView[]> {
    return this.request("growth.skills.list", null);
  }

  listGrowthReflections(options?: { readonly period?: ReflectionPeriod; readonly limit?: number }): Promise<readonly ReflectionReportView[]> {
    return this.request("growth.reflections.list", options ?? null);
  }

  listGrowthAudits(options?: { readonly limit?: number; readonly since?: string }): Promise<readonly GrowthAuditRecordView[]> {
    return this.request("growth.audit.list", options ?? null);
  }

  syncGrowth(): Promise<GrowthSyncResultView> {
    return this.request("growth.sync", null);
  }

  runGrowthReflection(period: ReflectionPeriod, options?: GrowthReflectionRunOptions): Promise<ReflectionReportView> {
    return this.request("growth.reflection.run", { period, ...(options?.force === true ? { force: true } : {}) });
  }

  createGrowthGoal(input: GrowthGoalCreateInput): Promise<LongTermGoalView> {
    return this.request("growth.goal.create", input);
  }

  advanceGrowthWork(input: GrowthWorkAdvanceInput): Promise<GrowthWorkAdvanceResultView> {
    return this.request("growth.work.advance", input);
  }

  listRelations(): Promise<readonly PersonProfileView[]> {
    return this.request("relations.list", null);
  }

  getRelationDetail(personId: string, interactionLimit?: number): Promise<PersonDetailSnapshotView> {
    return this.request("relations.get", { personId, ...(interactionLimit === undefined ? {} : { interactionLimit }) });
  }

  getRelationsSettings(): Promise<SocialSettingsView> {
    return this.request("relations.settings.get", null);
  }

  updateRelationsSettings(patch: UpdateSocialSettingsInputView): Promise<SocialSettingsView> {
    return this.request("relations.settings.update", patch);
  }

  listRelationsAudits(options?: { readonly personId?: string; readonly limit?: number }): Promise<readonly RelationshipAuditRecordView[]> {
    return this.request("relations.audit.list", options ?? null);
  }

  createRelationPerson(input: CreatePersonInputView): Promise<CreatePersonResultView> {
    return this.request("relations.person.create", input);
  }

  updateRelationPerson(input: UpdatePersonInputView): Promise<PersonProfileView> {
    return this.request("relations.person.update", input);
  }

  setRelationConsent(personId: string, consent: ProactiveConsentStatus, note?: string): Promise<PersonProfileView> {
    return this.request("relations.consent.set", { personId, consent, ...(note === undefined ? {} : { note }) });
  }

  setRelationStopChat(personId: string, active: boolean, options?: { readonly durationMs?: number | null; readonly reason?: string }): Promise<PersonProfileView> {
    return this.request("relations.stopChat.set", { personId, active, ...(options ?? {}) });
  }

  bindRelationIdentity(personId: string, channel: ExternalChannel, externalId: string): Promise<PersonProfileView> {
    return this.request("relations.identity.bind", { personId, channel, externalId, confirm: true });
  }

  previewRelationOutreach(personId: string, text: string): Promise<ProactiveOutreachPreviewView> {
    return this.request("relations.outreach.preview", { personId, text, manual: true });
  }

  sendRelationOutreach(personId: string, text: string): Promise<ProactiveOutreachSendResultView> {
    return this.request("relations.outreach.send", { personId, text, manual: true });
  }

  getEnvironment(): Promise<WorldStateSnapshotView> {
    return this.request("environment.get", null);
  }

  refreshEnvironment(): Promise<WorldStateSnapshotView> {
    return this.request("environment.refresh", null);
  }

  updateEnvironmentSettings(patch: UpdateEnvironmentSettingsInputView): Promise<EnvironmentSettingsView> {
    return this.request("environment.settings.update", patch);
  }

  listEnvironmentAudits(options?: { readonly limit?: number; readonly since?: string }): Promise<readonly SubjectIsolationAuditRecordView[]> {
    return this.request("environment.audit.list", options ?? null);
  }

  getMultimodal(): Promise<MultimodalBodySnapshotView> {
    return this.request("multimodal.get", null);
  }

  updateMultimodalSettings(patch: UpdateMultimodalBodySettingsInputView): Promise<MultimodalBodySettingsView> {
    return this.request("multimodal.settings.update", patch);
  }

  inspectImage(input: InspectMediaInputView): Promise<MediaObservationRecordView> {
    return this.request("multimodal.image.inspect", input);
  }

  inspectAudio(input: InspectMediaInputView): Promise<MediaObservationRecordView> {
    return this.request("multimodal.audio.inspect", input);
  }

  addBodyRoot(input: AddBodyRootInputView): Promise<BodyAuthorizedRootView> {
    return this.request("body.root.add", input);
  }

  removeBodyRoot(rootId: string): Promise<{ readonly removed: boolean }> {
    return this.request("body.root.remove", { rootId });
  }

  executeBodyAction(action: Readonly<Record<string, unknown>>, confirm: boolean): Promise<BodyActionReceiptView> {
    return this.request("body.action.execute", { action, confirm });
  }

  getDesktop(): Promise<DesktopObserverSnapshotView> {
    return this.request("desktop.get", null);
  }

  listDesktopWindows(filter?: DesktopListWindowsFilterView): Promise<DesktopListWindowsResultView> {
    return this.request("desktop.windows.list", filter ?? {});
  }

  listDesktopObservations(options?: { readonly bindingId?: string; readonly limit?: number }): Promise<readonly DesktopObservationRecordView[]> {
    return this.request("desktop.observations.list", options ?? {});
  }

  listDesktopAudits(limit?: number): Promise<readonly DesktopAuditRecordView[]> {
    return this.request("desktop.audit.list", limit === undefined ? {} : { limit });
  }

  updateDesktopSettings(patch: UpdateDesktopObserverSettingsInputView): Promise<DesktopObserverSettingsView> {
    return this.request("desktop.settings.update", patch);
  }

  addDesktopBinding(input: BindDesktopWindowInputView): Promise<DesktopBindingView> {
    return this.request("desktop.binding.add", input);
  }

  updateDesktopBinding(bindingId: string, patch: UpdateDesktopBindingPatchView): Promise<DesktopBindingView> {
    return this.request("desktop.binding.update", { bindingId, ...patch });
  }

  removeDesktopBinding(bindingId: string): Promise<{ readonly removed: boolean }> {
    return this.request("desktop.binding.remove", { bindingId });
  }

  observeDesktopBinding(bindingId: string, options?: DesktopObserveInputView): Promise<DesktopObservationRecordView> {
    return this.request("desktop.observe", { bindingId, ...(options ?? {}) });
  }

  inspectDesktopUia(bindingId: string, options?: { readonly maxDepth?: number; readonly maxNodes?: number; readonly includeOffscreen?: boolean }): Promise<DesktopUiaTreeResultView> {
    return this.request("desktop.uia.inspect", { bindingId, ...(options ?? {}) });
  }

  getGui(): Promise<DesktopOperatorSnapshotView> {
    return this.request("gui.get", null);
  }

  updateGuiSettings(patch: UpdateDesktopOperatorSettingsInputView): Promise<DesktopOperatorSettingsView> {
    return this.request("gui.settings.update", patch);
  }

  addGuiGrant(input: AddGuiGrantInputView): Promise<GuiWriteGrantView> {
    return this.request("gui.grant.add", input);
  }

  updateGuiGrant(grantId: string, patch: UpdateGuiGrantPatchView, confirm?: boolean): Promise<GuiWriteGrantView> {
    return this.request("gui.grant.update", {
      grantId,
      ...patch,
      ...(confirm === undefined ? {} : { confirm }),
    });
  }

  removeGuiGrant(grantId: string): Promise<{ readonly removed: boolean }> {
    return this.request("gui.grant.remove", { grantId });
  }

  preflightGuiGrant(grantId: string, options?: PreflightGuiGrantOptionsView): Promise<DesktopOperatorPreflightResultView> {
    return this.request("gui.preflight", { grantId, ...(options ?? {}) });
  }

  executeGuiAction(grantId: string, action: GuiActionView, confirm?: boolean): Promise<GuiActionReceiptView> {
    return this.request("gui.action.execute", {
      grantId,
      action,
      ...(confirm === undefined ? {} : { confirm }),
    });
  }

  listGuiReceipts(options?: { readonly grantId?: string; readonly status?: GuiActionReceiptStatusView; readonly limit?: number }): Promise<readonly GuiActionReceiptView[]> {
    return this.request("gui.receipts.list", options ?? {});
  }

  listGuiAudits(limit?: number): Promise<readonly GuiAuditRecordView[]> {
    return this.request("gui.audit.list", limit === undefined ? {} : { limit });
  }

  getQqWin(): Promise<QqWindowBridgeSnapshotView> {
    return this.request("qqwin.get", null);
  }

  listQqWinWindows(): Promise<DesktopListWindowsResultView> {
    return this.request("qqwin.windows.list", null);
  }

  updateQqWinSettings(
    patch: UpdateQqWindowBridgeSettingsViewInput,
  ): Promise<QqWindowBridgeSettingsView> {
    return this.request("qqwin.settings.update", patch);
  }

  setQqWinBinding(input: BindQqWindowViewInput): Promise<QqWindowBindingView> {
    return this.request("qqwin.binding.set", input);
  }

  updateQqWinBinding(
    patch: UpdateQqWindowBindingViewPatch,
    confirm?: boolean,
  ): Promise<QqWindowBindingView> {
    return this.request("qqwin.binding.update", {
      ...patch,
      ...(confirm === undefined ? {} : { confirm }),
    });
  }

  clearQqWinBinding(confirm: true): Promise<{ readonly cleared: boolean }> {
    return this.request("qqwin.binding.clear", { confirm });
  }

  pollQqWin(forceVision?: boolean): Promise<QqWindowExchangeRecordView> {
    return this.request(
      "qqwin.poll",
      forceVision === undefined ? {} : { forceVision },
    );
  }

  sendQqWinMessage(
    input: SendQqWindowMessageViewInput,
  ): Promise<QqWindowExchangeRecordView> {
    return this.request("qqwin.send", input);
  }

  listQqWinExchanges(
    limit?: number,
  ): Promise<readonly QqWindowExchangeRecordView[]> {
    return this.request(
      "qqwin.exchanges.list",
      limit === undefined ? {} : { limit },
    );
  }

  listQqWinAudits(
    limit?: number,
  ): Promise<readonly QqWindowBridgeAuditRecordView[]> {
    return this.request(
      "qqwin.audit.list",
      limit === undefined ? {} : { limit },
    );
  }

  getWebStatus(): Promise<WebExplorerStatusView> {
    return this.request("web.status", null);
  }

  getWebConfig(): Promise<WebExplorerConfigSnapshotView> {
    return this.request("web.config.get", null);
  }

  updateWebConfig(
    patch: UpdateWebExplorerConfigInputView,
  ): Promise<WebExplorerConfigSnapshotView> {
    return this.request("web.config.update", patch);
  }

  getPersona(): Promise<Persona> {
    return this.request("persona.get", null);
  }

  updatePersona(input: PersonaUpdateInput): Promise<Persona> {
    return this.request("persona.update", input);
  }

  resetPersona(): Promise<Persona> {
    return this.request("persona.reset", null);
  }

  getProactive(): Promise<ProactiveStatus> {
    return this.request("proactive.get", null);
  }

  updateProactive(input: {
    readonly enabled?: boolean;
    readonly intervalMinutes?: number;
  }): Promise<ProactiveStatus> {
    return this.request("proactive.update", input);
  }

  triggerProactive(): Promise<{ readonly text: string }> {
    return this.request("proactive.trigger", null);
  }

  queryLogs(filter?: RunLogFilter): Promise<readonly RunLogEvent[]> {
    return this.request("logs.query", filter ?? null);
  }

  getStewardHistory(limit?: number): Promise<readonly StewardRecord[]> {
    return this.request("steward.history", limit === undefined ? null : { limit });
  }

  listDispatches(limit?: number): Promise<readonly DispatchRecord[]> {
    return this.request("dispatch.list", limit === undefined ? null : { limit });
  }

  getDispatch(id: string): Promise<DispatchRecord | null> {
    return this.request("dispatch.get", { id });
  }

  cancelDispatch(
    id: string,
  ): Promise<{ readonly canceled: boolean; readonly reason?: string }> {
    // 控制面把取消视为危险写操作，必须携带显式确认参数。
    return this.request("dispatch.cancel", { id, confirm: true });
  }

  retryDispatch(id: string): Promise<DispatchRecord | null> {
    // 重试可能重复产生外部副作用，同样需要显式确认。
    return this.request("dispatch.retry", { id, confirm: true });
  }

  getWatch(): Promise<WatchStatus> {
    return this.request("watch.get", null);
  }

  updateWatch(input: WatchUpdateInput): Promise<WatchStatus> {
    return this.request("watch.update", input);
  }

  listWatchRecords(limit?: number): Promise<readonly WatchTriggerRecord[]> {
    return this.request("watch.records", limit === undefined ? null : { limit });
  }

  getExecutionControl(): Promise<ExecutionControlView> {
    return this.request("control.get", null);
  }

  pauseExecution(reason?: string): Promise<ExecutionControlView> {
    return this.request("control.pause", reason === undefined ? null : { reason });
  }

  resumeExecution(): Promise<ExecutionControlView> {
    return this.request("control.resume", null);
  }

  /** 读取某一天的分析报告；不传日期时读今天。 */
  getInsightDaily(dateMs?: number): Promise<InsightReport> {
    if (dateMs === undefined) {
      return this.request("insight.daily", null);
    }
    return this.request("insight.daily", { date: formatLocalDate(dateMs) });
  }

  /** 读取任意区间的分析报告。 */
  getInsightRange(from: number, to: number): Promise<InsightReport> {
    return this.request("insight.range", {
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
    });
  }

  getCollectorStatus(): Promise<CollectorStatus> {
    return this.request("collector.status", null);
  }

  listSoftware(): Promise<SoftwareScanResult | null> {
    return this.request("software.list", null);
  }

  scanSoftware(options?: SoftwareScanOptions): Promise<SoftwareScanResult> {
    return this.request("software.scan", options ?? {});
  }

  getCapabilities(): Promise<CapabilitiesView> {
    return this.request("capabilities.get", null);
  }

  listApprovals(): Promise<readonly ApprovalRequest[]> {
    return this.request("approval.list", null);
  }

  respondApproval(
    id: string,
    approved: boolean,
  ): Promise<ApprovalRespondResult> {
    return this.request("approval.respond", { id, approved });
  }

  getOnboarding(): Promise<OnboardingStatusView> {
    return this.request("onboarding.get", null);
  }

  startOnboarding(): Promise<OnboardingStatusView> {
    return this.request("onboarding.start", null);
  }

  markOnboardingStep(
    step: OnboardingStepKey,
    status: OnboardingStepStatus,
  ): Promise<OnboardingStatusView> {
    return this.request("onboarding.mark", { step, status });
  }

  dismissOnboarding(): Promise<OnboardingStatusView> {
    return this.request("onboarding.dismiss", null);
  }

  resetOnboarding(): Promise<OnboardingStatusView> {
    return this.request("onboarding.reset", null);
  }

  getUsageSummary(): Promise<UsageSummaryView> {
    return this.request("usage.summary", null);
  }

  exportUsage(days = 7): Promise<UsageExportResult> {
    return this.request("usage.export", { days });
  }

  getUsagePricing(): Promise<UsagePricingView> {
    return this.request("usage.pricing.get", null);
  }

  updateUsagePricing(
    input: UsagePricingUpdateInput,
  ): Promise<UsagePricingView> {
    return this.request("usage.pricing.update", input);
  }

  getBudgetStatus(): Promise<CognitionGatewayStatusView> {
    return this.request("budget.status", null);
  }

  getBudgetConfig(): Promise<BudgetConfigView> {
    return this.request("budget.config.get", null);
  }

  updateBudgetConfig(
    input: BudgetConfigUpdateInput,
  ): Promise<BudgetConfigView> {
    return this.request("budget.config.update", input);
  }

  getCognitionRouting(): Promise<CognitionRoutingView> {
    return this.request("cognition.routing.get", null);
  }

  updateCognitionRouting(
    roles: Partial<Record<CognitionModelRole, string | null>>,
  ): Promise<CognitionRoutingView> {
    return this.request("cognition.routing.update", { roles });
  }

  createBackup(
    outputPath?: string,
    passphrase?: string,
  ): Promise<BackupResultView> {
    return this.request("backup.create", {
      ...(outputPath === undefined ? {} : { outputPath }),
      ...(passphrase === undefined ? {} : { passphrase }),
    });
  }

  inspectBackup(
    archivePath: string,
    passphrase?: string,
  ): Promise<BackupInspectionView> {
    return this.request("backup.inspect", {
      archivePath,
      ...(passphrase === undefined ? {} : { passphrase }),
    });
  }

  restoreBackup(
    archivePath: string,
    strategy?: RestoreStrategyView,
    passphrase?: string,
  ): Promise<RestoreResultView> {
    return this.request("backup.restore", {
      archivePath,
      confirm: true,
      ...(strategy === undefined ? {} : { strategy }),
      ...(passphrase === undefined ? {} : { passphrase }),
    });
  }

  previewClear(): Promise<ClearPreviewView> {
    return this.request("data.clear.preview", null);
  }

  clearLocalData(confirmation: string): Promise<ClearResultView> {
    return this.request("data.clear", { confirmation });
  }

  getStorageHealth(): Promise<StorageHealthReport> {
    return this.request("storage.health.get", null);
  }

  clearFactLogs(ids: readonly FactLogId[]): Promise<StorageLogsClearResult> {
    return this.request("storage.logs.clear", { ids, confirm: true });
  }

  getDoctorSelfCheck(): Promise<SelfCheckResultView | null> {
    return this.request("doctor.selfcheck.get", null);
  }

  runDoctorSelfCheck(): Promise<SelfCheckResultView> {
    return this.request("doctor.selfcheck.run", null);
  }

  previewDiagnostics(days?: number): Promise<DiagnosticsPreviewView> {
    return this.request(
      "doctor.diagnostics.preview",
      days === undefined ? null : { days },
    );
  }

  exportDiagnostics(days?: number): Promise<DiagnosticsExportView> {
    return this.request(
      "doctor.diagnostics.export",
      days === undefined ? null : { days },
    );
  }

  /** 发送一条对话消息；由 Kotana 复用 CLI / QQ 的消息处理链路。 */
  async sendMessage(text: string): Promise<ChatSendResult> {
    const result = await this.request<ChatSendResult>("chat.send", { text });
    return {
      text: result.text,
      dispatch: result.dispatch ?? null,
      error: result.error ?? null,
      memoryWritten: result.memoryWritten ?? [],
    };
  }

  /** 发送普通请求并统一把 Tauri 字符串拒绝规范化为 Error 实例。 */
  private request<T>(method: string, payload: unknown = {}): Promise<T> {
    return this.invoke<T>("kotana_request", { method, payload }).catch(
      (error: unknown) => {
        throw error instanceof Error ? error : new Error(String(error));
      },
    );
  }
}

/** 把本地时间戳格式化成 `YYYY-MM-DD`。 */
function formatLocalDate(ms: number): string {
  const date = new Date(ms);
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** 创建尚未 hydrate 前使用的脱敏 Provider 视图。 */
function emptyProviderConfig(): ProviderConfigView {
  return {
    provider: "unknown",
    model: null,
    baseUrl: null,
    timeoutMs: 0,
    hasApiKey: false,
    maxRetries: 0,
    rateLimitMaxRequests: 0,
    rateLimitWindowMs: 0,
  };
}
