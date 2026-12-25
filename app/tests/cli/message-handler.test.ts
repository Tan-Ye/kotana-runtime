import { describe, expect, it } from "vitest";
import {
  createChannelMessageHandler,
  handleMessage,
  type MessageHandlerRuntime,
} from "../../src/cli/message-handler.js";
import { ApprovalService } from "../../src/application/approval-service.js";
import type {
  ApprovalAuditEvent,
  ApprovalRequest,
} from "../../src/domain/approval.js";
import type { ApprovalStore } from "../../src/ports/approval-store.js";
import {
  assessBlockedAction,
  formatBlockedActionNotice,
} from "../../src/domain/risk-policy.js";
import type { MessageOrigin } from "../../src/domain/message.js";

/** 内存审计存储。 */
class MemoryApprovalStore implements ApprovalStore {
  readonly events: ApprovalAuditEvent[] = [];

  async append(event: ApprovalAuditEvent): Promise<void> {
    this.events.push(event);
  }

  async readAll(): Promise<readonly ApprovalAuditEvent[]> {
    return [...this.events];
  }
}

/** 等待审批登记完成。 */
async function waitForApproval(
  service: ApprovalService,
): Promise<ApprovalRequest> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const pending = service.list()[0];

    if (pending !== undefined) {
      return pending;
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  throw new Error("审批请求没有被登记");
}

interface FakeSession {
  id: string;
  status: string;
  title?: string;
  messages: unknown[];
}

interface FakeRuntimeOptions {
  readonly onRun?: (input: { sessionId?: string; content: string }) => void;
  readonly failRun?: boolean;
  readonly memories?: readonly {
    id: string;
    type: string;
    content: string;
  }[];
  /** 意图分类器的返回值；默认是聊天。 */
  readonly intent?: {
    readonly kind: "chat" | "task" | "desktop";
    readonly task?: string;
    readonly keywords?: readonly string[];
    readonly memory?: string;
    readonly memoryType?: string;
  };
  /** 让意图分类抛错，用于验证回退到聊天。 */
  readonly failIntent?: boolean;
}

