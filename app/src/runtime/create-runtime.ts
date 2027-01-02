import { existsSync, readFileSync } from "node:fs";
import { release as osRelease } from "node:os";
import path from "node:path";
import { AgentScanner } from "../adapters/agents/agent-scanner.js";
import { FileAgentRoleStore } from "../adapters/agents/file-agent-role-store.js";
import { AgentsService } from "./agents-service.js";
import { CapabilitiesService } from "./capabilities-service.js";
import { TaskAnalyzer } from "../adapters/analysis/task-analyzer.js";
import { SoftwareScanner } from "../adapters/software/software-scanner.js";
import { HostActionsToolExecutor } from "../adapters/host/host-actions-executor.js";
import { WebExplorerAdapter } from "../adapters/web/web-explorer-adapter.js";
import { WebExplorerService } from "../application/web-explorer-service.js";
import { DesktopObserverAdapter } from "../adapters/desktop/desktop-observer-adapter.js";
import { FileDesktopObserverStore } from "../adapters/persistence/file-desktop-observer-store.js";
import { DesktopObserverService } from "../application/desktop-observer-service.js";
import { DesktopOperatorAdapter } from "../adapters/desktop/desktop-operator-adapter.js";
import { FileDesktopOperatorStore } from "../adapters/persistence/file-desktop-operator-store.js";
import { DesktopOperatorService } from "../application/desktop-operator-service.js";
import { FileQqWindowBridgeStore } from "../adapters/persistence/file-qq-window-bridge-store.js";
import { QqWindowBridgeService } from "../application/qq-window-bridge-service.js";
import { ChatGuiProposalService } from "../application/chat-gui-proposal-service.js";
import { ChatQqSendProposalService } from "../application/chat-qq-send-proposal-service.js";
import { filterChatProposableGrants } from "../domain/chat-gui-proposal.js";
import { MAX_GUI_MAX_TEXT_LENGTH } from "../domain/desktop-operator.js";
import { ChatWebResearchService } from "../application/chat-web-research-service.js";
import { RiskAssessmentService } from "../application/risk-assessment-service.js";
import { ModelRiskClassifier } from "../message/risk-classifier.js";
import { FileDispatchRecordStore } from "../adapters/persistence/file-dispatch-record-store.js";
import { DshHeadlessExecutor } from "../adapters/execution/dsh-headless-executor.js";
import { AgentCliExecutor } from "../adapters/execution/agent-cli-executor.js";
import { CollectorProcess } from "../adapters/activity/collector-process.js";
import { ButlerInsight } from "../adapters/insight/butler-insight.js";
import type { ActivityCollector } from "../ports/activity-collector.js";
import type { InsightSource } from "../ports/insight-source.js";
import { FileRunLogger } from "../adapters/logging/file-run-logger.js";
import { FileActiveSessionStore } from "../adapters/persistence/file-active-session-store.js";
import { FileApprovalStore } from "../adapters/persistence/file-approval-store.js";
import { FileBlockedActionAudit } from "../adapters/persistence/file-blocked-action-audit.js";
import { FileControlAudit } from "../adapters/persistence/file-control-audit.js";
import { FileOnboardingStateStore } from "../adapters/persistence/file-onboarding-state-store.js";
import { FileRuntimeStateStore } from "../adapters/persistence/file-runtime-state-store.js";
import {
  FileIndividualStateStore,
  FilePersonalityAuditStore,
} from "../adapters/persistence/file-individual-store.js";
import { FileGrowthStore } from "../adapters/persistence/file-growth-store.js";
import { FileEnvironmentStore } from "../adapters/persistence/file-environment-store.js";
import { FileMultimodalStore } from "../adapters/persistence/file-multimodal-store.js";
import { WindowsLocalTtsAdapter } from "../adapters/speech/windows-local-tts.js";
import { FileRelationshipStore } from "../adapters/persistence/file-relationship-store.js";
import { FileHomeSpace } from "../adapters/persistence/file-home-space.js";
import { FileLifeStore } from "../adapters/persistence/file-life-store.js";
import { FileSessionStore } from "../adapters/persistence/file-session-store.js";
import { COMPANION_SESSION_ID } from "../domain/session.js";
import { ProviderProactiveMessageModel } from "../adapters/companion/provider-proactive-model.js";
import {
  FilePersonaStore,
  FileProactiveActivityStore,
  FileProactiveSettingsStore,
  SystemNotificationChannel,
} from "companion-presence/adapters";
import {
  PersonaService,
  ProactiveDeliveryService,
  ProactiveService,
  type ProactiveChannel,
} from "companion-presence";
import {
  WatchService,
  type WatchDispatchResult,
} from "watch-dispatch";
import {
  FileWatchRecordStore,
  FileWatchSettingsStore,
  FileWatchStateStore,
  NodeWatchFileSystem,
} from "watch-dispatch/adapters";
import { formatBlockedActionNotice } from "../domain/risk-policy.js";
import { ExecutionPausedError } from "../domain/execution-control.js";
import { DeepSeekProvider } from "../adapters/providers/deepseek-provider.js";
import { OpenAICompatibleProvider } from "../adapters/providers/openai-compatible-provider.js";
import { FakeProvider } from "../adapters/providers/fake-provider.js";
import { CognitionGatewayService } from "../application/cognition-gateway-service.js";
import { BudgetService, UsageService } from "usage-metering";
import {
  FileBudgetConfigStore,
  FileBudgetLedgerStore,
  FilePricingStore,
  FileUsageStore,
} from "usage-metering/adapters";
import type { BackupService } from "data-backup";
import {
  DiagnosticsService,
  SelfCheckService,
  type DiagnosticsEnvironment,
  type SelfCheckEnvironment,
} from "runtime-doctor";
import {
  FileDiagnosticsIo,
  FileSelfCheckStore,
  FsSelfCheckProbes,
} from "runtime-doctor/adapters";
import { ModeTaskService } from "../application/mode-task-service.js";
import {
  LocalPromptAssembler,
  type PromptAssembler,
} from "../application/prompt-assembler.js";
import { RuntimeCommandService } from "../application/runtime-command-service.js";
import { RuntimeFacade } from "../application/runtime-facade.js";
import { ApprovalService } from "../application/approval-service.js";
import { OnboardingService } from "../application/onboarding-service.js";
import { RuntimeService } from "../application/runtime-service.js";
import {
  IndividualBackedPersonaService,
  IndividualService,
} from "../application/individual-service.js";
import { GrowthReflectionService } from "../application/growth-reflection-service.js";
import { EnvironmentAwarenessService } from "../application/environment-awareness-service.js";
import { MultimodalBodyService } from "../application/multimodal-body-service.js";
import { ExpressionRouterService } from "../application/expression-router-service.js";
import { RelationshipService } from "../application/relationship-service.js";
import { LifeEngineService } from "../application/life-engine-service.js";
import {
  ConversationContextService,
  ProviderConversationSummarizer,
  type ConversationSummarizer,
} from "../application/conversation-context.js";
import {
  MemoryCaptureService,
  ModelMemoryExtractor,
} from "../application/memory-capture-service.js";
import { ExperienceService } from "../application/experience-service.js";
import {
  createExperienceTopicConflictResolver,
  getExperienceScopeKey,
  isLocalOnlyMemory,
} from "../domain/experience.js";
import { createExperienceScoreAdjuster } from "../domain/experience-ranking.js";
import { ActivityContextService } from "../application/activity-context-service.js";


import {
  ModelMessageIntentClassifier,
  type MessageIntentClassifier,
} from "../message/message-intent.js";
import { StewardService } from "../application/steward-service.js";
import {
  DispatchService,
  type DispatchRunOutcome,
} from "../application/dispatch-service.js";
import { ExecutionControlService } from "../application/execution-control-service.js";
import { FileExecutionControlStore } from "../adapters/persistence/file-execution-control-store.js";
import { TaskResultNotifier } from "../application/task-result-notifier.js";
import { prepareDispatch } from "../message/dispatch-preparation.js";
import {
  FileFactLogProbe,
  FileStorageAlertStateStore,
} from "../adapters/persistence/file-fact-log-store.js";
import {
  StorageHealthService,
  loadStorageHealthConfigFromEnv,
} from "../application/storage-health-service.js";
import { SessionService, type SessionChangeEvent } from "../application/session-service.js";
import {
  EmbeddingMemoryRanker,
  HybridMemoryRanker,
  MemoryRetriever,
  MemoryService,
  MemoryWriter,
  TopicMemoryRanker,
  type EmbeddingProvider,
  type MemoryRanker,
  type MemoryStore,
  type NearDuplicateOptions,
} from "persistent-memory";
import {
  FileEmbeddingCache,
  FileMemoryStore,
  SiliconFlowEmbeddingProvider,
} from "persistent-memory/adapters";
import type { Provider } from "../ports/provider.js";
import type { CognitionGateway } from "../ports/cognition-gateway.js";
import type { AgentExecutor } from "../ports/agent-executor.js";
import type { AgentRoleStore } from "../ports/agent-role-store.js";
import type { HostActionExecutor } from "../ports/host-action-executor.js";
import type {
  WebExplorerConfig,
  WebExplorerPort,
} from "../ports/web-explorer.js";
import type { DispatchRecordStore } from "../ports/dispatch-record-store.js";
import type { ActiveSessionStore } from "../ports/active-session-store.js";
import type { ApprovalStore } from "../ports/approval-store.js";
import type { ProviderConfig } from "../ports/provider-config.js";
import type { RunLogger } from "../ports/run-logger.js";
import type {
  IndividualStateStore,
  PersonalityAuditStore,
} from "../ports/individual-store.js";
import type { EnvironmentStore } from "../ports/environment-store.js";
import type { MultimodalStore } from "../ports/multimodal-store.js";
import type { DesktopObserverPort } from "../ports/desktop-observer.js";
import type { DesktopObserverStore } from "../ports/desktop-observer-store.js";
import type { DesktopOperatorPort } from "../ports/desktop-operator.js";
import type { DesktopOperatorStore } from "../ports/desktop-operator-store.js";
import type { QqWindowBridgeStore } from "../ports/qq-window-bridge-store.js";
import type { SpeechRecognizer, SpeechSynthesizer } from "../ports/speech.js";
import type { RelationshipStore } from "../ports/relationship-store.js";
import type { RuntimeStateStore } from "../ports/runtime-state-store.js";
import type { SessionStore } from "../ports/session-store.js";
import { ControlPlaneService } from "../control-plane/control-plane-service.js";
import { DEFAULT_WEB_CONSOLE_RATE_LIMIT_MAX_REQUESTS } from "../control-plane/rate-limiter.js";
import { loadRuntimeConfig, type RuntimeConfig } from "./config.js";
import { createDataManagementService } from "./data-management-service.js";
import {
  loadEmbeddingConfig,
  redactMemoryTextForEmbedding,
  type EmbeddingConfig,
} from "./embedding-config.js";
import {
  loadProviderConfig,
  resolveCognitionModelRouting,
  validateProviderConfig,
} from "./provider-config.js";
import {
  loadCognitionSettings,
  loadProviderSettings,
  loadWebExplorerSettings,
  saveCognitionSettings,
  saveWebExplorerSettings,
} from "./settings.js";
import {
  buildWebExplorerConfigSnapshot,
  loadWebExplorerConfig,
  mergeWebExplorerSettingsPatch,
  validateWebExplorerConfig,
} from "./web-explorer-config.js";
import { resolveToolPaths, type ToolPaths } from "./tool-paths.js";
import { createScopedWriteQueues, type RuntimeWriteQueues } from "./write-queues.js";

