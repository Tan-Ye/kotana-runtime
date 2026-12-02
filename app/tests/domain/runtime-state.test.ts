import { describe, expect, it } from "vitest";
import { createModeState } from "../../src/domain/mode.js";
import { createRuntimeState } from "../../src/domain/runtime-state.js";
import { createTask } from "../../src/domain/task.js";

describe("运行状态领域模型", () => {
  it("默认创建休闲模式和空任务列表", () => {
    const state = createRuntimeState({
      updatedAt: "2026-11-20T04:00:00.000Z",
    });

    expect(state.mode.mode).toBe("leisure");
    expect(state.tasks).toEqual([]);
    expect(state.updatedAt).toBe("2026-11-20T04:00:00.000Z");
  });

  it("保存指定的模式和任务快照", () => {
    const mode = createModeState({
      id: "mode-001",
      mode: "work",
      changedAt: "2026-11-20T03:00:00.000Z",
    });
    const task = createTask({
      id: "task-001",
      title: "整理运行日志",
      status: "paused",
      createdAt: "2026-11-20T03:30:00.000Z",
    });

    const tasks = [task];
    const state = createRuntimeState({
      mode,
      tasks,
      updatedAt: "2026-11-20T04:00:00+08:00",
    });

    expect(state).toEqual({
      mode,
      tasks: [task],
      updatedAt: "2026-11-19T20:00:00.000Z",
    });
    expect(state.tasks).not.toBe(tasks);
  });
});


