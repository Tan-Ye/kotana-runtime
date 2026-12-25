import { describe, expect, it } from "vitest";
import { handleMessage, type MessageHandlerRuntime } from "../../src/cli/message-handler.js";
import type { Memory } from "persistent-memory";

/** 收集输出。 */
async function run(
  line: string,
  runtime: MessageHandlerRuntime,
): Promise<string> {
  const chunks: string[] = [];
  await handleMessage({
    line,
    runtime,
    sessionId: "kotana-companion",
    write: (text) => chunks.push(text),
  });
  return chunks.join("");
}

/** 构造只覆盖记忆 / 人格 / 主动关心命令的最小 Runtime。 */
function createRuntime() {
  const memories = new Map<string, Memory>();
  const put = (memory: Memory): Memory => {
    memories.set(memory.id, memory);
    return memory;
  };
  put({
    id: "memory-1",
    type: "fact",
    content: "用户常住上海",
    status: "active",
    tags: ["地点"],
    source: "cli",
    createdAt: "2026-12-08T08:00:00.000Z",
    updatedAt: "2026-12-08T08:00:00.000Z",
  });
  put({
    id: "memory-2",
    type: "note",
    content: "旧结论",
    status: "archived",
    createdAt: "2026-12-08T07:00:00.000Z",
    updatedAt: "2026-12-08T07:00:00.000Z",
  });

  let persona = {
    name: "大肥鱼",
    summary: "本地管家",
    description: "温和",
    updatedAt: "2026-12-08T08:00:00.000Z",
  };
  let proactive = { enabled: false, intervalMinutes: 120 };
  const sent: string[] = [];

  const runtime = {
    memoryService: {
      list: async (options?: {
        readonly status?: "active" | "archived";
      }) =>
        [...memories.values()].filter(
          (memory) =>
            options?.status === undefined || memory.status === options.status,
        ),
      search: async (query: string) =>
        [...memories.values()].filter((memory) =>
          memory.content.includes(query),
        ),
      get: async (id: string) => memories.get(id) ?? null,
      create: async (input: Partial<Memory> & { content: string }) =>
        put({
          id: `memory-${memories.size + 1}`,
          type: input.type ?? "note",
          content: input.content,
          status: "active",
          ...(input.tags === undefined ? {} : { tags: input.tags }),
          createdAt: "2026-12-08T08:00:00.000Z",
          updatedAt: "2026-12-08T08:00:00.000Z",
        }),
      update: async (
        id: string,
        input: Partial<Pick<Memory, "content" | "type" | "tags">>,
      ) => {
        const current = memories.get(id);
        if (current === undefined) throw new Error(`记忆不存在：${id}`);
        return put({
          ...current,
          ...input,
          updatedAt: "2026-12-08T09:00:00.000Z",
        });
      },
      archive: async (id: string) => {
        const current = memories.get(id);
        if (current === undefined) throw new Error(`记忆不存在：${id}`);
        return put({ ...current, status: "archived" });
      },
      delete: async (id: string) => memories.delete(id),
      exportAll: async () =>
        JSON.stringify({ schemaVersion: 1, count: memories.size }),
    },
    memoryWriter: {
      remember: async (input: { content: string; type?: string }) => {
        const memory = put({
          id: `memory-${memories.size + 1}`,
          type: (input.type ?? "note") as Memory["type"],
          content: input.content,
          status: "active",
          createdAt: "2026-12-08T08:00:00.000Z",
          updatedAt: "2026-12-08T08:00:00.000Z",
        });
        return { action: "created" as const, memory };
      },
    },
    personaService: {
      get: async () => persona,
      update: async (input: Partial<typeof persona>) => {
        persona = { ...persona, ...input };
        return persona;
      },
      reset: async () => persona,
    },
    proactiveService: {
      status: async () => ({ settings: proactive, running: proactive.enabled }),
      configure: async (input: {
        enabled?: boolean;
        intervalMinutes?: number;
      }) => {
        proactive = {
          enabled: input.enabled ?? proactive.enabled,
          intervalMinutes: input.intervalMinutes ?? proactive.intervalMinutes,
        };
        return { settings: proactive, running: proactive.enabled };
      },
      triggerNow: async () => {
        sent.push("关心");
        return "今天也别忘了喝水。";
      },
    },
    activityContext: {
      getDigest: async () => "活跃约 30 分钟。",
      syncDailyMemory: async () => {
        sent.push("activity");
      },
    },
  } as unknown as MessageHandlerRuntime;

  return { runtime, memories, getPersona: () => persona };
}

describe("CLI 记忆管理命令", () => {
  it("/memory 无参数时列出记忆，不再只支持搜索", async () => {
    const { runtime } = createRuntime();

    const output = await run("/memory", runtime);

    expect(output).toContain("memory-1");
    expect(output).toContain("用户常住上海");
    expect(output).not.toContain("memory-2");
    expect(output).toContain("/memory edit <id> <内容>");
  });

  it("/memory edit、archive、delete 真正修改本地存储", async () => {
    const { runtime, memories } = createRuntime();

    const edited = await run("/memory edit memory-1 用户搬到了杭州", runtime);
    expect(edited).toContain("已更新记忆：memory-1");
    expect(memories.get("memory-1")?.content).toBe("用户搬到了杭州");

    const archived = await run("/memory archive memory-1", runtime);
    expect(archived).toContain("已归档记忆：memory-1");
    expect(memories.get("memory-1")?.status).toBe("archived");

    const deleted = await run("/memory delete memory-1", runtime);
    expect(deleted).toContain("已永久删除记忆：memory-1");
    expect(memories.has("memory-1")).toBe(false);

    const missing = await run("/memory delete memory-1", runtime);
    expect(missing).toContain("没有找到这条记忆");
  });

  it("/memory export 输出带版本号的 JSON", async () => {
    const { runtime } = createRuntime();

    const output = await run("/memory export", runtime);

    expect(JSON.parse(output)).toEqual({ schemaVersion: 1, count: 2 });
  });

  it("/memory add 通过去重写入器写入新记忆", async () => {
    const { runtime, memories } = createRuntime();

    const output = await run("/memory add 用户喜欢喝茶", runtime);

    expect(output).toContain("已写入记忆");
    expect([...memories.values()].some((memory) => memory.content === "用户喜欢喝茶")).toBe(
      true,
    );
  });

  it("/persona 查看与修改可持久化人格", async () => {
    const { runtime, getPersona } = createRuntime();

    const shown = await run("/persona", runtime);
    expect(shown).toContain("人格：大肥鱼");

    const updated = await run("/persona name 小肥鱼", runtime);
    expect(updated).toContain("已保存人格字段 name");
    expect(getPersona().name).toBe("小肥鱼");
  });

  it("/proactive 可开关；/activity remember 触发采集记忆", async () => {
    const { runtime } = createRuntime();

    const opened = await run("/proactive on", runtime);
    expect(opened).toContain("已开启主动关心");

    const status = await run("/proactive", runtime);
    expect(status).toContain("主动关心：已开启");

    const activity = await run("/activity remember", runtime);
    expect(activity).toContain("已尝试把今天的活动写入长期记忆");
  });
});