/** Runtime 组装入口的可选依赖。 */
export interface CreateRuntimeOptions {
  /** 显式运行时配置；未提供时从环境变量解析。 */
  readonly config?: RuntimeConfig;
  /** Provider 实现；未提供时按 Provider 配置创建内置适配器。 */
  readonly provider?: Provider;
  /** Provider 通用配置；未提供时从环境变量解析。 */
  readonly providerConfig?: ProviderConfig;
  /** 会话存储；未提供时使用本地 JSON 文件存储。 */
  readonly sessionStore?: SessionStore;
  /** 活动会话指针存储；未提供时使用本地 JSON 文件存储。 */
  readonly activeSessionStore?: ActiveSessionStore;
  /** 运行状态存储；未提供时使用本地 JSON 文件存储。 */
  readonly runtimeStateStore?: RuntimeStateStore;
  /** 记忆存储；未提供时使用本地 JSON 文件存储。 */
  readonly memoryStore?: MemoryStore;
  /** 记忆相关度排序器；未提供时按嵌入配置决定，默认使用主题词重叠实现。 */
  readonly memoryRanker?: MemoryRanker;
  /** 记忆检索服务；未提供时按 memoryStore 与 memoryRanker 组装。 */
  readonly memoryRetriever?: MemoryRetriever;
  /** 嵌入检索配置；未提供时从环境变量解析。 */
  readonly embeddingConfig?: EmbeddingConfig;
  /** 外发嵌入接口前的文本脱敏钩子；未提供时使用默认密钥与用户路径脱敏。 */
  readonly redactBeforeEmbed?: (text: string) => string;
  /** 记忆写入近似度查重配置；未提供时默认开启 merge 策略。 */
  readonly memoryNearDuplicate?: NearDuplicateOptions;
  /** 运行日志；未提供时使用本地 JSONL 文件日志。 */
  readonly runLogger?: RunLogger;
  /** 提示装配器；未提供时使用本地默认实现。 */
  readonly promptAssembler?: PromptAssembler;
  /** 人格服务；未提供时使用个体核心驱动的兼容适配器。 */
  readonly personaService?: PersonaService;
  /** 个体核心状态存储；未提供时使用 `<dataDir>/individual/state.json`。 */
  readonly individualStateStore?: IndividualStateStore;
  /** 人格变更审计存储；未提供时使用 `<dataDir>/individual/personality-audit.jsonl`。 */
  readonly personalityAuditStore?: PersonalityAuditStore;
  /** 个体核心服务；未提供时自动组装。 */
  readonly individualService?: IndividualService;
  /** 自主生活引擎（Life Engine）；未提供时自动组装。 */
  readonly lifeEngine?: LifeEngineService;
  /** 统一表达路由服务；未提供时自动组装。 */
  readonly expressionRouter?: ExpressionRouterService;
  /** 成长与反思服务（Growth & Reflection）；未提供时自动组装。 */
  readonly growthService?: GrowthReflectionService;
  /** 人际关系存储；未提供时使用 `<dataDir>/relations/`。 */
  readonly relationshipStore?: RelationshipStore;
  /** 多维人际关系与授权社交服务；未提供时自动组装。 */
  readonly relationshipService?: RelationshipService;
  /** 环境感知存储；未提供时使用 `<dataDir>/environment/`。 */
  readonly environmentStore?: EnvironmentStore;
  /** 环境感知与主客体隔离服务；未提供时自动组装。 */
  readonly environmentService?: EnvironmentAwarenessService;
  /** 多模态与受控空间存储；未提供时使用 `<dataDir>/multimodal/`。 */
  readonly multimodalStore?: MultimodalStore;
  /** 可插拔语音识别（STT）适配器。 */
  readonly speechRecognizer?: SpeechRecognizer;
  /** 可插拔语音合成（TTS）适配器；Windows 默认注入本地 System.Speech。 */
  readonly speechSynthesizer?: SpeechSynthesizer;
  /** 多模态与受控空间服务；未提供时自动组装。 */
  readonly multimodalService?: MultimodalBodyService;
  /** 只读桌面感知工具端口；未提供时通过 DesktopObserverAdapter 延迟加载。 */
  readonly desktopObserverPort?: DesktopObserverPort;
  /** 只读桌面感知存储；未提供时使用 `<dataDir>/desktop-observer/`。 */
  readonly desktopObserverStore?: DesktopObserverStore;
  /** 只读桌面感知服务；未提供时自动组装。 */
  readonly desktopObserverService?: DesktopObserverService;
  /** 受控桌面 GUI 操作工具端口；未提供时通过 DesktopOperatorAdapter 延迟加载。 */
  readonly desktopOperatorPort?: DesktopOperatorPort;
  /** 受控桌面 GUI 操作存储；未提供时使用 `<dataDir>/desktop-operator/`。 */
  readonly desktopOperatorStore?: DesktopOperatorStore;
  /** 受控桌面 GUI 操作服务；未提供时自动组装。 */
  readonly desktopOperatorService?: DesktopOperatorService;
  /** QQ 窗口受控私聊存储；未提供时使用 `<dataDir>/qq-window-bridge/`。 */
  readonly qqWindowBridgeStore?: QqWindowBridgeStore;
  /** QQ 窗口受控私聊服务；未提供时自动组装。 */
  readonly qqWindowBridgeService?: QqWindowBridgeService;
  /** 会话上下文窗口与摘要服务；未提供时使用默认窗口。 */
  readonly conversationContext?: ConversationContextService;
  /** 对话摘要器；未提供时用当前 Provider 生成。 */
  readonly conversationSummarizer?: ConversationSummarizer;
  /** 记忆采集服务；未提供时用当前 Provider 抽取并写入。 */
  readonly memoryCapture?: MemoryCaptureService;
  /** 活动上下文服务；未提供时按采集分析端口组装。 */
  readonly activityContext?: ActivityContextService;
  /** 主动关心服务；未提供时按 Provider / 人格 / 设置存储组装。 */
  readonly proactiveService?: ProactiveService;
  /**
   * 主动问候的投递渠道。
   *
   * 宿主按 QQ、桌宠、主界面、系统通知的顺序注入；未提供时只装配系统通知，
   * 保证无头/ SDK 场景仍有一个可用的兜底渠道。
   */
  readonly proactiveChannels?: readonly ProactiveChannel[];
  /** 执行代理（下属）实现；未提供时使用 dsh headless。 */
  readonly agentExecutor?: AgentExecutor;
  /** 行为采集器控制；未提供时使用进程级命令控制 BehaviorCollector。 */
  readonly activityCollector?: ActivityCollector;
  /** 行为分析（日报/区间）；未提供时加载 butler 的分析函数。 */
  readonly insightSource?: InsightSource;
  /** 本机执行者工具适配器：兼负只读发现/巡检（AgentDiscoveryPort）与非 dsh 调用（AgentInvocationPort）。 */
  readonly agentScanner?: AgentScanner;
  /** Agents 状态服务；未提供时按 agentScanner 组装。 */
  readonly agentsService?: AgentsService;
  /** agent 岗位存储；未提供时使用本地 JSON 文件存储。 */
  readonly agentRoleStore?: AgentRoleStore;
  /** 派活文字分析器；未提供时使用 workspace 工具 task-analyzer。 */
  readonly taskAnalyzer?: TaskAnalyzer;
  /** 输入意图分类器；未提供时使用当前 Provider 判断聊天或任务。 */
  readonly messageIntentClassifier?: MessageIntentClassifier;
  /** 本机可调用软件检测器；未提供时使用 workspace 工具 software-scanner。 */
  readonly softwareScanner?: SoftwareScanner;
  /** 宿主机动作执行器；未提供时使用独立工具 host-actions。 */
  readonly hostActionExecutor?: HostActionExecutor;
  /** web-explorer 配置；未提供时从环境变量与 `<dataDir>/config.json` 解析。 */
  readonly webExplorerConfig?: WebExplorerConfig;
  /** web-explorer 底层端口；未提供时使用独立工具适配器（延迟加载）。 */
  readonly webExplorerPort?: WebExplorerPort;
  /** web-explorer 门禁应用服务；未提供时自动组装并接入急停与预算门禁。 */
  readonly webExplorerService?: WebExplorerService;
  /** 日常对话主动查资料服务；未提供时自动组装并接入隐私与注入防护。 */
  readonly chatWebResearchService?: ChatWebResearchService;
  /** 派活记录存储；未提供时写入 `<dataDir>/steward`。 */
  readonly dispatchRecordStore?: DispatchRecordStore;
  /** 目录监听与自动派单服务；未提供时按数据目录组装。 */
  readonly watchService?: WatchService;
  /** 用量计量服务；未提供时写入 `<dataDir>/usage` 与 `usage-pricing.json`。 */
  readonly usageService?: UsageService;
  /** 月度预算与原子预留服务；未提供时写入 `<dataDir>/budget`。 */
  readonly budgetService?: BudgetService;
  /** 认知分级与预算网关；未提供时自动组装并包裹主 Provider。 */
  readonly cognitionGateway?: CognitionGateway;
  /** 审批审计存储；未提供时写入 `<dataDir>/approvals`。 */
  readonly approvalStore?: ApprovalStore;
  /** 统一审批服务；未提供时按 approvalStore 组装。 */
  readonly approvalService?: ApprovalService;
  /** 全局执行控制服务；未提供时按数据目录组装。 */
  readonly executionControlService?: ExecutionControlService;
  /** 首次使用引导服务；未提供时按数据目录组装。 */
  readonly onboardingService?: OnboardingService;
  /** 数据备份、恢复与清除服务；未提供时按数据目录组装。 */
  readonly dataManagementService?: BackupService;
  /** 启动自检服务；未提供时按数据目录与当前环境组装。 */
  readonly selfCheckService?: SelfCheckService;
  /** 一键诊断包服务；未提供时按数据目录组装。 */
  readonly diagnosticsService?: DiagnosticsService;
  /** JSONL 事实日志容量巡检与选择性清理服务；未提供时按数据目录组装。 */
  readonly storageHealthService?: StorageHealthService;
  /** 派活时下属的工作目录；未提供时使用当前进程目录。 */
  readonly stewardWorkDir?: string;
  /** 注入统一的当前时间函数。 */
  readonly now?: () => string;
}

