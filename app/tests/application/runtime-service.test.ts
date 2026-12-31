import { describe, expect, it, vi } from "vitest";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import { ModeTaskService } from "../../src/application/mode-task-service.js";
import { RuntimeCommandService } from "../../src/application/runtime-command-service.js";
import {
  RuntimeCancellationError,
  RuntimeService,
} from "../../src/application/runtime-service.js";
import type { RuntimeStreamEvent } from "../../src/application/runtime-service.js";
import type { Provider } from "../../src/ports/provider.js";
import type { RunLogEvent } from "../../src/domain/run-log.js";
import type { Memory } from "persistent-memory";
import type { RunLogger } from "../../src/ports/run-logger.js";
import type { MemorySearchOptions, MemoryStore } from "persistent-memory";
import type { RuntimeCommand } from "../../src/domain/runtime-command.js";
import type { RuntimeState } from "../../src/domain/runtime-state.js";
import type { RuntimeStateStore } from "../../src/ports/runtime-state-store.js";
import { InMemorySessionStore } from "../fixtures/in-memory-session-store.js";
import { SessionService } from "../../src/application/session-service.js";
import { publishProactiveToSession } from "../../src/adapters/companion/web-session-inbox.js";
import type { ActiveSessionStore } from "../../src/ports/active-session-store.js";
import { ConversationContextService } from "../../src/application/conversation-context.js";
import type { PromptAssembler } from "../../src/application/prompt-assembler.js";
import type { MemoryRanker, RankedMemory } from "persistent-memory";
import { createSession, appendMessage } from "../../src/domain/session.js";
import { createMessage } from "../../src/domain/message.js";

/** 记录运行日志事件，供 RuntimeService 测试使用。 */
class RecordingRunLogger implements RunLogger {
  /** 已接收的日志事件。 */
  readonly events: RunLogEvent[] = [];

  /** 追加事件。 */
  async append(event: RunLogEvent): Promise<void> {
    this.events.push(event);
  }

  /** 返回事件副本。 */
  async query(): Promise<readonly RunLogEvent[]> {
    return [...this.events];
  }
}

/** 供 RuntimeService 命令接线测试使用的内存状态存储。 */
class InMemoryRuntimeStateStore implements RuntimeStateStore {
  /** 当前运行状态。 */
  private state: RuntimeState | null = null;

  /** 读取当前状态。 */
  async get(): Promise<RuntimeState | null> {
    return this.state;
  }

  /** 保存当前状态。 */
  async save(state: RuntimeState): Promise<void> {
    this.state = state;
  }
}

/** 供 RuntimeService 记忆上下文测试使用的内存记忆存储。 */
class InMemoryMemoryStore implements MemoryStore {
  /** 可供搜索的记忆。 */
  private readonly memories: readonly Memory[];
  /** 已收到的搜索词。 */
  readonly queries: string[] = [];

  constructor(memories: readonly Memory[]) {
    this.memories = memories;
  }

  /** 测试中不需要创建记忆。 */
  async create(): Promise<void> {
    throw new Error("测试存储不支持 create");
  }

  /** 按 ID 读取记忆。 */
  async get(memoryId: string): Promise<Memory | null> {
    return this.memories.find((memory) => memory.id === memoryId) ?? null;
  }

  /** 测试中不需要保存记忆。 */
  async save(): Promise<void> {
    throw new Error("测试存储不支持 save");
  }

  /** 返回全部测试记忆。 */
  async list(): Promise<readonly Memory[]> {
    return [...this.memories];
  }

  /** 测试中不允许删除记忆。 */
  async delete(): Promise<boolean> {
    return false;
  }

  /** 按最小规则返回 active 记忆。 */
  async search(query: string, options: MemorySearchOptions = {}): Promise<readonly Memory[]> {
    this.queries.push(query);
    const filtered = this.memories.filter((memory) =>
      options.status === undefined || memory.status === options.status,
    );
    return options.limit === undefined ? filtered : filtered.slice(0, options.limit);
  }
}

/** 记录装配输入的提示装配器。 */
class RecordingAssembler implements PromptAssembler {
  readonly inputs: unknown[] = [];

