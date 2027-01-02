/**
 * 主界面的只读视图类型。
 *
 * 字段与 Kotana `WebConsoleService` 返回的形状保持一致；这里只声明展示与
 * 显式写入需要的结构，不依赖 Runtime 源码。
 */

/** Provider 的脱敏视图；API Key 不会出现在这里。 */
export interface ProviderConfigView {
  readonly provider: string;
  readonly model: string | null;
  readonly baseUrl: string | null;
  readonly timeoutMs: number;
  readonly hasApiKey: boolean;
  readonly maxRetries: number;
  readonly rateLimitMaxRequests: number;
  readonly rateLimitWindowMs: number;
}

/** Kotana 运行模式。 */
export type Mode = "leisure" | "work";

/** 当前运行模式及其最近一次变更信息。 */
export interface ModeState {
  readonly id: string;
  readonly mode: Mode;
  readonly changedAt: string;
}

/** 任务生命周期状态。 */
export type TaskStatus =
  | "pending"
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

/** 任务暂停时的恢复点。 */
export interface TaskCheckpoint {
  readonly summary: string;
  readonly recordedAt: string;
}

/** Kotana 任务。 */
export interface Task {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly status: TaskStatus;
  readonly checkpoint?: TaskCheckpoint;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** 运行状态快照。 */
export interface RuntimeState {
  readonly mode: ModeState;
  readonly tasks: readonly Task[];
  readonly updatedAt: string;
}

/** 会话消息发送方。 */
export type MessageRole = "system" | "user" | "assistant" | "tool";

/** 消息中的工具调用。 */
export interface MessageToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

/** 规范化消息。 */
export interface Message {
  readonly id: string;
  readonly role: MessageRole;
  readonly content: string;
  readonly toolCallId?: string;
  readonly toolCalls?: readonly MessageToolCall[];
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

/** 会话状态。 */
export type SessionStatus = "active" | "closed";

/** 会话用途。 */
export type SessionKind = "standard" | "companion";

/** 会话。 */
export interface Session {
  readonly id: string;
  readonly title?: string;
  readonly kind?: SessionKind;
  readonly status: SessionStatus;
  readonly messages: readonly Message[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** 记忆分类。 */
export type MemoryType = "fact" | "preference" | "instruction" | "event" | "note";

/** 记忆生命周期。 */
export type MemoryStatus = "active" | "archived";

/** 记忆来源渠道。 */
export type MemorySource = "cli" | "qq" | "web" | "collector" | "system";

/** 记忆所属会话类型。 */
export type MemorySessionKind = "companion" | "standard";

/** 长期记忆。 */
export interface Memory {
  readonly id: string;
  readonly type: MemoryType;
  readonly content: string;
  readonly status: MemoryStatus;
  readonly tags?: readonly string[];
  readonly source?: MemorySource;
  readonly sessionKind?: MemorySessionKind;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 可持久化人格。 */
export interface Persona {
  readonly name: string;
  readonly summary: string;
  readonly description: string;
  readonly updatedAt: string;
}

/** 修改人格时允许传入的字段。 */
export interface PersonaUpdateInput {
  readonly name?: string;
  readonly summary?: string;
  readonly description?: string;
}

/** 主动关心设置。 */
export interface ProactiveSettings {
  readonly enabled: boolean;
  readonly intervalMinutes: number;
  readonly lastTriggeredAt?: string;
}

/** 主动关心的设置与运行状态。 */
export interface ProactiveStatus {
  readonly settings: ProactiveSettings;
  readonly running: boolean;
}

/** 一条目录监听规则。 */
export interface WatchRule {
  readonly id: string;
  readonly name: string;
  readonly directory: string;
  /** 文件名模式，如 `*`、`*.md`。 */
  readonly pattern: string;
  /** 任务模板，支持 {{fileName}}、{{filePath}}、{{fileDir}}、{{modifiedAt}}。 */
  readonly promptTemplate: string;
  readonly enabled: boolean;
}

/** 自动派单设置。 */
export interface WatchSettings {
  readonly enabled: boolean;
  readonly rules: readonly WatchRule[];
}

/** 自动派单设置与运行状态。 */
export interface WatchStatus {
  readonly settings: WatchSettings;
  readonly running: boolean;
  readonly activeDirectories: readonly string[];
}

/** 自动派单规则输入；id 缺省时由 Runtime 生成。 */
export interface WatchRuleInput {
  readonly id?: string;
  readonly name: string;
  readonly directory: string;
  readonly pattern?: string;
  readonly promptTemplate: string;
  readonly enabled?: boolean;
}

/** 修改自动派单设置。 */
export interface WatchUpdateInput {
  readonly enabled?: boolean;
  readonly rules?: readonly WatchRuleInput[];
  /** 从关闭切到开启时必须显式确认。 */
  readonly confirmEnable?: boolean;
}

/** 一次自动派单触发的状态。 */
export type WatchTriggerStatus =
  | "triggered"
  | "blocked"
  | "rejected"
  | "completed"
  | "failed"
  | "timed-out"
  | "cancelled"
  | "needs-approval";

/** 一条自动派单触发记录。 */
export interface WatchTriggerRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly at: string;
  readonly updatedAt: string;
  readonly status: WatchTriggerStatus;
  readonly ruleId: string;
  readonly ruleName: string;
  readonly directory: string;
  readonly fileName: string;
  readonly filePath: string;
  readonly fingerprint: string;
  readonly taskText: string;
  readonly dispatchId?: string;
  readonly agentId?: string;
  readonly agentName?: string;
  readonly capability?: string;
  readonly capabilityLabel?: string;
  readonly message?: string;
  readonly error?: string;
}

/** 运行日志级别。 */
export type RunLogLevel = "debug" | "info" | "warn" | "error";

/** 运行日志事件类型。 */
export type RunLogEventType =
  | "run.started"
  | "run.completed"
  | "run.failed"
  | "run.cancelled"
  | "session.created"
  | "message.appended"
  | "provider.requested"
  | "provider.responded"
  | "tool.completed"
  | "tool.failed"
  | "command.approval_requested"
  | "command.approved"
  | "command.rejected"
  | "command.executed"
  | "command.failed"
  | "memory.rank.degraded";

/** 运行日志事件。 */
export interface RunLogEvent {
  readonly schemaVersion: 1;
  readonly eventId: string;
  readonly eventType: RunLogEventType;
  readonly level: RunLogLevel;
  readonly occurredAt: string;
  readonly runId: string;
  readonly sessionId?: string;
  readonly taskId?: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** 运行日志查询条件。 */
export interface RunLogFilter {
  readonly runId?: string;
  readonly sessionId?: string;
  readonly taskId?: string;
  readonly eventType?: RunLogEventType;
}

/** 采集器状态。 */
export interface CollectorStatus {
  readonly running: boolean;
  readonly paused: boolean;
  readonly dataDir: string;
  readonly dbPath: string;
  readonly todayTotal: number;
  readonly totalEvents: number;
  readonly lastEventAt?: string;
}

/** 分析里的单个应用。 */
export interface InsightApp {
  readonly name: string;
  readonly apps: readonly string[];
  readonly category: string;
  readonly ms: number;
}

/** 分析里的用途分布。 */
export interface InsightCategory {
  readonly category: string;
  readonly ms: number;
}

/** 分析里的站点分布。 */
export interface InsightSite {
  readonly host: string;
  readonly count: number;
  readonly category?: string;
}

/** 分析里的搜索记录。 */
export interface InsightSearch {
  readonly ts?: number;
  readonly engine: string;
  readonly query: string;
}

/** 分析里的专注度。 */
export interface InsightFocus {
  readonly longestMs: number;
  readonly longestApp: string | null;
  readonly avgSegmentMs: number;
}

/** 分析里的空档。 */
export interface InsightGap {
  readonly from: number;
  readonly to: number;
  readonly ms: number;
}

/** 一次分析的结构化结果。 */
export interface InsightAnalysis {
  readonly from: number;
  readonly to: number;
  readonly spanMs: number;
  readonly activeMs: number;
  readonly idleMs: number;
  readonly unrecordedMs: number;
  readonly switches: number;
  readonly clickCount: number;
  readonly apps: readonly InsightApp[];
  readonly categories?: readonly InsightCategory[];
  readonly sites?: readonly InsightSite[];
  readonly searches: readonly InsightSearch[];
  readonly focus?: InsightFocus;
  readonly gaps: readonly InsightGap[];
  readonly firstActivity?: number | null;
  readonly lastActivity?: number | null;
}

/** 一次分析输出：结构化结果 + 人话报告。 */
export interface InsightReport {
  readonly from: number;
  readonly to: number;
  readonly analysis: InsightAnalysis;
  readonly text: string;
}

/** 派活验收结论。 */
export type AgentOutcome = "done" | "failed" | "needs-approval" | "timed-out";

/** 管家任务来源。 */
export type StewardTaskSource = "user" | "watch" | "schedule";

/** 管家收到的一份任务。 */
export interface StewardTask {
  readonly id: string;
  readonly source: StewardTaskSource;
  readonly text: string;
  readonly context: Readonly<Record<string, unknown>>;
  readonly priority: number;
  readonly createdAt: string;
}

/** 一次派活后的验收报告。 */
export interface StewardReport {
  readonly task: StewardTask;
  readonly outcome: AgentOutcome;
  readonly text: string;
  readonly speech: string;
  readonly durationMs: number;
  readonly eventCount: number;
}

/** 落盘的派发记录：`<dataDir>/steward/dispatches.jsonl` 的一行。 */
export interface StewardRecord {
  readonly at: string;
  readonly report: StewardReport;
}

/** 派活生命周期状态；与 Kotana 的派活记录端口一致。 */
export type DispatchStatus =
  | "submitted"
  | "planned"
  | "dispatched"
  | "running"
  | "cancellation-requested"
  | "needs-approval"
  | "completed"
  | "failed"
  | "timed-out"
  | "cancelled";

/** 稳定的可操作错误码；与 Kotana 领域层一致。 */
export type KotanaErrorCode =
  | "PROVIDER_NOT_CONFIGURED"
  | "PROVIDER_AUTH_FAILED"
  | "PROVIDER_UNAVAILABLE"
  | "BUDGET_EXHAUSTED"
  | "BUDGET_THROTTLED"
  | "AGENT_NOT_INSTALLED"
  | "AGENT_NEEDS_LOGIN"
  | "AGENT_NOT_INVOKABLE"
  | "AGENT_VERSION_INCOMPATIBLE"
  | "NO_CAPABLE_EXECUTOR"
  | "ACTION_BLOCKED"
  | "SOFTWARE_NOT_CALLABLE"
  | "DESKTOP_EXECUTOR_UNAVAILABLE"
  | "DESKTOP_WRITE_NOT_ALLOWED"
  | "APPROVAL_REQUIRED"
  | "APPROVAL_TIMEOUT"
  | "EXECUTION_TIMEOUT"
  | "EXECUTION_FAILED"
  | "RUNTIME_NOT_RUNNING"
  | "QQ_NOT_BOUND"
  | "SESSION_NOT_FOUND";

/** 错误动作可以跳转的一级视图。 */
export type ErrorView =
  | "settings"
  | "agents"
  | "software"
  | "orders"
  | "chat"
  | "collector"
  | "usage";

/** 错误卡片上的直接动作。 */
export type ErrorAction =
  | {
      readonly kind: "open-view";
      readonly view: ErrorView;
      readonly label?: string;
      readonly agentId?: string;
      readonly orderId?: string;
    }
  | { readonly kind: "retry-dispatch"; readonly dispatchId: string }
  | { readonly kind: "cancel-dispatch"; readonly dispatchId: string }
  | { readonly kind: "copy-command"; readonly command: string }
  | { readonly kind: "open-url"; readonly url: string };

/** 可操作错误：原因、下一步与直达动作。 */
export interface ActionableError {
  readonly code: KotanaErrorCode;
  readonly title: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly actions: readonly ErrorAction[];
  readonly detail?: string;
}

/** 步骤事件类别。 */
export type DispatchStepKind =
  | "status"
  | "thinking"
  | "tool_call"
  | "tool_result"
  | "text"
  | "final";

/** 一条中间步骤。 */
export interface DispatchStepEvent {
  readonly schemaVersion: 1;
  readonly dispatchId: string;
  readonly at: string;
  readonly kind: DispatchStepKind;
  readonly title: string;
  readonly detail?: string;
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly durationMs?: number;
}

/** agent 回传的产物。 */
export interface DispatchArtifact {
  readonly label: string;
  readonly path: string;
  readonly kind: "file" | "directory";
}

/** 执行前动作预览；与 Kotana 领域层一致。 */
export interface ActionPreview {
  readonly kind: "desktop" | "host";
  readonly action: string;
  readonly target?: string;
  readonly window?: string;
  readonly element?: string;
  readonly content?: string;
  readonly address?: string;
  readonly recipient?: string;
  readonly summary: string;
  readonly detail: string;
}

/** 全局执行控制状态；三个入口读取同一份事实。 */
export interface ExecutionControlView {
  readonly paused: boolean;
  readonly pausedAt?: string;
  readonly reason?: string;
  /** 本次急停实际停止的任务数；仅急停返回时带。 */
  readonly stopped?: number;
}

/** 审批来源渠道。 */
export type ApprovalOrigin = "cli" | "qq" | "web";

/** 审批生命周期状态。 */
export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

/**
 * 一条待审批请求。
 *
 * 任意渠道发起后都出现在主界面收件箱；批准/拒绝后所有入口共享同一结果。
 */
export interface ApprovalRequest {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly origin: ApprovalOrigin;
  readonly requesterId?: string;
  readonly taskId?: string;
  readonly title: string;
  readonly detail: string;
  readonly taskText?: string;
  readonly toolName?: string;
  readonly argsPreview?: string;
  /** 执行前预览：目标应用、输入内容、打开地址与消息对象。 */
  readonly preview?: ActionPreview;
  readonly risk: "write";
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly status: ApprovalStatus;
}

/** 审批答复结果；后到者返回 already-handled。 */
export type ApprovalRespondResult =
  | {
      readonly ok: true;
      readonly status: "approved" | "rejected";
      readonly request: ApprovalRequest;
    }
  | {
      readonly ok: false;
      readonly reason: "not-found" | "already-handled" | "forbidden";
      readonly status?: ApprovalStatus;
    };

/** 派活生命周期事件。 */
export interface DispatchRecordEvent {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly status: DispatchStatus;
  readonly at: string;
  readonly text: string;
  readonly message?: string;
  readonly agentId?: string;
  readonly capability?: string;
  readonly capabilityLabel?: string;
  readonly agentName?: string;
  readonly preferredAgentId?: string;
  readonly preferredAgentName?: string;
  readonly fallbackReason?: string;
  readonly durationMs?: number;
  readonly retryOf?: string;
}

/**
 * 派活记录。
 *
 * 事实来源是 `<dataDir>/steward/dispatch-events.jsonl`；直接动作、软件启动、
 * 桌面任务、能力路由拒绝与 agent 工单都会写入，主界面据此展示工单。
 * `steps/artifacts/error/durationMs` 是后加的可选字段，旧记录没有时按原方式展示。
 */
export interface DispatchRecord {
  readonly id: string;
  readonly status: DispatchStatus;
  readonly text: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly plan?: Readonly<Record<string, unknown>>;
  readonly agentId?: string;
  readonly capability?: string;
  readonly capabilityLabel?: string;
  readonly agentName?: string;
  /** 能力路由的首选执行者与实际切换原因。 */
  readonly preferredAgentId?: string;
  readonly preferredAgentName?: string;
  readonly fallbackReason?: string;
  /** 交给管家后生成的工单 ID；有值时由验收报告代表这一单。 */
  readonly stewardTaskId?: string;
  readonly cwd?: string;
  readonly message?: string;
  readonly error?: ActionableError;
  readonly durationMs?: number;
  readonly retryOf?: string;
  readonly artifacts?: readonly DispatchArtifact[];
  readonly steps?: readonly DispatchStepEvent[];
  readonly exitCode?: number | null;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly toolCalls?: readonly unknown[];
  readonly conclusion?: string;
  /** 生命周期事件，按写入顺序。 */
  readonly events?: readonly DispatchRecordEvent[];
}

/** 本轮写入长期记忆的轻提示；只包含本轮新增或覆盖的记忆。 */
export interface MemoryWriteHint {
  readonly id: string;
  readonly type: MemoryType;
  readonly content: string;
}

/** 主界面对话发送结果。 */
export interface ChatSendResult {
  readonly text: string;
  readonly dispatch: DispatchRecord | null;
  readonly error?: ActionableError | null;
  /** 本轮实际写入的记忆；没有写入时为空数组或缺失。 */
  readonly memoryWritten?: readonly MemoryWriteHint[];
}

/** 软件连接测试结果。 */
export interface SoftwareConnectionInfo {
  readonly status: "ok" | "failed" | "skipped";
  readonly error?: string;
  readonly reason?: string;
  readonly hints?: readonly string[];
}

/** 一个本机软件。 */
export interface SoftwareScanItem {
  readonly id: string;
  readonly name: string;
  readonly kind: "cli" | "app" | "program";
  readonly available: boolean;
  readonly callable: boolean;
  readonly command?: string;
  readonly path?: string;
  readonly version?: string;
  readonly publisher?: string;
  readonly capabilities: readonly string[];
  readonly tasks: readonly string[];
  readonly methods: readonly string[];
  readonly alternatives: readonly string[];
  readonly callableVia?: string;
  readonly connection?: SoftwareConnectionInfo;
}

/** 软件扫描结果。 */
export interface SoftwareScanResult {
  readonly schemaVersion: 1;
  readonly scannedAt: string;
  readonly platform: string;
  readonly drives?: readonly string[];
  readonly items: readonly SoftwareScanItem[];
}

/** 一次软件扫描的可选参数。 */
export interface SoftwareScanOptions {
  readonly drives?: readonly string[];
  readonly includeUncallable?: boolean;
  readonly includeAll?: boolean;
}

/** 执行者能力状态；只有 available 能真实接活。 */
export type CapabilityExecutorStatus =
  | "available"
  | "needs_login"
  | "not_invokable"
  | "missing"
  | "error";

/** 一项能力、中文名与当前是否可执行。 */
export interface CapabilityEntry {
  readonly capability: string;
  readonly label: string;
  readonly available?: boolean;
  readonly fix?: CapabilityFixView;
}

/** Kotana 自己做的能力。 */
export interface CapabilitySelfView {
  readonly id: string;
  readonly name: string;
  readonly capabilities: readonly CapabilityEntry[];
  readonly note?: string;
}

/** 一个外部执行者当前的能力与状态。 */
export interface CapabilityExecutorView {
  readonly id: string;
  readonly name: string;
  readonly capabilities: readonly CapabilityEntry[];
  readonly status: CapabilityExecutorStatus;
  readonly statusLabel: string;
  readonly role?: string;
  readonly loginHint?: string;
  readonly note?: string;
}

/** 一条路由规则，例如「代码开发优先交给 dsh」。 */
export interface CapabilityRuleView {
  readonly capability: string;
  readonly label: string;
  readonly executorId: string;
  readonly executorName: string;
  readonly executorKind: "self" | "agent";
  readonly text: string;
}

/** 示例不可用时的修复入口。 */
export interface CapabilityFixView {
  readonly view: "agents" | "software";
  readonly label: string;
  readonly agentId?: string;
}

/**
 * 新手默认场景。
 *
 * 与示例话术不同：只包含当前真实可用的能力，点一下就能填入或直接执行。
 */
export interface CapabilityScenarioView {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly capability: string;
  readonly capabilityLabel: string;
  readonly executorId: string;
  readonly executorName: string;
  /** 预期耗时，只给范围。 */
  readonly etaLabel: string;
  /** 是否推荐作为第一步。 */
  readonly recommended: boolean;
}

/** 一条可以直接使用的示例话术。 */
export interface CapabilityExampleView {
  readonly id: string;
  readonly text: string;
  readonly capability: string;
  readonly capabilityLabel: string;
  readonly executorId: string;
  readonly executorName: string;
  readonly available: boolean;
  readonly statusLabel: string;
  readonly reason: string;
  readonly fix?: CapabilityFixView;
}

/** 能力分工视图：复用能力表、agent 扫描与软件清单。 */
export interface CapabilitiesView {
  readonly schemaVersion: 1;
  readonly scannedAt: string;
  readonly self: CapabilitySelfView;
  readonly executors: readonly CapabilityExecutorView[];
  readonly rules: readonly CapabilityRuleView[];
  readonly examples: readonly CapabilityExampleView[];
  /** 当前真实可用、可以直接执行的默认场景；不可用能力不会出现在这里。 */
  readonly scenarios?: readonly CapabilityScenarioView[];
  readonly software: {
    readonly scanned: boolean;
    readonly callableCount: number;
    readonly error?: string;
  };
}

/** 首次使用引导的步骤；agent 可跳过。 */
export type OnboardingStepKey = "provider" | "agent" | "firstChat";

/** 单个引导步骤状态；done 只来自真实检测。 */
export type OnboardingStepStatus = "pending" | "done" | "skipped";

/** 三个步骤的状态表。 */
export type OnboardingSteps = Record<OnboardingStepKey, OnboardingStepStatus>;

/** 各步骤的真实检测结果。 */
export interface OnboardingDetected {
  readonly provider: boolean;
  readonly agent: boolean;
  readonly firstChat: boolean;
}

/**
 * 首次使用引导状态。
 *
 * steps 已经过真实检测校正（agent 除外：由 Agents 页的扫描结果补齐），
 * dismissed/started 用来决定是否自动弹出引导。
 */
export interface OnboardingStatusView {
  readonly schemaVersion: 1;
  readonly steps: OnboardingSteps;
  readonly detected: OnboardingDetected;
  readonly dismissed: boolean;
  readonly started: boolean;
  readonly completed: boolean;
  readonly updatedAt: string;
}

/** 模型调用来源渠道。 */
export type UsageChannel = "cli" | "qq" | "web" | "system";

/** 一个统计窗口内的基础总量。 */
export interface UsageTotals {
  readonly modelCalls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly unknownUsageCalls: number;
  readonly partialUsageCalls: number;
  readonly dispatches: number;
  readonly dispatchDurationMs: number;
  readonly degradedDispatches: number;
}

/** 按渠道的模型调用分布。 */
export interface UsageChannelRow {
  readonly channel: UsageChannel;
  readonly calls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly unknownUsageCalls: number;
}

/** 按模型的调用分布。 */
export interface UsageModelRow {
  readonly model: string;
  readonly calls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly unknownUsageCalls: number;
  readonly cost: number | null;
}

/** 按 agent 的派活分布。 */
export interface UsageAgentRow {
  readonly agentId: string;
  readonly agentName?: string;
  readonly dispatches: number;
  readonly durationMs: number;
  readonly degradedDispatches: number;
  readonly completed: number;
  readonly failed: number;
}

/** 费用视图；amount 为 null 时必须看 reason。 */
export interface UsageCostView {
  readonly amount: number | null;
  readonly currency: string | null;
  readonly available: boolean;
  readonly incomplete: boolean;
  readonly unpricedModels: readonly string[];
  readonly reason?: string;
}

/** 一个统计窗口。 */
export interface UsageWindowView {
  readonly from: string;
  readonly to: string;
  readonly totals: UsageTotals;
  readonly byChannel: readonly UsageChannelRow[];
  readonly byModel: readonly UsageModelRow[];
  readonly byAgent: readonly UsageAgentRow[];
  readonly cost: UsageCostView;
}

/** 用量摘要：今天与近 7 天。 */
export interface UsageSummaryView {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly today: UsageWindowView;
  readonly last7Days: UsageWindowView;
  readonly pricing: {
    readonly configured: boolean;
    readonly currency: string | null;
    readonly unpricedModels: readonly string[];
  };
}

/** 单个模型的单价；按每百万 token 计价。 */
export interface UsagePricingModel {
  readonly inputPerMillionTokens: number;
  readonly outputPerMillionTokens: number;
}

/** 当前单价配置。 */
export interface UsagePricingView {
  readonly currency: string;
  readonly models: Readonly<Record<string, UsagePricingModel>>;
}

/** 保存单价的输入。 */
export interface UsagePricingUpdateInput {
  readonly currency?: string;
  readonly models: Readonly<Record<string, UsagePricingModel>>;
}

/** 导出结果；由 WebView 触发下载。 */
export interface UsageExportResult {
  readonly fileName: string;
  readonly content: string;
  readonly recordCount: number;
  readonly from: string;
  readonly to: string;
}

/** 预算分项类别。 */
export type BudgetCategory =
  | "chat"
  | "autonomous_decision"
  | "memory"
  | "learning"
  | "reflection"
  | "multimodal"
  | "reserve";

/** 五段月度预算水位。 */
export type BudgetWaterline =
  | "normal"
  | "warning"
  | "throttle"
  | "chat_only"
  | "exhausted";

/** 五段水位阈值。 */
export interface BudgetThresholdsView {
  readonly warn: number;
  readonly throttle: number;
  readonly chatOnly: number;
  readonly hardStop: number;
}

/** 分项预算消耗行。 */
export interface BudgetCategoryRow {
  readonly category: BudgetCategory;
  readonly label: string;
  readonly allocated: number;
  readonly spent: number;
  readonly reserved: number;
  readonly ratio: number;
}

/** 月度预算状态快照。 */
export interface BudgetStatusView {
  readonly month: string;
  readonly currency: string;
  readonly monthlyLimit: number;
  readonly settledAmount: number;
  readonly reservedAmount: number;
  readonly effectiveSpent: number;
  readonly remainingAmount: number;
  readonly usageRatio: number;
  readonly waterline: BudgetWaterline;
  readonly activeReservations: number;
  readonly conservativeSettlementCount: number;
  readonly totalSettlementCount: number;
  readonly byCategory: readonly BudgetCategoryRow[];
  readonly thresholds: BudgetThresholdsView;
}

/** 月度预算配置。 */
export interface BudgetConfigView {
  readonly schemaVersion: 1;
  readonly monthlyLimit: number;
  readonly currency: string;
  readonly allocations: Readonly<Record<BudgetCategory, number>>;
  readonly fallbackPricing: UsagePricingModel;
  readonly thresholds: BudgetThresholdsView;
}

/** 更新月度预算配置输入。 */
export interface BudgetConfigUpdateInput {
  readonly monthlyLimit?: number;
  readonly currency?: string;
  readonly allocations?: Partial<Record<BudgetCategory, number>>;
  readonly fallbackPricing?: UsagePricingModel;
  readonly thresholds?: Partial<BudgetThresholdsView>;
}

/** 认知模型角色。 */
export type CognitionModelRole = "chat" | "lightweight" | "reasoning" | "vision";

/** 单个模型角色路由视图。 */
export interface CognitionRoleRouteView {
  readonly role: CognitionModelRole;
  readonly label: string;
  readonly provider: string;
  readonly model: string | null;
  readonly configuredModel: string | null;
}

/** 模型角色路由整体视图。 */
export interface CognitionRoutingView {
  readonly defaultProvider: string;
  readonly defaultModel: string | null;
  readonly roles: readonly CognitionRoleRouteView[];
}

/** 认知分级累计计数。 */
export interface CognitionLevelCountersView {
  readonly L0: number;
  readonly L1: number;
  readonly L2: number;
  readonly L3: number;
  readonly L4: number;
}

/** 最近一次网络或超时错误摘要。 */
export interface CognitionNetworkErrorView {
  readonly at: string;
  readonly message: string;
  readonly level: string;
  readonly model: string;
}

/** 认知网关综合状态快照。 */
export interface CognitionGatewayStatusView {
  readonly paused: boolean;
  readonly budget: BudgetStatusView;
  readonly routing: CognitionRoutingView;
  readonly counters: CognitionLevelCountersView;
  readonly blockedByBudgetCount: number;
  readonly blockedByPauseCount: number;
  readonly lastNetworkError: CognitionNetworkErrorView | null;
}

/** 备份里被排除或被跳过的条目。 */
export interface BackupExclusionView {
  readonly path: string;
  readonly reason: string;
}

/** 一次备份的结果。 */
export interface BackupResultView {
  readonly archivePath: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly excluded: readonly BackupExclusionView[];
  readonly skipped: readonly BackupExclusionView[];
  readonly createdAt: string;
  /** 是否用口令加密。 */
  readonly encrypted: boolean;
}

/** 归档摘要；不包含文件内容。 */
export interface BackupManifestView {
  readonly format: string;
  readonly schemaVersion: number;
  readonly dataSchemaVersion: number;
  readonly appVersion: string;
  readonly createdAt: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly checksum: string;
  readonly excluded: readonly BackupExclusionView[];
  readonly skipped: readonly BackupExclusionView[];
  /** 归档是否加密。 */
  readonly encrypted: boolean;
}

/** 归档检查结果；不兼容时只给原因。 */
export type BackupInspectionView =
  | {
      readonly compatible: true;
      readonly archivePath: string;
      readonly encrypted: boolean;
      readonly manifest: BackupManifestView;
      readonly conflicts: readonly { readonly path: string }[];
    }
  | {
      readonly compatible: false;
      readonly archivePath: string;
      readonly reason: string;
      readonly encrypted?: boolean;
      readonly passwordRequired?: boolean;
    };

/** 恢复冲突策略。 */
export type RestoreStrategyView = "merge" | "overwrite";

/** 一次恢复的结果。 */
export interface RestoreResultView {
  readonly archivePath: string;
  readonly strategy: RestoreStrategyView;
  readonly restored: readonly string[];
  readonly merged: readonly string[];
  readonly skipped: readonly BackupExclusionView[];
  readonly autoBackupPath: string | null;
  /** 归档是否加密。 */
  readonly encrypted: boolean;
}

/** 清除预览里的一个条目。 */
export interface ClearEntryPreviewView {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly exists: boolean;
  readonly fileCount: number;
  readonly totalBytes: number;
}

/** 清除预览：会删除什么、保留什么。 */
export interface ClearPreviewView {
  readonly entries: readonly ClearEntryPreviewView[];
  readonly kept: readonly {
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly reason: string;
  }[];
}

/** 自检单项结论。 */
export type SelfCheckStatus = "pass" | "warn" | "fail";

/** 单个自检项；失败或警告时 remediation 给出可操作建议。 */
export interface SelfCheckCheckView {
  readonly id: string;
  readonly title: string;
  readonly status: SelfCheckStatus;
  readonly summary: string;
  readonly remediation?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly blocking: boolean;
}

/** 最近一次启动自检结果。 */
export interface SelfCheckResultView {
  readonly schemaVersion: 1;
  readonly type: "self-check";
  readonly checkedAt: string;
  readonly overall: SelfCheckStatus;
  readonly blocking: boolean;
  readonly checks: readonly SelfCheckCheckView[];
}

/** 诊断包的时间范围。 */
export interface DiagnosticsRangeView {
  readonly days: number;
  readonly from: string;
  readonly to: string;
}

/** 诊断包内的一条内容。 */
export interface DiagnosticsEntryView {
  readonly path: string;
  readonly source: string;
  readonly bytes: number;
  readonly truncated: boolean;
  readonly notes?: readonly string[];
}

/** 被排除的路径。 */
export interface DiagnosticsExclusionView {
  readonly path: string;
  readonly reason: string;
}

/** 导出前的诊断包预览；不写文件。 */
export interface DiagnosticsPreviewView {
  readonly schemaVersion: 1;
  readonly format: "kotana-diagnostics";
  readonly generatedAt: string;
  readonly range: DiagnosticsRangeView;
  readonly entries: readonly DiagnosticsEntryView[];
  readonly excluded: readonly DiagnosticsExclusionView[];
  readonly totalBytes: number;
  readonly estimatedZipBytes: number;
  readonly maxBytes: number;
}

/** 一次诊断包导出结果。 */
export interface DiagnosticsExportView {
  readonly schemaVersion: 1;
  readonly format: "kotana-diagnostics";
  readonly archivePath: string;
  readonly bytes: number;
  readonly createdAt: string;
  readonly range: DiagnosticsRangeView;
  readonly entries: readonly DiagnosticsEntryView[];
  readonly excluded: readonly DiagnosticsExclusionView[];
  readonly manifest: Readonly<Record<string, unknown>>;
}

/** 清除结果。 */
export interface ClearResultView {
  readonly deleted: readonly {
    readonly id: string;
    readonly label: string;
    readonly path: string;
  }[];
  readonly kept: readonly {
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly reason: string;
  }[];
}

/** 受监控 JSONL 事实日志的稳定标识。 */
export type FactLogId =
  | "dispatch-events"
  | "dispatch-steps"
  | "dispatches"
  | "approvals"
  | "control-audit"
  | "blocked-actions"
  | "watch-records";

/** 单个 JSONL 事实日志的容量健康状态。 */
export interface FactLogEntryHealth {
  readonly id: FactLogId;
  readonly label: string;
  readonly relativePath: string;
  readonly description: string;
  readonly exists: boolean;
  readonly bytes: number;
  readonly lines: number;
  readonly exceeded: boolean;
  readonly reasons: readonly ("bytes" | "lines")[];
  readonly byteRatio: number;
  readonly lineRatio: number;
}

/** 事实日志容量阈值配置。 */
export interface StorageHealthThresholds {
  readonly maxFileBytes: number;
  readonly maxFileLines: number;
  readonly maxTotalBytes: number;
  readonly maxTotalLines: number;
}

/** 事实日志容量健康巡检报告。 */
export interface StorageHealthReport {
  readonly schemaVersion: 1;
  readonly checkedAt: string;
  readonly status: "ok" | "warn";
  readonly thresholds: StorageHealthThresholds;
  readonly totalBytes: number;
  readonly totalLines: number;
  readonly totalExceeded: boolean;
  readonly totalReasons: readonly ("bytes" | "lines")[];
  readonly entries: readonly FactLogEntryHealth[];
  readonly exceededIds: readonly FactLogId[];
  readonly summary: string;
}

/** 选择性清理 JSONL 事实日志的结果。 */
export interface StorageLogsClearResult {
  readonly clearedIds: readonly FactLogId[];
  readonly freedBytes: number;
  readonly clearedLines: number;
  readonly report: StorageHealthReport;
}

/** 来自 Kotana 主程序的主动推送事件主题。 */
export type KotanaPushEventTopic =
  | "approvals.changed"
  | "execution-control.changed"
  | "sessions.changed"
  | "dispatches.changed"
  | "watch.changed"
  | "storage.warning"
  | "chat.stream";

/** 主界面接收到的主动推送事件帧。 */
export interface KotanaPushEvent {
  readonly kind: "event";
  readonly schemaVersion: 1;
  readonly topic: KotanaPushEventTopic;
  readonly seq: number;
  readonly at: string;
  readonly payload?: unknown;
}

// ======================== Stage 1: Individual Core ========================

/** 14 维人格特质键名。 */
export type PersonalityTraitKey =
  | "openness"
  | "conscientiousness"
  | "extraversion"
  | "agreeableness"
  | "emotionalStability"
  | "curiosity"
  | "independence"
  | "creativity"
  | "empathy"
  | "patience"
  | "confidence"
  | "humor"
  | "caution"
  | "reflectiveness";

/** 14 维连续数值人格向量（0~1）。 */
export type PersonalityTraits = Readonly<Record<PersonalityTraitKey, number>>;

/** 个体诞生/来源模式。 */
export type IndividualOriginMode = "fresh_birth" | "legacy_dafeiyu" | "legacy_imported";

/** 可切换的显式模板。 */
export type IndividualTemplateId = "fresh_birth" | "legacy_dafeiyu";

/** 名称变更轨迹记录。 */
export interface NameChangeRecordView {
  readonly previousName: string | null;
  readonly nextName: string | null;
  readonly changedAt: string;
  readonly reason: string;
}

/** 持续个体身份。 */
export interface IndividualIdentityView {
  readonly individualId: string;
  readonly name: string | null;
  readonly originMode: IndividualOriginMode;
  readonly selfAwareness: Readonly<{
    readonly isDigitalBeing: true;
    readonly hasPhysicalBody: false;
    readonly modelDecoupled: true;
    readonly zeroFabricatedHistory: true;
    readonly relationshipPreset: "none";
  }>;
  readonly nameHistory: readonly NameChangeRecordView[];
}

/** 出生记录。 */
export interface BirthRecordView {
  readonly bornAt: string;
  readonly birthTimezone: string;
  readonly birthMode: IndividualOriginMode;
  readonly traitSeed: string;
  readonly firstExperienceMemoryId: string | null;
  readonly legacyPersonaImportedAt?: string;
}

/** 持久化时间线。 */
export interface IndividualTimelineView {
  readonly bornAt: string;
  readonly accumulatedActiveMs: number;
  readonly activeSessionStartedAt: string | null;
  readonly lastHeartbeatAt: string | null;
  readonly lastShutdownAt: string | null;
  readonly lastOfflineGapMs: number;
  readonly totalBootCount: number;
}

/** 实时计算的三套时间只读视图。 */
export interface IndividualTimeView {
  readonly realNow: string;
  readonly timezone: string;
  readonly existenceMs: number;
  readonly activeMs: number;
  readonly isActive: boolean;
  readonly lastOfflineGapMs: number;
  readonly lastShutdownAt: string | null;
  readonly totalBootCount: number;
}

/** 易逝即时状态层。 */
export interface TransientPersonalityStateView {
  readonly moodHint?: string;
  readonly energyHint?: number;
  readonly temporaryToneNote?: string;
  readonly updatedAt: string;
  readonly expiresAt: string;
}

/** 三层人格状态。 */
export interface PersonalityStateView {
  readonly baseline: PersonalityTraits;
  readonly current: PersonalityTraits;
  readonly transient: TransientPersonalityStateView | null;
}

/** 独立语言风格档案。 */
export interface ExpressionStyleView {
  readonly sentenceLength: "concise" | "balanced" | "elaborate";
  readonly humorFrequency: number;
  readonly emojiFrequency: number;
  readonly formality: number;
  readonly directness: number;
  readonly preferredAddressing: string;
  readonly habitualPhrases: readonly string[];
  readonly avoidedPhrases: readonly string[];
}

/** 更新语言风格档案输入。 */
export interface UpdateExpressionStyleInput {
  readonly sentenceLength?: "concise" | "balanced" | "elaborate";
  readonly humorFrequency?: number;
  readonly emojiFrequency?: number;
  readonly formality?: number;
  readonly directness?: number;
  readonly preferredAddressing?: string;
  readonly habitualPhrases?: readonly string[];
  readonly avoidedPhrases?: readonly string[];
}

/** 兼容旧人格文本投影层。 */
export interface LegacyPersonaOverlayView {
  readonly templateId?: IndividualTemplateId;
  readonly name?: string;
  readonly summary: string;
  readonly description: string;
  readonly updatedAt: string;
}

/** 完整持续个体状态快照。 */
export interface IndividualStateView {
  readonly identity: IndividualIdentityView;
  readonly birth: BirthRecordView;
  readonly timeline: IndividualTimelineView;
  readonly personality: PersonalityStateView;
  readonly expressionStyle: ExpressionStyleView;
  readonly compatOverlay: LegacyPersonaOverlayView | null;
  readonly revision: number;
  readonly updatedAt: string;
}

/** 个体核心综合只读快照（individual.get）。 */
export interface IndividualSnapshotView {
  readonly state: IndividualStateView;
  readonly timeView: IndividualTimeView;
  readonly activeTransient: TransientPersonalityStateView | null;
  readonly compatiblePersona: Persona;
}

/** 后天人格变更与回滚审计记录。 */
export interface PersonalityAuditRecordView {
  readonly schemaVersion: 1;
  readonly changeId: string;
  readonly kind: "evolve" | "rollback";
  readonly revisionBefore: number;
  readonly revisionAfter: number;
  readonly occurredAt: string;
  readonly actor: "experience_reflection" | "authorized_admin_adjustment" | "admin_rollback";
  readonly reason: string;
  readonly evidenceIds: readonly string[];
  readonly deltas: Readonly<Partial<Record<PersonalityTraitKey, number>>>;
  readonly before: PersonalityTraits;
  readonly after: PersonalityTraits;
  readonly rollbackOfChangeId?: string;
}

/** 人格演化或回滚结果。 */
export interface IndividualEvolutionResultView {
  readonly state: IndividualStateView;
  readonly audit: PersonalityAuditRecordView;
}

// ======================== Stage 2: Experience Layer ========================

/** 记忆归属主体类型。 */
export type ExperienceSubjectType = "self" | "owner" | "person" | "environment" | "unknown";

/** 经历/记忆形成来源。 */
export type ExperienceSource =
  | "observed"
  | "conversation"
  | "action_result"
  | "reading"
  | "reflection"
  | "inference"
  | "imagination";

/** 隐私外发级别。 */
export type ExperiencePrivacy = "public" | "private" | "local_only";

/** 真伪核实状态。 */
export type ExperienceVerification = "confirmed" | "unverified" | "disputed";

/** 三级遗忘生命周期阶段。 */
export type ExperienceForgettingStage = "active" | "demoted" | "archived_summary";

/** 冲突关系元数据。 */
export interface ExperienceConflictMetaView {
  readonly status: "disputed" | "superseded";
  readonly relatedMemoryIds: readonly string[];
  readonly reason?: string;
  readonly markedAt: string;
}

/** 遗忘降权/归档摘要元数据。 */
export interface ExperienceForgettingMetaView {
  readonly stage: ExperienceForgettingStage;
  readonly weightMultiplier: number;
  readonly updatedAt: string;
  readonly summarizedIntoId?: string;
  readonly summaryOfIds?: readonly string[];
  readonly reason?: string;
}

/** 兼容解析后的记忆经历元数据。 */
export interface ResolvedExperienceMeta {
  readonly isLegacy: boolean;
  readonly schemaVersion: 1;
  readonly subjectId: string;
  readonly subjectType: ExperienceSubjectType;
  readonly source: ExperienceSource;
  readonly confidence: number;
  readonly importance: number;
  readonly occurredAt: string;
  readonly evidenceIds: readonly string[];
  readonly privacy: ExperiencePrivacy;
  readonly verification: ExperienceVerification;
  readonly conflict?: ExperienceConflictMetaView;
  readonly forgetting?: ExperienceForgettingMetaView;
  readonly birthRecord?: boolean;
  readonly individualId?: string;
}

/** 归档摘要操作结果。 */
export interface ArchiveWithSummaryResultView {
  readonly summary: Memory;
  readonly archivedIds: readonly string[];
  readonly privacy: ExperiencePrivacy;
  readonly usedExternalSummarizer: boolean;
}

/** 冲突裁决结果。 */
export interface ResolveConflictResultView {
  readonly winner: Memory;
  readonly supersededIds: readonly string[];
}

// ======================== Stage 4: Life Engine ========================

/** 个人空间 8 个标准子目录。 */
export type HomeSubdirectory =
  | "Diary"
  | "Books"
  | "Notes"
  | "Music"
  | "Pictures"
  | "Collection"
  | "Works"
  | "Projects";

/** 7 维并行情绪键名。 */
export type EmotionKey =
  | "joy"
  | "curiosity"
  | "satisfaction"
  | "surprise"
  | "confusion"
  | "disappointment"
  | "tension";

/** 持续心境。 */
export type MoodKind = "calm" | "focused" | "positive" | "fatigued" | "restless";

/** 10 维内在需求键名。 */
export type NeedKey =
  | "curiosity"
  | "recreation"
  | "social"
  | "creation"
  | "expression"
  | "achievement"
  | "order"
  | "autonomy"
  | "novelty"
  | "rest";

/** 首期自主活动类别。 */
export type LifeActivityKind =
  | "read_book"
  | "read_web"
  | "explore_topic"
  | "write_note"
  | "write_diary"
  | "organize_memory"
  | "rest";

/** 活动结果状态。 */
export type LifeActivityStatus = "completed" | "interrupted" | "skipped" | "failed";

/** 注意力焦点类别。 */
export type AttentionFocusKind =
  | "emergency_stop"
  | "user_conversation"
  | "active_autonomous_activity"
  | "idle_background";

/** 持续心境视图。 */
export interface MoodStateView {
  readonly current: MoodKind;
  readonly valence: number;
  readonly arousal: number;
  readonly updatedAt: string;
}

/** 注意力焦点视图。 */
export interface AttentionStateView {
  readonly focus: AttentionFocusKind;
  readonly priority: number;
  readonly activityId: string | null;
  readonly activityKind: LifeActivityKind | null;
  readonly focusDepth: number;
  readonly interruptible: boolean;
  readonly startedAt: string;
  readonly note?: string;
}

/** 主动轻分享限流状态视图。 */
export interface LifeShareStateView {
  readonly lastSharedAt: string | null;
  readonly dayKey: string;
  readonly sharesToday: number;
}

/** 内在生命状态视图。 */
export interface LifeStateView {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly emotions: Readonly<Record<EmotionKey, number>>;
  readonly mood: MoodStateView;
  readonly energy: number;
  readonly needs: Readonly<Record<NeedKey, number>>;
  readonly attention: AttentionStateView;
  readonly shareState: LifeShareStateView;
  readonly lastTickAt: string;
  readonly lastActivityAt: string | null;
  readonly lastActiveSeenAt: string;
  readonly updatedAt: string;
}

/** 生活引擎设置视图。 */
export interface LifeSettingsView {
  readonly schemaVersion: 1;
  readonly enabled: boolean;
  readonly autonomousApiEnabled: boolean;
  readonly shareEnabled: boolean;
  readonly tickIntervalMs: number;
  readonly decisionIntervalMs: number;
  readonly shareCooldownMs: number;
  readonly maxSharesPerDay: number;
  readonly dndStartHour: number;
  readonly dndEndHour: number;
  readonly webExploreEnabled?: boolean;
  readonly webFeedUrls?: readonly string[];
  readonly webBookmarkUrls?: readonly string[];
  readonly webTopicExploreEnabled?: boolean;
  readonly maxTopicExplorationsPerDay?: number;
}

/** 更新生活引擎设置输入。 */
export interface UpdateLifeSettingsInput {
  readonly enabled?: boolean;
  readonly autonomousApiEnabled?: boolean;
  readonly shareEnabled?: boolean;
  readonly tickIntervalMs?: number;
  readonly decisionIntervalMs?: number;
  readonly shareCooldownMs?: number;
  readonly maxSharesPerDay?: number;
  readonly dndStartHour?: number;
  readonly dndEndHour?: number;
  readonly webExploreEnabled?: boolean;
  readonly webFeedUrls?: readonly string[];
  readonly webBookmarkUrls?: readonly string[];
  readonly webTopicExploreEnabled?: boolean;
  readonly maxTopicExplorationsPerDay?: number;
}

/** 手动触发自主主题探索的输入。 */
export interface ExploreTopicInputView {
  readonly topic?: string;
  readonly question?: string;
  readonly goalId?: string;
  readonly seedUrl?: string;
}

/** 推荐资料源目标列表类型。 */
export type RecommendedSourceKind = "feed" | "bookmark";

/** 推荐资料源审批状态。 */
export type SourceRecommendationStatus = "pending" | "approved" | "dismissed";

/** 一条经强接地校验的候选资料源推荐视图。 */
export interface SourceRecommendationView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly kind: RecommendedSourceKind;
  readonly url: string;
  readonly title: string;
  readonly reason: string;
  readonly topic: string;
  readonly sourceActivityId: string;
  readonly evidenceIds: readonly string[];
  readonly status: SourceRecommendationStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly decidedAt?: string;
  readonly decisionNote?: string;
}

/** 裁决候选资料源的输入。 */
export interface DecideSourceRecommendationInputView {
  readonly id: string;
  readonly decision: "approve" | "dismiss";
  readonly kind?: RecommendedSourceKind;
  readonly note?: string;
}

/** 裁决候选资料源的结果。 */
export interface DecideSourceRecommendationResultView {
  readonly recommendation: SourceRecommendationView;
  readonly settings: LifeSettingsView;
  readonly addedToList: RecommendedSourceKind | null;
}

/** 安全停机检查点视图。 */
export interface LifeCheckpointView {
  readonly schemaVersion: 1;
  readonly savedAt: string;
  readonly reason: "emergency_stop" | "user_conversation" | "shutdown";
  readonly activityId?: string;
  readonly activityKind?: LifeActivityKind;
  readonly goalId?: string;
  readonly bookPath?: string;
  readonly charOffset?: number;
  readonly webTarget?: string;
  readonly note: string;
}

/** 网络探索搜索源类型。 */
export type WebExplorerSearchProviderKind = "searxng" | "brave" | "tavily";

/** Tavily 搜索深度。 */
export type WebExplorerSearchDepthView = "basic" | "advanced";

/** 主界面搜索源选项（含关闭）。 */
export type WebExplorerSearchSelectionView =
  | WebExplorerSearchProviderKind
  | "none";

/** 可被环境变量覆写的宿主级配置字段。 */
export type WebExplorerEnvOverrideKeyView =
  | "allowProxyFakeIp"
  | "cacheEnabled"
  | "searchProvider"
  | "searchEndpoint"
  | "searchDepth";

/** 网络探索宿主配置快照（web.config.get，绝不含任何密钥原文）。 */
export interface WebExplorerConfigSnapshotView {
  readonly persisted: {
    readonly allowProxyFakeIp: boolean;
    readonly cacheEnabled: boolean;
    readonly searchProvider: WebExplorerSearchSelectionView;
    readonly searchEndpoint: string | null;
    readonly searchDepth: WebExplorerSearchDepthView | null;
  };
  readonly effective: {
    readonly allowProxyFakeIp: boolean;
    readonly cacheEnabled: boolean;
    readonly cacheDir: string | null;
    readonly searchConfigured: boolean;
    readonly searchProvider: WebExplorerSearchProviderKind | null;
    readonly searchEndpoint: string | null;
    readonly searchDepth: WebExplorerSearchDepthView | null;
    readonly searchApiKeyConfigured: boolean;
    readonly searchConfigError: string | null;
  };
  readonly envOverrides: readonly WebExplorerEnvOverrideKeyView[];
}

/** 更新网络探索宿主非敏感配置的请求体（web.config.update，禁止包含密钥）。 */
export interface UpdateWebExplorerConfigInputView {
  readonly allowProxyFakeIp?: boolean;
  readonly cacheEnabled?: boolean;
  readonly searchProvider?: WebExplorerSearchSelectionView | null;
  readonly searchEndpoint?: string | null;
  readonly searchDepth?: WebExplorerSearchDepthView | null;
}

/** 网络探索运行计数快照。 */
export interface WebExplorerCountersView {
  readonly inspect: number;
  readonly read: number;
  readonly links: number;
  readonly feed: number;
  readonly search: number;
  readonly blockedByPause: number;
  readonly blockedByBudget: number;
}

/** 网络探索只读诊断状态（web.status，绝不含任何密钥）。 */
export interface WebExplorerStatusView {
  readonly paused: boolean;
  readonly waterline: BudgetWaterline | null;
  readonly allowProxyFakeIp: boolean;
  readonly cacheEnabled: boolean;
  readonly cacheDir: string | null;
  readonly searchConfigured: boolean;
  readonly searchProvider: WebExplorerSearchProviderKind | null;
  readonly searchConfigError: string | null;
  readonly counters: WebExplorerCountersView;
}

/** 生活引擎完整快照（life.get）。 */
export interface LifeSnapshotView {
  readonly running: boolean;
  readonly paused: boolean;
  readonly state: LifeStateView;
  readonly settings: LifeSettingsView;
  readonly checkpoint: LifeCheckpointView | null;
  readonly activeGoalsCount: number;
  readonly recentActivitiesCount: number;
}

/** 自主活动记录视图。 */
export interface LifeActivityRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly kind: LifeActivityKind;
  readonly status: LifeActivityStatus;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly summary: string;
  readonly reason: string;
  readonly usedApi: boolean;
  readonly cognitionLevel: "L0" | "L1" | "L2" | "L3";
  readonly goalId?: string;
  readonly outputFiles: readonly string[];
  readonly evidenceIds: readonly string[];
  readonly memoryIds: readonly string[];
  readonly interruptedBy?: "emergency_stop" | "user_conversation" | "shutdown";
  readonly error?: string;
}

/** 因果链探索目标视图。 */
export interface LifeGoalView {
  readonly id: string;
  readonly title: string;
  readonly question: string;
  readonly status: "open" | "in_progress" | "completed" | "paused";
  readonly sourceActivityId: string;
  readonly relatedFiles: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt?: string;
  readonly progressNote?: string;
  readonly attemptCount: number;
}

/** 个人空间文件条目视图。 */
export interface HomeFileEntryView {
  readonly relativePath: string;
  readonly subdir: HomeSubdirectory;
  readonly name: string;
  readonly size: number;
  readonly modifiedAt: string;
}

/** 书架支持的电子书格式。 */
export type BookFormatView = "txt" | "md" | "epub";

/** 融合书目、阅读进度与文学档案的书架条目视图。 */
export interface BookshelfItemView {
  readonly relativePath: string;
  readonly title: string;
  readonly author?: string;
  readonly format: BookFormatView;
  readonly size: number;
  readonly modifiedAt: string;
  readonly charOffset: number;
  readonly totalChars: number;
  readonly progressPercent: number;
  readonly currentChapter: string | null;
  readonly chapterIndex?: number;
  readonly totalChapters?: number;
  readonly chunksRead: number;
  readonly completed: boolean;
  readonly priority: boolean;
  readonly paused: boolean;
  readonly lastReadAt?: string;
  readonly lastNotePath?: string;
  readonly dossierPath?: string;
  readonly quotesPath?: string;
  readonly reviewWorkPath?: string;
  readonly runningSummary?: string;
  readonly charactersCount: number;
  readonly themesCount: number;
  readonly quotesCount: number;
}

/** 书架列表接口响应。 */
export interface BookshelfListView {
  readonly booksDir: string;
  readonly books: readonly BookshelfItemView[];
}

/** 导入本地电子书输入。 */
export interface ImportBookInputView {
  readonly sourcePath?: string;
  readonly fileName?: string;
  readonly contentBase64?: string;
}

/** 更新书架书籍状态输入。 */
export interface UpdateBookStateInputView {
  readonly relativePath: string;
  readonly priority?: boolean;
  readonly paused?: boolean;
  readonly resetProgress?: boolean;
}

/** 个人空间单文件只读预览结果。 */
export interface HomeFileReadResultView {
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

/** 单次生活引擎调度结果。 */
export interface LifeTickResultView {
  readonly state: LifeStateView;
  readonly decision?: {
    readonly selected?: { readonly kind: LifeActivityKind; readonly utility?: number; readonly reason?: string } | null;
    readonly explorationMode?: string;
  };
  readonly activity?: LifeActivityRecordView;
  readonly shared: boolean;
  readonly skippedReason?: string;
}

// ======================== Stage 5.1: Growth & Reflection ========================

/** 兴趣状态机阶段。 */
export type InterestStage =
  | "unexposed"
  | "first_contact"
  | "short_term_curiosity"
  | "stable_interest"
  | "deep_interest"
  | "long_term_hobby"
  | "faded"
  | "reactivated";

/** 反思周期类型。 */
export type ReflectionPeriod = "daily" | "weekly" | "monthly";

/** 单项兴趣档案视图。 */
export interface InterestItemView {
  readonly id: string;
  readonly topic: string;
  readonly normalizedTopic: string;
  readonly stage: InterestStage;
  readonly strength: number;
  readonly engagementCount: number;
  readonly firstEngagedAt: string;
  readonly lastEngagedAt: string;
  readonly evidenceIds: readonly string[];
  readonly relatedFiles: readonly string[];
  readonly fadedAt?: string;
  readonly reactivatedAt?: string;
  readonly updatedAt: string;
}

/** 跨日长期目标状态。 */
export type LongTermGoalStatus = "active" | "paused" | "completed" | "abandoned";

/** 长期目标步骤视图。 */
export interface LongTermPlanStepView {
  readonly id: string;
  readonly title: string;
  readonly status: "pending" | "in_progress" | "completed" | "failed";
  readonly resultSummary?: string;
  readonly evidenceIds: readonly string[];
  readonly updatedAt: string;
}

/** 跨日长期目标视图。 */
export interface LongTermGoalView {
  readonly id: string;
  readonly title: string;
  readonly why: string;
  readonly status: LongTermGoalStatus;
  readonly planSteps: readonly LongTermPlanStepView[];
  readonly sourceEvidenceIds: readonly string[];
  readonly resultEvidenceIds: readonly string[];
  readonly relatedFiles: readonly string[];
  readonly consecutiveFailures: number;
  readonly requiresExtraPermission: false;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt?: string;
  readonly statusReason?: string;
}

/** 个人作品状态。 */
export type PersonalWorkStatus = "draft" | "in_progress" | "completed" | "archived";

/** 个人作品修订记录视图。 */
export interface PersonalWorkRevisionView {
  readonly version: number;
  readonly updatedAt: string;
  readonly summary: string;
  readonly bytes: number;
  readonly evidenceId: string;
}

/** 个人作品视图。 */
export interface PersonalWorkView {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly filePath: string;
  readonly motivation: string;
  readonly status: PersonalWorkStatus;
  readonly version: number;
  readonly revisions: readonly PersonalWorkRevisionView[];
  readonly relatedGoalId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 实证技能台账条目视图。 */
export interface VerifiedSkillView {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly verified: true;
  readonly verifiedExecutionCount: number;
  readonly firstVerifiedAt: string;
  readonly lastVerifiedAt: string;
  readonly evidenceIds: readonly string[];
}

/** 周期反思报告视图。 */
export interface ReflectionReportView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly period: ReflectionPeriod;
  readonly periodKey: string;
  readonly generatedAt: string;
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly usedApi: boolean;
  readonly cognitionLevel: "L1" | "L3" | "L4";
  readonly summary: string;
  readonly highlights: readonly string[];
  readonly unfinishedPlans: readonly string[];
  readonly interestChanges: readonly string[];
  readonly repeatedFailureNotes: readonly string[];
  readonly personalityCheckSummary?: string;
  readonly personalityChangeId?: string;
  readonly outputFile?: string;
  readonly evidenceIds: readonly string[];
  readonly memoryIds: readonly string[];
}

/** 成长审计记录类型。 */
export type GrowthAuditKind =
  | "interest.transition"
  | "goal.updated"
  | "work.revision"
  | "skill.verified"
  | "reflection.completed"
  | "personality.proposal";

/** 成长审计记录视图。 */
export interface GrowthAuditRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly at: string;
  readonly kind: GrowthAuditKind;
  readonly targetId: string;
  readonly summary: string;
  readonly evidenceIds: readonly string[];
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** 成长与反思汇总视图。 */
export interface GrowthSummaryView {
  readonly interestsCount: number;
  readonly activeInterestsCount: number;
  readonly activeGoalsCount: number;
  readonly completedGoalsCount: number;
  readonly worksCount: number;
  readonly verifiedSkillsCount: number;
  readonly reflectionsCount: number;
  readonly lastReflectionAt: string | null;
}

/** 活动同步成长结果视图。 */
export interface GrowthSyncResultView {
  readonly syncedActivities: number;
  readonly transitionedInterests: number;
  readonly fadedTopics: readonly string[];
  readonly pausedGoalIds: readonly string[];
  readonly updatedSkills: number;
}

/** 触发反思选项。 */
export interface GrowthReflectionRunOptions {
  readonly force?: boolean;
}

/** 新建跨日长期目标输入。 */
export interface GrowthGoalCreateInput {
  readonly title: string;
  readonly why: string;
  readonly planSteps?: readonly string[];
  readonly sourceEvidenceIds?: readonly string[];
}

/** 推进个人作品新版本输入。 */
export interface GrowthWorkAdvanceInput {
  readonly title: string;
  readonly motivation?: string;
  readonly content?: string;
  readonly revisionSummary?: string;
  readonly relatedGoalId?: string;
  readonly status?: PersonalWorkStatus;
}

/** 推进个人作品结果视图。 */
export interface GrowthWorkAdvanceResultView {
  readonly work: PersonalWorkView;
  readonly skippedReason?: string;
}

/** Stage 5.3：人物角色。 */
export type PersonRole = "owner" | "contact";

/** Stage 5.3：外部渠道标识。 */
export type ExternalChannel = "qq" | "cli" | "web" | "local";

/** Stage 5.3：外部身份绑定视图。 */
export interface ExternalIdentityView {
  readonly channel: ExternalChannel;
  readonly externalId: string;
  readonly boundAt: string;
  readonly verified: boolean;
}

/** Stage 5.3：8 维关系指标键名。 */
export type RelationshipMetricKey =
  | "familiarity"
  | "trust"
  | "respect"
  | "closeness"
  | "comfort"
  | "sharedInterest"
  | "collaboration"
  | "boundaryClarity";

/** Stage 5.3：8 维关系指标集合。 */
export type RelationshipMetricsView = Readonly<
  Record<RelationshipMetricKey, number>
>;

/** Stage 5.3：主动联系许可状态。 */
export type ProactiveConsentStatus = "denied" | "granted" | "revoked";

/** Stage 5.3：免打扰时段。 */
export interface DndWindowView {
  readonly enabled: boolean;
  readonly startHour: number;
  readonly endHour: number;
}

/** Stage 5.3：频次限制。 */
export interface FrequencyLimitView {
  readonly maxProactivePerDay: number;
  readonly minCooldownMs: number;
}

/** Stage 5.3：停聊状态视图。 */
export interface StopChatStateView {
  readonly active: boolean;
  readonly requestedAt?: string;
  readonly until?: string | null;
  readonly reason?: string;
  readonly triggerText?: string;
}

/** Stage 5.3：联系频次统计视图。 */
export interface OutreachStatsView {
  readonly dayKey: string;
  readonly sentToday: number;
  readonly lastProactiveAt: string | null;
  readonly lastInboundAt: string | null;
  readonly lastOutboundAt: string | null;
  readonly totalInteractions: number;
}

/** Stage 5.3：独立人物档案视图。 */
export interface PersonProfileView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly role: PersonRole;
  readonly displayName: string;
  readonly knownNicknames: readonly string[];
  readonly note?: string;
  readonly identities: readonly ExternalIdentityView[];
  readonly metrics: RelationshipMetricsView;
  readonly sharedTopics: readonly string[];
  readonly sharedExperienceIds: readonly string[];
  readonly boundaries: readonly string[];
  readonly proactiveConsent: ProactiveConsentStatus;
  readonly consentUpdatedAt?: string;
  readonly consentSource?: string;
  readonly consentNote?: string;
  readonly aiIdentityDisclosed: boolean;
  readonly lastDisclosedAt?: string;
  readonly stopChat: StopChatStateView;
  readonly dnd: DndWindowView;
  readonly frequencyLimit: FrequencyLimitView;
  readonly outreachStats: OutreachStatsView;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Stage 5.3：全局社交设置视图。 */
export interface SocialSettingsView {
  readonly schemaVersion: 1;
  readonly enabled: boolean;
  readonly allowExternalQqContacts: boolean;
  readonly defaultDnd: DndWindowView;
  readonly globalMaxProactivePerDay: number;
  readonly defaultPersonMaxProactivePerDay: number;
  readonly defaultCooldownMs: number;
  readonly aiDisclosureIntervalDays: number;
  readonly updatedAt: string;
}

/** Stage 5.3：单条社交互动记录视图。 */
export interface SocialInteractionRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly personId: string;
  readonly channel: ExternalChannel;
  readonly direction: "inbound" | "outbound" | "proactive";
  readonly summary: string;
  readonly evidenceId: string;
  readonly sessionId?: string;
  readonly at: string;
}

/** Stage 5.3：人际与社交审计记录视图。 */
export interface RelationshipAuditRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly at: string;
  readonly kind: string;
  readonly personId?: string;
  readonly summary: string;
  readonly evidenceIds: readonly string[];
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** Stage 5.3：人物详情快照视图。 */
export interface PersonDetailSnapshotView {
  readonly person: PersonProfileView;
  readonly interactions: readonly SocialInteractionRecordView[];
  readonly possibleDuplicateNickname: boolean;
}

/** Stage 5.3：新增独立人物结果视图。 */
export interface CreatePersonResultView {
  readonly person: PersonProfileView;
  readonly possibleDuplicateNickname: boolean;
}

/** Stage 5.3：新增独立人物输入。 */
export interface CreatePersonInputView {
  readonly displayName: string;
  readonly role?: PersonRole;
  readonly note?: string;
  readonly qqOpenid?: string;
  readonly sharedTopics?: readonly string[];
  readonly boundaries?: readonly string[];
  readonly proactiveConsent?: ProactiveConsentStatus;
}

/** Stage 5.3：更新人物档案输入。 */
export interface UpdatePersonInputView {
  readonly personId: string;
  readonly displayName?: string;
  readonly note?: string;
  readonly sharedTopics?: readonly string[];
  readonly boundaries?: readonly string[];
  readonly dnd?: DndWindowView;
  readonly frequencyLimit?: FrequencyLimitView;
}

/** Stage 5.3：更新全局社交设置输入。 */
export interface UpdateSocialSettingsInputView {
  readonly enabled?: boolean;
  readonly allowExternalQqContacts?: boolean;
  readonly defaultDnd?: DndWindowView;
  readonly globalMaxProactivePerDay?: number;
  readonly defaultPersonMaxProactivePerDay?: number;
  readonly defaultCooldownMs?: number;
  readonly aiDisclosureIntervalDays?: number;
}

/** Stage 5.3：主动联系预览结果。 */
export interface ProactiveOutreachPreviewView {
  readonly allowed: boolean;
  readonly reasonCode?: string;
  readonly reason?: string;
  readonly requireAiDisclosure: boolean;
  readonly finalText?: string;
  readonly disclosedAi: boolean;
  readonly targetChannel?: ExternalChannel;
  readonly targetExternalId?: string;
}

/** Stage 5.3：主动联系发送结果。 */
export interface ProactiveOutreachSendResultView {
  readonly sent: boolean;
  readonly blockedReason?: string;
  readonly reasonCode?: string;
  readonly text?: string;
  readonly channel?: ExternalChannel;
  readonly targetId?: string;
  readonly disclosedAi: boolean;
}

/** Stage 5.4：用户当前在机状态。 */
export type UserPresenceState = "focused" | "active" | "idle" | "unknown";

/** Stage 5.4：用户活动分类。 */
export type UserActivityCategory =
  | "coding"
  | "browsing"
  | "media_audio"
  | "media_video"
  | "communication"
  | "document"
  | "other"
  | "unknown";

/** Stage 5.4：本地时段。 */
export type DayPart = "morning" | "afternoon" | "evening" | "late_night";

/** Stage 5.4：采集器运行态摘要。 */
export interface CollectorWorldSummaryView {
  readonly available: boolean;
  readonly running: boolean;
  readonly paused: boolean;
  readonly probeState: string;
  readonly todayTotal: number;
  readonly lastEventAt?: string;
  readonly diagnostic?: string;
}

/** Stage 5.4：单条用户活动条目。 */
export interface ObservedUserActivityItemView {
  readonly actor: "owner";
  readonly name: string;
  readonly category: UserActivityCategory;
  readonly rawCategory: string;
  readonly durationMs: number;
  readonly isMedia: boolean;
}

/** Stage 5.4：用户本机活动观测快照。 */
export interface OwnerActivityObservationView {
  readonly actor: "owner";
  readonly presence: UserPresenceState;
  readonly activeMs: number;
  readonly idleMs: number;
  readonly switches: number;
  readonly focusApp: string | null;
  readonly focusLongestMs: number;
  readonly primaryCategory: UserActivityCategory;
  readonly mediaActive: boolean;
  readonly topActivities: readonly ObservedUserActivityItemView[];
  readonly recentSearches: readonly string[];
  readonly digest: string | null;
  readonly observedAt: string | null;
}

/** Stage 5.4：Kotana 自身自主活动快照。 */
export interface SelfActivityObservationView {
  readonly actor: "self";
  readonly attentionFocus: string;
  readonly activeActivityKind: string | null;
  readonly recentCompletedCount: number;
  readonly recentSummaries: readonly string[];
}

/** Stage 5.4：环境感知设置视图。 */
export interface EnvironmentSettingsView {
  readonly schemaVersion: 1;
  readonly enabled: boolean;
  readonly injectToPrompt: boolean;
  readonly suppressLightShareWhenOwnerFocused: boolean;
  readonly focusThresholdMs: number;
  readonly updatedAt: string;
}

/** Stage 5.4：更新环境感知设置输入。 */
export interface UpdateEnvironmentSettingsInputView {
  readonly enabled?: boolean;
  readonly injectToPrompt?: boolean;
  readonly suppressLightShareWhenOwnerFocused?: boolean;
  readonly focusThresholdMs?: number;
}

/** Stage 5.4：主客体隔离统计视图。 */
export interface SubjectIsolationStatsView {
  readonly totalOwnerObservations: number;
  readonly preventedSelfContaminations: number;
  readonly deferredSharesDueToFocus: number;
}

/** Stage 5.4：主客体隔离审计记录视图。 */
export interface SubjectIsolationAuditRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly at: string;
  readonly kind: string;
  readonly summary: string;
  readonly actor: "owner" | "self" | "environment";
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** Stage 5.4：完整 WorldState 双栏快照视图。 */
export interface WorldStateSnapshotView {
  readonly schemaVersion: 1;
  readonly observedAt: string;
  readonly timezone: string;
  readonly dayPart: DayPart;
  readonly collector: CollectorWorldSummaryView;
  readonly ownerActivity: OwnerActivityObservationView;
  readonly selfActivity: SelfActivityObservationView;
  readonly isolationStats: SubjectIsolationStatsView;
  readonly settings: EnvironmentSettingsView;
}

/** Stage 5.5：媒体感知模式与隐私。 */
export type MediaKindView = "image" | "audio";
export type MediaInspectModeView =
  | "metadata_only"
  | "vision_describe"
  | "vision_ocr"
  | "audio_transcribe";
export type MediaPrivacyView = "private" | "local_only";

export interface MediaMetadataView {
  readonly format: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationSec?: number;
  readonly sampleRate?: number;
  readonly channels?: number;
}

export interface MediaObservationRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly kind: MediaKindView;
  readonly mode: MediaInspectModeView;
  readonly fileName: string;
  readonly relativePath?: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly privacy: MediaPrivacyView;
  readonly subjectType: "self" | "owner";
  readonly usedCloudApi: boolean;
  readonly summary: string;
  readonly extractedText?: string;
  readonly transcript?: string;
  readonly metadata: MediaMetadataView;
  readonly evidenceId: string;
  readonly createdAt: string;
}

export type BodyGrantPermissionView = "read" | "read_write";
export type BodyCapabilityKeyView =
  | "workspace_read"
  | "workspace_write"
  | "host_open_url"
  | "host_launch_app"
  | "speech_tts";

export interface BodyAuthorizedRootView {
  readonly id: string;
  readonly path: string;
  readonly label: string;
  readonly permission: BodyGrantPermissionView;
  readonly addedAt: string;
}

export interface MultimodalBodySettingsView {
  readonly schemaVersion: 1;
  readonly bodyEnabled: boolean;
  readonly visionOutboundEnabled: boolean;
  readonly audioOutboundEnabled: boolean;
  readonly ttsEnabled: boolean;
  readonly maxImageBytes: number;
  readonly maxAudioBytes: number;
  readonly capabilities: Readonly<Record<BodyCapabilityKeyView, boolean>>;
  readonly authorizedRoots: readonly BodyAuthorizedRootView[];
  readonly updatedAt: string;
}

export interface UpdateMultimodalBodySettingsInputView {
  readonly bodyEnabled?: boolean;
  readonly visionOutboundEnabled?: boolean;
  readonly audioOutboundEnabled?: boolean;
  readonly ttsEnabled?: boolean;
  readonly capabilities?: Partial<Record<BodyCapabilityKeyView, boolean>>;
}

export interface BodyActionReceiptView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly actionKind: string;
  readonly targetSummary: string;
  readonly status: "completed" | "blocked" | "failed";
  readonly requiresConfirm: boolean;
  readonly confirmed: boolean;
  readonly durationMs: number;
  readonly summary: string;
  readonly outputPreview?: string;
  readonly error?: string;
  readonly evidenceId?: string;
  readonly at: string;
}

export interface MultimodalAuditRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly at: string;
  readonly kind: string;
  readonly summary: string;
  readonly detail?: string;
}

