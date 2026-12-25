import { randomUUID } from "node:crypto";
import {
  appendMessage,
  createSession,
  isCompanionSession,
  type Session,
} from "../domain/session.js";
import { createMessage, type Message, type MessageOrigin } from "../domain/message.js";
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
import type { RuntimeState } from "../domain/runtime-state.js";
import type { PromptAssembler } from "./prompt-assembler.js";
import type { RuntimeStateReader } from "./mode-task-service.js";
import type { SessionService } from "./session-service.js";
import type {
  ConversationContextService,
  ConversationSummarizer,
} from "./conversation-context.js";
import type { MemoryCaptureService } from "./memory-capture-service.js";
import type { PersonaService } from "companion-presence";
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
  ): Promise<readonly Memory[]> {
    if (!this.memoryRetriever || this.maxMemoryResults === 0) {
      return [];
    }

    const result = await this.memoryRetriever.retrieve({
      text,
      limit: this.maxMemoryResults,
      // 没有命中就不注入：宁可这轮没有记忆，也不拿无关内容硬凑。
      recentOnMiss: false,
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

    return result.memories.map((entry) => entry.memory);
  }

  /** 执行一轮用户输入。 */
  async run(input: RuntimeRunInput): Promise<RuntimeRunResult> {
    if (!input.content.trim()) {
      throw new Error("用户输入不能为空");
    }

    const runId = randomUUID();
    let session: Session | undefined;
    let runtimeState: RuntimeState | undefined;
    let memoryResults: readonly Memory[] = [];

    try {
      await this.appendLog(runId, {
        eventType: "run.started",
        ...(input.sessionId?.trim() ? { sessionId: input.sessionId.trim() } : {}),
        payload: {
          hasSessionId: Boolean(input.sessionId?.trim()),
          contentLength: input.content.length,
        },
      });

      const loadResult = await this.loadOrCreateSession(input.sessionId);
      session = loadResult.session;
      // 长期聊天只保留人格与记忆，不把当前工作模式和任务带进来，避免互相打扰。
      runtimeState = isCompanionSession(session)
        ? undefined
        : await this.options.runtimeStateReader?.getState();
      memoryResults = await this.rankMemories(
        this.buildRetrievalQuery(session, input.content),
        runId,
      );

      if (loadResult.created) {
        await this.appendLog(runId, {
          eventType: "session.created",
          sessionId: session.id,
          payload: {},
        });
      }

      const commandResults: RuntimeCommandExecutionResult[] = [];

      session = appendMessage(
        session,
        createMessage({
          role: "user",
          content: input.content,
          ...(input.origin ? { metadata: { origin: input.origin } } : {}),
          createdAt: this.now(),
        }),
        this.now(),
      );
      await this.options.sessionStore.save(session);
      await this.appendMessageLog(runId, session, "user");
      // 在请求 Provider 之前收缩上下文：摘要覆盖更早的消息，窗口只保留最近一批。
      session = await this.summarizeSession(session, runId);
      await this.options.sessionStore.save(session);

      await this.appendLog(runId, {
        eventType: "provider.requested",
        sessionId: session.id,
        payload: {
          provider: this.options.provider.name,
          messageCount: session.messages.length,
          memoryCount: memoryResults.length,
        },
      });

      const window = this.buildConversationWindow(session);
      const systemPrompt = await this.assembleSystemPrompt(
        runtimeState,
        memoryResults,
        session,
        window.summaryText,
      );
      const response = await this.options.provider.complete({
        messages: window.messages,
        ...(systemPrompt ? { system: systemPrompt } : {}),
        metadata: {
          runId,
          sessionId: session.id,
          channel: input.origin ?? "system",
          purpose: "chat",
          ...(runtimeState || this.options.memoryStore
            ? { runtimeContext: this.createRuntimeContext(runtimeState, memoryResults) }
            : {}),
        },
        ...(input.signal ? { signal: input.signal } : {}),
      });

      await this.appendLog(runId, {
        eventType: "provider.responded",
        sessionId: session.id,
        payload: {
          provider: this.options.provider.name,
          finishReason: response.finishReason,
          commandCount: response.commands?.length ?? 0,
          ...(response.usage ? { usage: response.usage } : {}),
        },
      });

      const assistantMessage = createMessage({
        role: "assistant",
        content: response.content,
        toolCalls: response.toolCalls,
        createdAt: this.now(),
      });
      session = appendMessage(session, assistantMessage, this.now());
      await this.options.sessionStore.save(session);
      await this.appendMessageLog(runId, session, "assistant", assistantMessage.id);

      if (response.commands?.length && this.options.runtimeCommandService) {
        const results = await this.options.runtimeCommandService.executeAll(
          response.commands,
          { runId, sessionId: session.id },
        );
        commandResults.push(...results);
        runtimeState = await this.options.runtimeStateReader?.getState();
      }

      // 若本轮模型已经直接执行了 memory.create / memory.update，跳过后台重复抽取，
      // 避免同一句话产生多条高度重合的碎片记忆，同时省去一次额外模型调用。
      if (!hasExecutedMemoryWrite(commandResults)) {
        void this.captureConversation(session, input, response.content, runId);
      }

      await this.appendLog(runId, {
        eventType: "run.completed",
        sessionId: session.id,
        payload: {
          messageCount: session.messages.length,
          commandResultCount: commandResults.length,
          memoryResultCount: memoryResults.length,
        },
      });

      return { session, response, commandResults, memoryResults };
    } catch (error) {
      await this.appendLog(runId, {
        eventType: "run.failed",
        level: "error",
        ...(session ? { sessionId: session.id } : {}),
        payload: { error: getErrorMessage(error) },
      });
      throw error;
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
    let terminalLogged = false;
    let streamedTextLength = 0;

    try {
      await this.appendLog(runId, {
        eventType: "run.started",
        ...(input.sessionId?.trim() ? { sessionId: input.sessionId.trim() } : {}),
        payload: {
          hasSessionId: Boolean(input.sessionId?.trim()),
          contentLength: input.content.length,
          streaming: true,
        },
      });
      throwIfStreamCancelled(input.signal);

      const loadResult = await this.loadOrCreateSession(input.sessionId);
      session = loadResult.session;
      // 长期聊天只保留人格与记忆，不把当前工作模式和任务带进来，避免互相打扰。
      let runtimeState = isCompanionSession(session)
        ? undefined
        : await this.options.runtimeStateReader?.getState();
      const memoryResults = await this.rankMemories(
        this.buildRetrievalQuery(session, input.content),
        runId,
      );

      if (loadResult.created) {
        await this.appendLog(runId, {
          eventType: "session.created",
          sessionId: session.id,
          payload: {},
        });
      }

      session = appendMessage(
        session,
        createMessage({
          role: "user",
          content: input.content,
          ...(input.origin ? { metadata: { origin: input.origin } } : {}),
          createdAt: this.now(),
        }),
        this.now(),
      );
      await this.options.sessionStore.save(session);
      await this.appendMessageLog(runId, session, "user");
      // 在请求 Provider 之前收缩上下文：摘要覆盖更早的消息，窗口只保留最近一批。
      session = await this.summarizeSession(session, runId);
      await this.options.sessionStore.save(session);

      const commandResults: RuntimeCommandExecutionResult[] = [];

      await this.appendLog(runId, {
        eventType: "provider.requested",
        sessionId: session.id,
        payload: {
          provider: this.options.provider.name,
          messageCount: session.messages.length,
          memoryCount: memoryResults.length,
          streaming: true,
        },
      });

      let response: ProviderResponse | undefined;

      const window = this.buildConversationWindow(session);
      const systemPrompt = await this.assembleSystemPrompt(
        runtimeState,
        memoryResults,
        session,
        window.summaryText,
      );
      for await (const event of this.options.provider.stream({
        messages: window.messages,
        ...(systemPrompt ? { system: systemPrompt } : {}),
        metadata: {
          runId,
          sessionId: session.id,
          channel: input.origin ?? "system",
          purpose: "chat.stream",
          ...(runtimeState || this.options.memoryStore
            ? { runtimeContext: this.createRuntimeContext(runtimeState, memoryResults) }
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

      await this.appendLog(runId, {
        eventType: "provider.responded",
        sessionId: session.id,
        payload: {
          provider: this.options.provider.name,
          finishReason: response.finishReason,
          commandCount: response.commands?.length ?? 0,
          streaming: true,
          ...(response.usage ? { usage: response.usage } : {}),
        },
      });

      const assistantMessage = createMessage({
        role: "assistant",
        content: response.content,
        toolCalls: response.toolCalls,
        createdAt: this.now(),
      });
      session = appendMessage(session, assistantMessage, this.now());
      await this.options.sessionStore.save(session);
      await this.appendMessageLog(runId, session, "assistant", assistantMessage.id);

      if (response.commands?.length && this.options.runtimeCommandService) {
        const results = await this.options.runtimeCommandService.executeAll(
          response.commands,
          { runId, sessionId: session.id },
        );
        commandResults.push(...results);
        runtimeState = await this.options.runtimeStateReader?.getState();
      }

      // 若本轮模型已经直接执行了 memory.create / memory.update，跳过后台重复抽取，
      // 避免同一句话产生多条高度重合的碎片记忆，同时省去一次额外模型调用。
      if (!hasExecutedMemoryWrite(commandResults)) {
        void this.captureConversation(session, input, response.content, runId);
      }

      await this.appendLog(runId, {
        eventType: "run.completed",
        sessionId: session.id,
        payload: {
          messageCount: session.messages.length,
          commandResultCount: commandResults.length,
          memoryResultCount: memoryResults.length,
          streaming: true,
        },
      });
      terminalLogged = true;

      yield {
        type: "completed",
        result: {
          session,
          response,
          commandResults,
          memoryResults,
        },
      };
    } catch (error) {
      const cancelled = input.signal?.aborted === true || isAbortLikeError(error);
      terminalLogged = true;

      if (cancelled) {
        await this.appendLog(runId, {
          eventType: "run.cancelled",
          level: "info",
          ...(session ? { sessionId: session.id } : {}),
          payload: {
            reason: input.signal?.aborted ? "signal" : "provider_abort",
            streaming: true,
            partialTextLength: streamedTextLength,
            ...(session ? { messageCount: session.messages.length } : {}),
          },
        });
        throw error instanceof RuntimeCancellationError
          ? error
          : new RuntimeCancellationError({ cause: error });
      }

      await this.appendLog(runId, {
        eventType: "run.failed",
        level: "error",
        ...(session ? { sessionId: session.id } : {}),
        payload: {
          error: getErrorMessage(error),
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
    }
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
  ): Promise<string | undefined> {
    const assembler = this.options.promptAssembler;
    if (!assembler) return undefined;

    const persona = await this.options.personaService?.get();
    const activityDigest = await this.options.activityContextProvider
      ?.()
      .catch(() => undefined);
    const prompt = assembler
      .assemble({
        mode: state?.mode.mode ?? "leisure",
        ...(persona === undefined ? {} : { persona }),
        ...(isCompanionSession(session) ? { sessionKind: "companion" as const } : {}),
        ...(memories.length > 0 ? { memories } : {}),
        ...(summaryText === undefined ? {} : { conversationSummary: summaryText }),
        ...(summaryText === undefined || session.summary === undefined
          ? {}
          : { conversationSummaryAt: session.summary.updatedAt }),
        ...(activityDigest === undefined ? {} : { activityDigest }),
        ...(state && state.tasks.length > 0 ? { tasks: state.tasks } : {}),
      })
      .trim();

    return prompt.length > 0 ? prompt : undefined;
  }

  /** 取发给 Provider 的滑动窗口；未配置上下文服务时发送完整会话。 */
  private buildConversationWindow(session: Session): {
    readonly messages: readonly Message[];
    readonly summaryText?: string;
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

      if (summarized === null) {
        return session;
      }

      await this.appendLog(runId, {
        eventType: "conversation.summarized",
        sessionId: session.id,
        payload: {
          throughMessageId: summarized.summary?.throughMessageId ?? null,
          messageCount: session.messages.length,
        },
      });
      return summarized;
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
      await capture.captureConversation({
        session,
        userText: input.content,
        assistantText,
        ...(input.origin === undefined ? {} : { origin: input.origin }),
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
      ...(memories.length > 0
        ? {
            memories: memories.map((memory) => ({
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