/** 已完成依赖组装的 Runtime 组件。 */
export interface RuntimeComponents {
  /** 实际生效的运行时配置。 */
  readonly config: RuntimeConfig;
  /** 独立工具的解析路径。 */
  readonly toolPaths: ToolPaths;
  /** 当前 Provider。 */
  readonly provider: Provider;
  /** 当前生效的 Provider 配置。 */
  readonly providerConfig: ProviderConfig;
  /** 模型调用与派活的用量计量、聚合与导出。 */
  readonly usageService: UsageService;
  /** 月度预算硬控与原子并发预留服务。 */
  readonly budgetService: BudgetService;
  /** 认知分级与预算网关（L0–L4 调度、预留结算与模型角色路由）。 */
  readonly cognitionGateway: CognitionGateway;
  /** 会话存储。 */
  readonly sessionStore: SessionStore;
  /** 会话应用服务。 */
  readonly sessionService: SessionService;
  /** 运行状态存储。 */
  readonly runtimeStateStore: RuntimeStateStore;
  /** 原始记忆存储。 */
  readonly memoryStore: MemoryStore;
  /** 记忆应用服务。 */
  readonly memoryService: MemoryService;
  /** 带去重与覆盖策略的记忆写入器。 */
  readonly memoryWriter: MemoryWriter;
  /** 经历治理服务：主体隔离、真伪门禁、冲突保留与三级遗忘。 */
  readonly experienceService: ExperienceService;
  /** 从对话、会话收尾和派活结果抽取记忆。 */
  readonly memoryCapture: MemoryCaptureService;
  /** 人格服务；系统提示与主动关心共用。 */
  readonly personaService: PersonaService;
  /** 个体核心服务；持续身份、三套时间与三层人格的唯一权威写入者。 */
  readonly individualService: IndividualService;
  /** 自主生活引擎；LifeState 的唯一权威写入者。 */
  readonly lifeEngine: LifeEngineService;
  /** 统一表达路由服务；聚合多出口状态并联动 LifeState → 桌宠。 */
  readonly expressionRouter: ExpressionRouterService;
  /** 成长与反思服务：兴趣演化、跨日目标、个人作品、技能实证与周期反思。 */
  readonly growthService: GrowthReflectionService;
  /** 多维人际关系与授权社交服务：独立人物档案、8 维关系、停聊/免打扰与主动社交门禁。 */
  readonly relationshipService: RelationshipService;
  /** 环境感知与主客体隔离服务（WorldState 唯一权威聚合器）。 */
  readonly environmentService: EnvironmentAwarenessService;
  /** 多模态感知与受控电脑空间服务（Stage 5.5）。 */
  readonly multimodalService: MultimodalBodyService;
  /** 只读桌面感知宿主服务（Route 2 Module 2）。 */
  readonly desktopObserverService: DesktopObserverService;
  /** 受控桌面 GUI 操作宿主服务（Route 2 Module 4B）。 */
  readonly desktopOperatorService: DesktopOperatorService;
  /** QQ 窗口受控私聊桥接服务（Module 2A：默认全关、1A 排队不抢焦点、仅回复精确白名单主人会话）。 */
  readonly qqWindowBridgeService: QqWindowBridgeService;
  /** 会话滑动窗口与摘要。 */
  readonly conversationContext: ConversationContextService;
  /** 采集数据变成的对话上下文与记忆。 */
  readonly activityContext: ActivityContextService;
  /** 主动关心：可配置、可关闭。 */
  readonly proactiveService: ProactiveService;
  /** 嵌入配置错误；未启用语义检索且有错误时用于诊断。 */
  readonly embeddingConfigError: string | undefined;
  /** 记忆相关度排序器。 */
  readonly memoryRanker: MemoryRanker;
  /** 记忆检索服务。 */
  readonly memoryRetriever: MemoryRetriever;
  /** 生效的嵌入检索配置；未启用嵌入时为 undefined。 */
  readonly embeddingConfig: EmbeddingConfig | undefined;
  /** 运行日志。 */
  readonly runLogger: RunLogger;
  /** Mode / Task 应用服务。 */
  readonly modeTaskService: ModeTaskService;
  /** 命令执行应用服务。 */
  readonly runtimeCommandService: RuntimeCommandService;
  /** Runtime 主应用服务。 */
  readonly runtimeService: RuntimeService;
  /** 管家编排服务：装工单、派活、验收、生成汇报话术。 */
  readonly stewardService: StewardService;
  /** 行为采集器控制（启动/暂停/继续/停止）。 */
  readonly activityCollector: ActivityCollector;
  /** 行为分析（butler 的日报与区间回放）。 */
  readonly insightSource: InsightSource;
  /** 本机执行者工具适配器：同时实现发现/巡检（AgentDiscoveryPort）与调用（AgentInvocationPort）。 */
  readonly agentScanner: AgentScanner;
  /** Agents 页与能力视图共用的 agent 状态服务。 */
  readonly agentsService: AgentsService;
  /** 能力边界视图：复用能力表、agent 扫描与软件清单。 */
  readonly capabilitiesService: CapabilitiesService;
  /** agent 岗位存储。 */
  readonly agentRoleStore: AgentRoleStore;
  /** 派活文字分析器。 */
  readonly taskAnalyzer: TaskAnalyzer;
  /** 输入意图分类器：判断聊天还是任务，并提取关键词与记忆。 */
  readonly messageIntentClassifier: MessageIntentClassifier;
  /** 本机可调用软件检测器。 */
  readonly softwareScanner: SoftwareScanner;
  /** 宿主机动作执行器：启动软件与打开 URL。 */
  readonly hostActionExecutor: HostActionExecutor;
  /** 当前生效的 web-explorer 配置（search.apiKey 仅保留在内存）。 */
  readonly webExplorerConfig: WebExplorerConfig;
  /** web-explorer 门禁应用服务（统一联动急停与预算水位）。 */
  readonly webExplorerService: WebExplorerService;
  /** 日常对话主动查资料服务（隐私隔离、来源引用与注入防护）。 */
  readonly chatWebResearchService: ChatWebResearchService;
  /** 派活编排：直接动作分流、agent 工单、记录与取消。 */
  readonly dispatchService: DispatchService;
  /** 目录监听与自动派单：规则、去重与触发记录。 */
  readonly watchService: WatchService;
  /** 任务终态通知：按派活 ID 去重，交给陪伴投递链路。 */
  readonly taskNotifier: TaskResultNotifier;
  /** 统一审批：CLI / QQ / Web 读写同一份 pending。 */
  readonly approvalService: ApprovalService;
  /** 全局执行控制：急停、恢复与新任务放行判断。 */
  readonly executionControlService: ExecutionControlService;
  /** 首次使用引导：文件状态 + 真实检测校正。 */
  readonly onboardingService: OnboardingService;
  /** 数据备份、恢复、检查与清除；归档逻辑在独立 data-backup 包内。 */
  readonly dataManagementService: BackupService;
  /** 启动自检：数据目录、控制端口、版本、Provider、agent、模型目录与磁盘。 */
  readonly selfCheckService: SelfCheckService;
  /** 一键诊断包：脱敏日志、审计、健康快照与环境信息。 */
  readonly diagnosticsService: DiagnosticsService;
  /** JSONL 事实日志容量预警与选择性清理服务。 */
  readonly storageHealthService: StorageHealthService;
  /** 订阅会话变更（含直接写入 sessionStore 的对话轮次与主动问候）。 */
  readonly onSessionChange: (
    listener: (event: SessionChangeEvent) => void,
  ) => () => void;
  /** 订阅自动派单变更（规则更新或文件触发结束）。 */
  readonly onWatchChange: (listener: () => void) => () => void;
  /** 主动通知自动派单状态变更（供 `watch.update` 接口调用）。 */
  readonly notifyWatchChange: () => void;
  /** 控制面审计：写方法、限流与超限事实都落在这里。 */
  readonly controlAudit: FileControlAudit;
  /** 控制面执行服务：白名单、确认、限流与审计统一入口。 */
  readonly controlPlane: ControlPlaneService;
  /** Runtime 对外稳定门面，供 SDK 和 UI 复用。 */
  readonly facade: RuntimeFacade;
}

/**
 * 创建本地 Runtime 的完整依赖图。
 *
 * 该函数只负责组装，不启动网络、不执行模型调用，也不执行命令。
 * Provider 配置可以从环境变量读取，但不会写入本地运行数据。
 * 具体 Provider、审批器和存储都可以通过 options 替换。
 */