export interface MultimodalBodySnapshotView {
  readonly settings: MultimodalBodySettingsView;
  readonly recentObservations: readonly MediaObservationRecordView[];
  readonly recentReceipts: readonly BodyActionReceiptView[];
  readonly recentAudits: readonly MultimodalAuditRecordView[];
  readonly sttAvailable: boolean;
  readonly ttsAvailable: boolean;
  readonly paused: boolean;
}

export interface AddBodyRootInputView {
  readonly path: string;
  readonly label: string;
  readonly permission: BodyGrantPermissionView;
  readonly confirm: true;
}

export interface InspectMediaInputView {
  readonly source: "home" | "workspace";
  readonly relativePath: string;
  readonly rootId?: string;
  readonly mode?: MediaInspectModeView;
  readonly privacy?: MediaPrivacyView;
  readonly prompt?: string;
}

/* ── 路线 2 模块 2/3：只读桌面感知（desktop.*） ── */

export type DesktopBindingPrivacy = "private" | "local_only";
export type DesktopReadingMode = "chat_transcript" | "general_screen";
export type DesktopBindingHealth =
  | "active"
  | "binding_mismatch"
  | "window_not_found"
  | "minimized"
  | "hidden"
  | "cloaked";
export type DesktopBindingCoordinateSpace = "window" | "client";

