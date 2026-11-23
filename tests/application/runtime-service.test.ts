import { describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import { InMemorySkillRegistry } from "../../src/adapters/skills/in-memory-skill-registry.js";
import { InMemoryToolDispatcher } from "../../src/adapters/skills/in-memory-tool-dispatcher.js";
import { ModeTaskService } from "../../src/application/mode-task-service.js";
import { RuntimeCommandService } from "../../src/application/runtime-command-service.js";
import {
  RuntimeCancellationError,
  RuntimeService,
} from "../../src/application/runtime-service.js";
import type { RuntimeStreamEvent } from "../../src/application/runtime-service.js";
import type { Provider } from "../../src/ports/provider.js";
import type { RunLogEvent } from "../../src/domain/run-log.js";
import type { Memory } from "../../src/domain/memory.js";
import type { RunLogger } from "../../src/ports/run-logger.js";
import type { MemorySearchOptions, MemoryStore } from "../../src/ports/memory-store.js";
import type { RuntimeCommand } from "../../src/domain/runtime-command.js";
import type { RuntimeState } from "../../src/domain/runtime-state.js";
import type { RuntimeStateStore } from "../../src/ports/runtime-state-store.js";
import type { RuntimeCommandApprover } from "../../src/ports/runtime-command-approver.js";
import { InMemorySessionStore } from "../fixtures/in-memory-session-store.js";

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

  /** 按最小规则返回 active 记忆。 */
  async search(query: string, options: MemorySearchOptions = {}): Promise<readonly Memory[]> {
    this.queries.push(query);
    const filtered = this.memories.filter((memory) =>
      options.status === undefined || memory.status === options.status,
    );
    return options.limit === undefined ? filtered : filtered.slice(0, options.limit);
  }
}
/** 自动批准测试命令。 */
class ApproveAllCommands implements RuntimeCommandApprover {
  /** 已审批的命令。 */
  readonly commands: RuntimeCommand[] = [];

  /** 返回批准结果。 */
  async approve(command: RuntimeCommand) {
    this.commands.push(command);
    return { commandId: command.id, status: "approved" as const };
  }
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
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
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

  it("接入命令服务后执行 Provider 命令并按顺序返回结果", async () => {
    const stateStore = new InMemoryRuntimeStateStore();
    const modeTaskService = new ModeTaskService({
      stateStore,
      now: () => "2026-11-21T04:00:00.000Z",
    });
    const approver = new ApproveAllCommands();
    const runtimeCommandService = new RuntimeCommandService({
      modeTaskService,
      approver,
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
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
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
    expect(approver.commands.map((command) => command.id)).toEqual([
      "command-runtime-001",
      "command-runtime-002",
    ]);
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
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
      now: () => "2026-11-21T04:00:00.000Z",
    });

    const result = await service.run({ content: "切换模式" });

    expect(result.response.commands).toEqual([command]);
    expect(result.commandResults).toEqual([]);
    await expect(stateStore.get()).resolves.toBeNull();
  });

  it("多轮 Provider 交互中的命令结果不会丢失", async () => {
    const stateStore = new InMemoryRuntimeStateStore();
    const modeTaskService = new ModeTaskService({
      stateStore,
      now: () => "2026-11-21T04:00:00.000Z",
    });
    const approver = new ApproveAllCommands();
    const runtimeCommandService = new RuntimeCommandService({
      modeTaskService,
      approver,
    });
    const skillRegistry = new InMemorySkillRegistry();
    skillRegistry.register({
      name: "echo",
      version: "1.0.0",
      tools: [
        {
          name: "echo",
          description: "回显输入",
          inputSchema: {
            type: "object",
            required: ["value"],
            properties: { value: { type: "string" } },
          },
          handler: (input) => input.value,
        },
      ],
    });
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider: new FakeProvider({
        responses: [
          {
            content: "",
            toolCalls: [
              {
                id: "call-runtime-001",
                name: "echo",
                arguments: { value: "好的" },
              },
            ],
            commands: [
              { id: "command-runtime-004", kind: "mode.switch", mode: "work" },
            ],
            finishReason: "tool_call",
          },
          {
            content: "已完成。",
            toolCalls: [],
            commands: [
              {
                id: "command-runtime-005",
                kind: "task.create",
                title: "后续任务",
              },
            ],
            finishReason: "stop",
          },
        ],
      }),
      skillRegistry,
      toolDispatcher: new InMemoryToolDispatcher(skillRegistry),
      runtimeStateReader: modeTaskService,
      runtimeCommandService,
      now: () => "2026-11-21T04:00:00.000Z",
    });

    const result = await service.run({ content: "执行并安排后续任务" });

