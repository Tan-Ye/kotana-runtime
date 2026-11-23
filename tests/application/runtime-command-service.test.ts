import { describe, expect, it } from "vitest";
import { MemoryService } from "../../src/application/memory-service.js";
import { ModeTaskService } from "../../src/application/mode-task-service.js";
import {
  RuntimeCommandService,
  type RuntimeCommandExecutionResult,
} from "../../src/application/runtime-command-service.js";
import type { Memory } from "../../src/domain/memory.js";
import type { RuntimeCommand } from "../../src/domain/runtime-command.js";
import type { RunLogEvent } from "../../src/domain/run-log.js";
import type { RunLogger } from "../../src/ports/run-logger.js";
import type { RuntimeState } from "../../src/domain/runtime-state.js";
import type {
  MemoryListOptions,
  MemorySearchOptions,
  MemoryStore,
} from "../../src/ports/memory-store.js";
import type { RuntimeStateStore } from "../../src/ports/runtime-state-store.js";
import type {
  RuntimeCommandApproval,
  RuntimeCommandApprover,
} from "../../src/ports/runtime-command-approver.js";

/** 供命令服务测试使用的内存运行状态存储。 */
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

/** 供命令服务测试使用的内存记忆存储。 */
class InMemoryMemoryStore implements MemoryStore {
  /** 当前保存的记忆。 */
  readonly memories = new Map<string, Memory>();

  /** 创建新记忆。 */
  async create(memory: Memory): Promise<void> {
    if (this.memories.has(memory.id)) {
      throw new Error(`记忆已存在：${memory.id}`);
    }

    this.memories.set(memory.id, memory);
  }

  /** 读取记忆。 */
  async get(memoryId: string): Promise<Memory | null> {
    return this.memories.get(memoryId) ?? null;
  }

  /** 保存记忆。 */
  async save(memory: Memory): Promise<void> {
    this.memories.set(memory.id, memory);
  }

  /** 列出记忆。 */
  async list(_options?: MemoryListOptions): Promise<readonly Memory[]> {
    return [...this.memories.values()];
  }

  /** 搜索记忆。 */
  async search(
    _query: string,
    _options?: MemorySearchOptions,
  ): Promise<readonly Memory[]> {
    return [...this.memories.values()];
  }
}
/** 返回固定审批结果的测试审批器。 */
class FixedApprover implements RuntimeCommandApprover {
  /** 是否批准所有命令。 */
  readonly approved: boolean;

  /** 审批过的命令。 */
  readonly commands: RuntimeCommand[] = [];

  /** 是否返回错误审批 ID。 */
  readonly invalidCommandId: boolean;

  constructor(options: { approved: boolean; invalidCommandId?: boolean }) {
    this.approved = options.approved;
    this.invalidCommandId = options.invalidCommandId ?? false;
  }

  /** 返回测试审批结果。 */
  async approve(command: RuntimeCommand): Promise<RuntimeCommandApproval> {
    this.commands.push(command);
    return {
      commandId: this.invalidCommandId ? "another-command" : command.id,
      status: this.approved ? "approved" : "rejected",
      ...(this.approved ? {} : { reason: "测试中拒绝" }),
    };
  }
}

/** 记录命令服务写入的运行日志。 */
class RecordingRunLogger implements RunLogger {
  /** 已接收的日志事件。 */
  readonly events: RunLogEvent[] = [];

  /** 追加一条日志事件。 */
  async append(event: RunLogEvent): Promise<void> {
    this.events.push(event);
  }

  /** 返回日志事件副本。 */
  async query(): Promise<readonly RunLogEvent[]> {
    return [...this.events];
  }
}

/** 创建固定时间的命令服务测试上下文。 */
function createContext(options: {
  approved: boolean;
  invalidCommandId?: boolean;
  runLogger?: RunLogger;
}) {
  const stateStore = new InMemoryRuntimeStateStore();
  const memoryStore = new InMemoryMemoryStore();
  const memoryService = new MemoryService({
    memoryStore,
    now: () => "2026-11-21T04:00:00.000Z",
  });
  const modeTaskService = new ModeTaskService({
    stateStore,
    now: () => "2026-11-21T04:00:00.000Z",
  });
  const approver = new FixedApprover(options);
  const commandService = new RuntimeCommandService({
    modeTaskService,
    memoryService,
    approver,
    ...(options.runLogger ? { runLogger: options.runLogger } : {}),
    now: () => "2026-11-21T04:00:00.000Z",
  });

  return { stateStore, memoryStore, approver, commandService };
}