export function createRuntime(
  options: CreateRuntimeOptions = {},
): RuntimeComponents {
  const rawConfig = options.config ?? loadRuntimeConfig();
  const config: RuntimeConfig = {
    ...rawConfig,
    dataDir: path.resolve(rawConfig.dataDir),
    installDir: path.resolve(rawConfig.installDir),
  };
  const now = options.now;
  // 按文件冲突域拆分写入队列（KRT-206），避免日志清理/记忆写入阻塞会话交互。
  const writeQueues = createScopedWriteQueues();
  const toolPaths = resolveToolPaths(config);

  // 1. 控制面、状态、会话、日志与 Provider 计量底座。
  // 控制面审计与判定独立于具体传输；主界面与控制接口都复用它。
  // 主界面会按秒轮询多个只读接口，因此共享控制面放宽到 600/分钟；
  // HTTP 控制接口仍由自己的 120/分钟限流器单独约束。
  const controlAudit = new FileControlAudit({
    dataDir: config.dataDir,
    writeQueue: writeQueues.factLogs,
  });
  const controlPlane = new ControlPlaneService({
    audit: controlAudit,
    rateLimitMaxRequests: DEFAULT_WEB_CONSOLE_RATE_LIMIT_MAX_REQUESTS,
  });
  const runtimeStateStore =
    options.runtimeStateStore ??
    new FileRuntimeStateStore({
      dataDir: config.dataDir,
      writeQueue: writeQueues.runtimeState,
    });
  const sessionChangeListeners = new Set<
    (event: SessionChangeEvent) => void
  >();
  const emitSessionChange = (event: SessionChangeEvent): void => {
    for (const listener of sessionChangeListeners) {
      try {
        listener(event);
      } catch {
        // 订阅者异常不影响主链路。
      }
    }
  };
  const watchChangeListeners = new Set<() => void>();
  const emitWatchChange = (): void => {
    for (const listener of watchChangeListeners) {
      try {
        listener();
      } catch {
        // 订阅者异常不影响主链路。
      }
    }
  };

  const rawSessionStore =
    options.sessionStore ??
    new FileSessionStore({
      dataDir: config.dataDir,
      writeQueue: writeQueues.sessions,
    });
  // 包装一层轻量代理，使 RuntimeService / 主动问候直接写入 sessionStore 时也能触发推送。
  const sessionStore = wrapSessionStoreForEvents(rawSessionStore, (sessionId) =>
    emitSessionChange({ sessionId }),
  );
  const sessionService = new SessionService({
    sessionStore,
    activeSessionStore:
      options.activeSessionStore ??
      new FileActiveSessionStore({
        dataDir: config.dataDir,
        writeQueue: writeQueues.sessions,
      }),
    ...(now ? { now } : {}),
  });
  sessionService.onChange((event) => emitSessionChange(event));
  const runLogger =
    options.runLogger ??
    new FileRunLogger({
      dataDir: config.dataDir,
      writeQueue: writeQueues.factLogs,
    });
  const modeTaskService = new ModeTaskService({
    stateStore: runtimeStateStore,
    ...(now ? { now } : {}),
  });
  // 全局急停状态先于认知网关创建（FileExecutionControlStore.load 为同步读取），
  // 确保暂停态与后台自主 API 调用拦截实时联动。
  const executionControlService =
    options.executionControlService ??
    new ExecutionControlService({
      store: new FileExecutionControlStore({
        dataDir: config.dataDir,
        writeQueue: writeQueues.runtimeState,
      }),
      ...(now ? { now } : {}),
    });
  // 无论配置来自环境变量还是设置面板，都在 Runtime 边界统一校验并复制。
  // 设置文件只提供非敏感字段；认证密钥仍从环境变量读取，不落盘。
  const providerConfig = validateProviderConfig(
    options.providerConfig ??
      loadProviderConfig({ file: loadProviderSettings(config.dataDir) }),
  );
  const usageService =
    options.usageService ??
    new UsageService({
      store: new FileUsageStore({
        dataDir: path.resolve(config.dataDir),
        writeQueue: writeQueues.factLogs,
      }),
      pricingStore: new FilePricingStore({
        dataDir: path.resolve(config.dataDir),
        writeQueue: writeQueues.factLogs,
      }),
    });
  const budgetService =
    options.budgetService ??
    new BudgetService({
      configStore: new FileBudgetConfigStore({
        dataDir: config.dataDir,
        writeQueue: writeQueues.factLogs,
      }),
      ledgerStore: new FileBudgetLedgerStore({
        dataDir: config.dataDir,
        writeQueue: writeQueues.factLogs,
      }),
      pricingLoader: () => usageService.getPricing(),
      ...(now ? { now } : {}),
    });
  const cognitionSettings = loadCognitionSettings(config.dataDir);
  const resolvedRoleRouting = resolveCognitionModelRouting({
    ...(providerConfig.model === undefined
      ? {}
      : { defaultModel: providerConfig.model }),
    file: cognitionSettings,
  });
  const explicitRoleRouting: Partial<
    Record<"chat" | "lightweight" | "reasoning" | "vision", string>
  > = {};
  for (const role of ["chat", "lightweight", "reasoning", "vision"] as const) {
    const candidate = resolvedRoleRouting[role];
    if (candidate !== undefined && candidate !== providerConfig.model) {
      explicitRoleRouting[role] = candidate;
    }
  }
  // 所有模型调用统一经过认知分级与预算网关：完成 L0–L4 识别、暂停态拦截、
  // 请求前原子额度预留、真实/保守结算与用量明细落盘。
  const cognitionGateway =
    options.cognitionGateway ??
    new CognitionGatewayService({
      provider: options.provider ?? createConfiguredProvider(providerConfig),
      ...(providerConfig.model === undefined
        ? {}
        : { defaultModel: providerConfig.model }),
      configuredRoles: explicitRoleRouting,
      saveRouting: async (roles) => {
        await saveCognitionSettings(config.dataDir, { roles });
      },
      budgetService,
      usageRecorder: usageService,
      isPaused: () => executionControlService.isPaused(),
      ...(now ? { now } : {}),
    });
  const provider: Provider = cognitionGateway;

  // 2. 长期记忆、外发脱敏嵌入、近似查重与命令执行。
  const memory = assembleMemorySystem({
    dataDir: config.dataDir,
    writeQueues,
    options,
    now,
  });
  const runtimeCommandService = new RuntimeCommandService({
    modeTaskService,
    memoryService: memory.memoryService,
    runLogger,
    ...(now ? { now } : {}),
  });

  // 3. 外部工具、执行者发现/调用端口与能力视图。
  const tooling = assembleToolingAndCapabilities({
    config,
    toolPaths,
    writeQueues,
    provider,
    options,
    now,
  });
  // web-explorer 仅做同步配置解析与延迟加载组装（零网络、零磁盘写入）。
  let currentWebExplorerConfig = validateWebExplorerConfig(
    options.webExplorerConfig ??
      loadWebExplorerConfig({
        file: loadWebExplorerSettings(config.dataDir),
        defaultCacheDir: toolPaths.webExplorerCacheDir,
      }),
  );
  let currentWebExplorerPort: WebExplorerPort =
    options.webExplorerPort ??
    new WebExplorerAdapter({
      libPath: toolPaths.webExplorerLib,
      config: currentWebExplorerConfig,
    });
  const webExplorerService =
    options.webExplorerService ??
    new WebExplorerService({
      port: currentWebExplorerPort,
      config: currentWebExplorerConfig,
      executionControl: executionControlService,
      cognitionGateway,
      getConfigSnapshot: () =>
        buildWebExplorerConfigSnapshot({
          file: loadWebExplorerSettings(config.dataDir),
          effective: currentWebExplorerConfig,
          searchConfigured: currentWebExplorerPort.isSearchConfigured(),
          searchProvider: currentWebExplorerPort.getSearchProviderName(),
        }),
      applyConfigUpdate: async (patch) => {
        const currentFile = loadWebExplorerSettings(config.dataDir);
        const nextFile = mergeWebExplorerSettingsPatch(currentFile, patch);
        // 先校验再落盘，避免非法配置污染 config.json。
        const nextConfig = validateWebExplorerConfig(
          loadWebExplorerConfig({
            file: nextFile,
            defaultCacheDir: toolPaths.webExplorerCacheDir,
          }),
        );
        const persisted = await saveWebExplorerSettings(
          config.dataDir,
          nextFile,
        );
        const nextPort =
          options.webExplorerPort ??
          new WebExplorerAdapter({
            libPath: toolPaths.webExplorerLib,
            config: nextConfig,
          });
        currentWebExplorerConfig = nextConfig;
        currentWebExplorerPort = nextPort;
        return {
          config: nextConfig,
          port: nextPort,
          snapshot: buildWebExplorerConfigSnapshot({
            file: persisted,
            effective: nextConfig,
            searchConfigured: nextPort.isSearchConfigured(),
            searchProvider: nextPort.getSearchProviderName(),
          }),
        };
      },
    });

  // 4. 人格、对话上下文、记忆抽取、活动摘要、主动关心、自主生活引擎与主对话循环。
  const expressionRouter =
    options.expressionRouter ??
    new ExpressionRouterService({
      ...(now ? { now } : {}),
    });
  expressionRouter.registerChannel({
    id: "system",
    probe: () => ({ availability: "online" }),
  });

  let multimodalServiceRef: MultimodalBodyService | undefined;
  let desktopObserverServiceRef: DesktopObserverService | undefined;
  let desktopOperatorServiceRef: DesktopOperatorService | undefined;
  let qqWindowBridgeServiceRef: QqWindowBridgeService | undefined;
  const companion = assembleCompanionSystem({
    dataDir: config.dataDir,
    writeQueues,
    provider,
    providerConfig,
    getMultimodalService: () => multimodalServiceRef,
    getDesktopObserverService: () => desktopObserverServiceRef,
    getDesktopOperatorService: () => desktopOperatorServiceRef,
    getQqWindowBridgeService: () => qqWindowBridgeServiceRef,
    cognitionGateway,
    executionControlService,
    expressionRouter,
    sessionStore,
    sessionService,
    runLogger,
    modeTaskService,
    runtimeCommandService,
    memory,
    insightSource: tooling.insightSource,
    activityCollector: tooling.activityCollector,
    webExplorerService,
    options,
    now,
  });

  // 急停与恢复联动：任意入口（CLI / QQ / 主界面）急停都会冻结个体活跃计时并中止在途自主活动。
  executionControlService.registerStopHandler((reason) =>
    companion.lifeEngine.onRuntimePause(reason),
  );
  executionControlService.onChange((status) => {
    if (status.paused) {
      void companion.individualService.onRuntimePause().catch(() => undefined);
    } else {
      void companion.individualService.onRuntimeResume().catch(() => undefined);
      void companion.lifeEngine.onRuntimeResume().catch(() => undefined);
    }
  });

  // 5. 风控、急停、桌面任务、审批、管家派活与目录自动派单。
  const multimodalService =
    options.multimodalService ??
    new MultimodalBodyService({
      store:
        options.multimodalStore ??
        new FileMultimodalStore({
          dataDir: config.dataDir,
          writeQueue: writeQueues.multimodal,
        }),
      homeRoot: path.join(config.dataDir, "home"),
      cognitionGateway,
      experienceService: memory.experienceService,
      hostActionExecutor: tooling.hostActionExecutor,
      resolveAppLaunch: (name) => resolveAppLaunch(tooling.softwareScanner, name),
      executionControl: executionControlService,
      ...(options.speechRecognizer === undefined
        ? {}
        : { speechRecognizer: options.speechRecognizer }),
      speechSynthesizer:
        options.speechSynthesizer ?? new WindowsLocalTtsAdapter(),
      ...(now ? { now } : {}),
    });
  multimodalServiceRef = multimodalService;

  const desktopObserverPort =
    options.desktopObserverPort ??
    new DesktopObserverAdapter({
      libPath: toolPaths.desktopObserverLib,
      outputDir: toolPaths.desktopObserverCacheDir,
      ...(toolPaths.desktopObserverHelperExe === undefined
        ? {}
        : { helperPath: toolPaths.desktopObserverHelperExe }),
    });
  const desktopObserverStore =
    options.desktopObserverStore ??
    new FileDesktopObserverStore({
      dataDir: config.dataDir,
      writeQueue: writeQueues.multimodal,
    });
  const desktopObserverService =
    options.desktopObserverService ??
    new DesktopObserverService({
      port: desktopObserverPort,
      store: desktopObserverStore,
      cacheDir: toolPaths.desktopObserverCacheDir,
      cognitionGateway,
      executionControl: executionControlService,
      experienceService: memory.experienceService,
      onAmbientNotice: (notice) =>
        companion.lifeEngine.tryDeliverAmbientNotice(notice),
      ...(now ? { now } : {}),
    });
  desktopObserverServiceRef = desktopObserverService;

  // 急停与恢复联动桌面感知轮询（默认 pollingEnabled=false，恢复时不会凭空启动定时器）
  executionControlService.registerStopHandler(async () => {
    desktopObserverService.stopPolling();
    return 0;
  });
  executionControlService.onChange((status) => {
    if (status.paused) {
      desktopObserverService.stopPolling();
    } else {
      void desktopObserverService.startPolling().catch(() => undefined);
    }
  });

  const execution = assembleSafetyAndExecution({
    dataDir: config.dataDir,
    writeQueues,
    provider,
    runLogger,
    tooling,
    usageService,
    executionControlService,
    proactiveDelivery: companion.proactiveDelivery,
    taskNotifier: companion.taskNotifier,
    onWatchChange: emitWatchChange,
    options,
    now,
  });

  // 受控 GUI 操作（模块 4B）：默认全局关闭、与只读绑定解耦，接入统一审批与急停门禁。
  const desktopOperatorPort =
    options.desktopOperatorPort ??
    new DesktopOperatorAdapter({
      libPath: toolPaths.desktopOperatorLib,
      maxTextLength: MAX_GUI_MAX_TEXT_LENGTH,
      ...(toolPaths.desktopOperatorHelperExe === undefined
        ? {}
        : { helperPath: toolPaths.desktopOperatorHelperExe }),
    });
  const desktopOperatorStore =
    options.desktopOperatorStore ??
    new FileDesktopOperatorStore({
      dataDir: config.dataDir,
      writeQueue: writeQueues.multimodal,
    });
  const desktopOperatorService =
    options.desktopOperatorService ??
    new DesktopOperatorService({
      port: desktopOperatorPort,
      store: desktopOperatorStore,
      approvalService: execution.approvalService,
      executionControl: executionControlService,
      observerPort: desktopObserverPort,
      ...(now ? { now } : {}),
    });
  desktopOperatorServiceRef = desktopOperatorService;

  // QQ 窗口受控私聊桥接（模块 2A）：复用只读观察与受控操作端口、共享全局 GUI 写锁。
  const qqWindowBridgeStore =
    options.qqWindowBridgeStore ??
    new FileQqWindowBridgeStore({
      dataDir: config.dataDir,
      writeQueue: writeQueues.multimodal,
    });
  const qqWindowBridgeService =
    options.qqWindowBridgeService ??
    new QqWindowBridgeService({
      observerPort: desktopObserverPort,
      operatorPort: desktopOperatorPort,
      store: qqWindowBridgeStore,
      cacheDir: path.join(toolPaths.desktopObserverCacheDir, "qq-window-bridge"),
      cognitionGateway,
      getRuntimeService: () => companion.runtimeService,
      sessionService,
      executionControl: executionControlService,
      approvalService: execution.approvalService,
      experienceService: memory.experienceService,
      withGlobalWriteLock: (task) =>
        desktopOperatorService.runWithGlobalWriteLock(task),
      ...(now ? { now } : {}),
    });
  qqWindowBridgeServiceRef = qqWindowBridgeService;
  executionControlService.onChange((status) => {
    if (status.paused) {
      qqWindowBridgeService.stopPolling();
    } else {
      void qqWindowBridgeService.startPolling().catch(() => undefined);
    }
  });

  // 6. 首次引导、备份恢复、启动自检、一键诊断包与 JSONL 容量巡检。
  const operations = assembleOperationsServices({
    config,
    writeQueues,
    providerConfig,
    sessionStore,
    agentsService: tooling.agentsService,
    proactiveDelivery: companion.proactiveDelivery,
    options,
    now,
  });

  // 7. 对外稳定门面（SDK / UI 复用）。
  const facade = new RuntimeFacade({
    runtimeService: companion.runtimeService,
    sessionService,
    memoryService: memory.memoryService,
    memoryRanker: memory.memoryRanker,
    memoryRetriever: memory.memoryRetriever,
    modeTaskService,
    runtimeCommandService,
    runLogger,
    providerConfig,
    stewardService: execution.stewardService,
    individualService: companion.individualService,
  });

  return {
    config,
    toolPaths,
    provider,
    providerConfig,
    usageService,
    budgetService,
    cognitionGateway,
    sessionStore,
    sessionService,
    runtimeStateStore,
    memoryStore: memory.memoryStore,
    memoryService: memory.memoryService,
    memoryWriter: memory.memoryWriter,
    experienceService: memory.experienceService,
    memoryCapture: companion.memoryCapture,
    personaService: companion.personaService,
    individualService: companion.individualService,
    lifeEngine: companion.lifeEngine,
    expressionRouter,
    growthService: companion.growthService,
    relationshipService: companion.relationshipService,
    environmentService: companion.environmentService,
    multimodalService,
    desktopObserverService,
    desktopOperatorService,
    qqWindowBridgeService,
    conversationContext: companion.conversationContext,
    activityContext: companion.activityContext,
    proactiveService: companion.proactiveService,
    embeddingConfigError: memory.embeddingConfigError,
    memoryRanker: memory.memoryRanker,
    memoryRetriever: memory.memoryRetriever,
    embeddingConfig: memory.embeddingConfig,
    runLogger,
    modeTaskService,
    runtimeCommandService,
    runtimeService: companion.runtimeService,
    stewardService: execution.stewardService,
    activityCollector: tooling.activityCollector,
    insightSource: tooling.insightSource,
    agentScanner: tooling.agentScanner,
    agentsService: tooling.agentsService,
    capabilitiesService: tooling.capabilitiesService,
    agentRoleStore: tooling.agentRoleStore,
    taskAnalyzer: tooling.taskAnalyzer,
    messageIntentClassifier: tooling.messageIntentClassifier,
    softwareScanner: tooling.softwareScanner,
    hostActionExecutor: tooling.hostActionExecutor,
    get webExplorerConfig() {
      return currentWebExplorerConfig;
    },
    webExplorerService,
    chatWebResearchService: companion.chatWebResearchService,
    dispatchService: execution.dispatchService,
    watchService: execution.watchService,
    taskNotifier: companion.taskNotifier,
    approvalService: execution.approvalService,
    executionControlService: execution.executionControlService,
    onboardingService: operations.onboardingService,
    dataManagementService: operations.dataManagementService,
    selfCheckService: operations.selfCheckService,
    diagnosticsService: operations.diagnosticsService,
    storageHealthService: operations.storageHealthService,
    onSessionChange: (listener) => {
      sessionChangeListeners.add(listener);
      return () => {
        sessionChangeListeners.delete(listener);
      };
    },
    onWatchChange: (listener) => {
      watchChangeListeners.add(listener);
      return () => {
        watchChangeListeners.delete(listener);
      };
    },
    notifyWatchChange: emitWatchChange,
    controlAudit,
    controlPlane,
    facade,
  };
}

