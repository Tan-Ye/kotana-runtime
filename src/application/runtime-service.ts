import { randomUUID } from "node:crypto";
import {
  appendMessage,
  createSession,
  isCompanionSession,
  type Session,
} from "../domain/session.js";
import { createMessage } from "../domain/message.js";
import {
  createRunLogEvent,
  type CreateRunLogEventInput,
} from "../domain/run-log.js";
import type { Memory } from "../domain/memory.js";
import type { RuntimeState } from "../domain/runtime-state.js";
import type { PromptAssembler } from "./prompt-assembler.js";
import { TopicMemoryRanker } from "./topic-memory-ranker.js";
import type { RuntimeStateReader } from "./mode-task-service.js";
import type { SessionService } from "./session-service.js";
import type { RuntimeCommandExecutionResult, RuntimeCommandService } from "./runtime-command-service.js";
import type {
  Provider,
  ProviderResponse,
  ProviderStreamToolCallDelta,
  ProviderToolCall,
} from "../ports/provider.js";
import type {
  MemoryRanker,
  RankedMemory,
} from "../ports/memory-ranker.js";
import type { MemoryStore } from "../ports/memory-store.js";
import type { RunLogger } from "../ports/run-logger.js";
import type { SessionStore } from "../ports/session-store.js";
import type { SkillRegistry } from "../ports/skill-registry.js";
import type {
  ToolDispatcher,
  ToolExecutionResult,
} from "../ports/tool-dispatcher.js";

/** RuntimeService 的依赖项。 */
export interface RuntimeServiceOptions {
  /** 会话持久化实现。 */
  readonly sessionStore: SessionStore;
  /** 会话应用服务；提供时由 Runtime 统一使用其生命周期操作。 */
  readonly sessionService?: SessionService;
  /** 模型 Provider 实现。 */
  readonly provider: Provider;
  /** 技能注册表，用于向 Provider 暴露工具定义。 */
  readonly skillRegistry: SkillRegistry;
  /** 工具调度实现，用于执行 Provider 返回的工具调用。 */
  readonly toolDispatcher: ToolDispatcher;
  /** 运行日志实现；未提供时不持久化运行日志。 */
  readonly runLogger?: RunLogger;
  /** 当前模式和任务状态读取器；未提供时不向 Provider 附加运行上下文。 */
  readonly runtimeStateReader?: RuntimeStateReader;
  /** 命令审批和执行服务；未提供时只返回 Provider 的命令提案。 */
  readonly runtimeCommandService?: RuntimeCommandService;
  /** 本地记忆存储；提供时将相关 active 记忆放入 Provider 上下文。 */
  readonly memoryStore?: MemoryStore;
  /**
   * 记忆相关度排序器；未提供时使用 TopicMemoryRanker。
   * 接入嵌入模型时只需替换这个实现。
   */
  readonly memoryRanker?: MemoryRanker;
  /** 提示装配器；未提供时不发送系统提示。 */
  readonly promptAssembler?: PromptAssembler;
  /** 单次交互最多注入多少条相关记忆，默认是 5。 */
  readonly maxMemoryResults?: number;
  /** 当前时间函数，测试时可以注入固定时间。 */
  readonly now?: () => string;
  /** 单次用户输入允许的最大工具调用轮次。 */
  readonly maxToolRounds?: number;
}

/** 一次 Runtime 交互的输入。 */
export interface RuntimeRunInput {
  /** 已有会话 ID；不传时创建新会话。 */
  readonly sessionId?: string;
  /** 用户输入内容。 */
  readonly content: string;
  /** 取消当前交互及其工具调用的信号。 */
  readonly signal?: AbortSignal;
}

