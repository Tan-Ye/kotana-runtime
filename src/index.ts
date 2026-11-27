/** Kotana Runtime 的公共包入口；后续核心模块会从这里逐步导出。 */
export const KOTANA_RUNTIME_VERSION = "0.1.0" as const;

/** 导出模型无关的消息领域模型。 */
export {
  createMessage,
  type CreateMessageInput,
  type Message,
  type MessageRole,
  type MessageToolCall,
} from "./domain/message.js";

/** 导出会话领域模型。 */
export {
  appendMessage,
  closeSession,
  createCompanionSession,
  createSession,
  isCompanionSession,
  COMPANION_SESSION_ID,
  COMPANION_SESSION_TITLE,
  type CreateSessionInput,
  type Session,
  type SessionKind,
  type SessionStatus,
} from "./domain/session.js";

/** 导出模式领域模型。 */
export {
  createModeState,
  switchMode,
  type CreateModeStateInput,
  type Mode,
  type ModeState,
} from "./domain/mode.js";

/** 导出记忆领域模型。 */
export {
  archiveMemory,
  createMemory,
  updateMemory,
  type CreateMemoryInput,
  type Memory,
  type MemoryStatus,
  type MemoryType,
  type UpdateMemoryInput,
} from "./domain/memory.js";

/** 导出任务领域模型。 */
export {
  createTask,
  transitionTask,
  type CreateTaskInput,
  type Task,
  type TaskStatus,
} from "./domain/task.js";

/** 导出模型无关的应用命令提案。 */
export {
  createRuntimeCommand,
  type ArchiveMemoryRuntimeCommand,
  type CreateMemoryRuntimeCommand,
  type CreateRuntimeCommandInput,
  type RuntimeCommand,
  type RuntimeCommandKind,
  type UpdateMemoryRuntimeCommand,
} from "./domain/runtime-command.js";
/** 导出运行状态快照领域模型。 */
export {
  createRuntimeState,
  type CreateRuntimeStateInput,
  type RuntimeState,
} from "./domain/runtime-state.js";
/** 导出技能领域模型。 */
export {
  type Skill,
  type SkillTool,
  type SkillToolHandler,
  type ToolInput,
  type ToolExecutionContext,
} from "./domain/skill.js";

/** 导出工具权限定义。 */
export {
  DEFAULT_TOOL_PERMISSIONS,
  TOOL_PERMISSIONS,
  getToolPermissions,
  isToolPermission,
  type ToolPermission,
} from "./domain/tool-permission.js";

/** 导出工具参数 Schema 校验函数。 */
export {
  validateToolSchema,
  type SupportedToolSchemaType,
} from "./domain/tool-schema.js";

/** 导出统一的时间解析工具函数。 */
export { normalizeIsoTimestamp } from "./domain/time.js";

/** 导出运行时配置解析函数。 */
export {
  loadProviderConfig,
  validateProviderConfig,
  ProviderConfigValidationError,
  type ProviderConfigOptions,
} from "./runtime/provider-config.js";

export {
  ensureDataDirectory,
  loadRuntimeConfig,
  resolveCommandApprovalMode,
  resolveDataDirectory,
  resolveRuntimeEnvironment,
  type DataDirectoryOptions,
  type RuntimeConfig,
  type RuntimeConfigOptions,
  type RuntimeEnvironment,
} from "./runtime/config.js";

/** 导出运行日志领域模型和创建函数。 */
export {
  createRunLogEvent,
  type CreateRunLogEventInput,
  type RunLogEvent,
  type RunLogEventType,
  type RunLogLevel,
} from "./domain/run-log.js";

/** 导出记忆持久化端口。 */
export type {
  MemoryListOptions,
  MemorySearchOptions,
  MemoryStore,
} from "./ports/memory-store.js";

/** 导出会话持久化端口。 */
export type { SessionStore } from "./ports/session-store.js";

/** 导出运行日志端口。 */
export type { RunLogFilter, RunLogger } from "./ports/run-logger.js";

/** 导出命令审批端口。 */
export type {
  RuntimeCommandApproval,
  RuntimeCommandApprovalMode,
  RuntimeCommandApprovalStatus,
  RuntimeCommandApprover,
} from "./ports/runtime-command-approver.js";
/** 导出运行状态持久化端口。 */
export type { RuntimeStateStore } from "./ports/runtime-state-store.js";
/** 导出模型 Provider 端口及其规范化数据类型。 */
export type { ProviderConfig } from "./ports/provider-config.js";

export type {
  Provider,
  ProviderFinishReason,
  ProviderRequest,
  ProviderResponse,
  ProviderStreamCompleted,
  ProviderStreamEvent,
  ProviderStreamTextDelta,
  ProviderStreamToolCallDelta,
  ProviderToolCall,
  ProviderToolDefinition,
  ProviderUsage,
} from "./ports/provider.js";

/** 导出技能注册端口。 */
export type {
  RegisteredSkillTool,
  SkillRegistry,
} from "./ports/skill-registry.js";

/** 导出工具调度端口。 */
export type {
  DispatchableTool,
  ToolDispatchOptions,
  ToolDispatcher,
  ToolExecutionError,
  ToolExecutionErrorCode,
  ToolExecutionResult,
} from "./ports/tool-dispatcher.js";

