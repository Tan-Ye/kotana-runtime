import { randomUUID } from "node:crypto";
import {
  annotateMessageMetadata,
  appendMessage,
  createSession,
  isCompanionSession,
  isExternalContactSessionId,
  withSessionSummary,
  type Session,
  type SessionSummary,
} from "../domain/session.js";
import {
  createMessage,
  type Message,
  type MessageOrigin,
  type MessageTurnOutcome,
} from "../domain/message.js";
import {
  createRunLogEvent,
  type CreateRunLogEventInput,
} from "../domain/run-log.js";
import {
  MemoryRetriever,
  TopicMemoryRanker,
  type Memory,
  type MemoryRanker,
  type MemoryStore,
} from "persistent-memory";
import {
  filterOutboundMemories,
  isLocalOnlyMemory,
} from "../domain/experience.js";
import type { RuntimeState } from "../domain/runtime-state.js";
import type {
  DesktopObservationPromptContext,
  EnvironmentPromptContext,
  LifePromptContext,
  PromptAssembler,
  RelationshipPromptContext,
  SelfCapabilityPromptContext,
} from "./prompt-assembler.js";
import type { ChatWebResearchOutcome } from "./chat-web-research-service.js";
import type { ChatWebResearchPromptContext } from "../domain/chat-web-research.js";
import {
  CHAT_GUI_PROPOSAL_TOOL_NAME,
  MAX_CHAT_GUI_PROPOSALS_PER_TURN,
  formatChatGuiProposalFallbackReply,
  formatChatGuiProposalToolMessage,
  type ChatGuiProposalOutcome,
} from "../domain/chat-gui-proposal.js";
import type {
  PreparedChatGuiProposal,
  SubmitChatGuiProposalInput,
} from "./chat-gui-proposal-service.js";
import {
  CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
  MAX_CHAT_QQ_SEND_PROPOSALS_PER_TURN,
  formatChatQqSendProposalFallbackReply,
  formatChatQqSendProposalToolMessage,
  type ChatQqSendProposalOutcome,
} from "../domain/chat-qq-send-proposal.js";
import type {
  PreparedChatQqSendProposal,
  SubmitChatQqSendProposalInput,
} from "./chat-qq-send-proposal-service.js";
import type { RuntimeStateReader } from "./mode-task-service.js";
import type { SessionService } from "./session-service.js";
import type {
  ConversationContextService,
  ConversationSummarizer,
} from "./conversation-context.js";
import type { MemoryCaptureService } from "./memory-capture-service.js";
import type { PersonaService } from "companion-presence";
import type { IndividualService } from "./individual-service.js";
import type {
  RuntimeCommandExecutionResult,
  RuntimeCommandService,
} from "./runtime-command-service.js";
import type { Provider, ProviderResponse } from "../ports/provider.js";
import type { RunLogger } from "../ports/run-logger.js";
import type { SessionStore } from "../ports/session-store.js";

/** RuntimeService 的依赖项。 */
export interface RuntimeServiceOptions {
  /** 会话持久化实现。 */
  readonly sessionStore: SessionStore;
  /** 会话应用服务；提供时由 Runtime 统一使用其生命周期操作。 */
  readonly sessionService?: SessionService;
  /** 模型 Provider 实现。 */
  readonly provider: Provider;
  /** 运行日志实现；未提供时不持久化运行日志。 */
  readonly runLogger?: RunLogger;
  /** 当前模式和任务状态读取器；未提供时不向 Provider 附加运行上下文。 */
  readonly runtimeStateReader?: RuntimeStateReader;
  /** 命令执行服务；未提供时只返回 Provider 的命令提案。 */
  readonly runtimeCommandService?: RuntimeCommandService;
  /** 记忆检索服务；未提供但提供了 memoryStore 时按 memoryRanker 自动创建。 */
  readonly memoryRetriever?: MemoryRetriever;
  /** 本地记忆存储；提供时将相关 active 记忆放入 Provider 上下文。 */
  readonly memoryStore?: MemoryStore;
  /**
   * 记忆相关度排序器；未提供时使用 TopicMemoryRanker。
   * 接入嵌入模型时只需替换这个实现。
   */
  readonly memoryRanker?: MemoryRanker;
  /** 提示装配器；未提供时不发送系统提示。 */
  readonly promptAssembler?: PromptAssembler;
  /** 人格服务；提供时系统提示使用持久化人格。 */
  readonly personaService?: Pick<PersonaService, "get">;
  /** 只读个体快照读取器；提供时优先以三层人格与三套时间装配系统提示（无写权限）。 */
  readonly individualReader?: Pick<IndividualService, "getSnapshot">;
  /** 可选：生命引擎协作钩子（对话抢占注意力、社交反馈与只读近期真实活动上下文）。 */
  readonly lifeObserver?: {
    readonly onUserInteractionStart?: () => Promise<void> | void;
    readonly onUserInteractionEnd?: (outcome: {
      readonly succeeded: boolean;
    }) => Promise<void> | void;
    readonly getLifePromptContext?: () => Promise<LifePromptContext | undefined>;
  };
  /** 可选：多维人际关系协作钩子（关系提示上下文、外部联系人记忆隔离与对话记录）。 */
  readonly relationshipObserver?: {
    readonly getPromptContext?: (
      personId: string,
    ) => Promise<RelationshipPromptContext | undefined>;
    readonly getMemoryFilter?: (
      personId: string,
    ) => Promise<((memory: Memory) => boolean) | undefined>;
    readonly isExternalContact?: (personId: string) => Promise<boolean>;
    readonly onConversationCompleted?: (input: {
      readonly personId: string;
      readonly origin?: MessageOrigin;
      readonly sessionId: string;
      readonly userText: string;
      readonly assistantText: string;
      readonly evidenceId: string;
    }) => Promise<void> | void;
  };
  /** 可选：环境感知提示钩子（严格主客体隔离，绝不向外部联系人泄露）。 */
  readonly environmentObserver?: {
    readonly getPromptContext: () => Promise<EnvironmentPromptContext | undefined>;
  };
  /** 可选：自身联网、感官与行动能力自知钩子（绝不向外部联系人泄露）。 */
  readonly selfCapabilityObserver?: {
    readonly getPromptContext: () => Promise<SelfCapabilityPromptContext | undefined>;
  };
  /** 可选：只读桌面感知汇总上下文钩子（绝不向外部联系人泄露）。 */
  readonly desktopObserver?: {
    readonly getPromptContext: () => Promise<DesktopObservationPromptContext | undefined>;
  };
  /** 可选：日常对话主动查资料钩子（绝不向外部联系人调用或注入）。 */
  readonly webResearchObserver?: {
    readonly researchForTurn: (input: {
      readonly userText: string;
      readonly origin?: MessageOrigin;
      readonly isExternalContact?: boolean;
      readonly signal?: AbortSignal;
    }) => Promise<ChatWebResearchOutcome | undefined>;
  };
  /** 可选：日常对话受控 GUI 操作提案钩子（仅主人本机且双开关开启时挂载工具）。 */
  readonly guiProposalObserver?: {
    readonly prepareForTurn: (input: {
      readonly userText: string;
      readonly origin?: MessageOrigin;
      readonly isExternalContact?: boolean;
    }) => Promise<PreparedChatGuiProposal | undefined>;
    readonly submitToolProposal: (
      input: SubmitChatGuiProposalInput,
    ) => Promise<ChatGuiProposalOutcome>;
  };
  /** 可选：日常对话受控 QQ 小号主动发消息提案钩子（仅主人本机且强绑定开启时挂载工具）。 */
  readonly qqSendProposalObserver?: {
    readonly prepareForTurn: (input: {
      readonly userText: string;
      readonly origin?: MessageOrigin;
      readonly isExternalContact?: boolean;
    }) => Promise<PreparedChatQqSendProposal | undefined>;
    readonly submitToolProposal: (
      input: SubmitChatQqSendProposalInput,
    ) => Promise<ChatQqSendProposalOutcome>;
  };
  /** 会话滑动窗口与摘要；未提供时仍发送完整会话。 */
  readonly conversationContext?: ConversationContextService;
  /** 对话摘要器；提供且消息超过窗口时生成摘要。 */
  readonly conversationSummarizer?: ConversationSummarizer;
  /** 记忆采集；提供时会把助手回复抽取进长期记忆。 */
  readonly memoryCapture?: Pick<MemoryCaptureService, "captureConversation">;
  /** 采集数据的对话侧摘要；失败时只是没有背景信息。 */
  readonly activityContextProvider?: () => Promise<string | undefined>;
  /**
   * 单次交互最多取多少条候选记忆，默认 12。
   *
   * 这里只限制候选池；真正写进提示的条数由提示装配按 token 预算决定，
   * 相关度不足时检索结果为空，不会硬塞最近记忆。
   */
  readonly maxMemoryResults?: number;
  /** 当前时间函数，测试时可以注入固定时间。 */
  readonly now?: () => string;
}