export type DesktopBindingCropRectView =
  | {
      readonly unit: "normalized";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly unit: "pixels";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };

export interface DesktopWindowTargetView {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
}

export interface DesktopPixelRectView {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DesktopWindowInfoView {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
  readonly processStartTimeIso: string;
  readonly processName: string;
  readonly executablePath: string;
  readonly title: string;
  readonly className: string;
  readonly state: "normal" | "minimized" | "maximized" | "hidden" | "cloaked";
  readonly bounds: DesktopPixelRectView;
  readonly clientBounds: DesktopPixelRectView;
  readonly dpi: number;
  readonly scaleFactor: number;
  readonly isForeground: boolean;
  readonly isMinimized: boolean;
  readonly isVisible: boolean;
  readonly isCloaked: boolean;
  readonly zOrder: number;
}

export interface DesktopListWindowsFilterView {
  readonly processName?: string;
  readonly titleContains?: string;
  readonly pid?: number;
  readonly includeMinimized?: boolean;
  readonly includeHidden?: boolean;
  readonly includeCloaked?: boolean;
}

export interface DesktopListWindowsResultView {
  readonly schemaVersion: 1;
  readonly windows: readonly DesktopWindowInfoView[];
  readonly total: number;
  readonly skippedInaccessible: number;
}

export interface DesktopBindingView {
  readonly id: string;
  readonly label: string;
  readonly target: DesktopWindowTargetView;
  readonly crop?: DesktopBindingCropRectView;
  readonly coordinateSpace: DesktopBindingCoordinateSpace;
  readonly readingMode: DesktopReadingMode;
  readonly privacy: DesktopBindingPrivacy;
  readonly visionEnabled: boolean;
  readonly requireOcrTextChange: boolean;
  readonly enabled: boolean;
  readonly health: DesktopBindingHealth;
  readonly windowTitleSnapshot: string;
  readonly processNameSnapshot: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastCheckedAt?: string;
  readonly lastObservedAt?: string;
  readonly lastFrameSha256?: string;
  readonly lastOcrTextSha256?: string;
}

export interface DesktopObserverSettingsView {
  readonly schemaVersion: 1;
  readonly visionOutboundEnabled: boolean;
  readonly ocrPreScreenEnabled: boolean;
  readonly ocrLanguage: string;
  readonly ocrScaleFactor: number;
  readonly visionMaxTokens: number;
  readonly pollingEnabled: boolean;
  readonly pollIntervalMs: number;
  readonly diffPixelDeltaThreshold: number;
  readonly diffMinChangedPixelRatio: number;
  readonly diffMinDHashDistance: number;
  readonly injectToPrompt: boolean;
  readonly notifyOnChange: boolean;
  readonly notifyCooldownMs: number;
  readonly updatedAt: string;
}

export interface UpdateDesktopObserverSettingsInputView {
  readonly visionOutboundEnabled?: boolean;
  readonly ocrPreScreenEnabled?: boolean;
  readonly ocrLanguage?: string;
  readonly ocrScaleFactor?: number;
  readonly visionMaxTokens?: number;
  readonly pollingEnabled?: boolean;
  readonly pollIntervalMs?: number;
  readonly diffPixelDeltaThreshold?: number;
  readonly diffMinChangedPixelRatio?: number;
  readonly diffMinDHashDistance?: number;
  readonly injectToPrompt?: boolean;
  readonly notifyOnChange?: boolean;
  readonly notifyCooldownMs?: number;
}

export interface DesktopVisionMessageView {
  readonly sender: string;
  readonly side: "left" | "right" | "system" | "unknown";
  readonly text: string;
  readonly timeHint?: string;
}

export interface DesktopVisionAnalysisView {
  readonly mode: DesktopReadingMode;
  readonly parsed: boolean;
  readonly summary: string;
  readonly windowTitle?: string;
  readonly activePeer?: string;
  readonly messages: readonly DesktopVisionMessageView[];
  readonly keyItems?: readonly string[];
  readonly confidence?: "high" | "medium" | "low";
  readonly rawText: string;
}

export type DesktopObservationStatus =
  | "observed"
  | "unchanged"
  | "ocr_unchanged"
  | "blank_frame"
  | "local_only_skipped"
  | "vision_disabled"
  | "budget_blocked"
  | "vision_truncated"
  | "binding_mismatch"
  | "window_not_found"
  | "window_minimized"
  | "window_hidden"
  | "window_cloaked"
  | "error";

export interface DesktopObservationRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly bindingId: string;
  readonly bindingLabel: string;
  readonly status: DesktopObservationStatus;
  readonly changed: boolean;
  readonly diffReason?: string;
  readonly changedPixelRatio?: number;
  readonly dHashDistance?: number;
  readonly ocrText?: string;
  readonly ocrNormalizedText?: string;
  readonly ocrTextSha256?: string;
  readonly ocrError?: string;
  readonly usedCloudApi: boolean;
  readonly visionAnalysis?: DesktopVisionAnalysisView;
  readonly diagnostic?: string;
  readonly frameSha256?: string;
  readonly capturedAt: string;
  readonly durationMs: number;
}

