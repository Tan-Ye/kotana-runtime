/** Kotana Runtime 的公共包入口；后续核心模块会从这里逐步导出。 */
export const KOTANA_RUNTIME_VERSION = "0.1.0" as const;

/** 导出模型无关的消息领域模型。 */
export {
  createMessage,
  type CreateMessageInput,
  type Message,
  type MessageRole,
  type MessageToolCall,
  type MessageTurnOutcome,
} from "./domain/message.js";

/** 导出会话领域模型。 */
export {
  annotateMessageMetadata,
  appendMessage,
  closeSession,
  createCompanionSession,
  createSession,
  isCompanionSession,
  isExternalContactSessionId,
  isOwnerCompanionSession,
  COMPANION_SESSION_ID,
  COMPANION_SESSION_TITLE,
  EXTERNAL_CONTACT_SESSION_PREFIX,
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
} from "persistent-memory";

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

/** 导出持续个体核心（Individual Core）领域模型、端口、适配器与服务。 */
export {
  DEFAULT_FRESH_EXPRESSION_STYLE,
  DEFAULT_SELF_AWARENESS,
  IndividualDomainError,
  LEGACY_DAFEIYU_EXPRESSION_STYLE,
  MAX_COMPAT_DESCRIPTION_LENGTH,
  MAX_COMPAT_SUMMARY_LENGTH,
  MAX_INDIVIDUAL_NAME_LENGTH,
  MAX_STYLE_PHRASES,
  PERSONALITY_EVOLUTION_LIMITS,
  PERSONALITY_TRAIT_KEYS,
  PERSONALITY_TRAIT_LABELS,
  applyIndividualTemplate,
  applyPersonalityRollback,
  computeIndividualTimeView,
  createFreshIndividualState,
  createLegacyDafeiyuOverlay,
  createLegacyImportedIndividualState,
  evaluatePersonalityEvolution,
  formatSentenceLength,
  generateBaselineTraits,
  getActiveTransientState,
  getSystemTimezone,
  isExpressionStyle,
  isIndividualState,
  isPersonalityAuditRecord,
  isPersonalityTraits,
  normalizeIndividualTimestamp,
  projectIndividualToPersona,
  renameIndividual,
  setTransientPersonalityState,
  summarizePersonalityTraits,
  updateIndividualExpressionStyle,
  type BirthRecord,
  type CreateFreshIndividualInput,
  type CreateLegacyImportedIndividualInput,
  type ExpressionStyle,
  type IndividualErrorCode,
  type IndividualIdentity,
  type IndividualOriginMode,
  type IndividualState,
  type IndividualTemplateId,
  type IndividualTimeView,
  type IndividualTimeline,
  type LegacyPersonaOverlay,
  type NameChangeRecord,
  type PersonalityAuditRecord,
  type PersonalityEvolutionActor,
  type PersonalityEvolutionProposal,
  type PersonalityState,
  type PersonalityTraitKey,
  type PersonalityTraits,
  type SelfAwareness,
  type TransientPersonalityState,
  type UpdateExpressionStyleInput,
} from "./domain/individual.js";
export type {
  IndividualStateStore,
  PersonalityAuditListOptions,
  PersonalityAuditStore,
} from "./ports/individual-store.js";
export {
  FileIndividualStateStore,
  FilePersonalityAuditStore,
  type FileIndividualStateStoreOptions,
  type FilePersonalityAuditStoreOptions,
} from "./adapters/persistence/file-individual-store.js";
export {
  IndividualBackedPersonaService,
  IndividualService,
  type IndividualServiceOptions,
  type IndividualSnapshot,
} from "./application/individual-service.js";

