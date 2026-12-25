import { describe, expect, it, vi } from "vitest";
import {
  createWebChatHandler,
  type MessageHandlerRuntime,
} from "../../src/cli/message-handler.js";

/** 构造只满足 /help 与记忆快照所需能力的最小 Runtime。 */
function createRuntimeOnHelp(options: {
  readonly memoriesBefore?: readonly {
    id: string;
    type: string;
    content: string;
    status: string;
    source?: string;
    updatedAt: string;
  }[];
  readonly memoriesAfter: readonly {
    id: string;
    type: string;
    content: string;
    status: string;
    source?: string;
    updatedAt: string;
  }[];
}): { runtime: MessageHandlerRuntime; list: ReturnType<typeof vi.fn> } {
  const session = {
    id: "kotana-companion",
    status: "active",
    messages: [],
    createdAt: "2026-12-08T00:00:00.000Z",
    updatedAt: "2026-12-08T00:00:00.000Z",
  };
  let calls = 0;
  const list = vi.fn(
    async (filter?: { readonly status?: string; readonly source?: string }) => {
      calls += 1;
      // 第一次是处理前快照，之后模拟共享链路真实写入了一条记忆。
      const memories = calls === 1 ? (options.memoriesBefore ?? []) : options.memoriesAfter;

      return memories.filter(
        (memory) =>
          (filter?.status === undefined || memory.status === filter.status) &&
          (filter?.source === undefined || memory.source === filter.source),
      );
    },
  );

  const runtime = {
    sessionService: {
      getActive: async () => session,
      get: async () => session,
      activate: async () => session,
    },
    proactiveService: {
      recordActivity: async () => undefined,
    },
    memoryService: { list },
    dispatchService: { status: async () => null },
  } as unknown as MessageHandlerRuntime;

  return { runtime, list };
}

describe("createWebChatHandler", () => {
  it("只把本轮新增且来源为值班台的记忆带回", async () => {
    const { runtime } = createRuntimeOnHelp({
      memoriesAfter: [
        {
          id: "memory-web",
          type: "event",
          content: "派活「打开计算器」已完成",
          status: "active",
          source: "web",
          updatedAt: "2026-12-08T00:00:01.000Z",
        },
        {
          id: "memory-qq",
          type: "note",
          content: "来自 QQ 的并发写入",
          status: "active",
          source: "qq",
          updatedAt: "2026-12-08T00:00:02.000Z",
        },
      ],
    });

    const result = await createWebChatHandler(runtime)("/help");

    expect(result.dispatch).toBeNull();
    expect(result.error).toBeNull();
    expect(result.memoryWritten).toEqual([
      {
        id: "memory-web",
        type: "event",
        content: "派活「打开计算器」已完成",
      },
    ]);
  });

  it("本轮没有记忆写入时返回空提示，不把旧记忆算进来", async () => {
    const oldMemory = {
      id: "memory-old",
      type: "note",
      content: "上一次对话写过的记忆",
      status: "active",
      source: "web",
      updatedAt: "2026-12-07T00:00:00.000Z",
    } as const;
    const { runtime } = createRuntimeOnHelp({
      memoriesBefore: [oldMemory],
      memoriesAfter: [oldMemory],
    });

    const result = await createWebChatHandler(runtime)("/help");

    expect(result.memoryWritten).toEqual([]);
  });
});
