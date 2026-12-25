import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileEmbeddingCache } from "../../src/adapters/persistence/file-embedding-cache.js";
import { EmbeddingMemoryRanker } from "../../src/application/embedding-memory-ranker.js";
import { createMemory, updateMemory } from "../../src/domain/memory.js";
import type { EmbeddingCache } from "../../src/ports/embedding-cache.js";
import type {
  EmbeddingProvider,
  EmbeddingRequest,
} from "../../src/ports/embedding-provider.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** 用固定向量表代替远程嵌入服务。 */
class FakeEmbedding implements EmbeddingProvider {
  readonly name = "fake";
  readonly calls: (readonly string[])[] = [];
  fail = false;

  private readonly vectors: Record<string, readonly number[]>;

  constructor(vectors: Record<string, readonly number[]>) {
    this.vectors = vectors;
  }

  async embed(request: EmbeddingRequest): Promise<readonly (readonly number[])[]> {
    if (this.fail) {
      throw new Error("嵌入服务不可用");
    }

    this.calls.push(request.inputs);

    return request.inputs.map((text) => this.vectors[text] ?? [0, 1, 0]);
  }
}

describe("EmbeddingMemoryRanker", () => {
  /** 构造一条固定时间的记忆。 */
  function memory(content: string, createdAt = "2026-11-01T00:00:00.000Z") {
    return createMemory({ content, createdAt });
  }

  it("语义相近的记忆排在前面", async () => {
    const log = memory("用户喜欢把开发日志整理成周报");
    const coffee = memory("用户早餐喝手冲咖啡");
    const embedding = new FakeEmbedding({
      帮我整理这周的开发日志: [1, 0, 0],
      "用户喜欢把开发日志整理成周报": [1, 0, 0],
      "用户早餐喝手冲咖啡": [0, 1, 0],
    });
    const ranker = new EmbeddingMemoryRanker({ embedding });

    const ranked = await ranker.rank([coffee, log], {
      text: "帮我整理这周的开发日志",
    });

    expect(ranked[0]?.memory.id).toBe(log.id);
    expect(ranked[0]?.score).toBe(1);
    expect(ranked[1]?.score).toBe(0);
  });

  it("低于相关度下限的记忆记 0 分", async () => {
    const partial = memory("开发日志");
    const embedding = new FakeEmbedding({
      开发日志: [0.5, 0.86, 0],
      "整理这周的开发日志": [1, 0, 0],
    });
    const ranker = new EmbeddingMemoryRanker({ embedding, minScore: 0.9 });

    const ranked = await ranker.rank([partial], { text: "整理这周的开发日志" });

    expect(ranked[0]?.score).toBe(0);
  });

  it("空查询不调用嵌入服务", async () => {
    const embedding = new FakeEmbedding({});
    const ranker = new EmbeddingMemoryRanker({ embedding });
    const older = memory("旧记忆", "2026-11-01T00:00:00.000Z");
    const newer = memory("新记忆", "2026-11-10T00:00:00.000Z");

    const ranked = await ranker.rank([older, newer], {});

    expect(embedding.calls).toHaveLength(0);
    expect(ranked.map((entry) => entry.memory.id)).toEqual([newer.id, older.id]);
  });

  it("记忆向量会被缓存，第二次只嵌入查询文本", async () => {
    const embedding = new FakeEmbedding({
      日志: [1, 0, 0],
      开发日志: [1, 0, 0],
    });
    const ranker = new EmbeddingMemoryRanker({ embedding });
    const items = [memory("开发日志")];

    await ranker.rank(items, { text: "日志" });
    await ranker.rank(items, { text: "日志" });

    expect(embedding.calls).toHaveLength(2);
    expect(embedding.calls[0]).toHaveLength(2);
    expect(embedding.calls[1]).toEqual(["日志"]);
  });

  it("嵌入失败会抛错，由上层决定是否降级", async () => {
    const embedding = new FakeEmbedding({});
    embedding.fail = true;
    const ranker = new EmbeddingMemoryRanker({ embedding });

    await expect(
      ranker.rank([memory("开发日志")], { text: "日志" }),
    ).rejects.toThrow("嵌入服务不可用");
  });

  it("注入 FileEmbeddingCache 后重启重建实例也能复用持久化向量", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "persistent-memory-ranker-"));
    tempDirs.push(dataDir);

    const item = memory("开发日志");
    const embedding1 = new FakeEmbedding({
      日志: [1, 0, 0],
      开发日志: [1, 0, 0],
    });
    const ranker1 = new EmbeddingMemoryRanker({
      embedding: embedding1,
      cache: new FileEmbeddingCache({ dataDir }),
    });

    await ranker1.rank([item], { text: "日志" });
    expect(embedding1.calls[0]).toEqual(["日志", "开发日志"]);

    // 模拟进程重启：新建 ranker 与 cache 实例，只应嵌入查询文本。
    const embedding2 = new FakeEmbedding({
      日志: [1, 0, 0],
    });
    const ranker2 = new EmbeddingMemoryRanker({
      embedding: embedding2,
      cache: new FileEmbeddingCache({ dataDir }),
    });

    const ranked = await ranker2.rank([item], { text: "日志" });
    expect(embedding2.calls).toEqual([["日志"]]);
    expect(ranked[0]?.score).toBe(1);
  });

  it("记忆内容变更后自动使持久化向量失效并重新计算", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "persistent-memory-ranker-"));
    tempDirs.push(dataDir);

    const original = memory("开发日志");
    const edited = updateMemory(original, {
      content: "手冲咖啡",
      updatedAt: "2026-11-02T00:00:00.000Z",
    });

    const embedding = new FakeEmbedding({
      日志: [1, 0, 0],
      开发日志: [1, 0, 0],
      手冲咖啡: [0, 1, 0],
    });

    const ranker1 = new EmbeddingMemoryRanker({
      embedding,
      cache: new FileEmbeddingCache({ dataDir }),
    });
    await ranker1.rank([original], { text: "日志" });

    const ranker2 = new EmbeddingMemoryRanker({
      embedding,
      cache: new FileEmbeddingCache({ dataDir }),
    });
    const ranked = await ranker2.rank([edited], { text: "日志" });

    expect(embedding.calls[1]).toEqual(["日志", "手冲咖啡"]);
    expect(ranked[0]?.score).toBe(0);
  });

  it("派生缓存读写失败不阻断正常检索", async () => {
    const brokenCache: EmbeddingCache = {
      async getMany() {
        throw new Error("磁盘读取失败");
      },
      async setMany() {
        throw new Error("磁盘写入失败");
      },
    };
    const embedding = new FakeEmbedding({
      日志: [1, 0, 0],
      开发日志: [1, 0, 0],
    });
    const ranker = new EmbeddingMemoryRanker({
      embedding,
      cache: brokenCache,
    });

    const ranked = await ranker.rank([memory("开发日志")], { text: "日志" });
    expect(ranked[0]?.score).toBe(1);
  });

  it("redactBeforeEmbed 在外发嵌入前脱敏查询与记忆正文，并在规则变化时使缓存失效", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "embedding-ranker-redact-"));
    tempDirs.push(dataDir);
    const embedding = new FakeEmbedding({
      "查询 [KEY]": [1, 0, 0],
      "记录 [KEY]": [1, 0, 0],
      "查询 ***": [1, 0, 0],
      "记录 ***": [1, 0, 0],
    });
    const secretMemory = memory("记录 sk-secret-123", "secret-1");

    const ranker1 = new EmbeddingMemoryRanker({
      embedding,
      cache: new FileEmbeddingCache({ dataDir }),
      redactBeforeEmbed: (text) => text.replace(/sk-[a-z0-9-]+/gi, "[KEY]"),
    });
    const first = await ranker1.rank([secretMemory], {
      text: "查询 sk-secret-123",
    });

    expect(embedding.calls[0]).toEqual(["查询 [KEY]", "记录 [KEY]"]);
    expect(first[0]?.score).toBe(1);

    // 更换脱敏规则后，contentHash 随之变化，强制重算而不是误用旧缓存
    const ranker2 = new EmbeddingMemoryRanker({
      embedding,
      cache: new FileEmbeddingCache({ dataDir }),
      redactBeforeEmbed: (text) => text.replace(/sk-[a-z0-9-]+/gi, "***"),
    });
    await ranker2.rank([secretMemory], { text: "查询 sk-secret-123" });
    expect(embedding.calls[1]).toEqual(["查询 ***", "记录 ***"]);
  });
});