/** 一次 Runtime 交互的输入。 */
export interface RuntimeRunInput {
  /** 已有会话 ID；不传时创建新会话。 */
  readonly sessionId?: string;
  /** 用户输入内容。 */
  readonly content: string;
  /** 消息来源入口；只写入消息元数据，不参与人格与上下文装配。 */
  readonly origin?: MessageOrigin;
  /** 可选：关联的人物档案 ID（用于关系视角、外部联系人记忆隔离与互动记录）。 */
  readonly personId?: string;
  /** 可选：本轮在对话层刚执行的只读感官观察结果（绝不注入外部联系人会话）。 */
  readonly liveObservations?: readonly string[];
  /** 是否将本轮输入视为不可信外部内容：跳过查资料、GUI 提案工具与命令执行。 */
  readonly isolateUntrustedInput?: boolean;
  /** 取消当前交互的信号。 */
  readonly signal?: AbortSignal;
}

/** 一次 Runtime 交互的结果。 */
export interface RuntimeRunResult {
  /** 本次交互结束后的会话快照。 */
  readonly session: Session;
  /** 本轮 Provider 响应。 */
  readonly response: Awaited<ReturnType<Provider["complete"]>>;
  /** 本次交互中所有命令提案的执行结果。 */
  readonly commandResults: readonly RuntimeCommandExecutionResult[];
  /** 本轮检索到的候选记忆；实际写进提示的条数受 token 预算限制。 */
  readonly memoryResults: readonly Memory[];
  /** 本轮触发的受控桌面操作提案结果（仅已入待审批或被拦截，绝不自动执行）。 */
  readonly guiProposals?: readonly ChatGuiProposalOutcome[];
  /** 本轮触发的受控 QQ 小号主动发送提案结果（仅已入待审批或被拦截，绝不直接发送）。 */
  readonly qqSendProposals?: readonly ChatQqSendProposalOutcome[];
}

/** Runtime 流式输出的文本增量事件。 */
export interface RuntimeStreamTextDelta {
  /** 事件类型。 */
  readonly type: "text.delta";
  /** 本次新增的文本片段。 */
  readonly text: string;
}

/** Runtime 流式运行完成事件。 */
export interface RuntimeStreamCompleted {
  /** 事件类型。 */
  readonly type: "completed";
  /** 已经持久化消息和运行日志后的完整结果。 */
  readonly result: RuntimeRunResult;
}

/** Runtime 对外暴露的流式运行事件。 */
export type RuntimeStreamEvent = RuntimeStreamTextDelta | RuntimeStreamCompleted;

/** Runtime 流式交互被取消时抛出的稳定错误。 */
export class RuntimeCancellationError extends Error {
  /** 创建统一的 Runtime 取消错误。 */
  constructor(options?: ErrorOptions) {
    super("这次对话已取消。", options);
    this.name = "AbortError";
  }
}

/** 加载会话的结果，同时标记本次是否创建了新会话。 */
interface SessionLoadResult {
  /** 加载或创建出的会话。 */
  readonly session: Session;
  /** 是否由本次交互创建。 */
  readonly created: boolean;
}

/**
 * Runtime 应用服务。
 *
 * 负责串联会话、Provider、记忆检索和运行日志，但不直接依赖具体模型
 * 供应商或文件存储实现。模型只负责说话与提出命令，执行权在应用层。
 */
export class RuntimeService {
  /** 应用服务依赖。 */
  private readonly options: RuntimeServiceOptions;

  /** 单次交互的候选记忆上限；注入条数由提示预算再决定。 */
  private readonly maxMemoryResults: number;

  /** 记忆检索服务；未接入记忆存储时为 undefined。 */
  private readonly memoryRetriever: MemoryRetriever | undefined;

  /** 未注入 SessionService 时使用的按会话 ID 兜底串行队列。 */
  private readonly fallbackSessionQueues = new Map<string, Promise<void>>();

  /** 创建 Runtime 应用服务。 */
  constructor(options: RuntimeServiceOptions) {
    const maxMemoryResults = options.maxMemoryResults ?? 12;

    if (!Number.isInteger(maxMemoryResults) || maxMemoryResults < 0) {
      throw new Error("maxMemoryResults 必须是非负整数");
    }

    this.options = options;
    this.maxMemoryResults = maxMemoryResults;
    this.memoryRetriever =
      options.memoryRetriever ??
      (options.memoryStore
        ? new MemoryRetriever({
            memoryStore: options.memoryStore,
            ranker: options.memoryRanker ?? new TopicMemoryRanker(),
          })
        : undefined);
  }

