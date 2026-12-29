import { describe, expect, it } from "vitest";
import {
  AgentCliExecutor,
  classifyAgentResult,
} from "../../../src/adapters/execution/agent-cli-executor.js";
import type { AgentEvent } from "../../../src/ports/agent-executor.js";

describe("AgentCliExecutor", () => {
  it("把 agent 的成功回答映射成完成结论与事件", async () => {
    const events: AgentEvent[] = [];
    const executor = new AgentCliExecutor({
      invoker: {
        invoke: async () => ({
          ok: true,
          text: "完成：已经修好\n- 改了 a.ts",
          exitCode: 0,
          durationMs: 1234,
        }),
      },
      now: () => "2026-12-01T00:00:00.000Z",
    });

    const result = await executor.run(
      {
        id: "task-1",
        prompt: "修 bug",
        cwd: "D:/work",
        agentId: "claude",
      },
      (event) => events.push(event),
    );

    expect(result.outcome).toBe("done");
    expect(result.text).toContain("改了 a.ts");
    expect(result.exitCode).toBe(0);
    expect(result.durationMs).toBe(1234);
    expect(events.map((event) => event.kind)).toEqual(["status", "final"]);
  });

  it("调用失败时按超时或失败结算，不抛异常", async () => {
    const executor = new AgentCliExecutor({
      invoker: {
        invoke: async () => ({
          ok: false,
          text: "",
          error: "调用超时",
          exitCode: null,
          durationMs: 120_000,
        }),
      },
    });

    const result = await executor.run({
      id: "task-2",
      prompt: "跑长任务",
      cwd: "D:/work",
      agentId: "antigravity",
    });

    expect(result.outcome).toBe("timed-out");
    expect(result.text).toBe("调用超时");
  });

  it("invoke 抛错时收敛为失败结果", async () => {
    const executor = new AgentCliExecutor({
      invoker: {
        invoke: async () => {
          throw new Error("工具入口不存在");
        },
      },
    });

    const result = await executor.run({
      id: "task-3",
      prompt: "干活",
      cwd: "D:/work",
      agentId: "claude",
    });

    expect(result.outcome).toBe("failed");
    expect(result.text).toContain("工具入口不存在");
    expect(result.exitCode).toBeNull();
  });

  it("缺少 agent id 时明确失败", async () => {
    const executor = new AgentCliExecutor({
      invoker: {
        invoke: async () => {
          throw new Error("不应调用");
        },
      },
    });

    const result = await executor.run({
      id: "task-4",
      prompt: "干活",
      cwd: "D:/work",
    });

    expect(result.outcome).toBe("failed");
    expect(result.text).toContain("未指定");
  });
});

describe("classifyAgentResult", () => {
  it("识别三种回传前缀", () => {
    expect(classifyAgentResult({ ok: true, text: "完成：ok", timedOut: false })).toBe("done");
    expect(classifyAgentResult({ ok: true, text: "未完成：缺权限", timedOut: false })).toBe("failed");
    expect(
      classifyAgentResult({ ok: true, text: "需要授权：写入 D:/other", timedOut: false }),
    ).toBe("needs-approval");
  });

  it("没有约定前缀时按失败处理", () => {
    expect(classifyAgentResult({ ok: true, text: "随便说说", timedOut: false })).toBe("failed");
    expect(classifyAgentResult({ ok: false, text: "完成：假的", timedOut: false })).toBe("failed");
    expect(classifyAgentResult({ ok: false, text: "", timedOut: true })).toBe("timed-out");
    expect(
      classifyAgentResult({ ok: true, text: "完成：伪造", timedOut: false, exitCode: 1 }),
    ).toBe("failed");
  });

  it("KRT-218/219：启动前取消为 confirmed，执行中取消为 termination-unconfirmed 且返回三层结果", async () => {
    const preAbort = new AbortController();
    preAbort.abort();
    const executor = new AgentCliExecutor({
      invoker: {
        invoke: async () => {
          throw new Error("不应启动");
        },
      },
    });
    const preResult = await executor.run({
      id: "task-pre",
      prompt: "取消",
      cwd: "D:/work",
      agentId: "claude",
      signal: preAbort.signal,
    });
    expect(preResult.outcome).toBe("cancelled");
    expect(preResult.cancellationState).toBe("confirmed");
    expect(preResult.resultLayers).toEqual({
      processExit: "cancelled",
      selfReport: "empty",
      acceptance: "cancelled",
    });

    const midAbort = new AbortController();
    let rejectLate!: (err: Error) => void;
    const midExecutor = new AgentCliExecutor({
      invoker: {
        invoke: () =>
          new Promise((_resolve, reject) => {
            rejectLate = reject;
          }),
      },
    });
    const pending = midExecutor.run({
      id: "task-mid",
      prompt: "长任务",
      cwd: "D:/work",
      agentId: "claude",
      signal: midAbort.signal,
    });
    midAbort.abort();
    const midResult = await pending;
    // 迟到 rejection 不得触发未处理的 Promise 拒绝。
    rejectLate(new Error("late failure"));
    await Promise.resolve();

    expect(midResult.outcome).toBe("cancelled");
    expect(midResult.cancellationState).toBe("termination-unconfirmed");
    expect(midResult.text).toContain("termination-unconfirmed");
    expect(midResult.resultLayers?.processExit).toBe("cancelled");
  });

  it("KRT-219：正常执行时准确填报三层结果契约", async () => {
    const executor = new AgentCliExecutor({
      invoker: {
        invoke: async () => ({
          ok: true,
          text: "完成：已经改好",
          exitCode: 0,
          durationMs: 10,
        }),
      },
    });
    const result = await executor.run({
      id: "task-layers",
      prompt: "修一下",
      cwd: "D:/work",
      agentId: "claude",
    });
    expect(result.resultLayers).toEqual({
      processExit: "exited-zero",
      selfReport: "done",
      acceptance: "done",
    });
  });
});
