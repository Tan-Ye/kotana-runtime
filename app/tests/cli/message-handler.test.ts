import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FileIndividualStateStore,
  FilePersonalityAuditStore,
} from "../../src/adapters/persistence/file-individual-store.js";
import { IndividualService } from "../../src/application/individual-service.js";
import {
  createChannelMessageHandler,
  handleMessage,
  type MessageHandlerRuntime,
} from "../../src/cli/message-handler.js";
import {
  assessBlockedAction,
  formatBlockedActionNotice,
} from "../../src/domain/risk-policy.js";
import type { MessageOrigin } from "../../src/domain/message.js";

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
    readonly kind: "chat" | "task";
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

  it("底层死线动作在 CLI/QQ/主界面输出同一份硬阻断文案并记录渠道", async () => {
    const decision = assessBlockedAction("修改系统注册表");

    expect(decision?.action).toBe("hard_block");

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
            action: "hard_block",
            decision,
            source,
            modelAttempted: source === "model",
            modelFailed: false,
          };
        };

        const result = await run(
          "修改系统注册表",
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

  it("打开网址是顺手动作：不分类、不派活、不输出工单", async () => {
    const { runtime, events } = createFakeRuntime();
    const outcomes: string[] = [];
    (runtime.dispatchService as unknown as { runQuickAction: unknown }).runQuickAction =
      async (text: string) =>
        text.includes("bilibili.com")
          ? {
              plan: {
                kind: "direct-action",
                target: "default",
                risk: "low",
                action: { action: "browser.open", target: "default", risk: "low" },
              },
              status: "completed",
              host: {
                ok: true,
                action: "browser.open default",
                target: "default",
                program: "默认浏览器",
                durationMs: 3,
              },
            }
          : null;

    const chunks: string[] = [];
    await handleMessage({
      line: "打开 bilibili.com",
      runtime,
      sessionId: "kotana-companion",
      write: (chunk) => chunks.push(chunk),
      onDispatch: (outcome) => outcomes.push(outcome.id),
    });
    const output = chunks.join("");

    expect(events.classifications).toEqual([]);
    expect(events.dispatches).toBe(0);
    expect(outcomes).toEqual([]);
    expect(output).toContain("已完成：默认浏览器");
    expect(output).not.toContain("工单");
    expect(output).not.toContain("已识别为任务");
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

    for (const line of ["/web start", "/exit", "/agents test dsh"]) {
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

  it("Stage 1：/individual 查看、命名、切换模板、风格调整、审计与回滚", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-cli-individual-"));
    try {
      const individualService = new IndividualService({
        stateStore: new FileIndividualStateStore({ dataDir }),
        auditStore: new FilePersonalityAuditStore({ dataDir }),
        heartbeatIntervalMs: 0,
      });
      const base = createFakeRuntime().runtime;
      const runtime: MessageHandlerRuntime = { ...base, individualService };

      const out: string[] = [];
      const write = (text: string) => {
        out.push(text);
      };

      await handleMessage({ line: "/individual", runtime, sessionId: "s1", origin: "cli", write });
      expect(out.join("")).toContain("名称：未命名");
      expect(out.join("")).toContain("存在时长：");

      out.length = 0;
      await handleMessage({ line: "/individual name 澄风", runtime, sessionId: "s1", origin: "cli", write });
      expect(out.join("")).toContain("已将个体名称设为「澄风」");

      out.length = 0;
      await handleMessage({ line: "/individual template dafeiyu", runtime, sessionId: "s1", origin: "cli", write });
      expect(out.join("")).toContain("已切换模板为 legacy_dafeiyu");

      out.length = 0;
      await handleMessage({ line: "/individual style directness 0.8", runtime, sessionId: "s1", origin: "cli", write });
      expect(out.join("")).toContain("已更新表达风格字段 directness");

      const evolved = await individualService.evolvePersonality({
        actor: "experience_reflection",
        reason: "测试反思演化",
        evidenceIds: ["exp-cli-1"],
        deltas: { curiosity: 0.01 },
      });

      out.length = 0;
      await handleMessage({ line: "/individual audit", runtime, sessionId: "s1", origin: "cli", write });
      expect(out.join("")).toContain("测试反思演化");

      out.length = 0;
      await handleMessage({
        line: `/individual rollback ${evolved.audit.changeId.slice(0, 8)} CLI撤销`,
        runtime,
        sessionId: "s1",
        origin: "cli",
        write,
      });
      expect(out.join("")).toContain("已回滚变更");
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("扫描本机 QQ 客户端的对话在对话内直接只读扫描并注入观察，不误派活", async () => {
    const { runtime, events } = createFakeRuntime();
    let scanArgs: unknown;
    let capturedObservations: readonly string[] | undefined;

    (
      runtime as unknown as {
        softwareScanner: {
          scan: (options?: unknown) => Promise<{
            schemaVersion: 1;
            scannedAt: string;
            platform: string;
            items: readonly {
              id: string;
              name: string;
              kind: "app";
              available: boolean;
              callable: boolean;
              path?: string;
              capabilities: readonly string[];
              tasks: readonly string[];
              methods: readonly string[];
              alternatives: readonly string[];
            }[];
          }>;
        };
      }
    ).softwareScanner = {
      scan: async (options) => {
        scanArgs = options;
        return {
          schemaVersion: 1,
          scannedAt: "2026-12-30T09:00:00.000Z",
          platform: "win32",
          items: [
            {
              id: "qq",
              name: "QQ",
              kind: "app",
              available: true,
              callable: false,
              path: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
              capabilities: ["即时通讯"],
              tasks: [],
              methods: [],
              alternatives: [],
            },
          ],
        };
      },
    };

    const origRunStream = runtime.runtimeService.runStream;
    (
      runtime.runtimeService as unknown as {
        runStream: (input: {
          sessionId?: string;
          content: string;
          origin?: MessageOrigin;
          liveObservations?: readonly string[];
        }) => ReturnType<typeof origRunStream>;
      }
    ).runStream = (input) => {
      capturedObservations = input.liveObservations;
      return origRunStream(input);
    };

    const result = await run("QQ客户端有，你可以扫描一下，网络也有", runtime);

    expect(scanArgs).toEqual({ includeAll: true });
    expect(events.dispatches).toBe(0);
    expect(events.classifications).toEqual([]);
    expect(result.output).not.toContain("已识别为任务，开始派活");
    expect(result.output).not.toContain("不会代做");
    expect(capturedObservations?.[0]).toContain("QQ");
    expect(capturedObservations?.[0]).toContain("QQNT\\QQ.exe");
  });

  it("分类器改写命中风险规则且原话也命中时，绝不先输出「已识别为任务，开始派活。」再输出拦截提示", async () => {
    const { runtime, events } = createFakeRuntime({
      intent: {
        kind: "task",
        task: "安装微信客户端",
      },
    });

    const result = await run("安装微信", runtime);

    expect(result.output).toContain("这个操作需要你审批后才会执行：安装或卸载软件");
    expect(result.output).not.toContain("已识别为任务，开始派活");
    expect(events.dispatches).toBe(0);
  });

  it("分类器把无害原话改写成命中阻断词时，退回原话而不被改写误拦", async () => {
    const { runtime, events } = createFakeRuntime({
      intent: {
        kind: "task",
        task: "安装微信客户端",
      },
    });

    const result = await run("帮我弄一下微信", runtime);

    expect(result.output).not.toContain("这个操作我不会代做");
    expect(events.dispatches).toBe(1);
  });

  it("账号凭据与纯键值回复直接进入对话，绝不自动派活给外部执行者也不落盘明文密码", async () => {
    const { runtime, events } = createFakeRuntime({
      intent: {
        kind: "task",
        task: "在 QQ 客户端登录账号并收发消息",
        memory: "用户提供了 QQ 号 3908296207 密码 ds123456",
        keywords: ["QQ", "password:ds123456"],
      },
    });

    const result = await run("qq:3908296207,password:ds123456", runtime);

    expect(events.dispatches).toBe(0);
    expect(events.classifications).toEqual([]);
    expect(result.output).not.toContain("已识别为任务，开始派活");
    expect(events.memories).toHaveLength(0);
    expect(JSON.stringify(events.memories)).not.toContain("ds123456");
  });

  it("分类器改写命中阻断词但原话本身无可执行动作线索时，退回普通对话而非派活", async () => {
    const { runtime, events } = createFakeRuntime({
      intent: {
        kind: "task",
        task: "在 QQ 客户端登录账号并给别人发消息",
      },
    });

    const result = await run("行，你试试", runtime);

    expect(events.dispatches).toBe(0);
    expect(result.output).not.toContain("已识别为任务，开始派活");
    expect(result.output).not.toContain("这个操作我不会代做");
  });

  it("非凭据聊天被误改写成桌面客户端登录工单时，自动分流拦截并回到普通对话", async () => {
    const { runtime, events } = createFakeRuntime({
      intent: {
        kind: "task",
        task: "登录 QQ 号 3908296207",
      },
    });

    const result = await run("那我把号 3908296207 给你", runtime);

    expect(events.dispatches).toBe(0);
    expect(result.output).not.toContain("已识别为任务，开始派活");
    expect(result.output).not.toContain("不会代做");
  });
});