export interface DesktopAuditRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly kind: string;
  readonly summary: string;
  readonly bindingId?: string;
  readonly createdAt: string;
}

export interface DesktopObserverCountersView {
  readonly captures: number;
  readonly unchangedSkipped: number;
  readonly ocrSkipped: number;
  readonly blankSkipped: number;
  readonly visionCalls: number;
  readonly visionTruncated: number;
  readonly blockedByPause: number;
  readonly blockedByBudget: number;
  readonly blockedByPrivacy: number;
  readonly mismatchDisarmed: number;
  readonly notificationsDelivered: number;
}

export interface DesktopObserverSnapshotView {
  readonly settings: DesktopObserverSettingsView;
  readonly bindings: readonly DesktopBindingView[];
  readonly recentObservations: readonly DesktopObservationRecordView[];
  readonly recentAudits: readonly DesktopAuditRecordView[];
  readonly counters: DesktopObserverCountersView;
  readonly paused: boolean;
  readonly pollingActive: boolean;
}

export interface BindDesktopWindowInputView {
  readonly label: string;
  readonly target: DesktopWindowTargetView;
  readonly crop?: DesktopBindingCropRectView;
  readonly coordinateSpace?: DesktopBindingCoordinateSpace;
  readonly readingMode?: DesktopReadingMode;
  readonly privacy?: DesktopBindingPrivacy;
  readonly visionEnabled?: boolean;
  readonly requireOcrTextChange?: boolean;
  readonly enabled?: boolean;
  readonly confirm: true;
}

