import { describe, expect, it } from "vitest";
import { HybridMemoryRanker } from "../../src/application/hybrid-memory-ranker.js";
import { MemoryRetriever } from "../../src/application/memory-retriever.js";
import { TopicMemoryRanker } from "../../src/application/topic-memory-ranker.js";
import { createMemory, type Memory } from "../../src/domain/memory.js";
import type {
  MemoryRanker,
  MemoryRankQuery,
  RankedMemory,
} from "../../src/ports/memory-ranker.js";
import type {
  MemoryListOptions,
  MemoryStore,
} from "../../src/ports/memory-store.js";

/** 可控的假语义排序器。 */
class FakeSemanticRanker implements MemoryRanker {
  readonly calls: MemoryRankQuery[] = [];

  constructor(
    private readonly scores: Readonly<Record<string, number>>,
    private readonly failure?: Error,
  ) {}

  async rank(
    memories: readonly Memory[],
    query: MemoryRankQuery,
  ): Promise<readonly RankedMemory[]> {
    this.calls.push(query);
    if (this.failure) {
      throw this.failure;
    }

    return memories.map((memory) => ({
      memory,
      score: this.scores[memory.id] ?? 0,
      matched: [],
    }));
  }
}

/** 最小内存存储，用于验证 HybridMemoryRanker 与 MemoryRetriever 的降级联动。 */
class InMemoryStore implements MemoryStore {
  constructor(private readonly items: readonly Memory[]) {}

  async create(): Promise<void> {}
  async get(): Promise<Memory | null> {
    return null;
  }
  async save(): Promise<void> {}
  async list(options?: MemoryListOptions): Promise<readonly Memory[]> {
    return this.items.filter(
      (item) => options?.status === undefined || item.status === options.status,
    );
  }
  async delete(): Promise<boolean> {
    return false;
  }
  async search(): Promise<readonly Memory[]> {
    return [];
  }
}

describe("HybridMemoryRanker", () => {
  const fixedNow = () => "2026-12-24T00:00:00.000Z";

  it("同时融合语义分与本地词项/标签命中", async () => {
    const both = createMemory({
      id: "both",
      type: "fact",
      content: "项目构建使用 pnpm 与 TypeScript",
      tags: ["pnpm"],
      createdAt: "2026-12-20T00:00:00.000Z",
    });
    const semanticOnly = createMemory({
      id: "semantic-only",
      type: "fact",
      content: "前端工程采用现代包管理工具链",
      createdAt: "2026-12-20T00:00:00.000Z",
    });
    const lexicalOnly = createMemory({
      id: "lexical-only",
      type: "fact",
      content: "pnpm 缓存目录配置说明",
      createdAt: "2026-12-20T00:00:00.000Z",
    });

    const semantic = new FakeSemanticRanker({
      both: 0.8,
      "semantic-only": 0.8,
      "lexical-only": 0,
    });
    const ranker = new HybridMemoryRanker({
      semanticRanker: semantic,
      now: fixedNow,
    });

    const ranked = await ranker.rank([semanticOnly, lexicalOnly, both], {
      text: "pnpm 构建",
    });

    expect(ranked.map((entry) => entry.memory.id)).toEqual([
      "both",
      "semantic-only",
      "lexical-only",
    ]);
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
    expect(ranked[2]!.score).toBeGreaterThan(0);
    expect(ranked[2]!.matched).toContain("pnpm");
  });

  it("在有命中的记忆上叠加时间新鲜度与分类权重，但不抬高 0 分无关记忆", async () => {
    const recentPref = createMemory({
      id: "recent-pref",
      type: "preference",
      content: "偏好清淡饮食",
      createdAt: "2026-12-23T00:00:00.000Z",
    });
    const oldEvent = createMemory({
      id: "old-event",
      type: "event",
      content: "三个月前吃过一次清淡午餐",
      createdAt: "2026-09-01T00:00:00.000Z",
    });
    const recentUnrelated = createMemory({
      id: "recent-unrelated",
      type: "preference",
      content: "喜欢深色主题",
      createdAt: "2026-12-24T00:00:00.000Z",
    });

    const semantic = new FakeSemanticRanker({
      "recent-pref": 0.7,
      "old-event": 0.7,
      "recent-unrelated": 0,
    });
    const ranker = new HybridMemoryRanker({
      semanticRanker: semantic,
      now: fixedNow,
    });

    const ranked = await ranker.rank([oldEvent, recentUnrelated, recentPref], {
      text: "晚上吃什么",
    });

    expect(ranked[0]?.memory.id).toBe("recent-pref");
    expect(ranked[1]?.memory.id).toBe("old-event");
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
    expect(ranked[2]?.memory.id).toBe("recent-unrelated");
    expect(ranked[2]?.score).toBe(0);
  });

  it("空查询按时间倒序且不调用语义排序器", async () => {
    const older = createMemory({
      id: "older",
      content: "旧记忆",
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    const newer = createMemory({
      id: "newer",
      content: "新记忆",
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    const semantic = new FakeSemanticRanker({});
    const ranker = new HybridMemoryRanker({
      semanticRanker: semantic,
      now: fixedNow,
    });

    const ranked = await ranker.rank([older, newer], {});

    expect(semantic.calls).toHaveLength(0);
    expect(ranked.map((entry) => entry.memory.id)).toEqual(["newer", "older"]);
  });

  it("语义排序器失败时向上抛错，可由 MemoryRetriever 自动降级为主题词排序", async () => {
    const match = createMemory({
      id: "match",
      content: "用户常住上海",
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    const other = createMemory({
      id: "other",
      content: "用户早餐喝咖啡",
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    const semantic = new FakeSemanticRanker({}, new Error("网络超时"));
    const hybrid = new HybridMemoryRanker({
      semanticRanker: semantic,
      lexicalRanker: new TopicMemoryRanker(),
      now: fixedNow,
    });
    const retriever = new MemoryRetriever({
      memoryStore: new InMemoryStore([other, match]),
      ranker: hybrid,
    });

    const result = await retriever.retrieve({ text: "上海" });

    expect(result.degraded).toBe(true);
    expect(result.degradationReason).toBe("网络超时");
    expect(result.memories.map((entry) => entry.memory.id)).toEqual(["match"]);
  });

  it("拒绝非法权重或半衰期参数", () => {
    const semantic = new FakeSemanticRanker({});

    expect(
      () => new HybridMemoryRanker({ semanticRanker: semantic, semanticWeight: -1 }),
    ).toThrow("semanticWeight");
    expect(
      () =>
        new HybridMemoryRanker({
          semanticRanker: semantic,
          recencyHalfLifeDays: 0,
        }),
    ).toThrow("recencyHalfLifeDays");
  });
});