/** 导出 Stage 4 内在状态与自主生活闭环（Life Engine）。 */
export {
  ATTENTION_PRIORITIES,
  EMOTION_KEYS,
  EMOTION_LABELS,
  EMOTION_SPECS,
  HOME_SUBDIRECTORIES,
  LIFE_ACTIVITY_KINDS,
  LIFE_ACTIVITY_LABELS,
  LIFE_SCHEMA_VERSION,
  DEFAULT_MAX_TOPIC_EXPLORATIONS_PER_DAY_SETTING,
  MAX_TOPIC_EXPLORATIONS_PER_DAY_SETTING,
  LifeDomainError,
  MOOD_KINDS,
  MOOD_LABELS,
  NEED_HOURLY_GROWTH,
  NEED_KEYS,
  NEED_LABELS,
  NEGATIVE_EMOTION_KEYS,
  applyActivityOutcomeToState,
  applyEmotionStimulus,
  applyUserConversationFeedback,
  canInterruptAttention,
  canSendLightShare,
  computeMoodState,
  createDefaultLifeSettings,
  createInitialLifeState,
  createLifeGoal,
  evolveLifeState,
  formatLocalDayKey,
  isHomeSubdirectory,
  isInDndWindow,
  isLifeActivityRecord,
  isLifeCheckpoint,
  isLifeGoal,
  isLifeSettings,
  isLifeState,
  isReadingProgressEntry,
  mergeLifeSettings,
  recordLightShareSent,
  transitionAttention,
  type ActivityOutcomeEffect,
  type AttentionFocusKind,
  type AttentionState,
  type EmotionKey,
  type EmotionSpec,
  type EmotionStimulusTrack,
  type HomeSubdirectory,
  type LifeActivityKind,
  type LifeActivityRecord,
  type LifeActivityStatus,
  type LifeCheckpoint,
  type LifeErrorCode,
  type LifeGoal,
  type LifeGoalStatus,
  type LifeInterruptionReason,
  type LifeSettings,
  type LifeShareState,
  type LifeState,
  type MoodKind,
  type MoodState,
  type NeedKey,
  type ReadingProgressEntry,
  type UpdateLifeSettingsInput,
  type WritableHomeSubdirectory,
} from "./domain/life.js";
export {
  BOOK_DOSSIER_SCHEMA_VERSION,
  computeReadingPercent,
  createEmptyBookDossier,
  formatBookDossierForPrompt,
  isBookFormat,
  isBookReadingDossier,
  mergeBookDossier,
  renderBookDossierMarkdown,
  renderBookQuoteMarkdown,
  renderBookReviewFallbackMarkdown,
  slugifyBookTitle,
  type BookCharacterNote,
  type BookDossierUpdateInput,
  type BookFormat,
  type BookQuoteEntry,
  type BookReadingDossier,
  type BookshelfItemView,
} from "./domain/book-reading.js";
export {
  DEFAULT_MAX_TOPIC_EXPLORATIONS_PER_DAY,
  MAX_EXPLORE_QUERY_CHARS,
  MAX_EXPLORE_SOURCES_PER_RUN,
  MAX_TOPIC_EXPLORATIONS_PER_DAY,
  deriveFallbackExplorationQuery,
  isSafeHttpUrl,
  parseTopicExplorationResponse,
  pickRelevantLinks,
  renderTopicExplorationBriefMarkdown,
  sanitizeExplorationQuery,
  type TopicExplorationBrief,
  type TopicExplorationCandidateLink,
  type TopicExplorationMode,
  type TopicExplorationRecommendedSource,
  type TopicExplorationSource,
} from "./domain/topic-exploration.js";
export {
  MAX_RECOMMENDATIONS_PER_ACTIVITY,
  MAX_SOURCE_RECOMMENDATIONS,
  SOURCE_RECOMMENDATION_SCHEMA_VERSION,
  createSourceRecommendation,
  decideSourceRecommendation,
  extractCandidateSourcesFromExploration,
  isSourceRecommendation,
  mergeSourceRecommendations,
  normalizeRecommendationUrl,
  type CreateSourceRecommendationInput,
  type DecideSourceRecommendationDomainInput,
  type RecommendedSourceKind,
  type SourceRecommendation,
  type SourceRecommendationStatus,
} from "./domain/source-recommendation.js";
export {
  evaluateActivityDecision,
  pickExplorationBand,
  type ActivityDecisionResult,
  type DecisionCandidate,
  type DecisionContext,
  type ExcludedCandidate,
  type ExplorationBand,
  type ScoredDecisionCandidate,
  type UnreadBookCandidate,
  type UtilityScoreBreakdown,
} from "./domain/life-decision.js";
export type {
  LifeActivityListOptions,
  LifeStore,
} from "./ports/life-store.js";
export type {
  BookChunkResult,
  HomeBookEntry,
  HomeFileEntry,
  HomeSpace,
  WriteHomeFileResult,
} from "./ports/home-space.js";
export {
  FileLifeStore,
  type FileLifeStoreOptions,
} from "./adapters/persistence/file-life-store.js";
export {
  FileHomeSpace,
  normalizeRelativeHomePath,
  type FileHomeSpaceOptions,
} from "./adapters/persistence/file-home-space.js";
export {
  LifeEngineService,
  type LifeEngineServiceOptions,
  type LifeSnapshot,
  type LifeTickResult,
} from "./application/life-engine-service.js";