export interface UpdateDesktopBindingPatchView {
  readonly label?: string;
  readonly crop?: DesktopBindingCropRectView | null;
  readonly coordinateSpace?: DesktopBindingCoordinateSpace;
  readonly readingMode?: DesktopReadingMode;
  readonly privacy?: DesktopBindingPrivacy;
  readonly visionEnabled?: boolean;
  readonly requireOcrTextChange?: boolean;
  readonly enabled?: boolean;
}

export interface DesktopObserveInputView {
  readonly forceVision?: boolean;
  readonly customPrompt?: string;
}

export interface DesktopUiaNodeView {
  readonly controlType: string;
  readonly name: string;
  readonly automationId: string;
  readonly className: string;
  readonly bounds: DesktopPixelRectView;
  readonly isEnabled: boolean;
  readonly isOffscreen: boolean;
  readonly valuePreview?: string;
  readonly children: readonly DesktopUiaNodeView[];
}

export interface DesktopUiaTreeResultView {
  readonly schemaVersion: 1;
  readonly target: DesktopWindowTargetView;
  readonly root: DesktopUiaNodeView;
  readonly nodeCount: number;
  readonly truncated: boolean;
  readonly maxDepthReached: boolean;
  readonly durationMs: number;
}

// ======================== Module 4B/4C: 受控桌面 GUI 操作 ========================

