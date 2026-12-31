import { describe, expect, it } from "vitest";
import {
  MemoryService,
  MemoryWriter,
  type Memory,
  type MemoryCandidate,
} from "persistent-memory";
import {
  MemoryCaptureService,
  ModelMemoryExtractor,
  parseMemoryCandidates,
  type MemoryExtractor,
} from "../../src/application/memory-capture-service.js";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import { createMessage } from "../../src/domain/message.js";
import {
  appendMessage,
  createCompanionSession,
  createSession,
} from "../../src/domain/session.js";
import type { MemoryStore } from "persistent-memory";

/** 内存记忆存储。 */
class InMemoryMemoryStore implements MemoryStore {
  readonly memories = new Map<string, Memory>();

  async create(memory: Memory): Promise<void> {
    this.memories.set(memory.id, memory);
  }

  async get(memoryId: string): Promise<Memory | null> {
    return this.memories.get(memoryId) ?? null;
  }

  async save(memory: Memory): Promise<void> {
    this.memories.set(memory.id, memory);
  }

  async list(options?: {
    readonly status?: "active" | "archived";
  }): Promise<readonly Memory[]> {
    return [...this.memories.values()].filter(
      (memory) => options?.status === undefined || memory.status === options.status,
    );
  }

  async delete(memoryId: string): Promise<boolean> {
    return this.memories.delete(memoryId);
  }

  async search(): Promise<readonly Memory[]> {
    return [...this.memories.values()];
  }
}

/** 固定返回候选的抽取器。 */
class FixedExtractor implements MemoryExtractor {
  readonly requests: { readonly kind: string; readonly transcript: string }[] = [];
  fail = false;

  constructor(
    private readonly candidates: readonly {
      readonly type?: "fact" | "preference" | "instruction" | "event" | "note";
      readonly content: string;
      readonly key?: string;
    }[],
  ) {}

  async extract(request: { readonly kind: string; readonly transcript: string }) {
    this.requests.push(request);
    if (this.fail) throw new Error("抽取失败");
    return this.candidates;
  }
}

/** 组装采集服务。 */
function createCapture(extractor: MemoryExtractor) {
  const store = new InMemoryMemoryStore();
  const service = new MemoryService({
    memoryStore: store,
    now: () => "2026-12-08T08:00:00.000Z",
  });
  const writer = new MemoryWriter({ memoryService: service });
  const errors: unknown[] = [];
  const capture = new MemoryCaptureService({
    extractor,
    writer,
    onError: (error) => errors.push(error),
  });
  return { capture, service, store, errors };
}

describe("MemoryCaptureService", () => {
  it("对话抽取写入来源渠道与伴侣会话标签，并去重", async () => {
    const extractor = new FixedExtractor([
      { type: "preference", content: "用户喜欢喝美式咖啡" },
    ]);
    const { capture, service } = createCapture(extractor);
    const session = createCompanionSession({
      createdAt: "2026-12-08T08:00:00.000Z",
    });

    await capture.captureConversation({
      session,
      userText: "我平时喝美式",
      assistantText: "记住了",
      origin: "qq",
    });

    const memories = await service.list();
    expect(memories).toHaveLength(1);
    expect(memories[0]).toMatchObject({
      type: "preference",
      content: "用户喜欢喝美式咖啡",
      source: "qq",
      sessionKind: "companion",
    });

    // 同一轮再次抽取不会重复写入。
    await capture.captureConversation({
      session,
      userText: "我平时喝美式",
      assistantText: "记住了",
      origin: "qq",
    });
    expect(await service.list()).toHaveLength(1);
  });

  it("会话关闭时回看最后一段并沿用最后一条用户消息来源", async () => {
    const extractor = new FixedExtractor([
      { type: "fact", content: "用户下周去杭州出差", key: "schedule.trip" },
    ]);
    const { capture, service } = createCapture(extractor);
    let session = createSession({ createdAt: "2026-12-08T08:00:00.000Z" });
    session = appendMessage(
      session,
      createMessage({
        role: "user",
        content: "下周我要去杭州",
        metadata: { origin: "web" },
        createdAt: "2026-12-08T08:00:00.000Z",
      }),
    );
    session = appendMessage(
      session,
      createMessage({
        role: "assistant",
        content: "需要我帮你查车次吗？",
        createdAt: "2026-12-08T08:00:00.000Z",
      }),
    );

    await capture.captureSessionClose(session);

    expect(extractor.requests[0]?.kind).toBe("session-close");
    const [memory] = await service.list();
    expect(memory).toMatchObject({
      source: "web",
      sessionKind: "standard",
      metadata: { key: "schedule.trip" },
    });
  });

  it("派活结果写成事件记忆，重复回调不会产生多条", async () => {
    const extractor = new FixedExtractor([]);
    const { capture, service } = createCapture(extractor);
    const input = {
      id: "dispatch-1",
      text: "修复登录页",
      status: "completed",
      speech: "登录页已经修好并验证通过。",
      origin: "cli" as const,
    };

    await capture.captureDispatch(input);
    await capture.captureDispatch(input);

    const memories = await service.list();
    expect(memories).toHaveLength(1);
    expect(memories[0]).toMatchObject({
      type: "event",
      source: "cli",
      sessionKind: "standard",
      metadata: {
        key: "dispatch:dispatch-1",
        kotana: {
          schemaVersion: 1,
          subjectType: "self",
          subjectId: "self",
          source: "action_result",
          verification: "confirmed",
          evidenceIds: ["dispatch:dispatch-1"],
        },
      },
    });
    expect(memories[0]?.content).toContain("已完成");
    expect(memories[0]?.content).toContain("登录页已经修好");
  });

  it("抽取失败只回调诊断，不把错误抛给聊天主流程", async () => {
    const extractor = new FixedExtractor([]);
    extractor.fail = true;
    const { capture, errors } = createCapture(extractor);

    await expect(
      capture.captureConversation({
        session: createSession(),
        userText: "随便聊聊",
        assistantText: "好呀",
        origin: "cli",
      }),
    ).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
  });
});