/** 组装持久化记忆、外发脱敏嵌入、近似度查重与混合检索。 */
function assembleMemorySystem(input: {
  readonly dataDir: string;
  readonly writeQueues: RuntimeWriteQueues;
  readonly options: CreateRuntimeOptions;
  readonly now: (() => string) | undefined;
}) {
  const { dataDir, writeQueues, options, now } = input;
  const memoryStore =
    options.memoryStore ??
    new FileMemoryStore({
      dataDir,
      writeQueue: writeQueues.memory,
    });
  const memoryService = new MemoryService({
    memoryStore,
    ...(now ? { now } : {}),
  });
  // 语义检索是默认排序器：配置缺失时不让启动失败，但把可操作错误暴露出来，
  // 同时退回主题词排序，保证聊天与记忆仍然可用。
  // 外发远程嵌入前统一经过脱敏钩子，同时供向量排序与写入近似度检测复用。
  const redactBeforeEmbed =
    options.redactBeforeEmbed ?? redactMemoryTextForEmbedding;
  const embedding = resolveEmbeddingConfig(options.embeddingConfig);
  const embeddingConfig = embedding.config;
  const embeddingConfigError = embedding.error;
  const embeddingProvider = createEmbeddingProvider(
    embeddingConfig,
    redactBeforeEmbed,
  );
  const experienceScoreAdjuster = createExperienceScoreAdjuster();
  const fileEmbeddingCache = embeddingProvider
    ? new FileEmbeddingCache({
        dataDir,
        writeQueue: writeQueues.memory,
      })
    : undefined;
  const memoryWriter = new MemoryWriter({
    memoryService,
    scopeKey: getExperienceScopeKey,
    resolveTopicConflict: createExperienceTopicConflictResolver(now),
    nearDuplicate: options.memoryNearDuplicate ?? {
      enabled: true,
      strategy: "merge",
      canEmbedCandidate: (candidate) => !isLocalOnlyMemory(candidate),
      canEmbedMemory: (memory) => !isLocalOnlyMemory(memory),
      ...(embeddingProvider === undefined
        ? {}
        : { embedding: embeddingProvider }),
    },
    ...(now ? { now } : {}),
  });
  const rankerBundle = createMemoryRanker(
    embeddingProvider,
    fileEmbeddingCache,
    redactBeforeEmbed,
    experienceScoreAdjuster,
    now,
  );
  const memoryRanker = options.memoryRanker ?? rankerBundle.ranker;
  const fallbackRanker = new TopicMemoryRanker({
    excludeMemory: isLocalOnlyMemory,
    scoreAdjuster: experienceScoreAdjuster,
    ...(now ? { now } : {}),
  });
  const memoryRetriever =
    options.memoryRetriever ??
    new MemoryRetriever({
      memoryStore,
      ranker: memoryRanker,
      fallbackRanker,
      excludeMemory: isLocalOnlyMemory,
      ...(now ? { now } : {}),
    });
  const experienceService = new ExperienceService({
    memoryService,
    memoryWriter,
    ...(fileEmbeddingCache === undefined
      ? {}
      : { embeddingCache: fileEmbeddingCache }),
    ...(rankerBundle.embeddingRanker === undefined
      ? {}
      : {
          invalidateEmbedding: (memoryId: string) =>
            rankerBundle.embeddingRanker?.invalidate(memoryId),
        }),
    ...(now ? { now } : {}),
  });

  return {
    memoryStore,
    memoryService,
    memoryWriter,
    experienceService,
    memoryRanker,
    memoryRetriever,
    embeddingConfig,
    embeddingConfigError,
  };
}

/** 组装外部工具适配器、agent/软件检测与能力边界视图。 */
function assembleToolingAndCapabilities(input: {
  readonly config: RuntimeConfig;
  readonly toolPaths: ToolPaths;
  readonly writeQueues: RuntimeWriteQueues;
  readonly provider: Provider;
  readonly options: CreateRuntimeOptions;
  readonly now: (() => string) | undefined;
}) {
  const { config, toolPaths, writeQueues, provider, options, now } = input;
  // 私有安装目录只追加到 Kotana 自己启动的子进程 PATH，不修改系统全局 PATH。
  const privateAgentsBin = path.join(
    config.installDir,
    "tools",
    "agents",
    "node_modules",
    ".bin",
  );
  const runtimePathEnv = prependPath(process.env, [privateAgentsBin]);
  // 采集与分析都是「用到才动」的组件：这里只组装，不启动进程、不读数据库。
  const activityCollector =
    options.activityCollector ??
    new CollectorProcess({
      exePath: toolPaths.collectorExe,
      collectorDataDir: toolPaths.collectorDataDir,
    });
  const insightSource =
    options.insightSource ??
    new ButlerInsight({
      libPath: toolPaths.butlerLib,
      collectorPath: toolPaths.collectorExe,
      collectorDataDir: toolPaths.collectorDataDir,
    });
  // 正式环境必须显式走 <installDir>/tools/<tool>/src/main.ts，避免 Node 24 拒绝在
  // node_modules/ 下剥离 .ts 类型；开发环境或未打包副本存在时也优先使用该入口。
  const useAgentScannerEntry =
    config.environment === "production" ||
    Boolean(process.env.KOTANA_AGENT_SCANNER_ENTRY?.trim()) ||
    existsSync(toolPaths.agentScannerEntry);
  // agentScanner 同时实现只读发现/巡检（AgentDiscoveryPort）与非 dsh 真实调用（AgentInvocationPort）。
  const agentScanner =
    options.agentScanner ??
    new AgentScanner({
      ...(useAgentScannerEntry ? { entryPath: toolPaths.agentScannerEntry } : {}),
      pathPrepend: [privateAgentsBin],
    });
  const agentRoleStore =
    options.agentRoleStore ??
    new FileAgentRoleStore({
      dataDir: config.dataDir,
      writeQueue: writeQueues.runtimeState,
    });
  const taskAnalyzer = options.taskAnalyzer ?? new TaskAnalyzer();
  // 分流器与聊天共用同一个 Provider：输入先判聊天还是任务，再决定是否派活。
  const messageIntentClassifier =
    options.messageIntentClassifier ??
    new ModelMessageIntentClassifier({
      provider,
      ...(now ? { now } : {}),
    });
  // 软件清单独立于 agent 清单：前者回答“派出去的活能用什么工具”，
  // 后者回答“活派给谁”。两者都只在需要时工作。
  const useSoftwareScannerEntry =
    config.environment === "production" ||
    Boolean(process.env.KOTANA_SOFTWARE_SCANNER_ENTRY?.trim()) ||
    existsSync(toolPaths.softwareScannerEntry);
  const softwareScanner =
    options.softwareScanner ??
    new SoftwareScanner({
      ...(useSoftwareScannerEntry
        ? { entryPath: toolPaths.softwareScannerEntry }
        : {}),
      registeredExecutors: ["windows-shell", "browser"],
    });
  // Agents 页与能力分工共用同一份扫描结果；能力视图不再另写状态判断。
  const agentsService =
    options.agentsService ??
    new AgentsService({
      dataDir: config.dataDir,
      installDir: config.installDir,
      scanner: agentScanner,
    });
  const capabilitiesService = new CapabilitiesService({
    agents: agentsService,
    roles: agentRoleStore,
    software: softwareScanner,
  });
  // 宿主机动作是独立工具：Kotana 只下发结构化动作，不在进程内启动 GUI。
  const hostActionExecutor =
    options.hostActionExecutor ??
    new HostActionsToolExecutor({ entryPath: toolPaths.hostActionsEntry });

  return {
    runtimePathEnv,
    activityCollector,
    insightSource,
    agentScanner,
    agentRoleStore,
    taskAnalyzer,
    messageIntentClassifier,
    softwareScanner,
    agentsService,
    capabilitiesService,
    hostActionExecutor,
  };
}