export interface GuiWindowTargetView {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
}

export type GuiCoordinateSpaceView = "client" | "window";

export type GuiFocusPolicyView = "require_foreground" | "allow_activate";

export type GuiMouseButtonView = "left" | "right";

export type GuiClickCountView = 1 | 2;

export type GuiPointView =
  | {
      readonly unit: "normalized";
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly unit: "pixels";
      readonly x: number;
      readonly y: number;
    };

export type GuiRegionRectView =
  | {
      readonly unit: "normalized";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly unit: "pixels";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };

export type GuiAllowedKeyNameView =
  | "ctrl+a"
  | "backspace"
  | "escape"
  | "tab"
  | "up"
  | "down"
  | "left"
  | "right"
  | "home"
  | "end"
  | "enter"
  | "ctrl+enter";

export type GuiActionKindView =
  | "click"
  | "scroll"
  | "type_text"
  | "hotkey"
  | "submit_key"
  | "submit_click";

export type GuiRiskTierView = "T0" | "T1" | "T2" | "T3" | "T4";

export type GuiActionView =
  | {
      readonly kind: "click";
      readonly point: GuiPointView;
      readonly button?: GuiMouseButtonView;
      readonly clickCount?: GuiClickCountView;
      readonly coordinateSpace?: GuiCoordinateSpaceView;
      readonly intentSummary?: string;
    }
  | {
      readonly kind: "scroll";
      readonly point: GuiPointView;
      readonly deltaY: number;
      readonly deltaX?: number;
      readonly coordinateSpace?: GuiCoordinateSpaceView;
      readonly intentSummary?: string;
    }
  | {
      readonly kind: "type_text";
      readonly text: string;
      readonly intentSummary?: string;
    }
  | {
      readonly kind: "hotkey";
      readonly key: string;
      readonly intentSummary?: string;
    }
  | {
      readonly kind: "submit_key";
      readonly key: string;
      readonly intentSummary?: string;
    }
  | {
      readonly kind: "submit_click";
      readonly point: GuiPointView;
      readonly button?: GuiMouseButtonView;
      readonly clickCount?: GuiClickCountView;
      readonly coordinateSpace?: GuiCoordinateSpaceView;
      readonly intentSummary?: string;
    };

