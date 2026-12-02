/**
 * 值班台的只读视图类型。
 *
 * 字段与 Kotana `WebConsoleService` 返回的形状保持一致；这里只声明展示需要的结构，
 * 不依赖 Runtime 源码，也不包含任何写入方法。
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

/** 长期记忆。 */
export interface Memory {
  readonly id: string;
  readonly type: MemoryType;
  readonly content: string;
  readonly status: MemoryStatus;
  readonly tags?: readonly string[];
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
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