/** 组装陪伴人格、对话上下文、记忆抽取、活动上下文、主动关心与主对话循环。 */
function assembleCompanionSystem(input: {
  readonly dataDir: string;
  readonly writeQueues: RuntimeWriteQueues;
  readonly provider: Provider;
  readonly providerConfig: ProviderConfig;
  readonly getMultimodalService: () => MultimodalBodyService | undefined;
  readonly getDesktopObserverService: () => DesktopObserverService | undefined;
  readonly getDesktopOperatorService: () => DesktopOperatorService | undefined;
  readonly getQqWindowBridgeService: () => QqWindowBridgeService | undefined;
  readonly cognitionGateway: CognitionGateway;
  readonly executionControlService: ExecutionControlService;
  readonly expressionRouter: ExpressionRouterService;
  readonly sessionStore: SessionStore;
  readonly sessionService: SessionService;
  readonly runLogger: RunLogger;
  readonly modeTaskService: ModeTaskService;
  readonly runtimeCommandService: RuntimeCommandService;
  readonly memory: ReturnType<typeof assembleMemorySystem>;
  readonly insightSource: InsightSource;
  readonly activityCollector: ActivityCollector;
  readonly webExplorerService: WebExplorerService;
  readonly options: CreateRuntimeOptions;
  readonly now: (() => string) | undefined;
}) {
  const {
    dataDir,
    writeQueues,
    provider,
    providerConfig,
    getMultimodalService,
    getDesktopObserverService,
    getDesktopOperatorService,
    getQqWindowBridgeService,
    cognitionGateway,
    executionControlService,
    expressionRouter,
    sessionStore,
    sessionService,
    runLogger,
    modeTaskService,
    runtimeCommandService,
    memory,
    insightSource,
    activityCollector,
    webExplorerService,
    options,
    now,
  } = input;

  const legacyPersonaStore = new FilePersonaStore({
    dataDir,
    writeQueue: writeQueues.individual,
  });
  const individualService =
    options.individualService ??
    new IndividualService({
      stateStore:
        options.individualStateStore ??
        new FileIndividualStateStore({
          dataDir,
          writeQueue: writeQueues.individual,
        }),
      auditStore:
        options.personalityAuditStore ??
        new FilePersonalityAuditStore({
          dataDir,
          writeQueue: writeQueues.individual,
        }),
      legacyPersonaLoader: () => legacyPersonaStore.loadRaw(),
      memoryService: memory.memoryService,
      ...(now ? { now } : {}),
    });
  const useCustomPersona = options.personaService !== undefined;
  const personaService =
    options.personaService ??
    (new IndividualBackedPersonaService(
      individualService,
    ) as unknown as PersonaService);
  const conversationContext =
    options.conversationContext ??
    new ConversationContextService(now ? { now } : {});
  const conversationSummarizer =
    options.conversationSummarizer ??
    new ProviderConversationSummarizer({
      provider,
      ...(now ? { now } : {}),
    });
  const memoryCapture =
    options.memoryCapture ??
    new MemoryCaptureService({
      extractor: new ModelMemoryExtractor({
        provider,
        ...(now ? { now } : {}),
      }),
      writer: memory.memoryWriter,
    });
  const activityContext =
    options.activityContext ??
    new ActivityContextService({
      insightSource,
      memoryWriter: memory.memoryWriter,
      memoryService: memory.memoryService,
      ...(now ? { now: () => Date.parse(now()) } : {}),
    });
  const proactiveActivityStore = new FileProactiveActivityStore({
    dataDir,
    writeQueue: writeQueues.proactive,
  });
  const proactiveDelivery = new ProactiveDeliveryService({
    channels: options.proactiveChannels ?? [new SystemNotificationChannel()],
    activityStore: proactiveActivityStore,
    ...(now ? { now } : {}),
  });
  const lifeStore = new FileLifeStore({
    dataDir,
    writeQueue: writeQueues.life,
  });
  const homeSpace = new FileHomeSpace({
    dataDir,
    writeQueue: writeQueues.life,
  });
  const relationshipService =
    options.relationshipService ??
    new RelationshipService({
      store:
        options.relationshipStore ??
        new FileRelationshipStore({
          dataDir,
          writeQueue: writeQueues.relations,
        }),
      executionControl: executionControlService,
      experienceService: memory.experienceService,
      individualReader: individualService,
      ...(now ? { now } : {}),
    });
  let lifeEngineRef: LifeEngineService | undefined;
  const environmentService =
    options.environmentService ??
    new EnvironmentAwarenessService({
      store:
        options.environmentStore ??
        new FileEnvironmentStore({
          dataDir,
          writeQueue: writeQueues.environment,
        }),
      activityCollector,
      activityContext,
      lifeSnapshotReader: async () => {
        if (!lifeEngineRef) {
          return {
            attentionFocus: "idle_background",
            activeActivityKind: null,
            recentCompletedCount: 0,
            recentSummaries: [],
          };
        }
        const [snap, recent] = await Promise.all([
          lifeEngineRef.getSnapshot(),
          lifeEngineRef.listActivities({ limit: 5 }),
        ]);
        const completed = recent.filter((item) => item.status === "completed");
        return {
          attentionFocus: snap.state.attention.focus,
          activeActivityKind: snap.state.attention.activityKind ?? null,
          recentCompletedCount: completed.length,
          recentSummaries: completed.slice(-3).map((item) => item.summary),
        };
      },
      ...(now ? { now } : {}),
    });
  const lifeEngine =
    options.lifeEngine ??
    new LifeEngineService({
      lifeStore,
      homeSpace,
      cognitionGateway,
      experienceService: memory.experienceService,
      memoryService: memory.memoryService,
      individualReader: individualService,
      executionControl: executionControlService,
      proactiveDelivery,
      webExplorerService,
      onStateChanged: (state) => {
        expressionRouter.syncLifeStateToPet(state, {
          paused: executionControlService.isPaused(),
        });
      },
      socialOutreachGate: {
        evaluateOwnerShare: async (nowIso) => {
          const verdict = await relationshipService.evaluateOwnerAmbientOutreachGate({
            nowIso,
            manual: false,
          });
          return {
            allowed: verdict.allowed,
            ...(verdict.reason ? { reason: verdict.reason } : {}),
          };
        },
        recordOwnerShareSent: (nowIso, summary) =>
          relationshipService.recordOwnerProactiveSent({
            channel: "local",
            nowIso,
            summary,
          }),
      },
      environmentObserver: {
        getDecisionHint: () => environmentService.getDecisionHint(),
        onShareDeferredForFocus: (summary) =>
          environmentService.recordShareDeferredForFocus(summary),
      },
      ...(now ? { now } : {}),
    });
  lifeEngineRef = lifeEngine;
  const growthService =
    options.growthService ??
    new GrowthReflectionService({
      growthStore: new FileGrowthStore({
        dataDir,
        writeQueue: writeQueues.life,
      }),
      homeSpace,
      lifeStore,
      cognitionGateway,
      experienceService: memory.experienceService,
      memoryService: memory.memoryService,
      individualService,
      executionControl: executionControlService,
      ...(now ? { now } : {}),
    });
  const chatWebResearchService =
    options.chatWebResearchService ??
    new ChatWebResearchService({
      webExplorerService,
      listLocalOnlyMemories: async () =>
        (await memory.memoryService.list({ status: "active" })).filter(
          isLocalOnlyMemory,
        ),
      ...(now ? { now } : {}),
    });
  const chatGuiProposalService = new ChatGuiProposalService({
    getDesktopOperatorService,
    ...(now ? { now } : {}),
  });
  const chatQqSendProposalService = new ChatQqSendProposalService({
    getQqWindowBridgeService,
    ...(now ? { now } : {}),
  });
  const runtimeService = new RuntimeService({
    sessionStore,
    sessionService,
    provider,
    runLogger,
    runtimeStateReader: modeTaskService,
    runtimeCommandService,
    memoryStore: memory.memoryStore,
    memoryRanker: memory.memoryRanker,
    memoryRetriever: memory.memoryRetriever,
    promptAssembler: options.promptAssembler ?? new LocalPromptAssembler(),
    personaService,
    ...(useCustomPersona ? {} : { individualReader: individualService }),
    lifeObserver: {
      onUserInteractionStart: () => lifeEngine.beginUserInteraction(),
      onUserInteractionEnd: (outcome) => lifeEngine.endUserInteraction(outcome),
      getLifePromptContext: () => lifeEngine.getPromptContext(),
    },
    relationshipObserver: {
      getPromptContext: (personId) =>
        relationshipService.buildPromptContext(personId),
      getMemoryFilter: (personId) =>
        relationshipService.getMemoryFilter(personId),
      isExternalContact: async (personId) => {
        const profile = await relationshipService.getProfile(personId);
        return profile?.role === "contact";
      },
      onConversationCompleted: (turn) =>
        relationshipService.recordConversationTurn({
          personId: turn.personId,
          channel:
            turn.origin === "qq" || turn.origin === "cli" || turn.origin === "web"
              ? turn.origin
              : "local",
          userText: turn.userText,
          assistantText: turn.assistantText,
          evidenceId: turn.evidenceId,
          sessionId: turn.sessionId,
        }),
    },
    conversationContext,
    conversationSummarizer,
    memoryCapture,
    environmentObserver: {
      getPromptContext: () => environmentService.getPromptContext(),
    },
    desktopObserver: {
      getPromptContext: async () =>
        getDesktopObserverService()?.getPromptContext(),
    },
    guiProposalObserver: chatGuiProposalService,
    qqSendProposalObserver: chatQqSendProposalService,
    selfCapabilityObserver: {
      getPromptContext: async () => {
        const body = getMultimodalService();
        const desktop = getDesktopObserverService();
        const operator = getDesktopOperatorService();
        const qqwin = getQqWindowBridgeService();
        const [bodySettings, webStatus, desktopSnap, operatorSnap, qqwinSnap] =
          await Promise.all([
            body ? body.getSettings().catch(() => undefined) : Promise.resolve(undefined),
            webExplorerService.getStatus().catch(() => undefined),
            desktop ? desktop.getSnapshot().catch(() => undefined) : Promise.resolve(undefined),
            operator ? operator.getSnapshot().catch(() => undefined) : Promise.resolve(undefined),
            qqwin ? qqwin.getSnapshot().catch(() => undefined) : Promise.resolve(undefined),
          ]);
        const rootCount = bodySettings?.authorizedRoots.length ?? 0;
        const controlledBodySummary = bodySettings
          ? bodySettings.bodyEnabled
            ? `已开启（已开放 ${rootCount} 个目录）`
            : "默认关闭（可通过 /body 开启并开放目录）"
          : "未初始化";
        const searchReady = webStatus?.searchConfigured === true;
        const activeBindings =
          desktopSnap?.bindings.filter(
            (b) => b.enabled && b.health !== "binding_mismatch",
          ) ?? [];
        const desktopSenseLine =
          activeBindings.length > 0
            ? `按强绑定只读观察已授权桌面窗口（当前绑定：${activeBindings.map((b) => b.label).join("、")}；云端视觉精读${desktopSnap?.settings.visionOutboundEnabled ? "已开启" : "未开启"}）`
            : "支持显式强绑定后的只读桌面窗口观察（当前尚未绑定任何窗口，可通过 /desktop 或观测中心绑定）";
        const activeGuiGrants = filterChatProposableGrants(
          operatorSnap?.grants ?? [],
        );
        const chatProposalReady =
          operatorSnap?.settings.enabled === true &&
          operatorSnap.settings.allowChatProposals &&
          !operatorSnap.paused &&
          activeGuiGrants.length > 0;
        const qqSendReady =
          qqwinSnap !== undefined &&
          !qqwinSnap.paused &&
          qqwinSnap.settings.enabled &&
          qqwinSnap.binding !== null &&
          qqwinSnap.binding.enabled &&
          qqwinSnap.binding.health !== "binding_mismatch" &&
          qqwinSnap.binding.health !== "circuit_open" &&
          qqwinSnap.binding.allowedPeerTitles.length > 0;
        return {
          platform: process.platform === "win32" ? "Windows" : process.platform,
          onlineModelActive: providerConfig.provider !== "fake",
          controlledBodySummary,
          availableSenses: [
            "只读扫描本机已安装/可调用软件",
            "打开网页或启动可调用软件",
            "只读读取用户提供的网页链接",
            ...(searchReady ? ["联网关键词搜索实时公开信息"] : []),
            `读写个人空间（${path.join(dataDir, "home")}）`,
            "本地图片/音频解析与视觉理解",
            desktopSenseLine,
            ...(chatProposalReady
              ? [
                  `受控 T1/T2/T3 桌面操作提案（已开启，仅限已许可窗口及其允许动作：${activeGuiGrants.map((g) => g.label).join("、")}；全部操作必须先经人工审批，绝不自动执行）`,
                ]
              : []),
            ...(qqSendReady
              ? [
                  `受控 QQ 测试小号主动发消息提案（已开启，仅限精确白名单会话：${qqwinSnap!.binding!.allowedPeerTitles.join("、")}；必须先经人工审批，绝不直接发送）`,
                ]
              : []),
            "已移除官方 QQ 机器人通道；可通过 /relations 管理多维人际关系档案，普通桌面软件观察、受控操作与 QQ 窗口私聊桥接请使用 /desktop、/gui 与 /qqwin",
          ],
          missingCapabilities: [
            ...(searchReady
              ? []
              : ["联网关键词搜索（当前尚未配置搜索源，可直接读取用户提供的网页链接）"]),
            ...(chatProposalReady
              ? ["未经审批自动执行点击输入或提交、修改系统文件或系统核心设置、全屏盲抓未授权桌面窗口以及自动还原/激活窗口"]
              : ["全屏盲抓未授权桌面窗口、未经审批的模拟鼠标键盘点击输入，以及自动还原/激活窗口或接管未授权的个人 QQ/微信桌面客户端"]),
          ],
        };
      },
    },
    webResearchObserver: chatWebResearchService,
    activityContextProvider: () => activityContext.getDigest(),
    ...(now ? { now } : {}),
  });
  const proactiveService =
    options.proactiveService ??
    new ProactiveService({
      store: new FileProactiveSettingsStore({
        dataDir,
        writeQueue: writeQueues.proactive,
      }),
      model: new ProviderProactiveMessageModel(provider),
      delivery: proactiveDelivery,
      personaService,
      activityContext,
      activityStore: proactiveActivityStore,
      deliveryGuard: async ({ nowIso, manual }) => {
        const verdict = await relationshipService.evaluateOwnerAmbientOutreachGate({
          nowIso,
          manual,
        });
        return {
          allowed: verdict.allowed,
          ...(verdict.reason ? { reason: verdict.reason } : {}),
        };
      },
      onDelivered: (record) =>
        relationshipService.recordOwnerProactiveSent({
          channel: record.channel === "qq" ? "qq" : "local",
          nowIso: record.deliveredAt,
          summary: "主动关心已投递",
        }),
      ...(now ? { now: () => Date.parse(now()) } : {}),
    });
  // 任务终态只在这里生成一次事实，实际渠道由 companion-presence 选择。
  const taskNotifier = new TaskResultNotifier({
    delivery: proactiveDelivery,
  });

  return {
    personaService,
    individualService,
    lifeEngine,
    growthService,
    relationshipService,
    environmentService,
    conversationContext,
    memoryCapture,
    activityContext,
    chatWebResearchService,
    runtimeService,
    proactiveDelivery,
    proactiveService,
    taskNotifier,
  };
}