  /** 取 active 记忆并按与当前输入的相关度排序。 */
  private async rankMemories(
    text: string,
    runId: string,
    personId?: string,
  ): Promise<readonly Memory[]> {
    if (!this.memoryRetriever || this.maxMemoryResults === 0) {
      return [];
    }

    const personFilter =
      personId && this.options.relationshipObserver?.getMemoryFilter
        ? await this.options.relationshipObserver
            .getMemoryFilter(personId)
            .catch(() => undefined)
        : undefined;

    const result = await this.memoryRetriever.retrieve({
      text,
      limit: this.maxMemoryResults,
      // 没有命中就不注入：宁可这轮没有记忆，也不拿无关内容硬凑。
      recentOnMiss: false,
      // 隐私硬拦截：local_only 记忆绝不进入排序或上下文；外部联系人叠加主体隔离过滤。
      excludeMemory: (memory) =>
        isLocalOnlyMemory(memory) || (personFilter ? personFilter(memory) : false),
    });

    if (result.degraded) {
      await this.appendLog(runId, {
        eventType: "memory.rank.degraded",
        level: "warn",
        payload: {
          reason: result.degradationReason ?? "unknown",
        },
      });
    }

    return filterOutboundMemories(result.memories.map((entry) => entry.memory));
  }

  /** 执行一轮用户输入。 */
  async run(input: RuntimeRunInput): Promise<RuntimeRunResult> {
    if (!input.content.trim()) {
      throw new Error("用户输入不能为空");
    }

    const runId = randomUUID();
    let session: Session | undefined;
    let userMessageId: string | undefined;
    let succeeded = false;

    try {
      const prepared = await this.prepareTurn({
        runId,
        input,
        streaming: false,
        onSessionLoaded: (loaded) => {
          session = loaded;
        },
        onUserMessagePersisted: (id) => {
          userMessageId = id;
        },
      });
      session = prepared.session;
      userMessageId = prepared.userMessageId;

      const response = await this.options.provider.complete({
        messages: prepared.window.messages,
        ...(prepared.systemPrompt ? { system: prepared.systemPrompt } : {}),
        ...(prepared.tools?.length ? { tools: prepared.tools } : {}),
        metadata: {
          runId,
          sessionId: session.id,
          channel: input.origin ?? "system",
          purpose: "chat",
          ...(prepared.runtimeState || this.options.memoryStore
            ? {
                runtimeContext: this.createRuntimeContext(
                  prepared.runtimeState,
                  prepared.memoryResults,
                ),
              }
            : {}),
        },
        ...(input.signal ? { signal: input.signal } : {}),
      });

      const finalized = await this.finalizeTurn({
        runId,
        input,
        session,
        response,
        memoryResults: prepared.memoryResults,
        streaming: false,
        allowGuiProposalTool: prepared.allowGuiProposalTool,
        allowQqSendProposalTool: prepared.allowQqSendProposalTool,
      });
      session = finalized.session;
      succeeded = true;
      return finalized;
    } catch (error) {
      const cancelled = input.signal?.aborted === true || isAbortLikeError(error);
      const errorText = getErrorMessage(error);
      if (session && userMessageId) {
        await this.recordTurnOutcome(
          session.id,
          userMessageId,
          cancelled
            ? {
                runId,
                status: "cancelled",
                reason: input.signal?.aborted ? "signal" : "provider_abort",
                recordedAt: this.now(),
              }
            : {
                runId,
                status: "failed",
                recordedAt: this.now(),
                error: errorText,
              },
        );
      }
      await this.appendLog(runId, {
        eventType: "run.failed",
        level: "error",
        ...(session ? { sessionId: session.id } : {}),
        payload: { error: errorText },
      });
      throw error;
    } finally {
      await Promise.resolve(
        this.options.lifeObserver?.onUserInteractionEnd?.({ succeeded }),
      ).catch(() => undefined);
    }
  }

  /**
   * 执行一轮流式交互。
   *
   * 文本增量直接透传给调用方，完整 assistant 消息在流结束后写入本地会话，
   * 确保流式输出不会成为唯一事实来源。Provider 不支持流式时回退到 run()。
   */
  async *runStream(input: RuntimeRunInput): AsyncIterable<RuntimeStreamEvent> {
    if (!input.content.trim()) {
      throw new Error("用户输入不能为空");
    }

    if (!this.options.provider.stream) {
      const result = await this.run(input);

      if (result.response.content) {
        yield { type: "text.delta", text: result.response.content };
      }

      yield { type: "completed", result };
      return;
    }

    const runId = randomUUID();
    let session: Session | undefined;
    let userMessageId: string | undefined;
    let terminalLogged = false;
    let streamedTextLength = 0;
    let succeeded = false;

    try {
      const prepared = await this.prepareTurn({
        runId,
        input,
        streaming: true,
        checkCancellation: true,
        onSessionLoaded: (loaded) => {
          session = loaded;
        },
        onUserMessagePersisted: (id) => {
          userMessageId = id;
        },
      });
      session = prepared.session;
      userMessageId = prepared.userMessageId;

      let response: ProviderResponse | undefined;
      for await (const event of this.options.provider.stream({
        messages: prepared.window.messages,
        ...(prepared.systemPrompt ? { system: prepared.systemPrompt } : {}),
        ...(prepared.tools?.length ? { tools: prepared.tools } : {}),
        metadata: {
          runId,
          sessionId: session.id,
          channel: input.origin ?? "system",
          purpose: "chat.stream",
          ...(prepared.runtimeState || this.options.memoryStore
            ? {
                runtimeContext: this.createRuntimeContext(
                  prepared.runtimeState,
                  prepared.memoryResults,
                ),
              }
            : {}),
        },
        ...(input.signal ? { signal: input.signal } : {}),
      })) {
        if (event.type === "text.delta") {
          streamedTextLength += event.text.length;
          yield event;
          continue;
        }

        if (event.type === "completed") {
          response = event.response;
        }
      }

      throwIfStreamCancelled(input.signal);

      if (!response) {
        throw new Error("模型服务的流式响应不完整，缺少结束标记。");
      }

      const finalized = await this.finalizeTurn({
        runId,
        input,
        session,
        response,
        memoryResults: prepared.memoryResults,
        streaming: true,
        allowGuiProposalTool: prepared.allowGuiProposalTool,
        allowQqSendProposalTool: prepared.allowQqSendProposalTool,
      });
      session = finalized.session;
      terminalLogged = true;
      succeeded = true;

      if (streamedTextLength === 0 && finalized.response.content) {
        yield { type: "text.delta", text: finalized.response.content };
      }

      yield {
        type: "completed",
        result: finalized,
      };
    } catch (error) {
      const cancelled = input.signal?.aborted === true || isAbortLikeError(error);
      terminalLogged = true;

      if (cancelled) {
        const reason = input.signal?.aborted ? "signal" : "provider_abort";
        if (session && userMessageId) {
          await this.recordTurnOutcome(session.id, userMessageId, {
            runId,
            status: "cancelled",
            reason,
            partialTextLength: streamedTextLength,
            recordedAt: this.now(),
          });
        }
        await this.appendLog(runId, {
          eventType: "run.cancelled",
          level: "info",
          ...(session ? { sessionId: session.id } : {}),
          payload: {
            reason,
            streaming: true,
            partialTextLength: streamedTextLength,
            ...(session ? { messageCount: session.messages.length } : {}),
          },
        });
        throw error instanceof RuntimeCancellationError
          ? error
          : new RuntimeCancellationError({ cause: error });
      }

      const errorText = getErrorMessage(error);
      if (session && userMessageId) {
        await this.recordTurnOutcome(session.id, userMessageId, {
          runId,
          status: "failed",
          partialTextLength: streamedTextLength,
          error: errorText,
          recordedAt: this.now(),
        });
      }
      await this.appendLog(runId, {
        eventType: "run.failed",
        level: "error",
        ...(session ? { sessionId: session.id } : {}),
        payload: {
          error: errorText,
          streaming: true,
          partialTextLength: streamedTextLength,
          ...(session ? { messageCount: session.messages.length } : {}),
        },
      });
      throw error;
    } finally {
      // 调用方提前关闭异步迭代器时没有异常可捕获，也要留下可审计的取消记录。
      if (!terminalLogged) {
        terminalLogged = true;
        if (session && userMessageId) {
          await this.recordTurnOutcome(session.id, userMessageId, {
            runId,
            status: "cancelled",
            reason: "consumer_closed",
            partialTextLength: streamedTextLength,
            recordedAt: this.now(),
          });
        }
        await this.appendLog(runId, {
          eventType: "run.cancelled",
          level: "info",
          ...(session ? { sessionId: session.id } : {}),
          payload: {
            reason: "consumer_closed",
            streaming: true,
            partialTextLength: streamedTextLength,
            ...(session ? { messageCount: session.messages.length } : {}),
          },
        });
      }
      await Promise.resolve(
        this.options.lifeObserver?.onUserInteractionEnd?.({ succeeded }),
      ).catch(() => undefined);
    }
  }