/** 构造只满足消息处理所需能力的最小 Runtime。 */
function createFakeRuntime(options: FakeRuntimeOptions = {}): {
  runtime: MessageHandlerRuntime;
  sessions: Map<string, FakeSession>;
  events: {
    runs: string[];
    dispatches: number;
    classifications: string[];
    desktopRuns: {
      text: string;
      allowWrites: boolean;
      hasApprove: boolean;
    }[];
    memories: {
      type?: string;
      content: string;
      tags?: readonly string[];
      metadata?: Readonly<Record<string, unknown>>;
    }[];
  };
} {
  const events = {
    runs: [] as string[],
    dispatches: 0,
    classifications: [] as string[],
    desktopRuns: [] as {
      text: string;
      allowWrites: boolean;
      hasApprove: boolean;
    }[],
    memories: [] as {
      type?: string;
      content: string;
      tags?: readonly string[];
      metadata?: Readonly<Record<string, unknown>>;
    }[],
  };
  const sessions = new Map<string, FakeSession>();
  const companion: FakeSession = {
    id: "kotana-companion",
    status: "active",
    title: "长期会话",
    messages: [],
  };
  sessions.set(companion.id, companion);
  let created = 0;
  let activeId = companion.id;

  const runtime = {
    sessionService: {
      get: async (id: string) => sessions.get(id) ?? null,
      list: async () => [...sessions.values()],
      create: async () => {
        created += 1;
        const session: FakeSession = {
          id: `session-${created}`,
          status: "active",
          messages: [],
        };
        sessions.set(session.id, session);
        return session;
      },
      close: async (id: string) => {
        const session = sessions.get(id);

        if (session === undefined) {
          throw new Error(`会话不存在：${id}`);
        }

        if (session.id === companion.id) {
          throw new Error("长期聊天会话不能关闭");
        }

        const closed = { ...session, status: "closed" };
        sessions.set(id, closed);
        return closed;
      },
      getOrCreateCompanion: async () => companion,
      getActive: async () => {
        const current = sessions.get(activeId);
        if (current !== undefined && current.status === "active") return current;
        activeId = companion.id;
        return companion;
      },
      activeSessionId: async () => activeId,
      activate: async (id: string) => {
        const session = sessions.get(id);

        if (session === undefined) {
          throw new Error(`会话不存在：${id}`);
        }

        if (session.status !== "active") {
          throw new Error(`会话已关闭，不能切换：${id}`);
        }

        activeId = id;
        return session;
      },
      createAndActivate: async () => {
        created += 1;
        const session: FakeSession = {
          id: `session-${created}`,
          status: "active",
          messages: [],
        };
        sessions.set(session.id, session);
        activeId = session.id;
        return session;
      },
      closeAndFallback: async (id: string) => {
        const session = sessions.get(id);

        if (session === undefined) {
          throw new Error(`会话不存在：${id}`);
        }

        if (session.id === companion.id) {
          throw new Error("长期聊天会话不能关闭");
        }

        sessions.set(id, { ...session, status: "closed" });
        activeId = companion.id;
        return companion;
      },
    },
    runtimeService: {
      async *runStream(input: { sessionId?: string; content: string }) {
        events.runs.push(input.content);
        options.onRun?.(input);

        if (options.failRun === true) {
          throw new Error("模型挂了");
        }

        yield { type: "text.delta" as const, text: `回复：${input.content}` };
        yield {
          type: "completed" as const,
          result: {
            session: { id: input.sessionId ?? companion.id },
            commandResults: [],
          } as never,
        };
      },
    },
    memoryService: {
      search: async () => options.memories ?? [],
      create: async (input: {
        type?: string;
        content: string;
        tags?: readonly string[];
        metadata?: Readonly<Record<string, unknown>>;
      }) => {
        events.memories.push(input);
        return {
          id: `memory-${events.memories.length}`,
          status: "active",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          ...input,
        };
      },
    },
    messageIntentClassifier: {
      classify: async (text: string) => {
        events.classifications.push(text);

        if (options.failIntent === true) {
          throw new Error("分类服务不可用");
        }

        return {
          kind: options.intent?.kind ?? "chat",
          task: options.intent?.task ?? "",
          keywords: options.intent?.keywords ?? [],
          memory: options.intent?.memory ?? "",
          memoryType: options.intent?.memoryType ?? "note",
        };
      },
    },
    taskAnalyzer: {
      analyze: async () => ({
        taskType: { name: "开发" },
        complexity: "medium",
        summary: "修复登录页",
        suggestedRole: "执行工程师",
        skills: ["TypeScript"],
        keywords: ["登录"],
        risks: [],
        acceptanceCriteria: ["登录可用"],
      }),
    },
    agentScanner: {
      scan: async () => ({
        scannedAt: new Date().toISOString(),
        items: [
          {
            id: "dsh",
            name: "dsh",
            kind: "cli",
            available: true,
            invokable: true,
          },
        ],
      }),
    },
    agentRoleStore: {
      list: async () => ({}),
      set: async (agentId: string, title: string) => ({
        title,
        updatedAt: new Date().toISOString(),
        agentId,
      }),
      clear: async () => false,
    },
    softwareScanner: {
      scan: async () => ({ scannedAt: new Date().toISOString(), items: [] }),
    },
    desktopTaskService: {
      run: async (input: {
        text: string;
        allowWrites: boolean;
        approve?: (request: {
          tool: string;
          arguments: Readonly<Record<string, unknown>>;
        }) => Promise<boolean>;
        notify?: (text: string) => void;
      }) => {
        events.desktopRuns.push({
          text: input.text,
          allowWrites: input.allowWrites,
          hasApprove: input.approve !== undefined,
        });
        input.notify?.("[桌面] 测试执行\n");

        return {
          status: "done" as const,
          text: `桌面任务：${input.text}`,
          rounds: 1,
          toolCalls: 0,
        };
      },
    },
    dispatchService: {
      run: async (text: string, hooks: { onAgentSelected?: (value: unknown) => void }) => {
        events.dispatches += 1;
        hooks.onAgentSelected?.({
          kind: "agent",
          capability: "code.dev",
          capabilityLabel: "代码开发",
          agentId: "dsh",
          agentName: "dsh",
          toolCatalog: "",
        });
        return {
          id: "dispatch-test",
          plan: { kind: "agent-job", prompt: text, risk: "medium" },
          status: "completed",
          report: {
            outcome: "done",
            durationMs: 1_200,
            speech: "已修好登录页",
            text: "",
          },
        };
      },
      start: () => ({
        id: "dispatch-bg",
        plan: { kind: "agent-job", prompt: "后台任务", risk: "medium" },
      }),
      status: async () => null,
      list: async () => [],
      cancel: async () => ({ canceled: true }),
      recover: async () => 0,
    },
  } as unknown as MessageHandlerRuntime;

  return { runtime, sessions, events };
}