/** 一次 Runtime 交互的结果。 */
export interface RuntimeRunResult {
  /** 本次交互结束后的会话快照。 */
  readonly session: Session;
  /** 最后一轮 Provider 响应。 */
  readonly response: Awaited<ReturnType<Provider["complete"]>>;
  /** 本次交互中所有工具调用的结果。 */
  readonly toolResults: readonly ToolExecutionResult[];
  /** 本次交互中所有命令提案的执行结果。 */
  readonly commandResults: readonly RuntimeCommandExecutionResult[];
  /** 本次交互注入 Provider 上下文的相关记忆。 */
  readonly memoryResults: readonly Memory[];
}

/** Runtime 流式输出的文本增量事件。 */
export interface RuntimeStreamTextDelta {
  /** 事件类型。 */
  readonly type: "text.delta";
  /** 本次新增的文本片段。 */
  readonly text: string;
}

/** Runtime 工具调用开始事件。 */
export interface RuntimeStreamToolStarted {
  /** 事件类型。 */
  readonly type: "tool.started";
  /** 工具调用 ID。 */
  readonly callId: string;
  /** 工具名称。 */
  readonly toolName: string;
}

/** Runtime 工具调用完成事件。 */
export interface RuntimeStreamToolCompleted {
  /** 事件类型。 */
  readonly type: "tool.completed";
  /** 工具调用 ID。 */
  readonly callId: string;
  /** 工具名称。 */
  readonly toolName: string;
  /** 工具是否成功。 */
  readonly ok: boolean;
  /** 工具失败时的错误说明。 */
  readonly error?: string;
}

/** Runtime 流式运行完成事件。 */
export interface RuntimeStreamCompleted {
  /** 事件类型。 */
  readonly type: "completed";
  /** 已经持久化消息和运行日志后的完整结果。 */
  readonly result: RuntimeRunResult;
}

/** Runtime 对外暴露的流式运行事件。 */
export type RuntimeStreamEvent =
  | RuntimeStreamTextDelta
  | RuntimeStreamToolStarted
  | RuntimeStreamToolCompleted
  | RuntimeStreamCompleted;