  /**
   * 共享回合准备管线（KRT-207）：
   * 会话加载、记忆检索、用户消息落盘、摘要收缩、窗口构建与系统提示装配。
   */
  private async prepareTurn(params: {
    readonly runId: string;
    readonly input: RuntimeRunInput;
    readonly streaming: boolean;
    readonly checkCancellation?: boolean;
    readonly onSessionLoaded?: (session: Session) => void;
    readonly onUserMessagePersisted?: (messageId: string) => void;
  }): Promise<{
    readonly session: Session;
    readonly userMessageId: string;
    readonly runtimeState: RuntimeState | undefined;
    readonly memoryResults: readonly Memory[];
    readonly window: ReturnType<RuntimeService["buildConversationWindow"]>;
    readonly systemPrompt: string | undefined;
    readonly tools?: PreparedChatGuiProposal["tools"];
    readonly allowGuiProposalTool: boolean;
    readonly allowQqSendProposalTool: boolean;
  }> {
    const {
      runId,
      input,
      streaming,
      checkCancellation,
      onSessionLoaded,
      onUserMessagePersisted,
    } = params;
    await this.options.lifeObserver?.onUserInteractionStart?.();
    await this.appendLog(runId, {
      eventType: "run.started",
      ...(input.sessionId?.trim() ? { sessionId: input.sessionId.trim() } : {}),
      payload: {
        hasSessionId: Boolean(input.sessionId?.trim()),
        contentLength: input.content.length,
        ...(streaming ? { streaming: true } : {}),
      },
    });
    if (checkCancellation) {
      throwIfStreamCancelled(input.signal);
    }

    const loadResult = await this.loadOrCreateSession(input.sessionId);
    let session = loadResult.session;
    onSessionLoaded?.(session);
    // 长期聊天只保留人格与记忆，不把当前工作模式和任务带进来，避免互相打扰。
    const runtimeState = isCompanionSession(session)
      ? undefined
      : await this.options.runtimeStateReader?.getState();
    const memoryResults = await this.rankMemories(
      this.buildRetrievalQuery(session, input.content),
      runId,
      input.personId,
    );

    if (loadResult.created) {
      await this.appendLog(runId, {
        eventType: "session.created",
        sessionId: session.id,
        payload: {},
      });
    }

    const userMessage = createMessage({
      role: "user",
      content: input.content,
      ...(input.origin ? { metadata: { origin: input.origin } } : {}),
      createdAt: this.now(),
    });
    session = await this.appendMessageToSession(
      session.id,
      userMessage,
      this.now(),
    );
    onSessionLoaded?.(session);
    onUserMessagePersisted?.(userMessage.id);
    await this.appendMessageLog(runId, session, "user");
    // 在请求 Provider 之前收缩上下文：摘要覆盖更早的消息，窗口只保留最近一批。
    session = await this.summarizeSession(session, runId);
    onSessionLoaded?.(session);

    // 一次性解析对话对象关系与外部联系人身份，供查资料隔离与系统提示复用。
    const relationship =
      input.personId && this.options.relationshipObserver?.getPromptContext
        ? await this.options.relationshipObserver
            .getPromptContext(input.personId)
            .catch(() => undefined)
        : undefined;
    const isExternalContact =
      isExternalContactSessionId(session.id) ||
      relationship?.role === "contact" ||
      (relationship === undefined &&
        Boolean(
          input.personId &&
            this.options.relationshipObserver?.isExternalContact &&
            (await this.options.relationshipObserver
              .isExternalContact(input.personId)
              .catch(() => false)),
        ));

    const isolateUntrusted = input.isolateUntrustedInput === true;
    let webResearchOutcome: ChatWebResearchOutcome | undefined;
    if (!isExternalContact && !isolateUntrusted && this.options.webResearchObserver) {
      if (checkCancellation) {
        throwIfStreamCancelled(input.signal);
      }
      try {
        webResearchOutcome = await this.options.webResearchObserver.researchForTurn({
          userText: input.content,
          ...(input.origin === undefined ? {} : { origin: input.origin }),
          isExternalContact: false,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        });
      } catch (error) {
        if (input.signal?.aborted === true || isAbortLikeError(error)) {
          throw error;
        }
        await this.appendLog(runId, {
          eventType: "tool.failed",
          level: "warn",
          sessionId: session.id,
          payload: {
            tool: "web-explorer",
            status: "degraded",
            sourceCount: 0,
            errorCode: "WEB_RESEARCH_ERROR",
          },
        });
      }
      if (checkCancellation) {
        throwIfStreamCancelled(input.signal);
      }
      if (webResearchOutcome !== undefined) {
        const isFailure =
          webResearchOutcome.status === "blocked" ||
          webResearchOutcome.status === "degraded";
        await this.appendLog(runId, {
          eventType: isFailure ? "tool.failed" : "tool.completed",
          level: isFailure ? "warn" : "info",
          sessionId: session.id,
          payload: {
            tool: "web-explorer",
            status: webResearchOutcome.status,
            ...(webResearchOutcome.mode === undefined
              ? {}
              : { mode: webResearchOutcome.mode }),
            sourceCount: webResearchOutcome.sourceCount,
            ...(webResearchOutcome.errorCode === undefined
              ? {}
              : { errorCode: webResearchOutcome.errorCode }),
          },
        });
      }
    }

    const preparedGuiProposal =
      !isExternalContact && !isolateUntrusted && this.options.guiProposalObserver
        ? await this.options.guiProposalObserver
            .prepareForTurn({
              userText: input.content,
              ...(input.origin === undefined ? {} : { origin: input.origin }),
              isExternalContact: false,
            })
            .catch(() => undefined)
        : undefined;

    const preparedQqSendProposal =
      !isExternalContact && !isolateUntrusted && this.options.qqSendProposalObserver
        ? await this.options.qqSendProposalObserver
            .prepareForTurn({
              userText: input.content,
              ...(input.origin === undefined ? {} : { origin: input.origin }),
              isExternalContact: false,
            })
            .catch(() => undefined)
        : undefined;

    const mergedTools = [
      ...(preparedGuiProposal?.tools ?? []),
      ...(preparedQqSendProposal?.tools ?? []),
    ];

    const window = this.buildConversationWindow(session);
    await this.appendLog(runId, {
      eventType: "provider.requested",
      sessionId: session.id,
      payload: {
        provider: this.options.provider.name,
        messageCount: session.messages.length,
        windowMessageCount: window.messages.length,
        ...(window.truncated === undefined
          ? {}
          : { windowTruncated: window.truncated }),
        ...(window.estimatedTokens === undefined
          ? {}
          : { estimatedWindowTokens: window.estimatedTokens }),
        memoryCount: memoryResults.length,
        ...(mergedTools.length > 0 ? { toolCount: mergedTools.length } : {}),
        ...(streaming ? { streaming: true } : {}),
      },
    });
    const systemPrompt = await this.assembleSystemPrompt(
      runtimeState,
      memoryResults,
      session,
      window.summaryText,
      input.personId,
      input.liveObservations,
      {
        relationship,
        isExternalContact,
        webResearch: webResearchOutcome?.context,
        guiProposal: preparedGuiProposal?.promptContext,
        qqSendProposal: preparedQqSendProposal?.promptContext,
      },
    );

    const allowGuiProposalTool =
      !isExternalContact &&
      (preparedGuiProposal?.tools.some(
        (tool) => tool.name === CHAT_GUI_PROPOSAL_TOOL_NAME,
      ) ??
        false);
    const allowQqSendProposalTool =
      !isExternalContact &&
      (preparedQqSendProposal?.tools.some(
        (tool) => tool.name === CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
      ) ??
        false);

    return {
      session,
      userMessageId: userMessage.id,
      runtimeState,
      memoryResults,
      window,
      systemPrompt,
      allowGuiProposalTool,
      allowQqSendProposalTool,
      ...(mergedTools.length > 0 ? { tools: mergedTools } : {}),
    };
  }

