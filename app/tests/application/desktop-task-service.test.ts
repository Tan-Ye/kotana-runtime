import { describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import {
  DesktopTaskService,
  type DesktopTaskInput,
} from "../../src/application/desktop-task-service.js";
import type {
  DesktopToolCall,
  DesktopToolDefinition,
  DesktopToolExecutor,
  DesktopToolResult,
} from "../../src/ports/desktop-tool-executor.js";
import type { Message } from "../../src/domain/message.js";
import type { BlockedActionAudit } from "../../src/ports/blocked-action-audit.js";
import type { BlockedActionAuditEvent } from "../../src/domain/risk-policy.js";

const READ_TOOL: DesktopToolDefinition = {
  name: "desktop_get",
  description: "读取元素",
  risk: "read",
  inputSchema: { type: "object" },
};

const WRITE_TOOL: DesktopToolDefinition = {
  name: "desktop_click",
  description: "点击元素",
  risk: "write",
  inputSchema: { type: "object" },
};

const SET_VALUE_TOOL: DesktopToolDefinition = {
  name: "desktop_set_value",
  description: "输入文本",
  risk: "write",
  inputSchema: { type: "object" },
};

/** 记录调用并返回预设结果的执行器。 */
class FakeExecutor implements DesktopToolExecutor {
  readonly calls: DesktopToolCall[] = [];
  disposed = false;
  private readonly results: DesktopToolResult[];

  constructor(results: DesktopToolResult[] = []) {
    this.results = [...results];
  }

  async listTools(): Promise<readonly DesktopToolDefinition[]> {
    return [READ_TOOL, WRITE_TOOL, SET_VALUE_TOOL];
  }

  async call(input: DesktopToolCall): Promise<DesktopToolResult> {
    this.calls.push(input);

    return (
      this.results.shift() ?? {
        ok: true,
        tool: input.name,
        text: "ok",
        durationMs: 1,
      }
    );
  }

  async dispose(): Promise<void> {
    this.disposed = true;
  }
}

/** 构造一次工具调用响应。 */
function toolResponse(tool: string, args: Record<string, unknown> = {}) {
  return {
    content: "",
    toolCalls: [{ id: `call-${tool}`, name: tool, arguments: args }],
    finishReason: "tool_call" as const,
  };
}

/** 创建带默认审批的任务输入。 */
function taskInput(
  overrides: Partial<DesktopTaskInput> = {},
): DesktopTaskInput {
  return {
    text: "看看记事本里写了什么",
    allowWrites: false,
    ...overrides,
  };
}

describe("DesktopTaskService", () => {
  it("高风险动作在模型规划前阻断，不调用模型或执行器", async () => {
    const audited: BlockedActionAuditEvent[] = [];
    const blockedAudit: BlockedActionAudit = {
      async append(event) {
        audited.push(event);
      },
      async readAll() {
        return [...audited];
      },
    };
    const provider = new FakeProvider({ responses: [] });
    const executor = new FakeExecutor();
    const service = new DesktopTaskService({ provider, executor, blockedAudit });

    const outcome = await service.run(
      taskInput({
        text: "删除临时目录",
        channel: "web",
        allowWrites: true,
        approve: async () => true,
      }),
    );

    expect(outcome.status).toBe("blocked");
    expect(outcome.text).toContain("这个操作我不会代做");
    expect(provider.requests).toHaveLength(0);
    expect(executor.calls).toHaveLength(0);
    expect(audited[0]).toMatchObject({
      action: "删除临时目录",
      category: "delete",
      channel: "web",
      source: "rule",
    });
  });

  it("执行只读工具并把结果回传给模型", async () => {
    const provider = new FakeProvider({
      responses: [
        toolResponse("desktop_get", { ref_id: "@s:e1" }),
        { content: "记事本里写着：你好", toolCalls: [], finishReason: "stop" },
      ],
    });
    const executor = new FakeExecutor([
      { ok: true, tool: "desktop_get", text: "你好", durationMs: 3 },
    ]);
    const service = new DesktopTaskService({ provider, executor });

    const outcome = await service.run(taskInput());

    expect(outcome.status).toBe("done");
    expect(outcome.text).toContain("你好");
    expect(outcome.rounds).toBe(2);
    expect(outcome.toolCalls).toBe(1);
    expect(executor.calls).toHaveLength(1);
    expect(executor.calls[0]).toMatchObject({
      name: "desktop_get",
      arguments: { ref_id: "@s:e1" },
    });
    expect(executor.disposed).toBe(true);

    const secondRequest = provider.requests[1];
    const toolMessage = secondRequest?.messages.at(-1) as Message | undefined;
    expect(toolMessage?.role).toBe("tool");
    expect(toolMessage?.toolCallId).toBe("call-desktop_get");
  });

  it("只读渠道拒绝写操作，不调用执行器", async () => {
    const provider = new FakeProvider({
      responses: [
        toolResponse("desktop_click", { ref_id: "@s:e2" }),
        { content: "当前只能查看", toolCalls: [], finishReason: "stop" },
      ],
    });
    const executor = new FakeExecutor();
    const service = new DesktopTaskService({ provider, executor });

    const outcome = await service.run(taskInput({ allowWrites: false }));

    expect(outcome.status).toBe("done");
    expect(executor.calls).toHaveLength(0);

    const toolMessage = provider.requests[1]?.messages.at(-1) as
      | Message
      | undefined;
    expect(toolMessage?.content).toContain("WRITE_NOT_ALLOWED");
  });

  it("用户拒绝审批时不执行写操作", async () => {
    const provider = new FakeProvider({
      responses: [
        toolResponse("desktop_click", { ref_id: "@s:e2" }),
        { content: "已取消点击", toolCalls: [], finishReason: "stop" },
      ],
    });
    const executor = new FakeExecutor();
    const service = new DesktopTaskService({ provider, executor });
    const approvals: string[] = [];

    const outcome = await service.run(
      taskInput({
        allowWrites: true,
        approve: async (input) => {
          approvals.push(input.taskId);
          approvals.push(input.tool);
          return false;
        },
      }),
    );

    expect(outcome.status).toBe("done");
    expect(approvals[0]).toMatch(/[0-9a-f-]{20,}/u);
    expect(approvals[1]).toBe("desktop_click");
    expect(executor.calls).toHaveLength(0);

    const toolMessage = provider.requests[1]?.messages.at(-1) as
      | Message
      | undefined;
    expect(toolMessage?.content).toContain("USER_REJECTED");
  });

  it("审批通过后执行写操作", async () => {
    const provider = new FakeProvider({
      responses: [
        toolResponse("desktop_click", { ref_id: "@s:e2" }),
        { content: "已经点击", toolCalls: [], finishReason: "stop" },
      ],
    });
    const executor = new FakeExecutor();
    const service = new DesktopTaskService({ provider, executor });

    const outcome = await service.run(
      taskInput({
        allowWrites: true,
        approve: async () => true,
      }),
    );

    expect(outcome.status).toBe("done");
    expect(executor.calls).toHaveLength(1);
  });

  it("审批预览包含目标与文本，且与实际执行参数一致", async () => {
    const args = {
      app: "记事本",
      window_id: "win-1",
      ref_id: "edit-3",
      value: "给张三的会议纪要",
    };
    const provider = new FakeProvider({
      responses: [
        toolResponse("desktop_set_value", args),
        { content: "已输入", toolCalls: [], finishReason: "stop" },
      ],
    });
    const executor = new FakeExecutor();
    const service = new DesktopTaskService({ provider, executor });
    const previews: Array<{
      target?: string;
      content?: string;
      summary: string;
    }> = [];
    const approvals: Array<Readonly<Record<string, unknown>>> = [];
    const actions: string[] = [];

    const outcome = await service.run(
      taskInput({
        allowWrites: true,
        approve: async (input) => {
          approvals.push(input.arguments);
          previews.push({
            ...(input.preview.target === undefined
              ? {}
              : { target: input.preview.target }),
            ...(input.preview.content === undefined
              ? {}
              : { content: input.preview.content }),
            summary: input.preview.summary,
          });
          return true;
        },
        onAction: (event) => actions.push(`${event.phase}:${event.tool}`),
      }),
    );

    expect(outcome.status).toBe("done");
    // 预览来自真正下发的参数，二者必须完全一致。
    expect(approvals[0]).toEqual(args);
    expect(executor.calls[0]?.arguments).toEqual(args);
    expect(previews[0]?.target).toBe("记事本");
    expect(previews[0]?.content).toBe("给张三的会议纪要");
    expect(previews[0]?.summary).toContain("给张三的会议纪要");
    expect(actions).toEqual([
      "start:desktop_set_value",
      "done:desktop_set_value",
    ]);
  });

  it("达到轮次上限后停止", async () => {
    const provider = new FakeProvider({
      defaultResponse: toolResponse("desktop_get", { ref_id: "@s:e1" }),
    });
    const executor = new FakeExecutor();
    const service = new DesktopTaskService({
      provider,
      executor,
      maxRounds: 2,
    });

    const outcome = await service.run(taskInput());

    expect(outcome.status).toBe("max-rounds");
    expect(outcome.rounds).toBe(2);
    expect(executor.calls).toHaveLength(2);
    expect(executor.disposed).toBe(true);
  });

  it("取消信号会中止任务", async () => {
    const provider = new FakeProvider();
    const executor = new FakeExecutor();
    const service = new DesktopTaskService({ provider, executor });
    const controller = new AbortController();
    controller.abort();

    const outcome = await service.run(
      taskInput({ signal: controller.signal }),
    );

    expect(outcome.status).toBe("cancelled");
    expect(executor.calls).toHaveLength(0);
    expect(executor.disposed).toBe(true);
  });
});
