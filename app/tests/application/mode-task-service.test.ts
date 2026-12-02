import { describe, expect, it } from "vitest";
import { ModeTaskService } from "../../src/application/mode-task-service.js";
import type { RuntimeState } from "../../src/domain/runtime-state.js";
import type { RuntimeStateStore } from "../../src/ports/runtime-state-store.js";

/** 供应用服务测试使用的内存运行状态存储。 */
class InMemoryRuntimeStateStore implements RuntimeStateStore {
  /** 当前保存的状态快照。 */
  private state: RuntimeState | null = null;

  /** 保存调用次数，用于确认状态变化确实持久化。 */
  saveCount = 0;

  /** 读取当前状态。 */
  async get(): Promise<RuntimeState | null> {
    return this.state;
  }

  /** 保存当前状态。 */
  async save(state: RuntimeState): Promise<void> {
    this.state = state;
    this.saveCount += 1;
  }
}

describe("ModeTaskService", () => {
  it("首次读取时初始化并保存默认运行状态", async () => {
    const stateStore = new InMemoryRuntimeStateStore();
    const service = new ModeTaskService({
      stateStore,
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const state = await service.getState();

    expect(state.mode.mode).toBe("leisure");
    expect(state.tasks).toEqual([]);
    expect(stateStore.saveCount).toBe(1);
  });

  it("切换模式并对重复切换保持幂等", async () => {
    const stateStore = new InMemoryRuntimeStateStore();
    const service = new ModeTaskService({
      stateStore,
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const workState = await service.switchMode("work");
    const repeatedState = await service.switchMode("work");

    expect(workState.mode.mode).toBe("work");
    expect(repeatedState).toBe(workState);
    expect(stateStore.saveCount).toBe(2);
  });

  it("创建任务并支持启动、暂停和恢复", async () => {
    const stateStore = new InMemoryRuntimeStateStore();
    const service = new ModeTaskService({
      stateStore,
      now: () => "2026-11-20T04:00:00.000Z",
    });

    const task = await service.createTask({
      id: "task-001",
      title: "整理运行日志",
      createdAt: "2026-11-20T03:00:00.000Z",
    });
    const running = await service.startTask(task.id);
    const paused = await service.pauseTask(task.id);
    const resumed = await service.resumeTask(task.id);

    expect(task.status).toBe("pending");
    expect(running.status).toBe("running");
    expect(paused.status).toBe("paused");
    expect(resumed.status).toBe("running");
    await expect(service.getTask(task.id)).resolves.toEqual(resumed);
    expect((await service.getState()).tasks).toEqual([resumed]);
  });

  it("拒绝恢复非 paused 任务", async () => {
    const service = new ModeTaskService({
      stateStore: new InMemoryRuntimeStateStore(),
      now: () => "2026-11-20T04:00:00.000Z",
    });
    const task = await service.createTask({
      id: "task-001",
      title: "等待启动",
      createdAt: "2026-11-20T03:00:00.000Z",
    });

    await expect(service.resumeTask(task.id)).rejects.toThrow(
      "只有 paused 任务可以恢复：task-001",
    );
  });

  it("拒绝重复任务和不存在的任务", async () => {
    const service = new ModeTaskService({
      stateStore: new InMemoryRuntimeStateStore(),
      now: () => "2026-11-20T04:00:00.000Z",
    });
    await service.createTask({
      id: "task-001",
      title: "唯一任务",
      createdAt: "2026-11-20T03:00:00.000Z",
    });

    await expect(
      service.createTask({
        id: "task-001",
        title: "重复任务",
        createdAt: "2026-11-20T03:01:00.000Z",
      }),
    ).rejects.toThrow("任务已存在：task-001");
    await expect(service.getTask("missing-task")).rejects.toThrow(
      "任务不存在：missing-task",
    );
  });
});