describe("ModelMemoryExtractor", () => {
  it("解析带围栏的 JSON 并丢弃无效候选", async () => {
    const provider = new FakeProvider({
      responses: [
        {
          content:
            '```json\n{"memories":[{"type":"fact","content":"用户常住上海","key":"user.location"},{"type":"bad","content":" "},{"content":"   "}]}\n```',
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const extractor = new ModelMemoryExtractor({
      provider,
      now: () => "2026-12-08T08:00:00.000Z",
    });

    const candidates = await extractor.extract({
      kind: "conversation",
      transcript: "用户：我住在上海",
      sessionKind: "companion",
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: "fact",
      content: "用户常住上海",
      key: "user.location",
    });
  });

  it("模型输出不可解析时明确抛错，纯说明文字则视为没有候选", () => {
    expect(() => parseMemoryCandidates("{不是 JSON}")).toThrow(
      "记忆抽取输出不是有效 JSON",
    );
    expect(parseMemoryCandidates("没有值得记住的信息")).toEqual([]);
    expect(() => parseMemoryCandidates("{}")).toThrow("缺少 memories 数组");
    expect(parseMemoryCandidates('{"memories":[]}')).toEqual([]);
  });
});

describe("MemoryCaptureService 凭据脱敏", () => {
  it("captureDispatch / rememberExplicit / captureConversation 不落盘明文密码", async () => {
    const remembered: MemoryCandidate[] = [];
    const transcripts: string[] = [];
    const capture = new MemoryCaptureService({
      extractor: {
        extract: async (req) => {
          transcripts.push(req.transcript);
          return [
            {
              type: "instruction",
              content: "用户提供密码：ds123456 要求登录",
            },
          ];
        },
      },
      writer: {
        remember: async (candidate: MemoryCandidate) => {
          remembered.push(candidate);
          return { action: "created", memory: {} as never };
        },
      } as never,
    });

    await capture.captureDispatch({
      id: "dispatch-1",
      text: "qq:3908296207,password:ds123456",
      status: "failed",
      speech: "失败了，密码是 ds123456",
      origin: "web",
    });
    await capture.rememberExplicit({
      type: "instruction",
      content: "qq:3908296207,password:ds123456",
      source: "web",
    });
    await capture.captureConversation({
      session: createSession(),
      userText: "qq:3908296207,password:ds123456",
      assistantText: "收到，我不会把明文密码记下来",
      origin: "web",
    });

    expect(transcripts[0]).not.toContain("ds123456");
    expect(transcripts[0]).toContain("[已脱敏]");
    expect(remembered).toHaveLength(3);
    for (const item of remembered) {
      expect(item.content).not.toContain("ds123456");
      expect(item.content).toContain("[已脱敏]");
    }
  });
});