/** 收集一次处理的输出。 */
async function run(
  line: string,
  runtime: MessageHandlerRuntime,
  sessionId: string | undefined = "kotana-companion",
  origin?: MessageOrigin,
): Promise<{ output: string; sessionId: string | undefined }> {
  const chunks: string[] = [];
  const next = await handleMessage({
    line,
    runtime,
    sessionId,
    ...(origin === undefined ? {} : { origin }),
    write: (text) => chunks.push(text),
  });

  return { output: chunks.join(""), sessionId: next };
}

describe("handleMessage", () => {
  it("普通聊天走 Runtime 流并返回会话 ID", async () => {
    const { runtime } = createFakeRuntime();

    const result = await run("你好", runtime);

    expect(result.output).toContain("回复：你好");
    expect(result.sessionId).toBe("kotana-companion");
  });

  it("删除类动作在 CLI/QQ/值班台输出同一份阻断文案并记录渠道", async () => {
    const decision = assessBlockedAction("删除临时目录");

    expect(decision).not.toBeNull();

    const expected = `${formatBlockedActionNotice(decision!)}\n`;

    for (const source of ["rule", "model"] as const) {
      for (const origin of ["cli", "qq", "web"] as const) {
        const { runtime, events } = createFakeRuntime();
        const channels: string[] = [];

        (
          runtime.dispatchService as unknown as {
            assessRisk: (
              text: string,
              channel?: string,
            ) => Promise<unknown>;
          }
        ).assessRisk = async (_text, channel) => {
          channels.push(channel ?? "unknown");
          return {
            decision,
            source,
            modelAttempted: source === "model",
            modelFailed: false,
          };
        };

        const result = await run(
          "删除临时目录",
          runtime,
          "kotana-companion",
          origin,
        );

        expect(result.output).toBe(expected);
        expect(channels).toEqual([origin]);
        expect(events.dispatches).toBe(0);
        expect(events.classifications).toEqual([]);
      }
    }
  });

  it("/help 输出命令说明", async () => {
    const { runtime } = createFakeRuntime();

    const result = await run("/help", runtime);

    expect(result.output).toContain("/task");
    expect(result.output).toContain("/tools");
  });

  it("模型判断为桌面操作时在 CLI 传递审批回调", async () => {
    const { runtime, events } = createFakeRuntime({
      intent: {
        kind: "desktop",
        task: "打开记事本并读取内容",
      },
    });
    const chunks: string[] = [];

    const sessionId = await handleMessage({
      line: "帮我看看记事本里写了什么",
      runtime,
      sessionId: "kotana-companion",
      write: (text) => chunks.push(text),
      approveDesktopWrite: async () => true,
    });

    expect(chunks.join("")).toContain("桌面任务：打开记事本并读取内容");
    expect(events.desktopRuns[0]).toEqual({
      text: "打开记事本并读取内容",
      allowWrites: true,
      hasApprove: true,
    });
    expect(sessionId).toBe("kotana-companion");
  });

  it("模型判断为桌面操作但渠道没有审批回调时只读", async () => {
    const { runtime, events } = createFakeRuntime({
      intent: {
        kind: "desktop",
        task: "看看当前窗口",
      },
    });

    await handleMessage({
      line: "看看当前窗口",
      runtime,
      sessionId: "kotana-companion",
      write: () => undefined,
    });

    expect(events.desktopRuns[0]).toEqual({
      text: "看看当前窗口",
      allowWrites: false,
      hasApprove: false,
    });
  });

  it("/new 创建会话并返回新 ID", async () => {
    const { runtime, sessions } = createFakeRuntime();

    const result = await run("/new", runtime);

    expect(result.output).toContain("已创建会话：session-1");
    expect(result.sessionId).toBe("session-1");
    expect(sessions.get("session-1")?.status).toBe("active");
  });

  it("/close 关闭普通会话后回到长期会话", async () => {
    const { runtime, sessions } = createFakeRuntime();
    await run("/new", runtime);

    const result = await run("/close", runtime, "session-1");

    expect(result.output).toContain("已关闭会话：session-1");
    expect(result.sessionId).toBe("kotana-companion");
    expect(sessions.get("session-1")?.status).toBe("closed");
  });

  it("/close 长期会话时给出可读错误", async () => {
    const { runtime } = createFakeRuntime();

    const result = await run("/close", runtime);

    expect(result.output).toContain("长期聊天会话不能关闭");
    expect(result.sessionId).toBe("kotana-companion");
  });

  it("/switch 切换全局活动会话并返回目标会话", async () => {
    const { runtime } = createFakeRuntime();
    const created = await runtime.sessionService.create();

    const result = await run(`/switch ${created.id}`, runtime);

    expect(result.output).toContain("已切换全局活动会话");
    expect(result.sessionId).toBe(created.id);
    expect(await runtime.sessionService.activeSessionId()).toBe(created.id);
  });

  it("/switch 缺少会话 ID 时给出用法", async () => {
    const { runtime } = createFakeRuntime();

    const result = await run("/switch", runtime);

    expect(result.output).toContain("用法：/switch <会话 ID>");
    expect(result.sessionId).toBe("kotana-companion");
  });

  it("/memory 输出匹配的记忆", async () => {
    const { runtime } = createFakeRuntime({
      memories: [{ id: "memory-1", type: "preference", content: "喜欢喝美式" }],
    });

    const result = await run("/memory 咖啡", runtime);

    expect(result.output).toContain("memory-1");
    expect(result.output).toContain("喜欢喝美式");
  });

  it("/analyze 输出任务分析", async () => {
    const { runtime } = createFakeRuntime();

    const result = await run("/analyze 修复登录页", runtime);

    expect(result.output).toContain("任务分析：开发 / 中复杂度");
    expect(result.output).toContain("建议岗位：执行工程师");
  });

  it("/tools 输出软件清单与提示", async () => {
    const { runtime } = createFakeRuntime();

    const result = await run("/tools", runtime);

    expect(result.output).toContain("检测到 0 个可调用软件");
    expect(result.output).toContain("/tools --include-uncallable");
  });

  it("/agents 输出检测清单", async () => {
    const { runtime } = createFakeRuntime();

    const result = await run("/agents", runtime);

    expect(result.output).toContain("检测到 1 个可调用执行者");
    expect(result.output).toContain("dsh");
  });

  it("/agents role 设置岗位", async () => {
    const { runtime } = createFakeRuntime();

    const result = await run("/agents role dsh 执行工程师", runtime);

    expect(result.output).toContain("已设置 dsh 的岗位：执行工程师");
  });

  it("/task 选择 agent 并汇报结果", async () => {
    const { runtime, events } = createFakeRuntime();

    const result = await run("/task 修复登录页", runtime);

    expect(events.dispatches).toBe(1);
    expect(result.output).toContain("已选择 dsh（代码开发），正在派活");
    expect(result.output).toContain("验收结论：done");
    expect(result.output).toContain("已修好登录页");
    expect(result.output).toContain("工单：dispatch-test");
  });

  it("/task 打开浏览器时直接走宿主机动作并返回 PID", async () => {
    const { runtime } = createFakeRuntime();
    (runtime.dispatchService as unknown as { run: unknown }).run = async () => ({
      id: "dispatch-direct",
      plan: {
        kind: "direct-action",
        target: "chrome",
        risk: "low",
        action: { action: "browser.open", target: "chrome", risk: "low" },
      },
      status: "completed",
      host: {
        ok: true,
        action: "browser.open chrome",
        target: "chrome",
        program: "Google Chrome",
        path: "C:\\Chrome\\chrome.exe",
        pid: 4321,
        pidAlive: true,
        durationMs: 12,
      },
    });

    const result = await run("/task 打开谷歌浏览器", runtime);

    expect(result.output).toContain("Google Chrome");
    expect(result.output).toContain("PID：4321");
  });

  it("/task 打开不在名单的软件时直接拒绝并给出原因", async () => {
    const { runtime } = createFakeRuntime();
    (runtime.dispatchService as unknown as { run: unknown }).run = async () => ({
      id: "dispatch-reject",
      plan: { kind: "app-launch", target: "红果", risk: "low" },
      status: "failed",
      error: "「红果」不在可调用的软件名单中。",
    });

    const result = await run("/task 打开红果", runtime);

    expect(result.output).toContain("这件事没有做成");
    expect(result.output).toContain("红果");
    expect(result.output).toContain("不在可调用的软件名单");
    expect(result.output).toContain("工单：dispatch-reject");
  });

  it("/task --background 立即返回任务 id", async () => {
    const { runtime } = createFakeRuntime();

    const result = await run("/task --background 修复登录页", runtime);

    expect(result.output).toContain("已开始后台派活 dispatch-bg");
    expect(result.output).toContain("/task status dispatch-bg");
  });

  it("/task cancel 提示取消结果", async () => {
    const { runtime } = createFakeRuntime();

    const result = await run("/task cancel dispatch-bg", runtime);

    expect(result.output).toContain("已取消派活：dispatch-bg");
  });

  it("不需要 /task：模型判断为任务后自动派活", async () => {
    const { runtime, events } = createFakeRuntime({
      intent: { kind: "task", task: "修复登录页" },
    });

    const result = await run("登录页好像有问题", runtime);

    expect(events.classifications).toEqual(["登录页好像有问题"]);
    expect(events.dispatches).toBe(1);
    expect(result.output).toContain("已识别为任务");
    expect(result.output).toContain("已选择 dsh");
    expect(result.output).toContain("验收结论：done");
  });

  it("能力示例的普通话术不依赖模型即判为任务", async () => {
    const { runtime, events } = createFakeRuntime();

    const result = await run("打开计算器", runtime);

    expect(events.classifications).toEqual([]);
    expect(events.dispatches).toBe(1);
    expect(result.output).toContain("已识别为任务");
  });

  it("自动分流为任务时回传派活结果", async () => {
    const { runtime } = createFakeRuntime({
      intent: { kind: "task", task: "修复登录页" },
    });
    const outcomes: string[] = [];

    await handleMessage({
      line: "帮我修复登录页",
      runtime,
      sessionId: "kotana-companion",
      write: () => undefined,
      onDispatch: (outcome) => outcomes.push(outcome.id),
    });

    expect(outcomes).toEqual(["dispatch-test"]);
  });

  it("普通聊天不回传派活结果", async () => {
    const { runtime } = createFakeRuntime();
    const outcomes: string[] = [];

    await handleMessage({
      line: "你好",
      runtime,
      sessionId: "kotana-companion",
      write: () => undefined,
      onDispatch: (outcome) => outcomes.push(outcome.id),
    });

    expect(outcomes).toEqual([]);
  });

  it("聊天时提取关键词并写入长期记忆", async () => {
    const { runtime, events } = createFakeRuntime({
      intent: {
        kind: "chat",
        keywords: ["咖啡", "美式"],
        memory: "用户平时喝美式咖啡",
        memoryType: "preference",
      },
    });

    const result = await run("我平时都喝美式", runtime);

    expect(result.output).toContain("回复：我平时都喝美式");
    expect(events.memories).toEqual([
      {
        type: "preference",
        content: "用户平时喝美式咖啡",
        tags: ["咖啡", "美式"],
        metadata: { source: "message-intent", sessionId: "kotana-companion" },
      },
    ]);
    expect(events.dispatches).toBe(0);
  });

  it("分类失败时回退为聊天，不派活", async () => {
    const { runtime, events } = createFakeRuntime({ failIntent: true });

    const result = await run("你好", runtime);

    expect(result.output).toContain("回复：你好");
    expect(events.dispatches).toBe(0);
    expect(events.memories).toHaveLength(0);
  });

  it("/task 直接派活，不再调用分类器", async () => {
    const { runtime, events } = createFakeRuntime();

    await run("/task 修复登录页", runtime);

    expect(events.classifications).toHaveLength(0);
    expect(events.dispatches).toBe(1);
  });

  it("控制类命令提示回 CLI 执行，不走模型", async () => {
    const { runtime, events } = createFakeRuntime();

    for (const line of ["/qq bind", "/web start", "/exit", "/agents test dsh"]) {
      const result = await run(line, runtime);
      expect(result.output).toContain("CLI");
    }

    expect(events.runs).toHaveLength(0);
  });

  it("生成失败时输出可读错误并保留会话", async () => {
    const { runtime } = createFakeRuntime({ failRun: true });

    const result = await run("你好", runtime);

    expect(result.output).toContain("EXECUTION_FAILED");
    expect(result.output).toContain("模型挂了");
    expect(result.output).toContain("下一步");
    expect(result.sessionId).toBe("kotana-companion");
  });
});

