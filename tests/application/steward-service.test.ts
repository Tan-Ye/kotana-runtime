import { describe, expect, it } from "vitest";
import type {
  AgentExecutor,
  AgentEvent,
  AgentResult,
  AgentTask,
} from "../../src/ports/agent-executor.js";
import {
  buildSpeech,
  buildWorkOrder,
  StewardService,
} from "../../src/application/steward-service.js";

function createExecutor(
  result: Partial<AgentResult> & { text?: string },
  events: AgentEvent[] = [],
): AgentExecutor {
  return {
    run: async (task: AgentTask, onEvent?: (event: AgentEvent) => void) => {
      for (const event of events) onEvent?.(event);
      return {
        outcome: result.outcome ?? "done",
        text: result.text ?? "",
        events,
        exitCode: result.exitCode ?? 0,
        durationMs: result.durationMs ?? 1000,
      };
    },
  };
}

describe("StewardService", () => {
  it("把提交内容收敛成任务对象", () => {
    const service = new StewardService({
      executor: createExecutor({ text: "完成：ok" }),
      cwd: "D:/code-tasks",
      now: () => "2026-11-27T13:00:00.000Z",
      generateId: () => "task-1",
    });

    const task = service.submit({ text: "查一下今天下午在干嘛" });

    expect(task).toEqual({
      id: "task-1",
      source: "user",
      text: "查一下今天下午在干嘛",
      context: {},
      priority: 0,
      createdAt: "2026-11-27T13:00:00.000Z",
    });
  });

  it("观察触发的任务优先级更低", () => {
    const service = new StewardService({
      executor: createExecutor({ text: "完成：ok" }),
      cwd: "D:/code-tasks",
      generateId: () => "task-2",
    });

    expect(service.submit({ text: "提醒", source: "watch" }).priority).toBe(1);
    expect(service.submit({ text: "日报", source: "schedule" }).priority).toBe(2);
  });

  it("派发成功时生成「干完了」话术", async () => {
    const service = new StewardService({
      executor: createExecutor({ outcome: "done", text: "完成：下午主要在写代码。\n- Trae 1 小时" }),
      cwd: "D:/code-tasks",
      generateId: () => "task-3",
    });

    const task = service.submit({ text: "查一下下午在干嘛" });
    const report = await service.dispatch(task);

    expect(report.outcome).toBe("done");
    expect(report.speech).toBe("干完了：下午主要在写代码。");
    expect(report.text).toContain("Trae 1 小时");
  });

  it("下属说需要授权时如实转达", async () => {
    const service = new StewardService({
      executor: createExecutor({ outcome: "needs-approval", text: "需要授权：写入 D:/other/a.txt" }),
      cwd: "D:/code-tasks",
      generateId: () => "task-4",
    });

    const report = await service.dispatch(service.submit({ text: "导出数据" }));

    expect(report.outcome).toBe("needs-approval");
    expect(report.speech).toBe("这项需要你点头：写入 D:/other/a.txt");
  });

  it("超时不暴露下属原话", async () => {
    const service = new StewardService({
      executor: createExecutor({ outcome: "timed-out", text: "" }),
      cwd: "D:/code-tasks",
      generateId: () => "task-5",
    });

    const report = await service.dispatch(service.submit({ text: "跑个长任务" }));

    expect(report.outcome).toBe("timed-out");
    expect(report.speech).toBe("到时间没干完，我先把它停了。");
  });

  it("工单里带人格、任务原文与回传格式", () => {
    const task = {
      id: "task-6",
      source: "user" as const,
      text: "查一下昨天下午在干嘛",
      context: {},
      priority: 0,
      createdAt: "2026-11-27T13:00:00.000Z",
    };

    const order = buildWorkOrder(task);

    expect(order).toContain("## 人格");
    expect(order).toContain("查一下昨天下午在干嘛");
    expect(order).toContain("完成：<一句话结论>");
  });

  it("空回答失败时给出兜底话术", () => {
    expect(
      buildSpeech({
        outcome: "failed",
        text: "",
        events: [],
        exitCode: 0,
        durationMs: 10,
      }),
    ).toBe("没干成，他自己也没说清原因。");
  });
});