  /**
   * 共享回合收尾管线（KRT-207）：
   * 响应日志、助手消息落盘、命令执行、记忆抽取、关系回调与完成日志。
   */
  private async finalizeTurn(params: {
    readonly runId: string;
    readonly input: RuntimeRunInput;
    readonly session: Session;
    readonly response: ProviderResponse;
    readonly memoryResults: readonly Memory[];
    readonly streaming: boolean;
    readonly allowGuiProposalTool: boolean;
    readonly allowQqSendProposalTool: boolean;
  }): Promise<RuntimeRunResult> {
    const {
      runId,
      input,
      response,
      memoryResults,
      streaming,
      allowGuiProposalTool,
      allowQqSendProposalTool,
    } = params;
    let session = params.session;
    const commandResults: RuntimeCommandExecutionResult[] = [];

    await this.appendLog(runId, {
      eventType: "provider.responded",
      sessionId: session.id,
      payload: {
        provider: this.options.provider.name,
        finishReason: response.finishReason,
        commandCount: response.commands?.length ?? 0,
        ...(streaming ? { streaming: true } : {}),
        ...(response.usage ? { usage: response.usage } : {}),
      },
    });

    const guiProposals: ChatGuiProposalOutcome[] = [];
    const qqSendProposals: ChatQqSendProposalOutcome[] = [];
    const toolResultMessages: Array<{
      readonly toolCallId: string;
      readonly content: string;
    }> = [];
    if (response.toolCalls.length > 0) {
      let guiProposalCount = 0;
      let qqSendProposalCount = 0;
      for (const toolCall of response.toolCalls) {
        if (toolCall.name === CHAT_QQ_SEND_PROPOSAL_TOOL_NAME) {
          if (!allowQqSendProposalTool) {
            const disallowed: ChatQqSendProposalOutcome = {
              status: "blocked",
              toolCallId: toolCall.id,
              code: "TOOL_NOT_ENABLED_FOR_TURN",
              reason: "本轮对话未启用 QQ 小号主动发送提案工具，已拒绝该调用。",
            };
            qqSendProposals.push(disallowed);
            toolResultMessages.push({
              toolCallId: toolCall.id,
              content: formatChatQqSendProposalToolMessage(disallowed),
            });
            await this.appendLog(runId, {
              eventType: "tool.failed",
              level: "warn",
              sessionId: session.id,
              payload: {
                tool: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
                status: "blocked",
                errorCode: disallowed.code,
              },
            });
            continue;
          }
          if (qqSendProposalCount >= MAX_CHAT_QQ_SEND_PROPOSALS_PER_TURN) {
            const capped: ChatQqSendProposalOutcome = {
              status: "blocked",
              toolCallId: toolCall.id,
              code: "MAX_PROPOSALS_PER_TURN_EXCEEDED",
              reason: `单轮对话最多提交 ${MAX_CHAT_QQ_SEND_PROPOSALS_PER_TURN} 条 QQ 小号主动发送提案。`,
            };
            qqSendProposals.push(capped);
            toolResultMessages.push({
              toolCallId: toolCall.id,
              content: formatChatQqSendProposalToolMessage(capped),
            });
            await this.appendLog(runId, {
              eventType: "tool.failed",
              level: "warn",
              sessionId: session.id,
              payload: {
                tool: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
                status: "blocked",
                errorCode: capped.code,
              },
            });
            continue;
          }
          qqSendProposalCount += 1;
          const outcome: ChatQqSendProposalOutcome = this.options
            .qqSendProposalObserver
            ? await this.options.qqSendProposalObserver.submitToolProposal({
                toolCall,
                userText: input.content,
                ...(input.origin === undefined ? {} : { origin: input.origin }),
                sessionId: session.id,
                runId,
              })
            : {
                status: "blocked",
                toolCallId: toolCall.id,
                code: "PROPOSAL_SERVICE_UNAVAILABLE",
                reason: "当前环境未开启 QQ 小号主动发送提案。",
              };
          qqSendProposals.push(outcome);
          toolResultMessages.push({
            toolCallId: toolCall.id,
            content: formatChatQqSendProposalToolMessage(outcome),
          });
          await this.appendLog(runId, {
            eventType: outcome.status === "queued" ? "tool.completed" : "tool.failed",
            level: outcome.status === "queued" ? "info" : "warn",
            sessionId: session.id,
            payload: {
              tool: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
              status: outcome.status,
              ...(outcome.status === "queued"
                ? { approvalId: outcome.approvalId, peerTitle: outcome.peerTitle }
                : { errorCode: outcome.code }),
            },
          });
          continue;
        }
        if (toolCall.name === CHAT_GUI_PROPOSAL_TOOL_NAME) {
          if (!allowGuiProposalTool) {
            const disallowed: ChatGuiProposalOutcome = {
              status: "blocked",
              toolCallId: toolCall.id,
              code: "TOOL_NOT_ENABLED_FOR_TURN",
              reason: "本轮对话未启用受控桌面操作提案工具，已拒绝该调用。",
            };
            guiProposals.push(disallowed);
            toolResultMessages.push({
              toolCallId: toolCall.id,
              content: formatChatGuiProposalToolMessage(disallowed),
            });
            await this.appendLog(runId, {
              eventType: "tool.failed",
              level: "warn",
              sessionId: session.id,
              payload: {
                tool: CHAT_GUI_PROPOSAL_TOOL_NAME,
                status: "blocked",
                errorCode: disallowed.code,
              },
            });
            continue;
          }
          if (guiProposalCount >= MAX_CHAT_GUI_PROPOSALS_PER_TURN) {
            const capped: ChatGuiProposalOutcome = {
              status: "blocked",
              toolCallId: toolCall.id,
              code: "MAX_PROPOSALS_PER_TURN_EXCEEDED",
              reason: `单轮对话最多提交 ${MAX_CHAT_GUI_PROPOSALS_PER_TURN} 条桌面操作提案。`,
            };
            guiProposals.push(capped);
            toolResultMessages.push({
              toolCallId: toolCall.id,
              content: formatChatGuiProposalToolMessage(capped),
            });
            await this.appendLog(runId, {
              eventType: "tool.failed",
              level: "warn",
              sessionId: session.id,
              payload: {
                tool: CHAT_GUI_PROPOSAL_TOOL_NAME,
                status: "blocked",
                errorCode: capped.code,
              },
            });
            continue;
          }
          guiProposalCount += 1;
          const outcome: ChatGuiProposalOutcome = this.options.guiProposalObserver
            ? await this.options.guiProposalObserver.submitToolProposal({
                toolCall,
                userText: input.content,
                ...(input.origin === undefined ? {} : { origin: input.origin }),
                sessionId: session.id,
                runId,
              })
            : {
                status: "blocked",
                toolCallId: toolCall.id,
                code: "PROPOSAL_SERVICE_UNAVAILABLE",
                reason: "当前环境未开启受控桌面操作提案。",
              };
          guiProposals.push(outcome);
          toolResultMessages.push({
            toolCallId: toolCall.id,
            content: formatChatGuiProposalToolMessage(outcome),
          });
          await this.appendLog(runId, {
            eventType: outcome.status === "queued" ? "tool.completed" : "tool.failed",
            level: outcome.status === "queued" ? "info" : "warn",
            sessionId: session.id,
            payload: {
              tool: CHAT_GUI_PROPOSAL_TOOL_NAME,
              status: outcome.status,
              ...(outcome.status === "queued"
                ? { approvalId: outcome.approvalId, tier: outcome.tier }
                : { errorCode: outcome.code }),
            },
          });
          continue;
        }

        const unknownOutcome: ChatGuiProposalOutcome = {
          status: "blocked",
          toolCallId: toolCall.id,
          code: "UNKNOWN_TOOL",
          reason: `不支持的工具调用：${toolCall.name}`,
        };
        toolResultMessages.push({
          toolCallId: toolCall.id,
          content: formatChatGuiProposalToolMessage(unknownOutcome),
        });
        await this.appendLog(runId, {
          eventType: "tool.failed",
          level: "warn",
          sessionId: session.id,
          payload: {
            tool: toolCall.name,
            status: "blocked",
            errorCode: "UNKNOWN_TOOL",
          },
        });
      }
    }

    const fallbackParts: string[] = [];
    if (guiProposals.length > 0) {
      fallbackParts.push(formatChatGuiProposalFallbackReply(guiProposals));
    }
    if (qqSendProposals.length > 0) {
      fallbackParts.push(formatChatQqSendProposalFallbackReply(qqSendProposals));
    }
    const assistantContent =
      response.content.trim().length === 0 && toolResultMessages.length > 0
        ? fallbackParts.length > 0
          ? fallbackParts.join("\n")
          : "本轮未执行任何操作：收到了不受支持的工具调用请求。"
        : response.content;
    const finalResponse: ProviderResponse =
      assistantContent === response.content
        ? response
        : { ...response, content: assistantContent };

    const assistantMessage = createMessage({
      role: "assistant",
      content: assistantContent,
      toolCalls: response.toolCalls,
      createdAt: this.now(),
    });
    session = await this.appendMessageToSession(
      session.id,
      assistantMessage,
      this.now(),
    );
    await this.appendMessageLog(runId, session, "assistant", assistantMessage.id);

    // 为每条 toolCall 紧跟配对的 role="tool" 结果消息，防止次轮模型请求出现 400。
    for (const toolResult of toolResultMessages) {
      const toolMessage = createMessage({
        role: "tool",
        toolCallId: toolResult.toolCallId,
        content: toolResult.content,
        createdAt: this.now(),
      });
      session = await this.appendMessageToSession(
        session.id,
        toolMessage,
        this.now(),
      );
    }

    if (
      input.isolateUntrustedInput !== true &&
      response.commands?.length &&
      this.options.runtimeCommandService
    ) {
      const results = await this.options.runtimeCommandService.executeAll(
        response.commands,
        { runId, sessionId: session.id },
      );
      commandResults.push(...results);
    }

    // 若本轮模型已经直接执行了 memory.create / memory.update，跳过后台重复抽取，
    // 避免同一句话产生多条高度重合的碎片记忆，同时省去一次额外模型调用。
    if (!hasExecutedMemoryWrite(commandResults)) {
      void this.captureConversation(session, input, assistantContent, runId);
    }

    if (input.personId) {
      void Promise.resolve(
        this.options.relationshipObserver?.onConversationCompleted?.({
          personId: input.personId,
          ...(input.origin === undefined ? {} : { origin: input.origin }),
          sessionId: session.id,
          userText: input.content,
          assistantText: assistantContent,
          evidenceId: assistantMessage.id,
        }),
      ).catch(() => undefined);
    }

    await this.appendLog(runId, {
      eventType: "run.completed",
      sessionId: session.id,
      payload: {
        messageCount: session.messages.length,
        commandResultCount: commandResults.length,
        memoryResultCount: memoryResults.length,
        ...(guiProposals.length > 0 ? { guiProposalCount: guiProposals.length } : {}),
        ...(qqSendProposals.length > 0
          ? { qqSendProposalCount: qqSendProposals.length }
          : {}),
        ...(streaming ? { streaming: true } : {}),
      },
    });

    return {
      session,
      response: finalResponse,
      commandResults,
      memoryResults,
      ...(guiProposals.length > 0 ? { guiProposals } : {}),
      ...(qqSendProposals.length > 0 ? { qqSendProposals } : {}),
    };
  }

