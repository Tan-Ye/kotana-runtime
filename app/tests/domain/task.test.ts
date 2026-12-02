import { describe, expect, it } from "vitest";
import { createTask, transitionTask } from "../../src/domain/task.js";

describe("任务领域模型", () => {
  it("创建一个 pending 任务", () => {
    const task = createTask({
      id: "task-001",
      title: "整理运行日志",
      description: "检查今天的运行日志",
      createdAt: "2026-11-19T04:00:00.000Z",
    });

    expect(task).toEqual({
      id: "task-001",
      title: "整理运行日志",
      description: "检查今天的运行日志",
      status: "pending",
      createdAt: "2026-11-19T04:00:00.000Z",
      updatedAt: "2026-11-19T04:00:00.000Z",
    });
  });

  it("支持 pending、running 和 paused 之间的合法转移", () => {
    const task = createTask({
      id: "task-001",
      title: "整理运行日志",
      createdAt: "2026-11-19T04:00:00.000Z",
    });

    const running = transitionTask(
      task,
      "running",
      "2026-11-19T04:01:00.000Z",
    );
    const paused = transitionTask(
      running,
      "paused",
      "2026-11-19T04:02:00.000Z",
    );
    const resumed = transitionTask(
      paused,
      "running",
      "2026-11-19T04:03:00.000Z",
    );

    expect(running.status).toBe("running");
    expect(paused.status).toBe("paused");
    expect(resumed.status).toBe("running");
    expect(task.status).toBe("pending");
  });

  it("允许运行中的任务完成、失败或取消", () => {
    const task = createTask({
      title: "执行任务",
      status: "running",
      createdAt: "2026-11-19T04:00:00.000Z",
    });

    expect(transitionTask(task, "completed").status).toBe("completed");
    expect(transitionTask(task, "failed").status).toBe("failed");
    expect(transitionTask(task, "cancelled").status).toBe("cancelled");
  });

  it("拒绝非法状态转移", () => {
    const task = createTask({
      title: "执行任务",
      createdAt: "2026-11-19T04:00:00.000Z",
    });

    expect(() => transitionTask(task, "completed")).toThrow(
      "不允许将任务从 pending 切换到 completed",
    );
  });

  it("终态任务不能再次转移", () => {
    const task = createTask({
      title: "执行任务",
      status: "completed",
      createdAt: "2026-11-19T04:00:00.000Z",
    });

    expect(() => transitionTask(task, "running")).toThrow(
      "不允许将任务从 completed 切换到 running",
    );
  });

  it("切换到当前状态时保持幂等", () => {
    const task = createTask({
      title: "执行任务",
      status: "paused",
      createdAt: "2026-11-19T04:00:00.000Z",
    });

    expect(transitionTask(task, "paused", "不是时间")).toBe(task);
  });

  it("拒绝空任务标题", () => {
    expect(() => createTask({ title: "   " })).toThrow("任务标题不能为空");
  });
});
