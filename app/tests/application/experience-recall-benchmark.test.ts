import { describe, expect, it, vi } from "vitest";
import {
  EmbeddingMemoryRanker,
  HybridMemoryRanker,
  MemoryRetriever,
  TopicMemoryRanker,
  type EmbeddingProvider,
  type Memory,
  type MemoryStore,
} from "persistent-memory";
import { createExperienceScoreAdjuster } from "../../src/domain/experience-ranking.js";
import {
  hasExperienceMetadata,
  isLocalOnlyMemory,
  readExperienceMetadata,
} from "../../src/domain/experience.js";
import {
  BENCHMARK_NOW,
  EXPERIENCE_BENCHMARK_MEMORIES,
  EXPERIENCE_BENCHMARK_QUERIES,
} from "../fixtures/experience-benchmark-dataset.js";

class StaticMemoryStore implements MemoryStore {
  constructor(private readonly items: readonly Memory[]) {}
  async create(): Promise<void> {}
  async get(id: string): Promise<Memory | null> {
    return this.items.find((m) => m.id === id) ?? null;
  }
  async save(): Promise<void> {}
  async list(options?: { readonly status?: "active" | "archived" }): Promise<readonly Memory[]> {
    return this.items.filter(
      (m) => options?.status === undefined || m.status === options.status,
    );
  }
  async delete(): Promise<boolean> {
    return false;
  }
  async search(): Promise<readonly Memory[]> {
    return this.items;
  }
}

/** 确定性伪语义向量：按中文二元组哈希映射到 64 维单位向量。 */
function deterministicEmbed(text: string): number[] {
  const vec = new Array<number>(64).fill(0);
  const cleaned = text.toLowerCase();
  for (let i = 0; i < cleaned.length - 1; i += 1) {
    const code = (cleaned.charCodeAt(i) * 31 + cleaned.charCodeAt(i + 1)) % 64;
    vec[code] = (vec[code] ?? 0) + 1;
  }
  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  return norm > 0 ? vec.map((v) => v / norm) : vec;
}

async function evaluateRecallAt5(retriever: MemoryRetriever) {
  let totalExpected = 0;
  let totalHits = 0;
  const misses: string[] = [];

  for (const item of EXPERIENCE_BENCHMARK_QUERIES) {
    const result = await retriever.retrieve({
      text: item.query,
      limit: 5,
      excludeMemory: isLocalOnlyMemory,
    });
    const ids = result.memories.map((entry) => entry.memory.id);

    for (const forbidden of item.forbiddenIds ?? []) {
      expect(ids, `查询 ${item.id} 不应召回 ${forbidden}`).not.toContain(forbidden);
    }

    for (const expected of item.expectedIds) {
      totalExpected += 1;
      if (ids.includes(expected)) {
        totalHits += 1;
      } else {
        misses.push(`${item.id}:${expected} (got ${ids.join(",")})`);
      }
    }
  }

  return {
    recall: totalExpected === 0 ? 1 : totalHits / totalExpected,
    totalExpected,
    totalHits,
    misses,
  };
}

describe("Stage 2 标注测试集 Recall@5 与兼容/隐私验收", () => {
  it("旧记忆读取率 100%，且全部未明主体严格标为 unknown", () => {
    const legacyItems = EXPERIENCE_BENCHMARK_MEMORIES.filter(
      (memory) => !hasExperienceMetadata(memory),
    );
    expect(legacyItems.length).toBeGreaterThanOrEqual(6);

    for (const legacy of legacyItems) {
      const meta = readExperienceMetadata(legacy);
      expect(meta.isLegacy).toBe(true);
      expect(meta.subjectType).toBe("unknown");
      expect(meta.subjectId).toBe("unknown");
      expect(meta.verification).toBe("unverified");
    }
  });

  it("纯本地综合评分模式：重要事件 Recall@5 ≥ 0.90，local_only 零召回", async () => {
    const store = new StaticMemoryStore(EXPERIENCE_BENCHMARK_MEMORIES);
    const ranker = new TopicMemoryRanker({
      excludeMemory: isLocalOnlyMemory,
      scoreAdjuster: createExperienceScoreAdjuster(),
      now: () => BENCHMARK_NOW,
    });
    const retriever = new MemoryRetriever({
      memoryStore: store,
      ranker,
      excludeMemory: isLocalOnlyMemory,
      now: () => BENCHMARK_NOW,
    });

    const stats = await evaluateRecallAt5(retriever);
    expect(stats.recall, `misses: ${stats.misses.join("; ")}`).toBeGreaterThanOrEqual(0.9);
  });

  it("混合语义综合评分模式：重要事件 Recall@5 ≥ 0.90，且 local_only 外发 Embedding 次数 = 0", async () => {
    const store = new StaticMemoryStore(EXPERIENCE_BENCHMARK_MEMORIES);
    const embedSpy = vi.fn(async ({ inputs }: { readonly inputs: readonly string[] }) =>
      inputs.map((text) => deterministicEmbed(text)),
    );
    const embedding: EmbeddingProvider = {
      name: "bench-embed",
      model: "hash-64",
      embed: embedSpy,
    };
    const scoreAdjuster = createExperienceScoreAdjuster();
    const semanticRanker = new EmbeddingMemoryRanker({
      embedding,
      excludeMemory: isLocalOnlyMemory,
      minScore: 0.1,
      now: () => BENCHMARK_NOW,
    });
    const hybridRanker = new HybridMemoryRanker({
      semanticRanker,
      lexicalRanker: new TopicMemoryRanker({
        excludeMemory: isLocalOnlyMemory,
        scoreAdjuster,
        now: () => BENCHMARK_NOW,
      }),
      excludeMemory: isLocalOnlyMemory,
      scoreAdjuster,
      now: () => BENCHMARK_NOW,
    });
    const retriever = new MemoryRetriever({
      memoryStore: store,
      ranker: hybridRanker,
      excludeMemory: isLocalOnlyMemory,
      now: () => BENCHMARK_NOW,
    });

    const stats = await evaluateRecallAt5(retriever);
    expect(stats.recall, `misses: ${stats.misses.join("; ")}`).toBeGreaterThanOrEqual(0.9);

    const allSent = embedSpy.mock.calls.flatMap((call) => call[0].inputs);
    expect(allSent.some((text) => text.includes("LOCAL_SECRET_"))).toBe(false);
  });
});