/** Runtime 流式交互被取消时抛出的稳定错误。 */
export class RuntimeCancellationError extends Error {
  /** 创建统一的 Runtime 取消错误。 */
  constructor(options?: ErrorOptions) {
    super("Runtime 交互已取消", options);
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
 * 负责串联会话、Provider、技能注册表、工具调度器和运行日志，
 * 但不直接依赖具体模型供应商或文件存储实现。
 */
export class RuntimeService {
  /** 应用服务依赖。 */
  private readonly options: RuntimeServiceOptions;

  /** 单次交互的工具调用上限。 */
  private readonly maxToolRounds: number;

  /** 单次交互的记忆注入上限。 */
  private readonly maxMemoryResults: number;

  /** 记忆相关度排序器。 */
  private readonly memoryRanker: MemoryRanker;

  /** 嵌入排序失败时使用的本地兜底排序器。 */
  private readonly fallbackRanker: MemoryRanker;

  /** 创建 Runtime 应用服务。 */
  constructor(options: RuntimeServiceOptions) {
    const maxToolRounds = options.maxToolRounds ?? 4;
    const maxMemoryResults = options.maxMemoryResults ?? 5;

    if (!Number.isInteger(maxToolRounds) || maxToolRounds < 0) {
      throw new Error("maxToolRounds 必须是非负整数");
    }

    if (!Number.isInteger(maxMemoryResults) || maxMemoryResults < 0) {
      throw new Error("maxMemoryResults 必须是非负整数");
    }

    this.options = options;
    this.maxToolRounds = maxToolRounds;
    this.maxMemoryResults = maxMemoryResults;
    this.memoryRanker = options.memoryRanker ?? new TopicMemoryRanker();
    this.fallbackRanker = new TopicMemoryRanker();
  }

  /** 取 active 记忆并按与当前输入的相关度排序。 */
  private async rankMemories(
    text: string,
    runId: string,
  ): Promise<readonly Memory[]> {
    if (!this.options.memoryStore || this.maxMemoryResults === 0) {
      return [];
    }

    const memories = await this.options.memoryStore.list({ status: "active" });

    if (memories.length === 0) {
      return [];
    }

    const query = { text, limit: this.maxMemoryResults };
    let ranked: readonly RankedMemory[];

    try {
      ranked = await this.memoryRanker.rank(memories, query);
    } catch (error) {
      // 嵌入服务不可用时退回本地主题词排序，不让一轮对话因为检索失败而失败。
      ranked = await this.fallbackRanker.rank(memories, query);
      await this.appendLog(runId, {
        eventType: "memory.rank.degraded",
        level: "warn",
        payload: {
          reason: error instanceof Error ? error.message : String(error),
        },
      });
    }

    // 有命中时只带相关记忆；一条都没命中时退回最近的记忆，避免提示空白。
    const relevant = ranked.filter((entry) => entry.score > 0);
    const chosen = relevant.length > 0 ? relevant : ranked;

    return chosen.map((entry) => entry.memory);
  }

  /** 执行一轮用户输入，必要时循环处理 Provider 的工具调用。 */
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
      memoryResults = await this.rankMemories(input.content, runId);

      if (loadResult.created) {
        await this.appendLog(runId, {
          eventType: "session.created",
          sessionId: session.id,
          payload: {},
        });
      }

      const toolResults: ToolExecutionResult[] = [];
      const commandResults: RuntimeCommandExecutionResult[] = [];

      session = appendMessage(
        session,
        createMessage({
          role: "user",
          content: input.content,
          createdAt: this.now(),
        }),
        this.now(),
      );
      await this.options.sessionStore.save(session);
      await this.appendMessageLog(runId, session, "user");

      let toolRounds = 0;

      while (true) {
        const providerTools = this.getProviderTools();
        await this.appendLog(runId, {
          eventType: "provider.requested",
          sessionId: session.id,
          payload: {
            provider: this.options.provider.name,
            messageCount: session.messages.length,
            toolCount: providerTools.length,
            memoryCount: memoryResults.length,
          },
        });

        const systemPrompt = this.assembleSystemPrompt(runtimeState, memoryResults, session);
        const response = await this.options.provider.complete({
          messages: session.messages,
          tools: providerTools,
          ...(systemPrompt ? { system: systemPrompt } : {}),
          metadata: {
            runId,
            sessionId: session.id,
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
            toolCallCount: response.toolCalls.length,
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

        if (response.toolCalls.length === 0) {
          await this.appendLog(runId, {
            eventType: "run.completed",
            sessionId: session.id,
            payload: {
              messageCount: session.messages.length,
              toolResultCount: toolResults.length,
              commandResultCount: commandResults.length,
              memoryResultCount: memoryResults.length,
            },
          });
          return { session, response, toolResults, commandResults, memoryResults };
        }

        toolRounds += 1;

        if (toolRounds > this.maxToolRounds) {
          throw new Error(`工具调用轮次超过限制：${this.maxToolRounds}`);
        }

        // 同一轮工具调用互不依赖时并行执行，Promise.all 保持结果顺序。
        const roundResults = await Promise.all(
          response.toolCalls.map((toolCall) =>
            this.options.toolDispatcher.dispatch(
              toolCall,
              input.signal === undefined ? {} : { signal: input.signal },
            ),
          ),
        );

        for (const result of roundResults) {
          toolResults.push(result);
          await this.appendToolLog(runId, session.id, result);

          const toolMessage = createMessage({
            role: "tool",
            content: JSON.stringify(result),
            toolCallId: result.callId,
            createdAt: this.now(),
          });
          session = appendMessage(session, toolMessage, this.now());
          await this.options.sessionStore.save(session);
          await this.appendMessageLog(runId, session, "tool", toolMessage.id);
        }
      }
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
   * 执行一轮流式交互，支持文本增量和工具调用后的多轮继续生成。
   *
   * 工具调用的增量只在本轮内聚合，完整 assistant/tool 消息仍在每轮结束后
   * 写入本地会话，确保流式输出不会成为唯一事实来源。
   * Provider 不支持流式能力时回退到既有的完整 run()。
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
    let toolRounds = 0;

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
      const memoryResults = await this.rankMemories(input.content, runId);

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
          createdAt: this.now(),
        }),
        this.now(),
      );
      await this.options.sessionStore.save(session);
      await this.appendMessageLog(runId, session, "user");

      const toolResults: ToolExecutionResult[] = [];
      const commandResults: RuntimeCommandExecutionResult[] = [];

      while (true) {
        throwIfStreamCancelled(input.signal);
        const providerTools = this.getProviderTools();
        await this.appendLog(runId, {
          eventType: "provider.requested",
          sessionId: session.id,
          payload: {
            provider: this.options.provider.name,
            messageCount: session.messages.length,
            toolCount: providerTools.length,
            memoryCount: memoryResults.length,
            streaming: true,
          },
        });

        let response: ProviderResponse | undefined;
        const streamedToolCalls = new Map<number, StreamToolCallAccumulator>();

        const systemPrompt = this.assembleSystemPrompt(runtimeState, memoryResults, session);
        for await (const event of this.options.provider.stream({
          messages: session.messages,
          tools: providerTools,
          ...(systemPrompt ? { system: systemPrompt } : {}),
          metadata: {
            runId,
            sessionId: session.id,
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

          if (event.type === "tool-call.delta") {
            appendToolCallDelta(streamedToolCalls, event);
            continue;
          }

          response = event.response;
        }

        throwIfStreamCancelled(input.signal);

        if (!response) {
          throw new Error("Provider 流式响应缺少 completed 事件");
        }

        response = mergeStreamToolCalls(response, streamedToolCalls);

        await this.appendLog(runId, {
          eventType: "provider.responded",
          sessionId: session.id,
          payload: {
            provider: this.options.provider.name,
            finishReason: response.finishReason,
            toolCallCount: response.toolCalls.length,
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

        if (response.toolCalls.length === 0) {
          await this.appendLog(runId, {
            eventType: "run.completed",
            sessionId: session.id,
            payload: {
              messageCount: session.messages.length,
              toolResultCount: toolResults.length,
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
              toolResults,
              commandResults,
              memoryResults,
            },
          };
          return;
        }

        toolRounds += 1;
        if (toolRounds > this.maxToolRounds) {
          throw new Error(`工具调用轮次超过限制：${this.maxToolRounds}`);
        }

        // 先通知 UI 工具调用已经开始，再并行执行并保持结果顺序。
        for (const toolCall of response.toolCalls) {
          yield {
            type: "tool.started",
            callId: toolCall.id,
            toolName: toolCall.name,
          };
        }

        // 同一轮工具调用互不依赖时并行执行，Promise.all 保持结果顺序。
        const roundResults = await Promise.all(
          response.toolCalls.map((toolCall) =>
            this.options.toolDispatcher.dispatch(
              toolCall,
              input.signal === undefined ? {} : { signal: input.signal },
            ),
          ),
        );

        for (const result of roundResults) {
          yield {
            type: "tool.completed",
            callId: result.callId,
            toolName: result.toolName,
            ok: result.ok,
            ...(result.error ? { error: result.error.message } : {}),
          };

          toolResults.push(result);
          await this.appendToolLog(runId, session.id, result);

          const toolMessage = createMessage({
            role: "tool",
            content: JSON.stringify(result),
            toolCallId: result.callId,
            createdAt: this.now(),
          });
          session = appendMessage(session, toolMessage, this.now());
          await this.options.sessionStore.save(session);
          await this.appendMessageLog(runId, session, "tool", toolMessage.id);
        }
      }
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
            toolRoundCount: toolRounds,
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
          toolRoundCount: toolRounds,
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
            toolRoundCount: toolRounds,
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
  /** 将注册表中的工具转换为 Provider 能理解的工具描述。 */
  private getProviderTools() {
    return this.options.skillRegistry.list().flatMap((skill) =>
      skill.tools.map((tool) => ({
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        inputSchema: tool.inputSchema,
      })),
    );
  }

  /**
   * 生成系统提示。
   *
   * 人格、模式、记忆、任务和技能都从这里进入上下文；
   * 未配置装配器时返回 undefined，Provider 只收到会话消息。
   */
  private assembleSystemPrompt(
    state: RuntimeState | undefined,
    memories: readonly Memory[],
    session: Session,
  ): string | undefined {
    const assembler = this.options.promptAssembler;
    if (!assembler) return undefined;

    const prompt = assembler
      .assemble({
        mode: state?.mode.mode ?? "leisure",
        skills: this.options.skillRegistry.list(),
        ...(isCompanionSession(session) ? { sessionKind: "companion" as const } : {}),
        ...(memories.length > 0 ? { memories } : {}),
        ...(state && state.tasks.length > 0 ? { tasks: state.tasks } : {}),
      })
      .trim();

    return prompt.length > 0 ? prompt : undefined;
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

  /** 记录工具执行成功或失败事件。 */
  private async appendToolLog(
    runId: string,
    sessionId: string,
    result: ToolExecutionResult,
  ): Promise<void> {
    await this.appendLog(runId, {
      eventType: result.ok ? "tool.completed" : "tool.failed",
      level: result.ok ? "info" : "error",
      sessionId,
      payload: {
        callId: result.callId,
        toolName: result.toolName,
        ok: result.ok,
        ...(result.error ? { error: result.error } : {}),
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

interface StreamToolCallAccumulator {
  /** 工具调用 ID。 */
  id: string;
  /** 工具名称。 */
  name: string;
  /** 尚未解析的 JSON 参数文本。 */
  argumentsText: string;
}

/** 聚合同一工具调用的多个流式增量。 */
function appendToolCallDelta(
  calls: Map<number, StreamToolCallAccumulator>,
  delta: ProviderStreamToolCallDelta,
): void {
  const current = calls.get(delta.index) ?? { id: "", name: "", argumentsText: "" };
  current.id += delta.id ?? "";
  current.name += delta.name ?? "";
  current.argumentsText += delta.argumentsText ?? "";
  calls.set(delta.index, current);
}

/**
 * 将 Provider completed 事件和 Runtime 收到的工具增量合并。
 * 正常 Provider 会在 completed 中提供完整 toolCalls；增量聚合作为兼容兜底。
 */
function mergeStreamToolCalls(
  response: ProviderResponse,
  streamedCalls: Map<number, StreamToolCallAccumulator>,
): ProviderResponse {
  if (response.toolCalls.length > 0 || streamedCalls.size === 0) {
    return response;
  }

  const toolCalls: ProviderToolCall[] = [...streamedCalls.entries()]
    .sort(([left], [right]) => left - right)
    .map(([index, call]) => {
      if (!call.id.trim() || !call.name.trim()) {
        throw new Error(`流式工具调用缺少 ID 或名称：第 ${index} 项`);
      }

      let parsedArguments: unknown;
      try {
        parsedArguments = JSON.parse(call.argumentsText || "{}");
      } catch (error) {
        throw new Error(`流式工具调用参数不是有效 JSON：${call.name}`, { cause: error });
      }

      if (!isRecord(parsedArguments)) {
        throw new Error(`流式工具调用参数必须是对象：${call.name}`);
      }

      return {
        id: call.id.trim(),
        name: call.name.trim(),
        arguments: parsedArguments,
      };
    });

  return {
    ...response,
    toolCalls,
    ...(response.finishReason === "stop" ? { finishReason: "tool_call" as const } : {}),
  };
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

/** 将未知异常转换为稳定的日志文本。 */
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}