  /** 加载指定会话，或创建并持久化一个新会话。 */
  private async loadOrCreateSession(
    sessionId: string | undefined,
  ): Promise<SessionLoadResult> {
    if (sessionId) {
      const existing = this.options.sessionService
        ? await this.options.sessionService.get(sessionId)
        : await this.options.sessionStore.get(sessionId);

      if (!existing) {
        throw new Error(`会话不存在：${sessionId}`);
      }

      return { session: existing, created: false };
    }

    const session = this.options.sessionService
      ? await this.options.sessionService.create({ createdAt: this.now() })
      : createSession({ createdAt: this.now() });

    if (!this.options.sessionService) {
      await this.options.sessionStore.create(session);
    }

    return { session, created: true };
  }

  /**
   * 生成系统提示。
   *
   * 人格、模式、记忆、摘要与活动背景都从这里进入上下文；
   * 未配置装配器时返回 undefined，Provider 只收到会话消息。
   */
  private async assembleSystemPrompt(
    state: RuntimeState | undefined,
    memories: readonly Memory[],
    session: Session,
    summaryText: string | undefined,
    personId?: string,
    liveObservations?: readonly string[],
    precomputed?: {
      readonly relationship?: RelationshipPromptContext | undefined;
      readonly isExternalContact?: boolean;
      readonly webResearch?: ChatWebResearchPromptContext | undefined;
      readonly guiProposal?: PreparedChatGuiProposal["promptContext"] | undefined;
      readonly qqSendProposal?: PreparedChatQqSendProposal["promptContext"] | undefined;
    },
  ): Promise<string | undefined> {
    const assembler = this.options.promptAssembler;
    if (!assembler) return undefined;

    const individualSnapshot = this.options.individualReader
      ? await this.options.individualReader.getSnapshot()
      : undefined;
    const persona = individualSnapshot
      ? undefined
      : await this.options.personaService?.get();
    const relationship =
      precomputed !== undefined
        ? precomputed.relationship
        : personId && this.options.relationshipObserver?.getPromptContext
          ? await this.options.relationshipObserver
              .getPromptContext(personId)
              .catch(() => undefined)
          : undefined;
    const isExternalContact =
      precomputed?.isExternalContact ?? relationship?.role === "contact";
    const environment = isExternalContact
      ? undefined
      : await this.options.environmentObserver
          ?.getPromptContext()
          .catch(() => undefined);
    const activityDigest =
      isExternalContact || environment !== undefined
        ? undefined
        : await this.options.activityContextProvider?.().catch(() => undefined);
    const lifeContext = await this.options.lifeObserver
      ?.getLifePromptContext?.()
      .catch(() => undefined);
    const selfCapabilities = isExternalContact
      ? undefined
      : await this.options.selfCapabilityObserver
          ?.getPromptContext()
          .catch(() => undefined);
    const desktopObservation = isExternalContact
      ? undefined
      : await this.options.desktopObserver
          ?.getPromptContext()
          .catch(() => undefined);
    const outboundLiveObservations = isExternalContact
      ? undefined
      : liveObservations?.filter((item) => item.trim().length > 0);
    const outboundWebResearch = isExternalContact
      ? undefined
      : precomputed?.webResearch;
    const outboundGuiProposal = isExternalContact
      ? undefined
      : precomputed?.guiProposal;
    const outboundQqSendProposal = isExternalContact
      ? undefined
      : precomputed?.qqSendProposal;
    const outboundMemories = filterOutboundMemories(memories);
    const prompt = assembler
      .assemble({
        mode: state?.mode.mode ?? "leisure",
        ...(individualSnapshot === undefined
          ? {}
          : {
              individual: {
                identity: individualSnapshot.state.identity,
                birth: individualSnapshot.state.birth,
                timeView: individualSnapshot.timeView,
                personality: individualSnapshot.state.personality,
                activeTransient: individualSnapshot.activeTransient,
                expressionStyle: individualSnapshot.state.expressionStyle,
                compatOverlay: individualSnapshot.state.compatOverlay,
              },
            }),
        ...(persona === undefined ? {} : { persona }),
        ...(isCompanionSession(session) ? { sessionKind: "companion" as const } : {}),
        ...(outboundMemories.length > 0 ? { memories: outboundMemories } : {}),
        ...(summaryText === undefined ? {} : { conversationSummary: summaryText }),
        ...(summaryText === undefined || session.summary === undefined
          ? {}
          : { conversationSummaryAt: session.summary.updatedAt }),
        ...(activityDigest === undefined ? {} : { activityDigest }),
        ...(environment === undefined ? {} : { environment }),
        ...(lifeContext === undefined ? {} : { lifeContext }),
        ...(relationship === undefined ? {} : { relationship }),
        ...(selfCapabilities === undefined ? {} : { selfCapabilities }),
        ...(desktopObservation === undefined ? {} : { desktopObservation }),
        ...(outboundLiveObservations && outboundLiveObservations.length > 0
          ? { liveObservations: outboundLiveObservations }
          : {}),
        ...(outboundWebResearch === undefined
          ? {}
          : { webResearch: outboundWebResearch }),
        ...(outboundGuiProposal === undefined
          ? {}
          : { guiProposal: outboundGuiProposal }),
        ...(outboundQqSendProposal === undefined
          ? {}
          : { qqSendProposal: outboundQqSendProposal }),
        ...(!isExternalContact && state && state.tasks.length > 0
          ? { tasks: state.tasks }
          : {}),
      })
      .trim();

    return prompt.length > 0 ? prompt : undefined;
  }