export type GuiGrantHealthView =
  | "active"
  | "binding_mismatch"
  | "circuit_open"
  | "window_not_found"
  | "minimized"
  | "hidden"
  | "cloaked";

export interface GuiWriteGrantView {
  readonly id: string;
  readonly label: string;
  readonly target: GuiWindowTargetView;
  readonly allowedActions: readonly GuiActionKindView[];
  readonly allowedRegions: readonly GuiRegionRectView[];
  readonly coordinateSpace: GuiCoordinateSpaceView;
  readonly allowActivate: boolean;
  readonly observerBindingId?: string;
  readonly enabled: boolean;
  readonly health: GuiGrantHealthView;
  readonly consecutiveFailures: number;
  readonly lastFailureReason?: string;
  readonly windowTitleSnapshot: string;
  readonly processNameSnapshot: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastExecutedAt?: string;
}

export interface DesktopOperatorSettingsView {
  readonly schemaVersion: 1;
  readonly enabled: boolean;
  readonly allowChatProposals: boolean;
  readonly maxActionsPerMinute: number;
  readonly maxConsecutiveFailures: number;
  readonly maxTextLength: number;
  readonly captureFrameFingerprints: boolean;
  readonly approvalTimeoutMs: number;
  readonly updatedAt: string;
}

export interface UpdateDesktopOperatorSettingsInputView {
  readonly enabled?: boolean;
  readonly allowChatProposals?: boolean;
  readonly maxActionsPerMinute?: number;
  readonly maxConsecutiveFailures?: number;
  readonly maxTextLength?: number;
  readonly captureFrameFingerprints?: boolean;
  readonly approvalTimeoutMs?: number;
}