describe("createChannelMessageHandler", () => {
  it("首次接入长期会话，/new 后切换并在下一条继续使用", async () => {
    const { runtime } = createFakeRuntime();
    const inputs: Array<string | undefined> = [];
    const handler = createChannelMessageHandler(
      {
        ...runtime,
        runtimeService: {
          async *runStream(input: { sessionId?: string; content: string }) {
            inputs.push(input.sessionId);
            yield { type: "text.delta" as const, text: `回复：${input.content}` };
            yield {
              type: "completed" as const,
              result: {
                session: { id: input.sessionId ?? "kotana-companion" },
                commandResults: [],
              } as never,
            };
          },
        },
      } as unknown as MessageHandlerRuntime,
      "web",
    );

    expect(await handler("你好")).toContain("回复：你好");
    expect(await handler("/new")).toContain("已创建会话：session-1");
    expect(await handler("继续")).toContain("回复：继续");

    expect(inputs).toEqual(["kotana-companion", "session-1"]);
  });

  it("渠道处理后可取走本轮派活结果", async () => {
    const { runtime } = createFakeRuntime({
      intent: { kind: "task", task: "修复登录页" },
    });
    const handler = createChannelMessageHandler(runtime, "web");

    await handler("帮我修复登录页");

    expect(handler.takeLastDispatch()?.id).toBe("dispatch-test");
    expect(handler.takeLastDispatch()).toBeNull();
  });

  it("值班台通过审批收件箱批准桌面写操作，而不是默认拒绝", async () => {
    const { runtime } = createFakeRuntime({
      intent: { kind: "desktop", task: "点击保存按钮" },
    });
    const approvals = new ApprovalService({ store: new MemoryApprovalStore() });
    const outcomes: boolean[] = [];
    const runtimeWithDesktop = {
      ...runtime,
      desktopTaskService: {
        run: async (input: {
          readonly allowWrites: boolean;
          readonly approve?: (request: {
            readonly tool: string;
            readonly arguments: Readonly<Record<string, unknown>>;
          }) => Promise<boolean>;
        }) => {
          const approved =
            input.allowWrites && input.approve !== undefined
              ? await input.approve({
                  tool: "desktop_click",
                  arguments: { target: "保存" },
                })
              : false;
          outcomes.push(approved);
          return {
            status: "done" as const,
            text: approved ? "已点击保存" : "未执行写操作",
            rounds: 1,
            toolCalls: 1,
          };
        },
      },
    } as unknown as MessageHandlerRuntime;
    const handler = createChannelMessageHandler(runtimeWithDesktop, "web", {
      approvals,
    });

    const pendingReply = handler("点击保存按钮");
    const request = await waitForApproval(approvals);

    expect(request).toMatchObject({
      origin: "web",
      toolName: "desktop_click",
      status: "pending",
    });

    await approvals.respond(request.id, true, { origin: "web" });

    await expect(pendingReply).resolves.toContain("已点击保存");
    expect(outcomes).toEqual([true]);
  });

  it("值班台拒绝审批时桌面写操作不执行", async () => {
    const { runtime } = createFakeRuntime({
      intent: { kind: "desktop", task: "点击保存按钮" },
    });
    const approvals = new ApprovalService({ store: new MemoryApprovalStore() });
    const outcomes: boolean[] = [];
    const runtimeWithDesktop = {
      ...runtime,
      desktopTaskService: {
        run: async (input: {
          readonly allowWrites: boolean;
          readonly approve?: (request: {
            readonly tool: string;
            readonly arguments: Readonly<Record<string, unknown>>;
          }) => Promise<boolean>;
        }) => {
          const approved =
            input.allowWrites && input.approve !== undefined
              ? await input.approve({
                  tool: "desktop_click",
                  arguments: { target: "保存" },
                })
              : false;
          outcomes.push(approved);
          return {
            status: "done" as const,
            text: approved ? "已点击保存" : "用户拒绝了这次桌面操作",
            rounds: 1,
            toolCalls: 1,
          };
        },
      },
    } as unknown as MessageHandlerRuntime;
    const handler = createChannelMessageHandler(runtimeWithDesktop, "web", {
      approvals,
    });

    const pendingReply = handler("点击保存按钮");
    const request = await waitForApproval(approvals);
    await approvals.respond(request.id, false, { origin: "web" });

    await expect(pendingReply).resolves.toContain("用户拒绝了这次桌面操作");
    expect(outcomes).toEqual([false]);
  });

  it("渠道提供审批时桌面写操作照常执行", async () => {
    const { runtime, events } = createFakeRuntime({
      intent: { kind: "desktop", task: "点击保存按钮" },
    });
    const handler = createChannelMessageHandler(runtime, "web");

    const reply = await handler("点击保存按钮", {
      requestApproval: async () => true,
    });

    expect(reply).toContain("桌面任务：点击保存按钮");
    expect(events.desktopRuns[0]).toEqual({
      text: "点击保存按钮",
      allowWrites: true,
      hasApprove: true,
    });
  });
});