/** 组装风控审计、全局急停、桌面任务、统一审批、管家派活与目录自动派单。 */
function assembleSafetyAndExecution(input: {
  readonly dataDir: string;
  readonly writeQueues: RuntimeWriteQueues;
  readonly provider: Provider;
  readonly runLogger: RunLogger;
  readonly tooling: ReturnType<typeof assembleToolingAndCapabilities>;
  readonly usageService: UsageService;
  readonly executionControlService: ExecutionControlService;
  readonly proactiveDelivery: ProactiveDeliveryService;
  readonly taskNotifier: TaskResultNotifier;
  readonly onWatchChange: () => void;
  readonly options: CreateRuntimeOptions;
  readonly now: (() => string) | undefined;
}) {
  const {
    dataDir,
    writeQueues,
    provider,
    runLogger,
    tooling,
    usageService,
    executionControlService,
    proactiveDelivery,
    taskNotifier,
    onWatchChange,
    options,
    now,
  } = input;

  // 风险策略阻断的事实单独审计；与派活记录分开，避免被当成失败任务。
  const blockedActionAudit = new FileBlockedActionAudit({
    dataDir,
    writeQueue: writeQueues.factLogs,
  });
  // 词表规则之外，再对可能产生副作用的输入做一次保守的模型风险分类。
  // 分类失败、超时或输出无效时退回词表结果，不会因此放行规则拦下的动作。
  const riskAssessment = new RiskAssessmentService({
    classifier: new ModelRiskClassifier({
      provider,
      ...(now ? { now } : {}),
    }),
    audit: blockedActionAudit,
    ...(now ? { now } : {}),
  });
  // 管家只负责派活和验收；工作目录显式给出，避免下属跑到别的地方。
  // dsh 用自己的流式执行器；Claude Code、Antigravity、豆包通过 agentScanner 的
  // 调用端口（AgentInvocationPort）执行真实调用；未注册的执行者不会静默回退到 dsh。
  const agentExecutor =
    options.agentExecutor ??
    new DshHeadlessExecutor({ env: tooling.runtimePathEnv });
  const agentCliExecutor = new AgentCliExecutor({
    invoker: tooling.agentScanner,
  });
  const executors: Record<string, AgentExecutor> = {
    dsh: agentExecutor,
    ...(options.agentExecutor === undefined
      ? {
          claude: agentCliExecutor,
          antigravity: agentCliExecutor,
          doubao: agentCliExecutor,
        }
      : {}),
  };
  const stewardService = new StewardService({
    executor: agentExecutor,
    executors,
    cwd: options.stewardWorkDir ?? process.cwd(),
    ...(now ? { now } : {}),
  });
  const dispatchRecordStore =
    options.dispatchRecordStore ??
    new FileDispatchRecordStore({
      dataDir,
      writeQueue: writeQueues.factLogs,
    });
  // 审批审计与其它事实日志共用 factLogs 域写入队列；pending 本身只在进程内等待。
  const approvalService =
    options.approvalService ??
    new ApprovalService({
      store:
        options.approvalStore ??
        new FileApprovalStore({
          dataDir,
          writeQueue: writeQueues.factLogs,
        }),
      ...(now ? { now } : {}),
    });
  const dispatchService = new DispatchService({
    hostActions: tooling.hostActionExecutor,
    steward: stewardService,
    journal: dispatchRecordStore,
    cwd: options.stewardWorkDir ?? process.cwd(),
    prepareAgentJob: (text, notify, prepOptions) =>
      prepareDispatch(
        {
          taskAnalyzer: tooling.taskAnalyzer,
          agentScanner: tooling.agentScanner,
          agentRoleStore: tooling.agentRoleStore,
          softwareScanner: tooling.softwareScanner,
        },
        text,
        notify,
        prepOptions,
      ),
    resolveAppLaunch: (name) => resolveAppLaunch(tooling.softwareScanner, name),
    blockedAudit: blockedActionAudit,
    riskAssessment,
    control: executionControlService,
    // 派活终态单独记一条用量，和模型调用分开聚合。
    recordDispatchUsage: (recordInput) =>
      usageService.recordDispatch(recordInput).then(() => undefined),
    notifyTerminal: (notifyInput) => {
      void taskNotifier.notify(notifyInput);
    },
    ...(now ? { now } : {}),
  });
  // 目录监听只负责发现与去重；自动派活复用上面的 DispatchService，
  // 因此风险判定、能力路由、执行与验收与手动派活完全一致。
  const watchService =
    options.watchService ??
    new WatchService({
      settingsStore: new FileWatchSettingsStore({
        dataDir,
        writeQueue: writeQueues.factLogs,
      }),
      recordStore: new FileWatchRecordStore({
        dataDir,
        writeQueue: writeQueues.factLogs,
      }),
      stateStore: new FileWatchStateStore({
        dataDir,
        writeQueue: writeQueues.factLogs,
      }),
      fileSystem: new NodeWatchFileSystem(),
      baseDir: dataDir,
      ...(now ? { now } : {}),
      dispatcher: {
        dispatch: async ({ text }) => {
          try {
            return toWatchResult(
              await dispatchService.run(text, {
                channel: "system",
                notify: () => undefined,
              }),
            );
          } catch (error) {
            // 急停等进入执行前就被拒绝的情况：明确拒绝，不假装成执行失败。
            if (error instanceof ExecutionPausedError) {
              return { status: "rejected", error: error.message };
            }

            return {
              status: "failed",
              error: error instanceof Error ? error.message : String(error),
            };
          } finally {
            onWatchChange();
          }
        },
      },
      notifier: {
        notify: async (text) => {
          await proactiveDelivery.deliver(text);
        },
      },
      onError: (error) => {
        // 单条规则或单个文件的错误不能影响其它规则；写入运行日志便于排查。
        process.stderr.write(
          `[watch] ${error instanceof Error ? error.message : String(error)}\n`,
        );
      },
    });

  return {
    executionControlService,
    stewardService,
    approvalService,
    dispatchService,
    watchService,
  };
}

/** 组装首次使用引导、数据备份与清理、启动自检和一键诊断包服务。 */
function assembleOperationsServices(input: {
  readonly config: RuntimeConfig;
  readonly writeQueues: RuntimeWriteQueues;
  readonly providerConfig: ProviderConfig;
  readonly sessionStore: SessionStore;
  readonly agentsService: AgentsService;
  readonly proactiveDelivery: ProactiveDeliveryService;
  readonly options: CreateRuntimeOptions;
  readonly now: (() => string) | undefined;
}) {
  const {
    config,
    writeQueues,
    providerConfig,
    sessionStore,
    agentsService,
    proactiveDelivery,
    options,
    now,
  } = input;

  // 首次使用引导只保存「跳过/关闭」偏好；Provider 与第一句都由真实状态判断。
  // agent 步骤不在 Runtime 首屏扫描：由主界面复用 Agents 页的扫描结果。
  const onboardingService =
    options.onboardingService ??
    new OnboardingService({
      store: new FileOnboardingStateStore({
        dataDir: config.dataDir,
        writeQueue: writeQueues.runtimeState,
      }),
      providerConfigured: () =>
        providerConfig.provider === "fake" ||
        Boolean(providerConfig.apiKey?.trim()),
      firstChatDone: async () => {
        const hasBothRoles = (session: {
          readonly messages: readonly { readonly role: string }[];
        }): boolean =>
          session.messages.some((message) => message.role === "user") &&
          session.messages.some((message) => message.role === "assistant");
        // 优先直读固定 ID 伴侣会话，避免首屏探测被无关历史会话文件阻塞或拖垮。
        const companion = await sessionStore.get(COMPANION_SESSION_ID);
        if (companion !== null && hasBothRoles(companion)) {
          return true;
        }
        return (await sessionStore.list()).some(hasBothRoles);
      },
      ...(now ? { now } : {}),
    });
  const appVersion = process.env.KOTANA_VERSION?.trim() || "1.2.0";
  // 备份与恢复只作用于数据目录；归档格式、校验和与合并策略都在 data-backup 包内。
  const dataManagementService =
    options.dataManagementService ??
    createDataManagementService({
      dataDir: config.dataDir,
      appVersion,
      ...(now ? { now } : {}),
    });
  const modelDir = resolveModelDir(config.dataDir);
  // 自检环境由装配层收集：版本、Provider 与 agent 状态都来自同一份事实。
  // 这里绝不把 API Key 放进快照，只保留是否已配置。
  const collectSelfCheckEnvironment = async (): Promise<SelfCheckEnvironment> => {
    const agents = await agentsService.list();
    return {
      checkedAt: now?.() ?? new Date().toISOString(),
      dataDir: config.dataDir,
      installDir: config.installDir,
      environment: config.environment,
      appVersion,
      shellVersion: readTauriShellVersion(config.installDir),
      provider: {
        provider: providerConfig.provider,
        model: providerConfig.model ?? null,
        configured:
          providerConfig.provider === "fake" ||
          Boolean(providerConfig.apiKey?.trim()),
      },
      agents: agents.items.map((item) => ({
        id: item.id,
        name: item.name,
        status: item.status,
        ...(item.version === undefined ? {} : { version: item.version }),
        loginHint: item.loginHint,
      })),
      modelDir: modelDir.path,
      modelDirConfigured: modelDir.configured,
      platform: process.platform,
      nodeVersion: process.version,
    };
  };
  const selfCheckService =
    options.selfCheckService ??
    new SelfCheckService({
      probes: new FsSelfCheckProbes(),
      environment: collectSelfCheckEnvironment,
      store: new FileSelfCheckStore(config.dataDir),
      ...(now ? { now: () => new Date(now()) } : {}),
    });
  const collectDiagnosticsEnvironment = async (): Promise<DiagnosticsEnvironment> => {
    const selfCheckEnvironment = await collectSelfCheckEnvironment();
    return {
      os: {
        platform: process.platform,
        release: osRelease(),
        arch: process.arch,
      },
      nodeVersion: process.version,
      appVersion,
      shellVersion: selfCheckEnvironment.shellVersion,
      environment: config.environment,
      dataDir: config.dataDir,
      installDir: config.installDir,
      provider: selfCheckEnvironment.provider,
      agents: selfCheckEnvironment.agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        status: agent.status,
        ...(agent.version === undefined ? {} : { version: agent.version }),
      })),
    };
  };
  const diagnosticsService =
    options.diagnosticsService ??
    new DiagnosticsService({
      io: new FileDiagnosticsIo(config.dataDir),
      environment: collectDiagnosticsEnvironment,
      health: () => selfCheckService.readLast(),
      ...(now ? { now: () => new Date(now()) } : {}),
    });
  const storageHealthEnv = loadStorageHealthConfigFromEnv();
  const storageHealthService =
    options.storageHealthService ??
    new StorageHealthService({
      probe: new FileFactLogProbe({
        dataDir: config.dataDir,
        writeQueue: writeQueues.factLogs,
      }),
      alertStateStore: new FileStorageAlertStateStore({
        dataDir: config.dataDir,
        writeQueue: writeQueues.runtimeState,
      }),
      delivery: proactiveDelivery,
      thresholds: storageHealthEnv.thresholds,
      checkIntervalMs: storageHealthEnv.checkIntervalMs,
      cooldownMs: storageHealthEnv.cooldownMs,
      ...(now ? { now } : {}),
    });

  return {
    onboardingService,
    dataManagementService,
    selfCheckService,
    diagnosticsService,
    storageHealthService,
  };
}

