import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EmbeddingMemoryRanker,
  HybridMemoryRanker,
  MemoryRetriever,
  MemoryService,
  MemoryWriter,
  TopicMemoryRanker,
  createMemory,
  type EmbeddingProvider,
  type Memory,
  type MemoryStore,
} from "../../src/index.js";
import { FileEmbeddingCache } from "../../src/adapters.js";

const NOW = "2026-12-29T10:00:00.000Z";

function isLocalOnly(target: { readonly metadata?: Readonly<Record<string, unknown>> }): boolean {
  const kotana = target.metadata?.["kotana"];
  return (
    typeof kotana === "object" &&
    kotana !== null &&
    (kotana as Record<string, unknown>)["privacy"] === "local_only"
  );
}

function scopeOf(target: { readonly metadata?: Readonly<Record<string, unknown>> }): string {
  const kotana = target.metadata?.["kotana"];
  if (typeof kotana === "object" && kotana !== null) {
    const record = kotana as Record<string, unknown>;
    const st = typeof record["subjectType"] === "string" ? record["subjectType"] : "unknown";
    const sid = typeof record["subjectId"] === "string" ? record["subjectId"] : "unknown";
    return `${st}:${sid}`;
  }
  return "unknown:unknown";
}

class InMemoryStore implements MemoryStore {
  readonly items = new Map<string, Memory>();
  async create(memory: Memory): Promise<void> {
    this.items.set(memory.id, memory);
  }
  async get(id: string): Promise<Memory | null> {
    return this.items.get(id) ?? null;
  }
  async save(memory: Memory): Promise<void> {
    this.items.set(memory.id, memory);
  }
  async list(options?: { readonly status?: "active" | "archived" }): Promise<readonly Memory[]> {
    return [...this.items.values()].filter(
      (m) => options?.status === undefined || m.status === options.status,
    );
  }
  async delete(id: string): Promise<boolean> {
    return this.items.delete(id);
  }
  async search(): Promise<readonly Memory[]> {
    return [...this.items.values()];
  }
}

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("persistent-memory Stage 2 通用扩展钩子", () => {
  it("FileEmbeddingCache.deleteMany 原子删除指定条目并持久化", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pm-cache-del-"));
    tempDirs.push(dir);
    const cache = new FileEmbeddingCache({ dataDir: dir });

    await cache.setMany(
      new Map([
        [
          "m1",
          { contentHash: "h1", model: "test:m", dimension: 2, vector: [1, 0], updatedAt: NOW },
        ],
        [
          "m2",
          { contentHash: "h2", model: "test:m", dimension: 2, vector: [0, 1], updatedAt: NOW },
        ],
      ]),
    );
    await cache.deleteMany(["m1"]);

    const reloaded = new FileEmbeddingCache({ dataDir: dir });
    const found = await reloaded.getMany(["m1", "m2"]);
    expect(found.has("m1")).toBe(false);
    expect(found.has("m2")).toBe(true);
  });

  it("EmbeddingMemoryRanker.excludeMemory 在缓存与外发前硬剔除，且 invalidate 清除 L1", async () => {
    const embedSpy = vi.fn(async ({ inputs }: { readonly inputs: readonly string[] }) =>
      inputs.map(() => [1, 0]),
    );
    const embedding: EmbeddingProvider = { name: "spy", model: "m", embed: embedSpy };
    const ranker = new EmbeddingMemoryRanker({
      embedding,
      excludeMemory: isLocalOnly,
      minScore: 0.1,
    });

    const pub = createMemory({
      id: "pub-1",
      content: "公开记录喜欢喝咖啡",
      metadata: { kotana: { privacy: "public" } },
      createdAt: NOW,
    });
    const secret = createMemory({
      id: "sec-1",
      content: "绝密口令仅限本地保存",
      metadata: { kotana: { privacy: "local_only" } },
      createdAt: NOW,
    });

    const onlySecret = await ranker.rank([secret], { text: "绝密口令" });
    expect(onlySecret).toEqual([]);
    expect(embedSpy).toHaveBeenCalledTimes(0);

    const mixed = await ranker.rank([pub, secret], { text: "咖啡" });
    expect(mixed.map((item) => item.memory.id)).toEqual(["pub-1"]);
    const sentTexts = embedSpy.mock.calls.flatMap((call) => call[0].inputs);
    expect(sentTexts.some((text) => text.includes("绝密口令"))).toBe(false);

    // 命中 L1 缓存时不再为 pub-1 调用嵌入，invalidate 后需重新计算。
    embedSpy.mockClear();
    await ranker.rank([pub], { text: "咖啡" });
    expect(embedSpy).toHaveBeenCalledTimes(1);
    expect(embedSpy.mock.calls[0]?.[0].inputs).toEqual(["咖啡"]);

    embedSpy.mockClear();
    ranker.invalidate("pub-1");
    await ranker.rank([pub], { text: "咖啡" });
    expect(embedSpy).toHaveBeenCalledTimes(1);
    expect(embedSpy.mock.calls[0]?.[0].inputs).toHaveLength(2);
  });

  it("HybridMemoryRanker / TopicMemoryRanker / MemoryRetriever 支持 excludeMemory 与 scoreAdjuster", async () => {
    const store = new InMemoryStore();
    const low = createMemory({
      id: "low",
      content: "喜欢喝乌龙茶",
      metadata: { kotana: { importance: 0.1, privacy: "public" } },
      createdAt: NOW,
    });
    const high = createMemory({
      id: "high",
      content: "喜欢喝乌龙茶",
      metadata: { kotana: { importance: 1.0, privacy: "public" } },
      createdAt: NOW,
    });
    const secret = createMemory({
      id: "sec",
      content: "喜欢喝乌龙茶但仅本地",
      metadata: { kotana: { importance: 1.0, privacy: "local_only" } },
      createdAt: NOW,
    });
    await store.create(low);
    await store.create(high);
    await store.create(secret);

    const adjust = ({ memory, baseScore }: { memory: Memory; baseScore: number }) => {
      const kotana = memory.metadata?.["kotana"] as Record<string, unknown> | undefined;
      const imp = typeof kotana?.["importance"] === "number" ? kotana["importance"] : 0.5;
      return baseScore * (0.5 + imp);
    };

    const topicRanker = new TopicMemoryRanker({
      excludeMemory: isLocalOnly,
      scoreAdjuster: adjust,
    });
    const topicRanked = await topicRanker.rank([low, high, secret], { text: "乌龙茶" });
    expect(topicRanked.map((entry) => entry.memory.id)).toEqual(["high", "low"]);

    const hybridRanker = new HybridMemoryRanker({
      semanticRanker: {
        rank: async (memories) => memories.map((memory) => ({ memory, score: 0.8, matched: [] })),
      },
      lexicalRanker: new TopicMemoryRanker(),
      excludeMemory: isLocalOnly,
      scoreAdjuster: adjust,
    });
    const retriever = new MemoryRetriever({
      memoryStore: store,
      ranker: hybridRanker,
      excludeMemory: isLocalOnly,
    });
    const result = await retriever.retrieve({ text: "乌龙茶", limit: 5 });
    expect(result.memories.map((entry) => entry.memory.id)).toEqual(["high", "low"]);
  });

  it("MemoryWriter 支持 canEmbed 隐私拦截、scopeKey 主体隔离与 dispute 冲突保留", async () => {
    const store = new InMemoryStore();
    const service = new MemoryService({ memoryStore: store, now: () => NOW });
    const embedSpy = vi.fn(async ({ inputs }: { readonly inputs: readonly string[] }) =>
      inputs.map(() => [1, 0]),
    );

    const writer = new MemoryWriter({
      memoryService: service,
      scopeKey: scopeOf,
      nearDuplicate: {
        enabled: true,
        strategy: "skip",
        embedding: { name: "spy", model: "m", embed: embedSpy },
        canEmbedCandidate: (candidate) => !isLocalOnly(candidate),
        canEmbedMemory: (memory) => !isLocalOnly(memory),
      },
      resolveTopicConflict: ({ candidate, existing }) => {
        const oldKotana = existing[0]?.metadata?.["kotana"] as Record<string, unknown> | undefined;
        const newKotana = candidate.metadata?.["kotana"] as Record<string, unknown> | undefined;
        if (oldKotana?.["verification"] === "confirmed" && newKotana?.["verification"] === "unverified") {
          return {
            action: "dispute",
            candidateMetadata: {
              ...(candidate.metadata ?? {}),
              kotana: { ...(newKotana ?? {}), verification: "disputed" },
            },
            updateExistingMetadata: (old) => ({
              ...(old.metadata ?? {}),
              kotana: { ...(oldKotana ?? {}), verification: "disputed" },
            }),
            reason: "待核实信息与已确认结论冲突",
          };
        }
        return "replace";
      },
      now: () => NOW,
    });

    // 不同主体同主题键互不覆盖。
    const ownerRes = await writer.remember({
      type: "preference",
      content: "喜欢周杰伦的歌",
      topicKey: "music.favorite",
      metadata: {
        kotana: { subjectType: "owner", subjectId: "owner", verification: "confirmed" },
      },
    });
    const selfRes = await writer.remember({
      type: "preference",
      content: "对轻音乐感到好奇",
      topicKey: "music.favorite",
      metadata: {
        kotana: { subjectType: "self", subjectId: "self", verification: "confirmed" },
      },
    });
    expect(ownerRes.action).toBe("created");
    expect(selfRes.action).toBe("created");
    expect(await service.list({ status: "active" })).toHaveLength(2);

    // 写入 local_only 候选时不触发外部 embedding。
    embedSpy.mockClear();
    const secretRes = await writer.remember({
      type: "note",
      content: "仅供本地保存的私人日记草稿",
      metadata: {
        kotana: { subjectType: "owner", subjectId: "owner", privacy: "local_only" },
      },
    });
    expect(secretRes.action).toBe("created");
    expect(embedSpy).toHaveBeenCalledTimes(0);

    // 同主体已有 local_only 记忆，新写入普通记忆时也不把 local_only 送去 embedding。
    embedSpy.mockClear();
    await writer.remember({
      type: "note",
      content: "关于明天看书的公开备忘录",
      metadata: {
        kotana: { subjectType: "owner", subjectId: "owner", privacy: "public" },
      },
    });
    const sent = embedSpy.mock.calls.flatMap((call) => call[0].inputs);
    expect(sent.some((text) => text.includes("私人日记草稿"))).toBe(false);

    // 同主体同主题键，未核实信息与已确认结论冲突 → 双边保留并标 disputed。
    const disputeRes = await writer.remember({
      type: "preference",
      content: "听说最近改喜欢林俊杰",
      topicKey: "music.favorite",
      metadata: {
        kotana: { subjectType: "owner", subjectId: "owner", verification: "unverified" },
      },
    });
    expect(disputeRes.action).toBe("disputed");
    expect(disputeRes.disputedMemoryIds).toEqual([ownerRes.memory.id]);

    const oldAfter = await service.get(ownerRes.memory.id);
    expect(oldAfter?.status).toBe("active");
    expect((oldAfter?.metadata?.["kotana"] as Record<string, unknown>)?.["verification"]).toBe("disputed");
    expect((disputeRes.memory.metadata?.["kotana"] as Record<string, unknown>)?.["verification"]).toBe("disputed");
  });
});