describe("RuntimeCommandService", () => {
  it("只有批准后才切换模式", async () => {
    const { stateStore, approver, commandService } = createContext({
      approved: true,
    });
    const command: RuntimeCommand = {
      id: "command-001",
      kind: "mode.switch",
      mode: "work",
    };

    const result = await commandService.execute(command);

    expect(result).toMatchObject<Partial<RuntimeCommandExecutionResult>>({
      commandId: "command-001",
      kind: "mode.switch",
      status: "executed",
    });
    expect(approver.commands).toEqual([command]);
    await expect(stateStore.get()).resolves.toMatchObject({
      mode: { mode: "work" },
    });
  });

  it("批准记忆命令后调用 MemoryService", async () => {
    const { commandService, memoryStore } = createContext({ approved: true });
    const createCommand: RuntimeCommand = {
      id: "command-memory-001",
      kind: "memory.create",
      type: "preference",
      content: "用户喜欢喝茶",
      tags: ["饮食"],
    };

    const createResult = await commandService.execute(createCommand);
    const created = [...memoryStore.memories.values()][0];

    expect(createResult).toMatchObject({
      commandId: "command-memory-001",
      kind: "memory.create",
      status: "executed",
      output: { content: "用户喜欢喝茶", type: "preference" },
    });
    expect(created).toMatchObject({
      content: "用户喜欢喝茶",
      type: "preference",
      tags: ["饮食"],
    });

    const updateResult = await commandService.execute({
      id: "command-memory-002",
      kind: "memory.update",
      memoryId: created!.id,
      content: "用户喜欢绿茶",
    });
    expect(updateResult).toMatchObject({
      kind: "memory.update",
      status: "executed",
      output: { content: "用户喜欢绿茶" },
    });

    const archiveResult = await commandService.execute({
      id: "command-memory-003",
      kind: "memory.archive",
      memoryId: created!.id,
    });
    expect(archiveResult).toMatchObject({
      kind: "memory.archive",
      status: "executed",
      output: { status: "archived" },
    });
  });

  it("记忆命令执行失败时不伪造成功结果", async () => {
    const { commandService } = createContext({ approved: true });

    const result = await commandService.execute({
      id: "command-memory-004",
      kind: "memory.update",
      memoryId: "missing-memory",
      content: "新内容",
    });

    expect(result).toMatchObject({
      kind: "memory.update",
      status: "failed",
      error: {
        code: "EXECUTION_FAILED",
        message: "命令执行失败：记忆不存在：missing-memory",
      },
    });
  });
  it("拒绝命令时不修改任务状态", async () => {
    const { stateStore, commandService } = createContext({ approved: false });
    const command: RuntimeCommand = {
      id: "command-002",
      kind: "task.create",
      title: "不应创建的任务",
    };

    const result = await commandService.execute(command);

    expect(result).toMatchObject({
      commandId: "command-002",
      status: "rejected",
      error: {
        code: "APPROVAL_REJECTED",
        message: "测试中拒绝",
      },
    });
    await expect(stateStore.get()).resolves.toBeNull();
  });

  it("审批命令 ID 不匹配时安全失败且不执行", async () => {
    const { stateStore, commandService } = createContext({
      approved: true,
      invalidCommandId: true,
    });
    const command: RuntimeCommand = {
      id: "command-003",
      kind: "mode.switch",
      mode: "work",
    };

    const result = await commandService.execute(command);

    expect(result).toMatchObject({
      status: "failed",
      error: { code: "INVALID_APPROVAL" },
    });
    await expect(stateStore.get()).resolves.toBeNull();
  });

  it("领域状态转移失败时返回失败结果", async () => {
    const { stateStore, commandService } = createContext({ approved: true });
    const command: RuntimeCommand = {
      id: "command-004",
      kind: "task.pause",
      taskId: "missing-task",
    };

    const result = await commandService.execute(command);

    expect(result).toMatchObject({
      status: "failed",
      error: {
        code: "EXECUTION_FAILED",
        message: "命令执行失败：任务不存在：missing-task",
      },
    });
    await expect(stateStore.get()).resolves.toMatchObject({ tasks: [] });
  });

  it("多个命令按输入顺序执行并按相同顺序返回结果", async () => {
    const { commandService, approver } = createContext({ approved: true });
    const commands: RuntimeCommand[] = [
      { id: "command-005", kind: "mode.switch", mode: "work" },
      { id: "command-006", kind: "mode.switch", mode: "leisure" },
    ];

    const results = await commandService.executeAll(commands);

    expect(results.map((result) => result.commandId)).toEqual([
      "command-005",
      "command-006",
    ]);
    expect(approver.commands.map((command) => command.id)).toEqual([
      "command-005",
      "command-006",
    ]);
  });

  it("批准命令时记录完整生命周期并保留运行上下文", async () => {
    const runLogger = new RecordingRunLogger();
    const { commandService } = createContext({
      approved: true,
      runLogger,
    });
    const command: RuntimeCommand = {
      id: "command-007",
      kind: "mode.switch",
      mode: "work",
    };

    await commandService.execute(command, {
      runId: "run-007",
      sessionId: "session-007",
    });

    expect(runLogger.events.map((event) => event.eventType)).toEqual([
      "command.approval_requested",
      "command.approved",
      "command.executed",
    ]);
    expect(runLogger.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          runId: "run-007",
          sessionId: "session-007",
        }),
      ]),
    );
    expect(runLogger.events[0]?.payload).toMatchObject({ command });
  });

  it("拒绝命令时记录 rejected 事件且不执行状态变更", async () => {
    const runLogger = new RecordingRunLogger();
    const { stateStore, commandService } = createContext({
      approved: false,
      runLogger,
    });
    const command: RuntimeCommand = {
      id: "command-008",
      kind: "task.create",
      title: "不应创建的任务",
    };

    const result = await commandService.execute(command, {
      runId: "run-008",
      sessionId: "session-008",
    });

    expect(result.status).toBe("rejected");
    expect(runLogger.events.map((event) => event.eventType)).toEqual([
      "command.approval_requested",
      "command.rejected",
    ]);
    await expect(stateStore.get()).resolves.toBeNull();
  });

  it("命令执行失败时记录 approved 和 failed 事件并关联任务", async () => {
    const runLogger = new RecordingRunLogger();
    const { commandService } = createContext({
      approved: true,
      runLogger,
    });
    const command: RuntimeCommand = {
      id: "command-009",
      kind: "task.pause",
      taskId: "missing-task",
    };

    const result = await commandService.execute(command, {
      runId: "run-009",
      sessionId: "session-009",
    });

    expect(result.status).toBe("failed");
    expect(runLogger.events.map((event) => event.eventType)).toEqual([
      "command.approval_requested",
      "command.approved",
      "command.failed",
    ]);
    expect(runLogger.events.every((event) => event.taskId === "missing-task")).toBe(
      true,
    );
    expect(runLogger.events[2]?.payload).toMatchObject({
      stage: "execution",
    });
  });
});