  /** 按 sessionId 串行执行兜底读改写操作（仅在未注入 SessionService 时使用）。 */
  private runFallbackSerialized<T>(
    sessionId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const key = sessionId.trim();
    const previous = this.fallbackSessionQueues.get(key) ?? Promise.resolve();
    const current = previous.then(operation, operation);
    const tail = current.then(
      () => undefined,
      () => undefined,
    );
    this.fallbackSessionQueues.set(key, tail);
    void tail.finally(() => {
      if (this.fallbackSessionQueues.get(key) === tail) {
        this.fallbackSessionQueues.delete(key);
      }
    });
    return current;
  }

  /**
   * 向已落盘的 user 消息回写取消/失败终态元数据（KRT-208），不伪造 assistant 回复。
   * 任何存储异常都被捕获，避免掩盖原始取消或失败原因。
   */
  private async recordTurnOutcome(
    sessionId: string,
    userMessageId: string,
    outcome: MessageTurnOutcome,
  ): Promise<void> {
    try {
      if (this.options.sessionService) {
        await this.options.sessionService.annotateMessageMetadata(
          sessionId,
          userMessageId,
          { turnOutcome: outcome },
          outcome.recordedAt,
        );
        return;
      }

      await this.runFallbackSerialized(sessionId, async () => {
        const latest = await this.options.sessionStore.get(sessionId);
        if (!latest || latest.status !== "active") {
          return;
        }
        const next = annotateMessageMetadata(
          latest,
          userMessageId,
          { turnOutcome: outcome },
          outcome.recordedAt,
        );
        if (next !== latest) {
          await this.options.sessionStore.save(next);
        }
      });
    } catch {
      // 回写终态元数据失败不能覆盖原始取消/失败异常。
    }
  }