/** 导出 Mode / Task 应用服务。 */
export {
  ModeTaskService,
  type CreateTaskCommand,
  type ModeTaskServiceOptions,
  type RuntimeStateReader,
} from "./application/mode-task-service.js";
/** 导出命令审批和执行应用服务。 */
export {
  RuntimeCommandService,
  type RuntimeCommandExecutionError,
  type RuntimeCommandExecutionResult,
  type RuntimeCommandExecutionContext,
  type RuntimeCommandExecutionStatus,
  type RuntimeCommandServiceOptions,
} from "./application/runtime-command-service.js";
/** 导出记忆应用服务。 */
export {
  MemoryService,
  type CreateMemoryCommand,
  type MemoryServiceOptions,
  type UpdateMemoryCommand,
} from "./application/memory-service.js";

/** 导出提示装配器；人格、模式、记忆、任务和技能都从这里进入上下文。 */
export {
  LocalPromptAssembler,
  type PromptAssembler,
  type PromptAssemblerInput,
} from "./application/prompt-assembler.js";

/** 导出记忆相关度排序端口与两种实现：本地主题词与嵌入向量。 */
export { TopicMemoryRanker } from "./application/topic-memory-ranker.js";
export {
  EmbeddingMemoryRanker,
  type EmbeddingMemoryRankerOptions,
} from "./application/embedding-memory-ranker.js";
export {
  SiliconFlowEmbeddingProvider,
  SiliconFlowEmbeddingError,
  type SiliconFlowEmbeddingOptions,
} from "./adapters/embeddings/siliconflow-embedding-provider.js";
export type {
  EmbeddingProvider,
  EmbeddingRequest,
} from "./ports/embedding-provider.js";
export {
  loadEmbeddingConfig,
  type EmbeddingConfig,
  type LoadEmbeddingConfigOptions,
} from "./runtime/embedding-config.js";
export type {
  MemoryRanker,
  MemoryRankQuery,
  RankedMemory,
} from "./ports/memory-ranker.js";

/** 导出会话应用服务。 */
export {
  SessionService,
  type SessionServiceOptions,
} from "./application/session-service.js";

/** 导出 Runtime 应用服务。 */
export {
  RuntimeService,
  RuntimeCancellationError,
  type RuntimeRunInput,
  type RuntimeRunResult,
  type RuntimeServiceOptions,
  type RuntimeStreamCompleted,
  type RuntimeStreamEvent,
  type RuntimeStreamTextDelta,
} from "./application/runtime-service.js";

/** 导出本地策略命令审批器。 */
export {
  LocalCommandApprover,
  type LocalCommandApproverOptions,
} from "./adapters/approvals/local-command-approver.js";

/** 导出 Runtime 统一组装入口。 */
export {
  createRuntime,
  type CreateRuntimeOptions,
  type RuntimeComponents,
} from "./runtime/create-runtime.js";

/** 导出本地 JSON 记忆存储适配器。 */
export {
  FileMemoryStore,
  type FileMemoryStoreOptions,
} from "./adapters/persistence/file-memory-store.js";

/** 导出本地 JSON 会话存储适配器。 */
export {
  FileSessionStore,
  type FileSessionStoreOptions,
} from "./adapters/persistence/file-session-store.js";

/** 导出本地运行状态 JSON 文件适配器。 */
export {
  FileRuntimeStateStore,
  type FileRuntimeStateStoreOptions,
} from "./adapters/persistence/file-runtime-state-store.js";
/** 导出本地 JSONL 运行日志适配器。 */
export {
  FileRunLogger,
  type FileRunLoggerOptions,
} from "./adapters/logging/file-run-logger.js";

/** 导出 DeepSeek Provider 适配器。 */
export {
  DeepSeekProvider,
  DeepSeekProviderError,
  type DeepSeekProviderErrorKind,
  type DeepSeekProviderOptions,
} from "./adapters/providers/deepseek-provider.js";

/** 导出 OpenAI 兼容 Provider 适配器；硅基流动、Kimi、GLM 等都可复用。 */
export {
  OpenAICompatibleProvider,
  type OpenAICompatibleProviderOptions,
} from "./adapters/providers/openai-compatible-provider.js";

/** 导出用于离线开发和测试的 FakeProvider。 */
export {
  FakeProvider,
  type FakeProviderOptions,
} from "./adapters/providers/fake-provider.js";

/** 导出进程内技能注册表。 */
export { InMemorySkillRegistry } from "./adapters/skills/in-memory-skill-registry.js";

/** 导出进程内工具调度器和参数校验函数。 */
export {
  InMemoryToolDispatcher,
  validateToolArguments,
  type InMemoryToolDispatcherOptions,
} from "./adapters/skills/in-memory-tool-dispatcher.js";

/** 导出本地文件写入队列。 */
export { FileWriteQueue } from "./adapters/persistence/file-write-queue.js";



















/** 导出 Provider 请求限流器。 */
export {
  RequestRateLimiter,
  createAbortError,
  type RequestRateLimiterOptions,
} from "./adapters/providers/request-rate-limiter.js";

/** 导出 Runtime 对外稳定门面。 */
export {
  RuntimeFacade,
  type ProviderConfigView,
  type RuntimeFacadeOptions,
  type SkillView,
  type ToolView,
} from "./application/runtime-facade.js";

/** 导出 SDK 和本地传输实现。 */
export {
  KotanaClient,
  LocalKotanaClient,
  LocalKotanaTransport,
  createLocalKotanaClient,
  createRuntimeFacade,
  mergeProviderSettings,
  KotanaSdkError,
  KotanaCancellationError,
  isKotanaCancellationError,
  normalizeSdkError,
  getChatEventText,
  type ChatCompletedEvent,
  type ChatInput,
  type ChatResult,
  type ChatRunHandle,
  type ChatStreamEvent,
  type ChatTextDeltaEvent,
  type ChatToolCompletedEvent,
  type ChatToolStartedEvent,
  type KotanaTransport,
  type ProviderSettingsInput,
} from "./sdk/index.js";