export interface GuiFrameFingerprintSnapshotView {
  readonly sha256: string;
  readonly dHash: string;
  readonly capturedAt: string;
}

export type GuiActionReceiptStatusView =
  | "completed"
  | "blocked_paused"
  | "blocked_disabled"
  | "blocked_grant_disabled"
  | "blocked_action_not_allowed"
  | "blocked_confirm_required"
  | "blocked_t4"
  | "blocked_credential"
  | "blocked_rate_limited"
  | "approval_rejected"
  | "approval_expired"
  | "blocked_reverify_failed"
  | "binding_mismatch"
  | "failed";

export interface GuiActionReceiptView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly grantId: string;
  readonly grantLabel: string;
  readonly target: GuiWindowTargetView;
  readonly actionKind: GuiActionKindView;
  readonly tier: GuiRiskTierView;
  readonly status: GuiActionReceiptStatusView;
  readonly summary: string;
  readonly focusPolicy: GuiFocusPolicyView;
  readonly approvalId?: string;
  readonly approvalStatus?: "approved" | "rejected" | "expired";
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly beforeFrameFingerprint?: GuiFrameFingerprintSnapshotView;
  readonly afterFrameFingerprint?: GuiFrameFingerprintSnapshotView;
  readonly frameChanged?: boolean;
  readonly durationMs: number;
  readonly executedAt: string;
}

export type GuiAuditKindView =
  | "settings.updated"
  | "grant.added"
  | "grant.updated"
  | "grant.removed"
  | "grant.mismatch_disarmed"
  | "grant.circuit_opened"
  | "preflight.checked"
  | "action.completed"
  | "action.blocked"
  | "action.failed"
  | "action.approval_denied"
  | "chat_proposal.queued"
  | "chat_proposal.blocked";

export interface GuiAuditRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly kind: GuiAuditKindView;
  readonly summary: string;
  readonly grantId?: string;
  readonly receiptId?: string;
  readonly createdAt: string;
}

export interface DesktopOperatorCountersView {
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

export interface DesktopOperatorSnapshotView {
  readonly settings: DesktopOperatorSettingsView;
  readonly grants: readonly GuiWriteGrantView[];
  readonly recentReceipts: readonly GuiActionReceiptView[];
  readonly recentAudits: readonly GuiAuditRecordView[];
  readonly counters: DesktopOperatorCountersView;
  readonly paused: boolean;
}

export interface AddGuiGrantInputView {
  readonly label: string;
  readonly target: GuiWindowTargetView;
  readonly allowedActions: readonly GuiActionKindView[];
  readonly allowedRegions: readonly GuiRegionRectView[];
  readonly coordinateSpace?: GuiCoordinateSpaceView;
  readonly allowActivate?: boolean;
  readonly observerBindingId?: string;
  readonly enabled?: boolean;
  readonly confirm: true;
}

export interface UpdateGuiGrantPatchView {
  readonly label?: string;
  readonly allowedActions?: readonly GuiActionKindView[];
  readonly allowedRegions?: readonly GuiRegionRectView[];
  readonly coordinateSpace?: GuiCoordinateSpaceView;
  readonly allowActivate?: boolean;
  readonly observerBindingId?: string | null;
  readonly enabled?: boolean;
}

export interface PreflightGuiGrantOptionsView {
  readonly coordinateSpace?: GuiCoordinateSpaceView;
  readonly point?: GuiPointView;
}

export interface DesktopOperatorWindowSnapshotView {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
  readonly processName: string;
  readonly title: string;
  readonly className: string;
  readonly state: "normal" | "minimized" | "maximized" | "hidden" | "cloaked";
  readonly bounds: DesktopPixelRectView;
  readonly clientBounds: DesktopPixelRectView;
  readonly dpi: number;
  readonly scaleFactor: number;
  readonly isForeground: boolean;
  readonly isMinimized: boolean;
  readonly isVisible: boolean;
  readonly isCloaked: boolean;
}

export interface DesktopOperatorResolvedPointView {
  readonly localX: number;
  readonly localY: number;
  readonly screenX: number;
  readonly screenY: number;
}

export interface DesktopOperatorPreflightResultView {
  readonly schemaVersion: 1;
  readonly checkedAt: string;
  readonly target: GuiWindowTargetView;
  readonly window: DesktopOperatorWindowSnapshotView;
  readonly operable: boolean;
  readonly blockers: readonly string[];
  readonly isForeground: boolean;
  readonly resolvedPoint?: DesktopOperatorResolvedPointView;
  readonly inAllowedRegion?: boolean;
  readonly occluded?: boolean;
  readonly hitRootHwnd?: string;
}

/* ==================== QQ 窗口受控私聊视图类型（Module 2B） ==================== */

export type QqWindowFocusModeView = "queue_wait" | "temporary_activate_restore";

export type QqWindowHealthView =
  | "active"
  | "binding_mismatch"
  | "circuit_open"
  | "window_not_found"
  | "minimized"
  | "hidden"
  | "cloaked";

export interface QqWindowBindingView {
  readonly id: string;
  readonly label: string;
  readonly target: GuiWindowTargetView;
  readonly allowedPeerTitles: readonly string[];
  readonly coordinateSpace: GuiCoordinateSpaceView;
  readonly chatCrop: DesktopBindingCropRectView;
  readonly inputRegion: GuiRegionRectView;
  readonly inputPoint: GuiPointView;
  readonly submitKey: "enter" | "ctrl+enter";
  readonly enabled: boolean;
  readonly health: QqWindowHealthView;
  readonly consecutiveFailures: number;
  readonly lastFailureReason?: string;
  readonly windowTitleSnapshot: string;
  readonly processNameSnapshot: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastCheckedAt?: string;
  readonly lastRepliedAt?: string;
}

export interface QqWindowBridgeSettingsView {
  readonly schemaVersion: 1;
  readonly enabled: boolean;
  readonly pollingEnabled: boolean;
  readonly pollIntervalMs: number;
  readonly focusMode: QqWindowFocusModeView;
  readonly ocrPreScreenEnabled: boolean;
  readonly ocrLanguage: string;
  readonly ocrScaleFactor: number;
  readonly visionMaxTokens: number;
  readonly diffPixelDeltaThreshold: number;
  readonly diffMinChangedPixelRatio: number;
  readonly diffMinDHashDistance: number;
  readonly maxRepliesPerMinute: number;
  readonly maxConsecutiveFailures: number;
  readonly maxReplyChars: number;
  readonly maxSegments: number;
  readonly queueTtlMs: number;
  readonly updatedAt: string;
}

export interface UpdateQqWindowBridgeSettingsViewInput {
  readonly enabled?: boolean;
  readonly pollingEnabled?: boolean;
  readonly pollIntervalMs?: number;
  readonly focusMode?: QqWindowFocusModeView;
  readonly ocrPreScreenEnabled?: boolean;
  readonly ocrLanguage?: string;
  readonly ocrScaleFactor?: number;
  readonly visionMaxTokens?: number;
  readonly maxRepliesPerMinute?: number;
  readonly maxConsecutiveFailures?: number;
  readonly maxReplyChars?: number;
  readonly maxSegments?: number;
  readonly queueTtlMs?: number;
  readonly confirm?: boolean;
}

export interface QqWindowBridgeRuntimeStateView {
  readonly schemaVersion: 1;
  readonly baselineSeeded: boolean;
  readonly seenFingerprints: readonly string[];
  readonly recentOutboundTexts: readonly string[];
  readonly lastFrameSha256?: string;
  readonly lastOcrTextSha256?: string;
  readonly updatedAt: string;
}

export interface QqWindowPendingReplyView {
  readonly id: string;
  readonly peerTitle: string;
  readonly inboundFingerprint: string;
  readonly inboundPreview: string;
  readonly expectedFrameSha256: string;
  readonly segments: readonly string[];
  readonly sessionId: string;
  readonly queuedAt: string;
  readonly expiresAt: string;
  readonly attempts: number;
  readonly lastWaitReason?: string;
}

export type QqWindowExchangeStatusView =
  | "replied"
  | "proactive_sent"
  | "queued_waiting_focus"
  | "queue_expired"
  | "ignored_disabled"
  | "ignored_no_binding"
  | "ignored_unchanged"
  | "ignored_blank"
  | "ignored_ocr_unchanged"
  | "ignored_window_unavailable"
  | "ignored_baseline"
  | "ignored_peer_not_whitelisted"
  | "ignored_last_is_self"
  | "ignored_no_left_message"
  | "ignored_low_confidence"
  | "ignored_echo"
  | "ignored_duplicate"
  | "blocked_paused"
  | "blocked_budget"
  | "blocked_rate_limited"
  | "blocked_outbound_safety"
  | "blocked_circuit_open"
  | "binding_mismatch"
  | "failed";

export interface QqWindowExchangeRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly bindingId?: string;
  readonly status: QqWindowExchangeStatusView;
  readonly peerTitle?: string;
  readonly inboundFingerprint?: string;
  readonly inboundPreview?: string;
  readonly outboundPreview?: string;
  readonly segmentCount?: number;
  readonly focusMode: QqWindowFocusModeView;
  readonly activated?: boolean;
  readonly focusRestored?: boolean;
  readonly usedCloudApi: boolean;
  readonly errorCode?: string;
  readonly diagnostic?: string;
  readonly durationMs: number;
  readonly createdAt: string;
}

export interface QqWindowBridgeAuditRecordView {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly kind: string;
  readonly summary: string;
  readonly bindingId?: string;
  readonly createdAt: string;
}

export interface QqWindowBridgeCountersView {
  readonly polls: number;
  readonly captures: number;
  readonly unchangedSkipped: number;
  readonly ocrSkipped: number;
  readonly visionCalls: number;
  readonly inboundDetected: number;
  readonly repliesSent: number;
  readonly proactiveSent: number;
  readonly repliesQueued: number;
  readonly blockedByPause: number;
  readonly blockedByBudget: number;
  readonly blockedByRateLimit: number;
  readonly blockedBySafety: number;
  readonly mismatchDisarmed: number;
  readonly circuitOpened: number;
}

export interface QqWindowBridgeSnapshotView {
  readonly settings: QqWindowBridgeSettingsView;
  readonly binding: QqWindowBindingView | null;
  readonly state: QqWindowBridgeRuntimeStateView;
  readonly pendingReply: QqWindowPendingReplyView | null;
  readonly recentExchanges: readonly QqWindowExchangeRecordView[];
  readonly recentAudits: readonly QqWindowBridgeAuditRecordView[];
  readonly counters: QqWindowBridgeCountersView;
  readonly paused: boolean;
  readonly pollingActive: boolean;
}

export interface BindQqWindowViewInput {
  readonly label?: string;
  readonly target: GuiWindowTargetView;
  readonly allowedPeerTitles: readonly string[];
  readonly coordinateSpace?: GuiCoordinateSpaceView;
  readonly chatCrop?: DesktopBindingCropRectView;
  readonly inputRegion?: GuiRegionRectView;
  readonly inputPoint?: GuiPointView;
  readonly submitKey?: "enter" | "ctrl+enter";
  readonly enabled?: boolean;
  readonly confirm: true;
}

export interface UpdateQqWindowBindingViewPatch {
  readonly label?: string;
  readonly allowedPeerTitles?: readonly string[];
  readonly coordinateSpace?: GuiCoordinateSpaceView;
  readonly chatCrop?: DesktopBindingCropRectView;
  readonly inputRegion?: GuiRegionRectView;
  readonly inputPoint?: GuiPointView;
  readonly submitKey?: "enter" | "ctrl+enter";
  readonly enabled?: boolean;
}

export interface SendQqWindowMessageViewInput {
  readonly peerTitle: string;
  readonly text: string;
  readonly confirm: true;
}