  /** 按 sessionId 重读最新快照后追加消息，避免跨 await 的旧快照覆盖与状态冲突。 */
  private async appendMessageToSession(
    sessionId: string,
    message: Message,
    updatedAt: string,
  ): Promise<Session> {
    if (this.options.sessionService) {
      return this.options.sessionService.appendMessage(
        sessionId,
        message,
        updatedAt,
      );
    }

    return this.runFallbackSerialized(sessionId, async () => {
      const latest = await this.options.sessionStore.get(sessionId);
      if (!latest) {
        throw new Error(`会话不存在：${sessionId}`);
      }
      if (latest.status !== "active") {
        throw new Error("已关闭的会话不能追加消息");
      }
      if (latest.messages.some((item) => item.id === message.id)) {
        return latest;
      }
      const next = appendMessage(latest, message, updatedAt);
      await this.options.sessionStore.save(next);
      return next;
    });
  }

  /** 按 sessionId 重读最新快照后更新摘要，保留并发消息且不覆写已关闭会话。 */
  private async persistSessionSummary(
    sessionId: string,
    summary: SessionSummary,
  ): Promise<Session | null> {
    if (this.options.sessionService) {
      return this.options.sessionService.updateSummary(sessionId, summary);
    }

    return this.runFallbackSerialized(sessionId, async () => {
      const latest = await this.options.sessionStore.get(sessionId);
      if (!latest || latest.status !== "active") {
        return null;
      }
      const next = withSessionSummary(latest, summary);
      await this.options.sessionStore.save(next);
      return next;
    });
  }

  /** 取发给 Provider 的滑动窗口；未配置上下文服务时发送完整会话。 */
  private buildConversationWindow(session: Session): {
    readonly messages: readonly Message[];
    readonly summaryText?: string;
    readonly truncated?: boolean;
    readonly estimatedTokens?: number;
  } {
    const context = this.options.conversationContext;

    return context === undefined
      ? { messages: session.messages }
      : context.buildWindow(session);
  }

  /** 检索查询带上当前句与最近几轮，避免追问失去上下文。 */
  private buildRetrievalQuery(session: Session, text: string): string {
    return this.options.conversationContext?.buildRetrievalQuery(
      text,
      session.messages,
    ) ?? text;
  }

  /** 消息积累到阈值时生成摘要；摘要失败不影响本轮回复。 */
  private async summarizeSession(
    session: Session,
    runId: string,
  ): Promise<Session> {
    const context = this.options.conversationContext;
    const summarizer = this.options.conversationSummarizer;

    if (context === undefined || summarizer === undefined) {
      return session;
    }

    try {
      const summarized = await context.summarizeIfNeeded(session, summarizer);

      if (summarized === null || summarized.summary === undefined) {
        return session;
      }

      const persisted = await this.persistSessionSummary(
        session.id,
        summarized.summary,
      );

      if (persisted === null) {
        return session;
      }

      await this.appendLog(runId, {
        eventType: "conversation.summarized",
        sessionId: persisted.id,
        payload: {
          throughMessageId: persisted.summary?.throughMessageId ?? null,
          messageCount: persisted.messages.length,
        },
      });
      return persisted;
    } catch (error) {
      await this.appendLog(runId, {
        eventType: "memory.capture.failed",
        level: "warn",
        sessionId: session.id,
        payload: { stage: "summary", error: getErrorMessage(error) },
      });
      return session;
    }
  }

  /** 把助手回复抽取进长期记忆；失败只记日志，不影响已交付的回复。 */
  private async captureConversation(
    session: Session,
    input: RuntimeRunInput,
    assistantText: string,
    runId: string,
  ): Promise<void> {
    const capture = this.options.memoryCapture;

    if (capture === undefined) {
      return;
    }

    try {
      const isExternal =
        input.personId && this.options.relationshipObserver?.isExternalContact
          ? await this.options.relationshipObserver
              .isExternalContact(input.personId)
              .catch(() => false)
          : false;
      await capture.captureConversation({
        session,
        userText: input.content,
        assistantText,
        ...(input.origin === undefined ? {} : { origin: input.origin }),
        ...(input.personId && isExternal
          ? {
              subjectContext: {
                subjectType: "person" as const,
                subjectId: input.personId,
              },
            }
          : {}),
      });
    } catch (error) {
      await this.appendLog(runId, {
        eventType: "memory.capture.failed",
        level: "warn",
        sessionId: session.id,
        payload: { stage: "conversation", error: getErrorMessage(error) },
      });
    }
  }

  /** 将运行状态和相关记忆转换为 Provider 上下文。 */
  private createRuntimeContext(
    state: RuntimeState | undefined,
    memories: readonly Memory[],
  ): Readonly<Record<string, unknown>> {
    const outboundMemories = filterOutboundMemories(memories);
    return {
      ...(state
        ? {
            mode: state.mode.mode,
            tasks: state.tasks.map((task) => ({
              id: task.id,
              title: task.title,
              status: task.status,
            })),
          }
        : {}),
      ...(outboundMemories.length > 0
        ? {
            memories: outboundMemories.map((memory) => ({
              id: memory.id,
              type: memory.type,
              content: memory.content,
              ...(memory.tags ? { tags: memory.tags } : {}),
            })),
          }
        : {}),
    };
  }

  /** 记录一条消息追加事件，避免把消息正文重复写入运行日志。 */
  private async appendMessageLog(
    runId: string,
    session: Session,
    role: "user" | "assistant" | "tool",
    messageId?: string,
  ): Promise<void> {
    const message = messageId
      ? session.messages.find((item) => item.id === messageId)
      : session.messages.at(-1);

    if (!message) {
      throw new Error(`无法找到需要记录的消息：${messageId ?? role}`);
    }

    await this.appendLog(runId, {
      eventType: "message.appended",
      sessionId: session.id,
      payload: {
        messageId: message.id,
        role,
        contentLength: message.content.length,
        hasToolCalls: Boolean(message.toolCalls?.length),
      },
    });
  }

  /** 向可选的运行日志实现追加一条事件。 */
  private async appendLog(
    runId: string,
    input: Omit<CreateRunLogEventInput, "runId" | "occurredAt">,
  ): Promise<void> {
    if (!this.options.runLogger) {
      return;
    }

    await this.options.runLogger.append(
      createRunLogEvent({
        ...input,
        runId,
        occurredAt: this.now(),
      }),
    );
  }

  /** 获取当前时间。 */
  private now(): string {
    return (this.options.now ?? (() => new Date().toISOString()))();
  }
}

/** 判断异常是否表示底层异步请求被取消。 */
function isAbortLikeError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** 在进入下一阶段前检查 Runtime 的外部取消信号。 */
function throwIfStreamCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new RuntimeCancellationError();
  }
}

/** 判断本轮命令是否已成功执行了直接写记忆动作。 */
function hasExecutedMemoryWrite(
  results: readonly RuntimeCommandExecutionResult[],
): boolean {
  return results.some(
    (item) =>
      item.status === "executed" &&
      (item.kind === "memory.create" || item.kind === "memory.update"),
  );
}

/** 将未知异常转换为稳定的日志文本。 */
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