/**
 * 包装 SessionStore，使直接调用 create/save/delete 时也能发出会话变更通知。
 */
function wrapSessionStoreForEvents(
  inner: SessionStore,
  onMutate: (sessionId: string) => void,
): SessionStore {
  return {
    get: (sessionId) => inner.get(sessionId),
    list: () => inner.list(),
    async create(session) {
      await inner.create(session);
      onMutate(session.id);
    },
    async save(session) {
      await inner.save(session);
      onMutate(session.id);
    },
    async delete(sessionId) {
      const deleted = await inner.delete(sessionId);
      if (deleted) {
        onMutate(sessionId);
      }
      return deleted;
    },
  };
}

/**
 * 在子进程环境里把目录追加到 PATH 前面。
 *
 * 只影响 Kotana 自己启动的子进程；不写系统环境变量。
 */
function prependPath(
  baseEnv: NodeJS.ProcessEnv,
  directories: readonly string[],
): NodeJS.ProcessEnv {
  const cleaned = directories.map((item) => item.trim()).filter(Boolean);

  if (cleaned.length === 0) {
    return baseEnv;
  }

  const separator = process.platform === "win32" ? ";" : ":";
  const current = baseEnv["PATH"] ?? baseEnv["Path"] ?? "";
  const merged = [...cleaned, current].filter(Boolean).join(separator);

  return {
    ...baseEnv,
    PATH: merged,
    ...(process.platform === "win32" ? { Path: merged } : {}),
  };
}

/** 常用软件中文别名；只做名称归一，不扩张可调用范围。 */
const APP_ALIASES: Readonly<Record<string, string>> = {
  蒸汽: "steam",
  word: "officeword",
  excel: "officeexcel",
  powerpoint: "officepowerpoint",
  ppt: "officepowerpoint",
  谷歌浏览器: "chrome",
  微软浏览器: "edge",
};

/**
 * 按软件名查当前是否真的可启动。
 *
 * 只接受已安装、已登记 `launch` 动作且当前宿主注册了执行器的软件；
 * 不在名单里时返回可读拒绝原因，交给调用方直接拒绝。
 */
async function resolveAppLaunch(
  scanner: SoftwareScanner,
  name: string,
): Promise<
  | {
      readonly ok: true;
      readonly target: {
        readonly id: string;
        readonly name: string;
        readonly path: string;
      };
    }
  | { readonly ok: false; readonly reason: string }
> {
  const normalized = normalizeAppName(name);
  let scan;

  try {
    scan = await scanner.scan({ includeUncallable: true });
  } catch (error) {
    return {
      ok: false,
      reason: `软件检测失败，无法确认「${name}」是否可启动：${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }

  const item = scan.items.find(
    (candidate) =>
      normalizeAppName(candidate.id) === normalized ||
      normalizeAppName(candidate.name) === normalized,
  );

  if (item === undefined) {
    return {
      ok: false,
      reason: `「${name}」不在可调用的软件名单中。可先用 /tools 查看当前可用软件。`,
    };
  }

  if (item.installed === false) {
    return { ok: false, reason: `「${item.name}」未安装，无法启动。` };
  }

  if (!item.callable) {
    return {
      ok: false,
      reason: `「${item.name}」已安装，但没有登记可调用的启动方式，不能直接执行。`,
    };
  }

  const launch = item.actions?.find((action) => action.id === "launch");

  if (launch === undefined || item.path === undefined) {
    return {
      ok: false,
      reason: `「${item.name}」没有登记启动动作或可执行文件路径，不能直接执行。`,
    };
  }

  return {
    ok: true,
    target: { id: item.id, name: item.name, path: item.path },
  };
}

/**
 * 把派活结果收敛成自动派单记录需要的状态。
 *
 * 阻断与「没有可用执行者」必须保留可读原因，供主界面时间线与通知展示。
 */
function toWatchResult(outcome: DispatchRunOutcome): WatchDispatchResult {
  const preparation = outcome.preparation;
  const agent =
    preparation !== undefined && preparation.kind === "agent"
      ? preparation
      : undefined;
  const error = outcome.actionableError?.message ?? outcome.error;
  const message =
    outcome.status === "blocked" && outcome.blocked !== undefined
      ? formatBlockedActionNotice(outcome.blocked)
      : outcome.report?.speech;

  return {
    status:
      outcome.status === "failed" &&
      outcome.actionableError?.code === "NO_CAPABLE_EXECUTOR"
        ? "rejected"
        : watchStatusOf(outcome.status),
    dispatchId: outcome.id,
    ...(agent === undefined
      ? {}
      : {
          agentId: agent.agentId,
          agentName: agent.agentName,
          capability: agent.capability,
          capabilityLabel: agent.capabilityLabel,
        }),
    ...(message === undefined ? {} : { message }),
    ...(error === undefined ? {} : { error }),
  };
}

/** 把派活状态映射成自动派单记录状态。 */
function watchStatusOf(
  status: DispatchRunOutcome["status"],
): WatchDispatchResult["status"] {
  switch (status) {
    case "blocked":
      return "blocked";
    case "completed":
      return "completed";
    case "timed-out":
      return "timed-out";
    case "cancelled":
      return "cancelled";
    case "needs-approval":
      return "needs-approval";
    default:
      return "failed";
  }
}

/** 软件名归一：小写、去空格与分隔符，并套用常用别名。 */
function normalizeAppName(value: string): string {  const trimmed = value.trim().toLocaleLowerCase();
  const aliased = APP_ALIASES[trimmed];

  return (aliased ?? trimmed).replace(/[\s_-]/gu, "");
}

/** 创建带外发脱敏钩子的远程嵌入提供方；未启用嵌入时返回 undefined。 */
function createEmbeddingProvider(
  config: EmbeddingConfig | undefined,
  redactBeforeEmbed: (text: string) => string,
): EmbeddingProvider | undefined {
  if (!config) {
    return undefined;
  }

  return new SiliconFlowEmbeddingProvider({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    model: config.model,
    redactBeforeEmbed,
  });
}

/**
 * 创建默认记忆排序器。
 *
 * 配置了嵌入检索就用「语义（带本地派生向量缓存与外发脱敏）+ 主题词」混合排序，
 * 否则退回本地主题词排序；两者均注入 `local_only` 硬排除与综合评分调整器。
 */
function createMemoryRanker(
  embeddingProvider: EmbeddingProvider | undefined,
  cache: FileEmbeddingCache | undefined,
  redactBeforeEmbed: (text: string) => string,
  scoreAdjuster: ReturnType<typeof createExperienceScoreAdjuster>,
  now: (() => string) | undefined,
): {
  readonly ranker: MemoryRanker;
  readonly embeddingRanker: EmbeddingMemoryRanker | undefined;
} {
  const lexicalRanker = new TopicMemoryRanker({
    excludeMemory: isLocalOnlyMemory,
    scoreAdjuster,
    ...(now ? { now } : {}),
  });

  if (!embeddingProvider) {
    return {
      ranker: lexicalRanker,
      embeddingRanker: undefined,
    };
  }

  const semanticRanker = new EmbeddingMemoryRanker({
    embedding: embeddingProvider,
    ...(cache === undefined ? {} : { cache }),
    redactBeforeEmbed,
    excludeMemory: isLocalOnlyMemory,
    ...(now ? { now } : {}),
  });

  return {
    ranker: new HybridMemoryRanker({
      semanticRanker,
      lexicalRanker,
      excludeMemory: isLocalOnlyMemory,
      scoreAdjuster,
      ...(now ? { now } : {}),
    }),
    embeddingRanker: semanticRanker,
  };
}

/** 解析嵌入配置；显式配置优先，错误转成可读提示而不是让启动失败。 */
function resolveEmbeddingConfig(explicit: EmbeddingConfig | undefined): {
  readonly config: EmbeddingConfig | undefined;
  readonly error: string | undefined;
} {
  if (explicit !== undefined) {
    return { config: explicit, error: undefined };
  }

  try {
    return { config: loadEmbeddingConfig(), error: undefined };
  } catch (error) {
    return {
      config: undefined,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** 解析模型目录：KOTANA_MODEL_DIR 优先，否则使用数据目录下的 models。 */
function resolveModelDir(dataDir: string): {
  readonly path: string;
  readonly configured: boolean;
} {
  const configured = process.env.KOTANA_MODEL_DIR?.trim();
  return configured
    ? { path: path.resolve(configured), configured: true }
    : { path: path.join(dataDir, "models"), configured: false };
}

/**
 * 读取 Tauri 壳版本。
 *
 * 开发环境在仓库根能找到 `web-console/src-tauri/tauri.conf.json`；
 * 正式环境由安装包携带同一文件。读取不到时返回 null，自检会给出警告。
 */
function readTauriShellVersion(installDir: string): string | null {
  const candidates = [
    path.join(installDir, "surfaces", "web-console", "src-tauri", "tauri.conf.json"),
    path.join(installDir, "web-console", "src-tauri", "tauri.conf.json"),
    path.join(installDir, "web-console", "tauri.conf.json"),
    path.join(installDir, "src-tauri", "tauri.conf.json"),
    path.join(process.cwd(), "surfaces", "web-console", "src-tauri", "tauri.conf.json"),
    path.join(process.cwd(), "web-console", "src-tauri", "tauri.conf.json"),
  ];

  for (const file of candidates) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        typeof (parsed as Record<string, unknown>)["version"] === "string"
      ) {
        return (parsed as Record<string, string>)["version"]!;
      }
    } catch {
      // 继续尝试下一个候选路径。
    }
  }

  return null;
}

/** 根据通用 Provider 配置创建当前阶段已注册的内置 Provider。 */
function createConfiguredProvider(config: ProviderConfig): Provider {
  if (config.provider === "fake") {
    return new FakeProvider({
      name: config.provider,
    });
  }

  if (config.provider === "deepseek") {
    return new DeepSeekProvider({ config });
  }

  if (config.provider === "openai") {
    return new OpenAICompatibleProvider({ config });
  }

  throw new Error(`未注册 Provider 适配器：${config.provider}`);
}