/** 导出 Stage 5.1 成长与反思（Growth & Reflection）。 */
export {
  GROWTH_SCHEMA_VERSION,
  GrowthDomainError,
  INTEREST_STAGES,
  INTEREST_STAGE_LABELS,
  REFLECTION_PERIOD_LABELS,
  appendWorkRevision,
  applyInterestDecay,
  createLongTermGoal,
  createPersonalWork,
  deriveMonthlyPersonalityProposal,
  evaluateStalledGoals,
  formatReflectionPeriodKey,
  isGrowthAuditRecord,
  isInterestItem,
  isLongTermGoal,
  isPersonalWork,
  isReflectionReport,
  isVerifiedSkill,
  normalizeInterestTopic,
  recordGoalStepOutcome,
  recordInterestEngagement,
  recordVerifiedSkillExecution,
  slugifyWorkTitle,
  summarizePersonalityConsistency,
  type GrowthAuditKind,
  type GrowthAuditRecord,
  type GrowthErrorCode,
  type InterestItem,
  type InterestStage,
  type LongTermGoal,
  type LongTermGoalStatus,
  type LongTermPlanStep,
  type MonthlyPersonalityProposal,
  type PersonalWork,
  type PersonalWorkRevision,
  type PersonalWorkStatus,
  type ReflectionPeriod,
  type ReflectionReport,
  type VerifiedSkill,
} from "./domain/growth.js";
export type {
  GrowthAuditListOptions,
  GrowthStore,
  ReflectionListOptions,
} from "./ports/growth-store.js";
export {
  FileGrowthStore,
  type FileGrowthStoreOptions,
} from "./adapters/persistence/file-growth-store.js";
export {
  GrowthReflectionService,
  type GrowthReflectionServiceOptions,
  type GrowthSummary,
  type GrowthSyncResult,
} from "./application/growth-reflection-service.js";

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
} from "persistent-memory";

/** 导出会话持久化端口。 */
export type { SessionStore } from "./ports/session-store.js";

/** 导出运行日志端口。 */
export type { RunLogFilter, RunLogger } from "./ports/run-logger.js";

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

/** 导出 Mode / Task 应用服务。 */
export {
  ModeTaskService,
  type CreateTaskCommand,
  type ModeTaskServiceOptions,
  type RuntimeStateReader,
} from "./application/mode-task-service.js";
/** 导出命令执行应用服务。 */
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
  MemoryRetriever,
  MemoryService,
  type CreateMemoryCommand,
  type MemoryRetrievalResult,
  type MemoryRetrieverOptions,
  type MemoryServiceOptions,
  type RetrieveMemoriesOptions,
  type UpdateMemoryCommand,
} from "persistent-memory";

/** 导出 Stage 2 真实经历与主体隔离记忆（Experience Layer）。 */
export {
  DEFAULT_ARCHIVED_SUMMARY_WEIGHT,
  DEFAULT_DEMOTED_WEIGHT,
  EXPERIENCE_SCHEMA_VERSION,
  createExperienceTopicConflictResolver,
  filterOutboundMemories,
  getExperienceScopeKey,
  guardExperienceWrite,
  hasExperienceMetadata,
  isLocalOnlyMemory,
  readExperienceMetadata,
  stripLegacyFlag,
  withExperienceMetadata,
  type ExperienceConflictMeta,
  type ExperienceForgettingMeta,
  type ExperienceForgettingStage,
  type ExperienceGuardResult,
  type ExperienceMetadata,
  type ExperiencePrivacy,
  type ExperienceSource,
  type ExperienceSubjectType,
  type ExperienceVerification,
  type ExperienceWriteInput,
  type ResolvedExperienceMetadata,
} from "./domain/experience.js";
export {
  computeExperienceScore,
  createExperienceScoreAdjuster,
  inferQuerySubjectHints,
} from "./domain/experience-ranking.js";
export {
  ExperienceService,
  type ArchiveWithSummaryResult,
  type DemoteStaleResult,
  type ExperienceServiceOptions,
  type RecordExperienceInput,
  type RecordExperienceResult,
} from "./application/experience-service.js";

/** 导出提示装配器；人格、模式、记忆、任务和技能都从这里进入上下文。 */
export {
  LocalPromptAssembler,
  type PromptAssembler,
  type PromptAssemblerInput,
} from "./application/prompt-assembler.js";