  assemble(input: Parameters<PromptAssembler["assemble"]>[0]): string {
    this.inputs.push(input);
    return [
      `人格：${input.persona?.name ?? "默认"}`,
      input.conversationSummary
        ? `早前对话摘要：${input.conversationSummary}`
        : "",
      input.activityDigest ? `活动：${input.activityDigest}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
}

/** 记录排序查询的排序器。 */
class RecordingRanker implements MemoryRanker {
  readonly queries: string[] = [];

  async rank(
    memories: readonly Memory[],
    query: { readonly text?: string },
  ): Promise<readonly RankedMemory[]> {
    if (query.text !== undefined) this.queries.push(query.text);
    return memories.map((memory) => ({ memory, score: 1, matched: [] }));
  }
}

/** 往会话里追加指定数量的消息。 */
function seedSession(
  store: InMemorySessionStore,
  count: number,
): Promise<void> {
  const session = createSession({
    id: "session-window",
    createdAt: "2026-11-20T04:00:00.000Z",
  });
  const seeded = {
    ...session,
    messages: Array.from({ length: count }, (_, index) =>
      createMessage({
        id: `message-${index}`,
        role: index % 2 === 0 ? "user" : "assistant",
        content: index === count - 1 ? "我们刚才在聊旅行计划" : `历史消息 ${index}`,
        createdAt: "2026-11-20T04:00:00.000Z",
      }),
    ),
  };
  return store.save(seeded);
}

describe("RuntimeService", () => {
  it("将相关本地记忆放入 Provider 上下文并返回记忆结果", async () => {
    const memory = {
      id: "memory-runtime-001",
      type: "preference" as const,
      content: "用户喜欢喝茶",
      status: "active" as const,
      tags: ["饮食"],
      createdAt: "2026-11-20T04:00:00.000Z",
      updatedAt: "2026-11-20T04:00:00.000Z",
    };
    const memoryStore = new InMemoryMemoryStore([memory]);
    const provider = new FakeProvider({
      responses: [
        {
          content: "我记得你喜欢喝茶。",
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider,
      memoryStore,
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const result = await service.run({ content: "我喜欢喝茶" });
    const runtimeContext = provider.requests[0]?.metadata?.runtimeContext;

    // 记忆检索已改走 MemoryRanker 端口，不再调用 store.search。
    expect(memoryStore.queries).toEqual([]);
    expect(runtimeContext).toMatchObject({
      memories: [
        {
          id: "memory-runtime-001",
          type: "preference",
          content: "用户喜欢喝茶",
          tags: ["饮食"],
        },
      ],
    });
    expect(result.memoryResults).toEqual([memory]);
  });

  it("把用户消息来源写入消息元数据，但不进入系统提示", async () => {
    const provider = new FakeProvider({
      responses: [
        {
          content: "收到。",
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider,
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const result = await service.run({ content: "你好", origin: "qq" });
    const userMessage = result.session.messages.find(
      (message) => message.role === "user",
    );

    expect(userMessage?.metadata).toEqual({ origin: "qq" });
    expect(provider.requests[0]?.system ?? "").not.toContain("qq");
  });

  it("接入命令服务后执行 Provider 命令并按顺序返回结果", async () => {
    const stateStore = new InMemoryRuntimeStateStore();
    const modeTaskService = new ModeTaskService({
      stateStore,
      now: () => "2026-11-21T04:00:00.000Z",
    });
    const runtimeCommandService = new RuntimeCommandService({
      modeTaskService,
    });
    const commands: RuntimeCommand[] = [
      { id: "command-runtime-001", kind: "mode.switch", mode: "work" },
      {
        id: "command-runtime-002",
        kind: "task.create",
        title: "整理运行日志",
      },
    ];
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider: new FakeProvider({
        responses: [
          {
            content: "已切换到工作模式并创建任务。",
            toolCalls: [],
            commands,
            finishReason: "stop",
          },
        ],
      }),
      runtimeStateReader: modeTaskService,
      runtimeCommandService,
      now: () => "2026-11-21T04:00:00.000Z",
    });

    const result = await service.run({ content: "切换到工作模式并创建任务" });
    const state = await stateStore.get();

    expect(result.commandResults.map((item) => item.commandId)).toEqual([
      "command-runtime-001",
      "command-runtime-002",
    ]);
    expect(result.commandResults.every((item) => item.status === "executed")).toBe(
      true,
    );
    expect(state).toMatchObject({
      mode: { mode: "work" },
      tasks: [{ title: "整理运行日志", status: "pending" }],
    });
  });

  it("没有注入命令服务时只返回命令提案而不修改状态", async () => {
    const stateStore = new InMemoryRuntimeStateStore();
    const command: RuntimeCommand = {
      id: "command-runtime-003",
      kind: "mode.switch",
      mode: "work",
    };
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider: new FakeProvider({
        responses: [
          {
            content: "建议切换到工作模式。",
            toolCalls: [],
            commands: [command],
            finishReason: "stop",
          },
        ],
      }),
      now: () => "2026-11-21T04:00:00.000Z",
    });

    const result = await service.run({ content: "切换模式" });

    expect(result.response.commands).toEqual([command]);
    expect(result.commandResults).toEqual([]);
    await expect(stateStore.get()).resolves.toBeNull();
  });

  it("完成一轮普通文本交互并持久化会话", async () => {
    const sessionStore = new InMemorySessionStore();
    const service = new RuntimeService({
      sessionStore,
      provider: new FakeProvider({
        responses: [
          {
            content: "你好，我是 Kotana。",
            toolCalls: [],
            finishReason: "stop",
          },
        ],
      }),
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const result = await service.run({ content: "你好" });

    expect(result.session.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
    ]);
    expect(result.response.content).toBe("你好，我是 Kotana。");
    await expect(sessionStore.get(result.session.id)).resolves.toEqual(
      result.session,
    );
  });

  it("将当前模式和任务摘要放入 Provider 元数据", async () => {
    const provider = new FakeProvider({
      responses: [
        {
          content: "收到工作上下文。",
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    let stateReadCount = 0;
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider,
      runtimeStateReader: {
        async getState() {
          stateReadCount += 1;
          return {
            mode: {
              id: "mode-001",
              mode: "work",
              changedAt: "2026-11-20T03:00:00.000Z",
            },
            tasks: [
              {
                id: "task-001",
                title: "整理运行日志",
                status: "paused",
                createdAt: "2026-11-20T03:00:00.000Z",
                updatedAt: "2026-11-20T03:30:00.000Z",
              },
            ],
            updatedAt: "2026-11-20T04:00:00.000Z",
          };
        },
      },
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const result = await service.run({ content: "继续工作" });
    const metadata = provider.requests[0]?.metadata;

    expect(stateReadCount).toBe(1);
    expect(metadata).toMatchObject({
      sessionId: result.session.id,
      runtimeContext: {
        mode: "work",
        tasks: [
          {
            id: "task-001",
            title: "整理运行日志",
            status: "paused",
          },
        ],
      },
    });
    expect(result.session.messages[0]?.content).toBe("继续工作");
  });

  it("返回命令提案但不直接修改运行状态", async () => {
    const command = {
      id: "command-001",
      kind: "mode.switch" as const,
      mode: "work" as const,
    };
    const provider = new FakeProvider({
      responses: [
        {
          content: "建议切换到工作模式。",
          toolCalls: [],
          commands: [command],
          finishReason: "stop",
        },
      ],
    });
    let stateReadCount = 0;
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider,
      runtimeStateReader: {
        async getState() {
          stateReadCount += 1;
          return {
            mode: {
              id: "mode-001",
              mode: "leisure",
              changedAt: "2026-11-20T04:00:00.000Z",
            },
            tasks: [],
            updatedAt: "2026-11-20T04:00:00.000Z",
          };
        },
      },
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const result = await service.run({ content: "切换模式" });

    expect(result.response.commands).toEqual([command]);
    expect(stateReadCount).toBe(1);
    expect(result.session.messages.map((message) => message.content)).toEqual([
      "切换模式",
      "建议切换到工作模式。",
    ]);
  });

  it("记录普通交互的关键运行事件", async () => {
    const sessionStore = new InMemorySessionStore();
    const runLogger = new RecordingRunLogger();
    const service = new RuntimeService({
      sessionStore,
      provider: new FakeProvider({
        responses: [
          {
            content: "已记录。",
            toolCalls: [],
            finishReason: "stop",
          },
        ],
      }),
      runLogger,
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const result = await service.run({ content: "记录这次交互" });
    const eventTypes = runLogger.events.map((event) => event.eventType);
    const runIds = new Set(runLogger.events.map((event) => event.runId));

    expect(eventTypes).toEqual([
      "run.started",
      "session.created",
      "message.appended",
      "provider.requested",
      "provider.responded",
      "message.appended",
      "run.completed",
    ]);
    expect(runIds).toHaveLength(1);
    expect(
      runLogger.events.slice(1).every((event) => event.sessionId === result.session.id),
    ).toBe(true);
    expect(runLogger.events[0]?.occurredAt).toBe("2026-11-20T04:00:00.000Z");
    expect(runLogger.events[3]?.payload).toMatchObject({
      provider: "fake",
      messageCount: 1,
    });
  });

  it("运行失败时记录 run.failed 事件并保留错误信息", async () => {
    const runLogger = new RecordingRunLogger();
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider: new FakeProvider(),
      runLogger,
      now: () => "2026-11-20T04:00:00.000Z",
    });

    await expect(
      service.run({ sessionId: "missing-session", content: "继续任务" }),
    ).rejects.toThrow("会话不存在：missing-session");

    expect(runLogger.events.map((event) => event.eventType)).toEqual([
      "run.started",
      "run.failed",
    ]);
    expect(runLogger.events[1]?.payload).toEqual({
      error: "会话不存在：missing-session",
    });
  });

  it("通过流式 Provider 输出文本并在完成后持久化 assistant 消息", async () => {
    const sessionStore = new InMemorySessionStore();
    const runLogger = new RecordingRunLogger();
    const service = new RuntimeService({
      sessionStore,
      provider: new FakeProvider({
        responses: [
          {
            content: "这是流式响应。",
            toolCalls: [],
            finishReason: "stop",
          },
        ],
      }),
      runLogger,
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const events: RuntimeStreamEvent[] = []
    for await (const event of service.runStream({ content: "请流式回答" })) {
      events.push(event);
    }

    expect(events).toEqual([
      { type: "text.delta", text: "这是流式响应。" },
      {
        type: "completed",
        result: expect.objectContaining({
          response: expect.objectContaining({ content: "这是流式响应。" }),
          commandResults: [],
        }),
      },
    ]);

    const completed = events.at(-1);
    if (completed?.type !== "completed") {
      throw new Error("缺少流式完成事件");
    }

    expect(completed.result.session.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
    ]);
    expect(runLogger.events.map((event) => event.eventType)).toEqual([
      "run.started",
      "session.created",
      "message.appended",
      "provider.requested",
      "provider.responded",
      "message.appended",
      "run.completed",
    ]);
  });

  it("流式取消时不写入不完整 assistant 消息并记录 run.cancelled", async () => {
    const sessionStore = new InMemorySessionStore();
    const runLogger = new RecordingRunLogger();
    const provider: Provider = {
      name: "cancel-test",
      complete: async () => ({ content: "", toolCalls: [], finishReason: "stop" }),
      stream: async function* (request) {
        yield { type: "text.delta", text: "部分" };
        await new Promise<never>((_, reject) => {
          const abort = () => {
            const error = new Error("底层请求已取消");
            error.name = "AbortError";
            reject(error);
          };
          request.signal?.addEventListener("abort", abort, { once: true });
          if (request.signal?.aborted) {
            abort();
          }
        });
      },
    };
    const service = new RuntimeService({
      sessionStore,
      provider,
      runLogger,
      now: () => "2026-11-20T04:00:00.000Z",
    });
    const controller = new AbortController();
    const events: RuntimeStreamEvent[] = [];
    const consuming = (async () => {
      for await (const event of service.runStream({ content: "请停止", signal: controller.signal })) {
        events.push(event);
        controller.abort();
      }
    })();

    await expect(consuming).rejects.toBeInstanceOf(RuntimeCancellationError);
    expect(events).toEqual([{ type: "text.delta", text: "部分" }]);
    const sessions = await sessionStore.list();
    expect(sessions[0]?.messages.map((message) => message.role)).toEqual(["user"]);
    expect(runLogger.events.at(-1)?.eventType).toBe("run.cancelled");
    expect(runLogger.events.at(-1)?.payload).toMatchObject({
      reason: "signal",
      partialTextLength: 2,
      messageCount: 1,
    });
  });

  it("流式 Provider 中途失败时保留用户消息并记录 run.failed", async () => {
    const sessionStore = new InMemorySessionStore();
    const runLogger = new RecordingRunLogger();
    const provider: Provider = {
      name: "failure-test",
      complete: async () => ({ content: "", toolCalls: [], finishReason: "stop" }),
      stream: async function* () {
        yield { type: "text.delta", text: "半成" };
        throw new Error("SSE 数据损坏");
      },
    };
    const service = new RuntimeService({
      sessionStore,
      provider,
      runLogger,
      now: () => "2026-11-20T04:00:00.000Z",
    });
    const events: RuntimeStreamEvent[] = [];
    const consuming = (async () => {
      for await (const event of service.runStream({ content: "继续生成" })) {
        events.push(event);
      }
    })();

    await expect(consuming).rejects.toThrow("SSE 数据损坏");
    expect(events).toEqual([{ type: "text.delta", text: "半成" }]);
    const sessions = await sessionStore.list();
    expect(sessions[0]?.messages.map((message) => message.role)).toEqual(["user"]);
    expect(runLogger.events.at(-1)?.eventType).toBe("run.failed");
    expect(runLogger.events.at(-1)?.payload).toMatchObject({
      error: "SSE 数据损坏",
      partialTextLength: 2,
      messageCount: 1,
    });
  });

  it("调用方提前关闭流式迭代器时记录 consumer_closed", async () => {
    const runLogger = new RecordingRunLogger();
    const provider: Provider = {
      name: "consumer-close-test",
      complete: async () => ({ content: "", toolCalls: [], finishReason: "stop" }),
      stream: async function* () {
        yield { type: "text.delta", text: "暂存" };
        await new Promise(() => undefined);
      },
    };
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider,
      runLogger,
      now: () => "2026-11-20T04:00:00.000Z",
    });
    const iterator = service.runStream({ content: "关闭输出" })[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "text.delta", text: "暂存" },
    });
    await iterator.return?.();

    expect(runLogger.events.at(-1)?.eventType).toBe("run.cancelled");
    expect(runLogger.events.at(-1)?.payload).toMatchObject({
      reason: "consumer_closed",
      partialTextLength: 2,
    });
  });

  it("KRT-208：流式取消、中途失败、提前关闭与非流式失败均回写 metadata.turnOutcome，不伪造 assistant 或覆写 closed", async () => {
    // 1) AbortSignal 取消
    const abortStore = new InMemorySessionStore();
    const abortLogger = new RecordingRunLogger();
    const controller = new AbortController();
    const abortProvider: Provider = {
      name: "abort-meta-test",
      complete: async () => ({ content: "", toolCalls: [], finishReason: "stop" }),
      stream: async function* () {
        yield { type: "text.delta", text: "半截" };
        controller.abort();
        throw new Error("aborted");
      },
    };
    const abortService = new RuntimeService({
      sessionStore: abortStore,
      provider: abortProvider,
      runLogger: abortLogger,
      now: () => "2026-11-20T04:00:00.000Z",
    });
    const consumeAbort = (async () => {
      for await (const event of abortService.runStream({
        content: "取消我",
        signal: controller.signal,
      })) {
        void event;
      }
    })();
    await expect(consumeAbort).rejects.toThrow("这次对话已取消");
    const abortSessions = await abortStore.list();
    expect(abortSessions[0]?.messages.map((m) => m.role)).toEqual(["user"]);
    expect(abortSessions[0]?.messages[0]?.metadata?.turnOutcome).toMatchObject({
      status: "cancelled",
      reason: "signal",
      partialTextLength: 2,
      recordedAt: "2026-11-20T04:00:00.000Z",
    });

    // 2) consumer_closed
    const closeStreamStore = new InMemorySessionStore();
    const closeStreamProvider: Provider = {
      name: "consumer-close-meta-test",
      complete: async () => ({ content: "", toolCalls: [], finishReason: "stop" }),
      stream: async function* () {
        yield { type: "text.delta", text: "暂存" };
        await new Promise(() => undefined);
      },
    };
    const closeStreamService = new RuntimeService({
      sessionStore: closeStreamStore,
      provider: closeStreamProvider,
      now: () => "2026-11-20T04:00:00.000Z",
    });
    const iterator = closeStreamService.runStream({ content: "关闭输出" })[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.return?.();
    const closeStreamSessions = await closeStreamStore.list();
    expect(closeStreamSessions[0]?.messages.map((m) => m.role)).toEqual(["user"]);
    expect(closeStreamSessions[0]?.messages[0]?.metadata?.turnOutcome).toMatchObject({
      status: "cancelled",
      reason: "consumer_closed",
      partialTextLength: 2,
    });

    // 3) 流式失败
    const streamFailStore = new InMemorySessionStore();
    const streamFailProvider: Provider = {
      name: "stream-fail-meta-test",
      complete: async () => ({ content: "", toolCalls: [], finishReason: "stop" }),
      stream: async function* () {
        yield { type: "text.delta", text: "一半" };
        throw new Error("SSE 数据损坏");
      },
    };
    const streamFailService = new RuntimeService({
      sessionStore: streamFailStore,
      provider: streamFailProvider,
      now: () => "2026-11-20T04:00:00.000Z",
    });
    await expect(
      (async () => {
        for await (const event of streamFailService.runStream({ content: "失败吧" })) {
          void event;
        }
      })(),
    ).rejects.toThrow("SSE 数据损坏");
    const streamFailSessions = await streamFailStore.list();
    expect(streamFailSessions[0]?.messages.map((m) => m.role)).toEqual(["user"]);
    expect(streamFailSessions[0]?.messages[0]?.metadata?.turnOutcome).toMatchObject({
      status: "failed",
      partialTextLength: 2,
      error: "SSE 数据损坏",
    });

    // 4) 非流式失败 + 等待期间会话被关闭不覆写 closed
    const failStore = new InMemorySessionStore();
    const failService = new RuntimeService({
      sessionStore: failStore,
      provider: {
        name: "fail-non-stream",
        complete: async () => {
          throw new Error("模型超时");
        },
      },
      now: () => "2026-11-20T04:00:00.000Z",
    });
    await expect(failService.run({ content: "你好" })).rejects.toThrow("模型超时");
    const failSessions = await failStore.list();
    expect(failSessions[0]?.messages).toHaveLength(1);
    expect(failSessions[0]?.messages[0]?.metadata?.turnOutcome).toMatchObject({
      status: "failed",
      error: "模型超时",
    });

    const closingStore = new InMemorySessionStore();
    const seed = {
      id: "closing-session",
      status: "active" as const,
      messages: [],
      createdAt: "2026-11-20T04:00:00.000Z",
      updatedAt: "2026-11-20T04:00:00.000Z",
    };
    await closingStore.create(seed);
    const closingService = new RuntimeService({
      sessionStore: closingStore,
      provider: {
        name: "close-during-run",
        complete: async () => {
          const current = await closingStore.get(seed.id);
          if (current) {
            await closingStore.save({ ...current, status: "closed" });
          }
          throw new Error("等待期间关闭");
        },
      },
      now: () => "2026-11-20T04:00:00.000Z",
    });
    await expect(
      closingService.run({ sessionId: seed.id, content: "即将关闭" }),
    ).rejects.toThrow("等待期间关闭");
    const reloaded = await closingStore.get(seed.id);
    expect(reloaded?.status).toBe("closed");
    expect(reloaded?.messages[0]?.metadata?.turnOutcome).toBeUndefined();

    // 5) 非流式 run() 被 AbortSignal 取消时，回写 cancelled + signal 语义
    const cancelRunStore = new InMemorySessionStore();
    const cancelController = new AbortController();
    const cancelRunService = new RuntimeService({
      sessionStore: cancelRunStore,
      provider: {
        name: "abort-non-stream",
        complete: async () => {
          cancelController.abort();
          throw new Error("request aborted");
        },
      },
      now: () => "2026-11-20T04:00:00.000Z",
    });
    await expect(
      cancelRunService.run({ content: "取消非流式", signal: cancelController.signal }),
    ).rejects.toThrow("request aborted");
    const cancelledRunSessions = await cancelRunStore.list();
    expect(cancelledRunSessions[0]?.messages).toHaveLength(1);
    expect(cancelledRunSessions[0]?.messages[0]?.metadata?.turnOutcome).toMatchObject({
      status: "cancelled",
      reason: "signal",
      recordedAt: "2026-11-20T04:00:00.000Z",
    });
  });

  it("指定不存在的会话时抛出错误", async () => {
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider: new FakeProvider(),
    });

    await expect(
      service.run({ sessionId: "missing-session", content: "你好" }),
    ).rejects.toThrow("会话不存在：missing-session");
  });

  it("会话改用滑动窗口与摘要，不再每轮发送整段历史", async () => {
    const store = new InMemorySessionStore();
    await seedSession(store, 8);
    const provider = new FakeProvider({
      responses: [
        { content: "好的。", toolCalls: [], finishReason: "stop" },
        { content: "还在聊旅行。", toolCalls: [], finishReason: "stop" },
      ],
    });
    const assembler = new RecordingAssembler();
    const context = new ConversationContextService({
      windowSize: 4,
      summaryBatch: 4,
    });
    const service = new RuntimeService({
      sessionStore: store,
      provider,
      promptAssembler: assembler,
      conversationContext: context,
      conversationSummarizer: {
        summarize: async () => "用户在聊旅行计划",
      },
      now: () => "2026-11-20T05:00:00.000Z",
    });

    const first = await service.run({
      sessionId: "session-window",
      content: "下一步呢？",
    });

    expect(provider.requests[0]?.messages).toHaveLength(4);
    expect(first.session.summary?.text).toBe("用户在聊旅行计划");
    expect(first.session.messages).toHaveLength(10);

    await service.run({ sessionId: "session-window", content: "继续" });

    expect(provider.requests[1]?.messages).toHaveLength(6);
    expect(provider.requests[1]?.system).toContain("早前对话摘要：用户在聊旅行计划");
  });

  it("记忆检索使用当前句加最近几轮，而不是只看最后一句", async () => {
    const store = new InMemorySessionStore();
    await seedSession(store, 4);
    const ranker = new RecordingRanker();
    const service = new RuntimeService({
      sessionStore: store,
      provider: new FakeProvider({
        responses: [{ content: "好。", toolCalls: [], finishReason: "stop" }],
      }),
      memoryStore: new InMemoryMemoryStore([
        {
          id: "memory-query-001",
          type: "note",
          content: "旅行计划",
          status: "active",
          createdAt: "2026-11-20T04:00:00.000Z",
          updatedAt: "2026-11-20T04:00:00.000Z",
        },
      ]),
      memoryRanker: ranker,
      conversationContext: new ConversationContextService({ retrievalRecent: 3 }),
      now: () => "2026-11-20T05:00:00.000Z",
    });

    await service.run({ sessionId: "session-window", content: "那它呢？" });

    expect(ranker.queries[0]).toContain("我们刚才在聊旅行计划");
    expect(ranker.queries[0]).toContain("历史消息 1");
    expect(ranker.queries[0]?.endsWith("那它呢？")).toBe(true);
  });

  it("持久化人格与采集摘要进入系统提示，助手回复触发记忆抽取", async () => {
    const captured: string[] = [];
    const assembler = new RecordingAssembler();
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider: new FakeProvider({
        responses: [{ content: "记得喝水。", toolCalls: [], finishReason: "stop" }],
      }),
      promptAssembler: assembler,
      personaService: {
        get: async () => ({
          name: "小肥鱼",
          summary: "会记得你的管家",
          description: "温和",
          updatedAt: "2026-11-20T04:00:00.000Z",
        }),
      },
      activityContextProvider: async () => "活跃约 90 分钟，主要使用 VS Code。",
      memoryCapture: {
        captureConversation: async (input) => {
          captured.push(`${input.origin ?? "none"}:${input.userText}`);
        },
      },
      now: () => "2026-11-20T05:00:00.000Z",
    });

    await service.run({ content: "我有点累", origin: "qq" });

    expect(assembler.inputs[0]).toMatchObject({
      persona: { name: "小肥鱼" },
      activityDigest: "活跃约 90 分钟，主要使用 VS Code。",
    });
    await vi.waitFor(() => {
      expect(captured).toEqual(["qq:我有点累"]);
    });
  });

  it("KRT-201/217：模型等待期间主动问候写入活动会话不会被迟到回复覆盖", async () => {
    const store = new InMemorySessionStore();
    let activeId: string | null = null;
    const activeStore: ActiveSessionStore = {
      read: async () => activeId,
      write: async (id) => {
        activeId = id;
      },
    };
    const sessionService = new SessionService({
      sessionStore: store,
      activeSessionStore: activeStore,
      now: () => "2026-12-29T00:00:00.000Z",
    });
    const companion = await sessionService.getOrCreateCompanion();
    await sessionService.activate(companion.id);

    let releaseProvider!: () => void;
    const providerEntered = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    let allowFinish!: () => void;
    const finishGate = new Promise<void>((resolve) => {
      allowFinish = resolve;
    });

    const provider: Provider = {
      name: "deferred-test",
      complete: async () => {
        releaseProvider();
        await finishGate;
        return { content: "模型回复", toolCalls: [], finishReason: "stop" };
      },
    };
    const service = new RuntimeService({
      sessionStore: store,
      sessionService,
      provider,
      now: () => "2026-12-29T00:00:00.000Z",
    });

    const runPromise = service.run({
      sessionId: companion.id,
      content: "你好",
    });
    await providerEntered;

    // 模拟模型等待期间主动问候并发写入同一活动会话。
    await publishProactiveToSession(
      { sessionService },
      "记得喝点水",
      "2026-12-29T00:00:05.000Z",
    );
    await publishProactiveToSession(
      { sessionService },
      "外面有点冷",
      "2026-12-29T00:00:06.000Z",
    );

    allowFinish();
    await runPromise;

    const loaded = await sessionService.get(companion.id);
    expect(loaded?.messages.map((m) => m.content)).toEqual([
      "你好",
      "记得喝点水",
      "外面有点冷",
      "模型回复",
    ]);
  });

  it("KRT-203：模型等待期间会话被关闭后，run 与 runStream 绝不把 closed 覆写回 active", async () => {
    for (const streaming of [false, true]) {
      const store = new InMemorySessionStore();
      let activeId: string | null = null;
      const activeStore: ActiveSessionStore = {
        read: async () => activeId,
        write: async (id) => {
          activeId = id;
        },
      };
      const sessionService = new SessionService({
        sessionStore: store,
        activeSessionStore: activeStore,
        now: () => "2026-12-29T00:00:00.000Z",
      });
      const session = await sessionService.create({ id: `close-race-${streaming}` });
      const runLogger = new RecordingRunLogger();

      let signalEntered!: () => void;
      const providerEntered = new Promise<void>((resolve) => {
        signalEntered = resolve;
      });
      let allowFinish!: () => void;
      const finishGate = new Promise<void>((resolve) => {
        allowFinish = resolve;
      });

      const provider: Provider = {
        name: "close-race-provider",
        complete: async () => {
          signalEntered();
          await finishGate;
          return { content: "迟到回复", toolCalls: [], finishReason: "stop" };
        },
        ...(streaming
          ? {
              stream: async function* () {
                signalEntered();
                await finishGate;
                yield { type: "text.delta" as const, text: "迟到" };
                yield {
                  type: "completed" as const,
                  response: {
                    content: "迟到回复",
                    toolCalls: [],
                    finishReason: "stop" as const,
                  },
                };
              },
            }
          : {}),
      };
      const service = new RuntimeService({
        sessionStore: store,
        sessionService,
        provider,
        runLogger,
        now: () => "2026-12-29T00:00:00.000Z",
      });

      const runPromise = streaming
        ? (async () => {
            for await (const _event of service.runStream({
              sessionId: session.id,
              content: "开始",
            })) {
              // consume stream
            }
          })()
        : service.run({ sessionId: session.id, content: "开始" });

      await providerEntered;
      await sessionService.close(session.id);
      allowFinish();

      await expect(runPromise).rejects.toThrow("已关闭的会话不能追加消息");
      const persisted = await sessionService.get(session.id);
      expect(persisted?.status).toBe("closed");
      expect(persisted?.messages.map((m) => m.content)).toEqual(["开始"]);
      expect(runLogger.events.at(-1)?.eventType).toBe("run.failed");
    }
  });

  it("桌面感知上下文仅注入主人会话，外部联系人会话硬屏蔽", async () => {
    const assembler = new RecordingAssembler();
    const getDesktopPrompt = vi.fn(async () => ({
      generatedAt: "2026-12-31T10:00:00.000Z",
      visionOutboundEnabled: false,
      pollingEnabled: false,
      bindings: [
        {
          bindingId: "bind-1",
          label: "测试小号",
          processName: "QQ.exe",
          health: "active" as const,
          readingMode: "chat_transcript" as const,
        },
      ],
    }));

    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider: new FakeProvider({
        responses: [
          { content: "好的。", toolCalls: [], finishReason: "stop" },
          { content: "收到。", toolCalls: [], finishReason: "stop" },
        ],
      }),
      promptAssembler: assembler,
      desktopObserver: { getPromptContext: getDesktopPrompt },
      relationshipObserver: {
        isExternalContact: async (personId) => personId === "p-ext",
      },
      now: () => "2026-12-31T10:00:00.000Z",
    });

    await service.run({ content: "在吗", origin: "cli" });
    expect((assembler.inputs[0] as { desktopObservation?: { bindings: unknown[] } }).desktopObservation?.bindings).toHaveLength(1);
    expect(getDesktopPrompt).toHaveBeenCalledTimes(1);

    await service.run({
      content: "你好",
      origin: "qq",
      personId: "p-ext",
    });
    expect((assembler.inputs[1] as { desktopObservation?: unknown }).desktopObservation).toBeUndefined();
    expect(getDesktopPrompt).toHaveBeenCalledTimes(1);
  });
});