    expect(result.commandResults.map((item) => item.commandId)).toEqual([
      "command-runtime-004",
      "command-runtime-005",
    ]);
    expect(result.toolResults).toHaveLength(1);
    expect((await stateStore.get())?.tasks).toHaveLength(1);
  });
  it("完成一轮普通文本交互并持久化会话", async () => {
    const sessionStore = new InMemorySessionStore();
    const skillRegistry = new InMemorySkillRegistry();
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
      skillRegistry,
      toolDispatcher: new InMemoryToolDispatcher(skillRegistry),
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
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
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
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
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
    const skillRegistry = new InMemorySkillRegistry();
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
      skillRegistry,
      toolDispatcher: new InMemoryToolDispatcher(skillRegistry),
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
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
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
  it("通过工具调用完成多轮 Provider 交互", async () => {
    const sessionStore = new InMemorySessionStore();
    const skillRegistry = new InMemorySkillRegistry();
    skillRegistry.register({
      name: "time",
      version: "1.0.0",
      tools: [
        {
          name: "get_time",
          description: "获取时间",
          inputSchema: {
            type: "object",
            required: ["timezone"],
            properties: { timezone: { type: "string" } },
          },
          handler: (input) => `时间：${input.timezone}`,
        },
      ],
    });

    const provider = new FakeProvider({
      responses: [
        {
          content: "",
          toolCalls: [
            {
              id: "call-001",
              name: "get_time",
              arguments: { timezone: "Asia/Shanghai" },
            },
          ],
          finishReason: "tool_call",
        },
        {
          content: "现在是上海时间。",
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const service = new RuntimeService({
      sessionStore,
      provider,
      skillRegistry,
      toolDispatcher: new InMemoryToolDispatcher(skillRegistry),
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const result = await service.run({ content: "现在几点？" });

    expect(result.response.content).toBe("现在是上海时间。");
    expect(result.toolResults).toHaveLength(1);
    expect(result.toolResults[0]).toMatchObject({
      callId: "call-001",
      toolName: "get_time",
      ok: true,
      output: "时间：Asia/Shanghai",
    });
    expect(result.session.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(result.session.messages[1]?.toolCalls).toHaveLength(1);
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[0]?.tools?.[0]?.name).toBe("get_time");
  });

  it("工具失败时仍将错误结果交给 Provider", async () => {
    const sessionStore = new InMemorySessionStore();
    const skillRegistry = new InMemorySkillRegistry();
    const provider = new FakeProvider({
      responses: [
        {
          content: "",
          toolCalls: [
            {
              id: "call-001",
              name: "missing_tool",
              arguments: {},
            },
          ],
          finishReason: "tool_call",
        },
        {
          content: "工具不可用，我无法完成请求。",
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const runLogger = new RecordingRunLogger();
    const service = new RuntimeService({
      sessionStore,
      provider,
      skillRegistry,
      toolDispatcher: new InMemoryToolDispatcher(skillRegistry),
      runLogger,
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const result = await service.run({ content: "调用不存在的工具" });

    expect(result.toolResults[0]?.error?.code).toBe("TOOL_NOT_FOUND");
    expect(result.response.content).toBe("工具不可用，我无法完成请求。");
    expect(runLogger.events.map((event) => event.eventType)).toContain(
      "tool.failed",
    );
    expect(runLogger.events.find((event) => event.eventType === "tool.failed")?.payload).toMatchObject({
      toolName: "missing_tool",
      ok: false,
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
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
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
          toolResults: [],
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

  it("在流式工具调用完成后继续请求 Provider", async () => {
    const sessionStore = new InMemorySessionStore();
    const skillRegistry = new InMemorySkillRegistry();
    skillRegistry.register({
      name: "time",
      version: "1.0.0",
      tools: [
        {
          name: "get_time",
          description: "获取时间",
          inputSchema: {
            type: "object",
            required: ["timezone"],
            properties: { timezone: { type: "string" } },
          },
          handler: (input) => "时间：" + input.timezone,
        },
      ],
    });
    const provider = new FakeProvider({
      responses: [
        {
          content: "",
          toolCalls: [
            {
              id: "call-stream-001",
              name: "get_time",
              arguments: { timezone: "Asia/Shanghai" },
            },
          ],
          finishReason: "tool_call",
        },
        {
          content: "现在是上海时间。",
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const service = new RuntimeService({
      sessionStore,
      provider,
      skillRegistry,
      toolDispatcher: new InMemoryToolDispatcher(skillRegistry),
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const events: import("../../src/application/runtime-service.js").RuntimeStreamEvent[] = [];
    for await (const event of service.runStream({ content: "现在几点？" })) {
      events.push(event);
    }

    const completed = events.at(-1);
    expect(completed?.type).toBe("completed");
    if (completed?.type !== "completed") {
      throw new Error("缺少流式完成事件");
    }

    expect(completed.result.response.content).toBe("现在是上海时间。");
    expect(completed.result.toolResults).toMatchObject([
      { callId: "call-stream-001", toolName: "get_time", ok: true },
    ]);
    expect(completed.result.session.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(provider.requests).toHaveLength(2);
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
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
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
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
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
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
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
  it("指定不存在的会话时抛出错误", async () => {
    const skillRegistry = new InMemorySkillRegistry();
    const service = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider: new FakeProvider(),
      skillRegistry,
      toolDispatcher: new InMemoryToolDispatcher(skillRegistry),
    });

    await expect(
      service.run({ sessionId: "missing-session", content: "你好" }),
    ).rejects.toThrow("会话不存在：missing-session");
  });
});












async function collectRuntimeStream(service: RuntimeService, input: Parameters<RuntimeService["runStream"]>[0]) {
  const events = [];
  for await (const event of service.runStream(input)) {
    events.push(event);
  }
  return events;
}