/** 导出记忆相关度排序端口与两种实现：本地主题词与嵌入向量。 */
export { TopicMemoryRanker } from "persistent-memory";
export {
  EmbeddingMemoryRanker,
  type EmbeddingMemoryRankerOptions,
} from "persistent-memory";
export {
  SiliconFlowEmbeddingProvider,
  SiliconFlowEmbeddingError,
  type SiliconFlowEmbeddingOptions,
} from "persistent-memory/adapters";
export type {
  EmbeddingProvider,
  EmbeddingRequest,
} from "persistent-memory";
export {
  loadEmbeddingConfig,
  type EmbeddingConfig,
  type LoadEmbeddingConfigOptions,
} from "./runtime/embedding-config.js";
export type {
  MemoryRanker,
  MemoryRankQuery,
  RankedMemory,
} from "persistent-memory";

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
} from "persistent-memory/adapters";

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

/** 导出本地文件写入队列。 */
export { FileWriteQueue } from "persistent-memory/adapters";



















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
  type KotanaTransport,
  type ProviderSettingsInput,
} from "./sdk/index.js";

/** 导出 web-explorer 独立工具基础接入层（端口、配置、适配器与门禁服务）。 */
export {
  WEB_EXPLORER_PORT_ERROR_CODES,
  WebExplorerPortError,
  isWebExplorerPortError,
  type UpdateWebExplorerConfigInput,
  type WebExplorerConfig,
  type WebExplorerConfigSnapshot,
  type WebExplorerEnvOverrideKey,
  type WebExplorerPort,
  type WebExplorerPortErrorCode,
  type WebExplorerPortErrorOptions,
  type WebExplorerSearchConfig,
  type WebExplorerSearchDepth,
  type WebExplorerSearchProviderKind,
  type WebExplorerSearchSelection,
  type WebExtractLinksOptions,
  type WebExtractLinksResult,
  type WebExtractedLink,
  type WebFeedItem,
  type WebInspectOptions,
  type WebInspectResult,
  type WebReadFeedOptions,
  type WebReadFeedResult,
  type WebReadPageOptions,
  type WebReadPageResult,
  type WebSearchOptions,
  type WebSearchResult,
  type WebSearchResultItem,
} from "./ports/web-explorer.js";
export {
  WebExplorerAdapter,
  type WebExplorerAdapterOptions,
  type WebExplorerDnsRecord,
} from "./adapters/web/web-explorer-adapter.js";
export {
  WebExplorerService,
  type WebAccessCheckResult,
  type WebAccessContext,
  type WebAccessInitiator,
  type WebAccessOperation,
  type WebExplorerConfigUpdateResult,
  type WebExplorerServiceCounters,
  type WebExplorerServiceOptions,
  type WebExplorerServiceStatus,
} from "./application/web-explorer-service.js";
export {
  WebExplorerConfigValidationError,
  buildWebExplorerConfigSnapshot,
  detectWebExplorerEnvOverrides,
  loadWebExplorerConfig,
  mergeWebExplorerSettingsPatch,
  validateWebExplorerConfig,
  type BuildWebExplorerConfigSnapshotOptions,
  type LoadWebExplorerConfigOptions,
} from "./runtime/web-explorer-config.js";
export {
  loadWebExplorerSettings,
  saveWebExplorerSettings,
  type WebExplorerSearchSettings,
  type WebExplorerSettings,
} from "./runtime/settings.js";

/** 导出日常对话主动查资料的领域规划、防护与服务。 */
export {
  MAX_CHAT_READ_URLS,
  MAX_CHAT_SEARCH_QUERY_CHARS,
  UNTRUSTED_WEB_FENCE_CLOSE,
  UNTRUSTED_WEB_FENCE_OPEN,
  containsSensitiveOutboundText,
  extractHttpUrls,
  hasLocalOnlyMemoryOverlap,
  isDirectChatWebResearchIntent,
  planChatWebResearch,
  sanitizeUntrustedWebText,
  type ChatWebResearchMode,
  type ChatWebResearchPlan,
  type ChatWebResearchPromptContext,
  type ChatWebResearchStatus,
  type ChatWebSourceItem,
  type ExtractedHttpUrls,
} from "./domain/chat-web-research.js";
export {
  ChatWebResearchService,
  type ChatWebResearchInput,
  type ChatWebResearchOutcome,
  type ChatWebResearchServiceOptions,
} from "./application/chat-web-research-service.js";
export {
  containsCredentialOrSecret,
  redactSensitiveCredentials,
} from "./domain/sensitive-text.js";














