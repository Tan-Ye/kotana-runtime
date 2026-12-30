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
  calls: AgentTask[] = [],
): AgentExecutor {
  return {
    run: async (task: AgentTask, onEvent?: (event: AgentEvent) => void) => {
      calls.push(task);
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

  it("KRT-218/219：透传 cancellationState 与 resultLayers 并提示未确认终止", async () => {
    const executor: AgentExecutor = {
      run: async () => ({
        outcome: "cancelled",
        cancellationState: "termination-unconfirmed",
        resultLayers: {
          processExit: "cancelled",
          selfReport: "empty",
          acceptance: "cancelled",
        },
        text: "已停止等待",
        events: [],
        exitCode: null,
        durationMs: 12,
      }),
    };
    const service = new StewardService({
      executor,
      cwd: "D:/code-tasks",
      generateId: () => "task-cancel-unconfirmed",
    });

    const report = await service.dispatch(service.submit({ text: "取消任务" }));
    expect(report.cancellationState).toBe("termination-unconfirmed");
    expect(report.resultLayers).toEqual({
      processExit: "cancelled",
      selfReport: "empty",
      acceptance: "cancelled",
    });
    expect(report.speech).toContain("可能仍在后台运行");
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

    expect(order).toContain("## 协作身份");
    expect(order).toContain("Kotana：");
    expect(order).not.toContain("大肥鱼");
    expect(order).toContain("查一下昨天下午在干嘛");
    expect(order).toContain("完成：<一句话结论>");
  });

  it("工单支持通过 context 注入自定义协作身份名称与简介", () => {
    const task = {
      id: "task-6b",
      source: "user" as const,
      text: "整理一下日志",
      context: {
        identityName: "阿青",
        identitySummary: "本地独立个体",
      },
      priority: 0,
      createdAt: "2026-11-27T13:00:00.000Z",
    };

    const order = buildWorkOrder(task);

    expect(order).toContain("我是 阿青");
    expect(order).toContain("阿青：本地独立个体");
    expect(order).not.toContain("大肥鱼");
  });

  it("工单带上岗位与本机工具清单", () => {
    const task = {
      id: "task-7",
      source: "user" as const,
      text: "修一下登录页",
      context: {
        agentRole: "执行工程师",
        toolCatalog: "## 可调用工具\n- Git；调用：git status",
      },
      priority: 0,
      createdAt: "2026-11-27T13:00:00.000Z",
    };

    const order = buildWorkOrder(task);

    expect(order).toContain("## 你的岗位");
    expect(order).toContain("执行工程师");
    expect(order).toContain("## 可调用工具");
    expect(order).toContain("Git；调用：git status");
  });

  it("按任务上下文里的 agentId 路由到对应执行器", async () => {
    const dshCalls: AgentTask[] = [];
    const claudeCalls: AgentTask[] = [];
    const service = new StewardService({
      executor: createExecutor({ text: "完成：dsh" }, [], dshCalls),
      executors: {
        claude: createExecutor({ text: "完成：claude" }, [], claudeCalls),
      },
      cwd: "D:/code-tasks",
      generateId: () => "task-route",
    });

    const task = service.submit({
      text: "修 bug",
      context: { agentId: "claude", agentRole: "执行工程师" },
    });
    const report = await service.dispatch(task);

    expect(report.text).toBe("完成：claude");
    expect(dshCalls).toHaveLength(0);
    expect(claudeCalls).toHaveLength(1);
    expect(claudeCalls[0]?.agentId).toBe("claude");
    expect(claudeCalls[0]?.prompt).toContain("执行工程师");
  });

  it("未注册的 agent 不得静默回退到 dsh", async () => {
    const dshCalls: AgentTask[] = [];
    const service = new StewardService({
      executor: createExecutor({ text: "完成：dsh" }, [], dshCalls),
      executors: {},
      cwd: "D:/code-tasks",
      generateId: () => "task-fallback",
    });

    const report = await service.dispatch(
      service.submit({ text: "修 bug", context: { agentId: "unknown" } }),
    );

    expect(dshCalls).toHaveLength(0);
    expect(report.outcome).toBe("failed");
    expect(report.text).toContain("未注册的 agent：unknown");
  });

  it("工单写入工作目录与执行契约", async () => {
    const calls: AgentTask[] = [];
    const service = new StewardService({
      executor: createExecutor({ text: "完成" }, [], calls),
      cwd: "D:/code-tasks",
      generateId: () => "task-contract",
    });

    await service.dispatch(service.submit({ text: "修 bug" }), {
      contract: {
        cwd: "D:/work/demo",
        allowedPaths: ["D:/work/demo"],
        timeoutMs: 30_000,
        networkPolicy: "deny",
        uiAccess: false,
        approvalPolicy: "before-external",
      },
    });

    expect(calls[0]?.cwd).toBe("D:/work/demo");
    expect(calls[0]?.timeoutMs).toBe(30_000);
    expect(calls[0]?.allowedPaths).toEqual(["D:/work/demo"]);
    expect(calls[0]?.networkPolicy).toBe("deny");
    expect(calls[0]?.prompt).toContain("## 执行约束");
    expect(calls[0]?.prompt).toContain("工作目录：D:/work/demo");
    expect(calls[0]?.prompt).toContain("超时：30000 毫秒");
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
