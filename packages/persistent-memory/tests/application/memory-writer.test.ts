import { describe, expect, it } from "vitest";
import { MemoryService } from "../../src/application/memory-service.js";
import {
  MemoryWriteTransactionError,
  MemoryWriter,
  type MemoryWriterOptions,
} from "../../src/application/memory-writer.js";
import {
  MAX_MEMORY_CONTENT_LENGTH,
  createMemory,
  isMemoryExpired,
  type Memory,
} from "../../src/domain/memory.js";
import type { EmbeddingProvider } from "../../src/ports/embedding-provider.js";
import type { MemoryListOptions, MemoryStore } from "../../src/ports/memory-store.js";

class InMemoryMemoryStore implements MemoryStore {
  readonly memories = new Map<string, Memory>();
  failNextSaveOnId: string | undefined;
  listDelayMs = 0;

  async create(memory: Memory): Promise<void> {
    if (this.memories.has(memory.id)) {
      throw new Error(`记忆已存在：${memory.id}`);
    }
    this.memories.set(memory.id, memory);
  }

  async get(memoryId: string): Promise<Memory | null> {
    return this.memories.get(memoryId) ?? null;
  }

  async save(memory: Memory): Promise<void> {
    if (this.failNextSaveOnId === memory.id) {
      this.failNextSaveOnId = undefined;
      throw new Error(`模拟归档写入失败：${memory.id}`);
    }
    this.memories.set(memory.id, memory);
  }

  async list(options?: MemoryListOptions): Promise<readonly Memory[]> {
    if (this.listDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.listDelayMs));
    }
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

function createWriter(
  extraOptions?: Omit<MemoryWriterOptions, "memoryService">,
): {
  writer: MemoryWriter;
  service: MemoryService;
  store: InMemoryMemoryStore;
} {
  const store = new InMemoryMemoryStore();
  let tick = 0;
  const now = () => {
    const second = String(tick).padStart(2, "0");
    tick += 1;
    return `2026-12-08T08:00:${second}.000Z`;
  };
  const service = new MemoryService({
    memoryStore: store,
    now,
  });
  return {
    writer: new MemoryWriter({
      memoryService: service,
      now: () => "2026-12-08T08:00:00.000Z",
      ...extraOptions,
    }),
    service,
    store,
  };
}

describe("MemoryWriter", () => {
  it("写入候选记忆并保留来源渠道、会话类型、主题键与过期时间", async () => {
    const { writer } = createWriter();

    const result = await writer.remember({
      type: "fact",
      content: "用户常住上海",
      source: "qq",
      sessionKind: "companion",
      topicKey: "user.location",
      expiresAt: "2026-12-31T00:00:00.000Z",
    });

    expect(result.action).toBe("created");
    expect(result.memory).toMatchObject({
      type: "fact",
      content: "用户常住上海",
      source: "qq",
      sessionKind: "companion",
      topicKey: "user.location",
      expiresAt: "2026-12-31T00:00:00.000Z",
    });
  });

  it("相同分类和内容只写入一次", async () => {
    const { writer } = createWriter();
    const first = await writer.remember({
      type: "preference",
      content: "用户喜欢喝茶",
      source: "cli",
    });

    const second = await writer.remember({
      type: "preference",
      content: "  用户喜欢喝茶  ",
      source: "web",
    });

    expect(second.action).toBe("skipped");
    expect(second.memory.id).toBe(first.memory.id);
    expect(second.reason).toContain("相同内容");
  });

  it("同主题键的新结论会建立 supersedes / supersededBy 演化链并归档旧结论", async () => {
    const { writer, service } = createWriter();
    const first = await writer.remember({
      type: "fact",
      content: "用户在杭州",
      key: "user.location",
    });
    const second = await writer.remember({
      type: "fact",
      content: "用户搬到了上海",
      topicKey: "user.location",
    });

    expect(second.action).toBe("updated");
    expect(second.supersededMemoryId).toBe(first.memory.id);
    expect(second.memory).toMatchObject({
      content: "用户搬到了上海",
      topicKey: "user.location",
      supersedes: first.memory.id,
      metadata: {
        key: "user.location",
        replaces: first.memory.id,
      },
    });
    await expect(service.get(first.memory.id)).resolves.toMatchObject({
      status: "archived",
      supersededBy: second.memory.id,
    });
    await expect(service.list({ status: "active" })).resolves.toHaveLength(1);
  });

  it("同主题键内容没变化时跳过，不产生新文件", async () => {
    const { writer, service } = createWriter();
    const first = await writer.remember({
      type: "note",
      content: "明天要去医院",
      key: "schedule.medical",
    });

    const second = await writer.remember({
      type: "note",
      content: "明天要去医院",
      key: "schedule.medical",
    });

    expect(second.action).toBe("skipped");
    await expect(service.list()).resolves.toHaveLength(1);
    expect(first.memory.id).toBe(second.memory.id);
  });

  it("空内容与超长内容直接拒绝，保持单条原子短事实约束", async () => {
    const { writer } = createWriter();

    await expect(writer.remember({ content: "   " })).rejects.toThrow(
      "候选记忆内容不能为空",
    );
    await expect(
      writer.remember({ content: "a".repeat(MAX_MEMORY_CONTENT_LENGTH + 1) }),
    ).rejects.toThrow("记忆内容长度不能超过");
  });

  it("启用近似度查重时支持本地词项 skip / merge / replace 三种策略", async () => {
    // 1. skip 策略
    const skipCtx = createWriter({
      nearDuplicate: { lexicalThreshold: 0.75, strategy: "skip" },
    });
    const base = await skipCtx.writer.remember({
      type: "preference",
      content: "用户每天早上喜欢喝一杯热拿铁咖啡",
      tags: ["饮食"],
    });
    const skipped = await skipCtx.writer.remember({
      type: "preference",
      content: "用户早上喜欢喝一杯热拿铁咖啡",
      tags: ["咖啡"],
    });
    expect(skipped.action).toBe("skipped");
    expect(skipped.memory.id).toBe(base.memory.id);
    expect(skipped.similarity).toBeGreaterThanOrEqual(0.75);

    // 2. merge 策略：合并标签并刷新更新时间
    const mergeCtx = createWriter({
      nearDuplicate: { lexicalThreshold: 0.75, strategy: "merge" },
    });
    const mergeBase = await mergeCtx.writer.remember({
      type: "preference",
      content: "用户每天早上喜欢喝一杯热拿铁咖啡",
      tags: ["饮食"],
    });
    const merged = await mergeCtx.writer.remember({
      type: "preference",
      content: "用户早上喜欢喝一杯热拿铁咖啡",
      tags: ["咖啡", "饮食"],
      topicKey: "user.coffee",
    });
    expect(merged.action).toBe("merged");
    expect(merged.memory.id).toBe(mergeBase.memory.id);
    expect(merged.memory.tags).toEqual(["饮食", "咖啡"]);
    expect(merged.memory.topicKey).toBe("user.coffee");

    // 3. replace 策略：写入新记忆并归档旧记忆，建立演化链
    const replaceCtx = createWriter({
      nearDuplicate: { lexicalThreshold: 0.75, strategy: "replace" },
    });
    const oldMem = await replaceCtx.writer.remember({
      type: "preference",
      content: "用户每天早上喜欢喝一杯热拿铁咖啡",
    });
    const replaced = await replaceCtx.writer.remember({
      type: "preference",
      content: "用户早上喜欢喝一杯热拿铁咖啡",
    });
    expect(replaced.action).toBe("updated");
    expect(replaced.memory.supersedes).toBe(oldMem.memory.id);
    await expect(replaceCtx.service.get(oldMem.memory.id)).resolves.toMatchObject({
      status: "archived",
      supersededBy: replaced.memory.id,
    });
  });

  it("启用嵌入语义近似度查重时可识别字面不同但语义高度近似的记忆", async () => {
    const embedding: EmbeddingProvider = {
      name: "fake",
      model: "fake-v1",
      async embed(request) {
        // 两条文本返回几乎同向的向量，余弦相似度 > 0.99
        return request.inputs.map((_, index) =>
          index === 0 ? [1, 0.05] : [1, 0.04],
        );
      },
    };
    const { writer } = createWriter({
      nearDuplicate: {
        lexicalThreshold: 0.95,
        embedding,
        semanticThreshold: 0.88,
        strategy: "skip",
      },
    });

    const first = await writer.remember({
      type: "preference",
      content: "我不吃香菜",
    });
    const second = await writer.remember({
      type: "preference",
      content: "忌口芫荽",
    });

    expect(second.action).toBe("skipped");
    expect(second.memory.id).toBe(first.memory.id);
    expect(second.similarity).toBeGreaterThanOrEqual(0.88);
  });

  it("并发同主题键写入在排他事务锁内串行化，不产生多条 active 冲突记忆", async () => {
    const { writer, service, store } = createWriter();
    store.listDelayMs = 10;

    await Promise.all([
      writer.remember({
        type: "fact",
        content: "用户在杭州",
        topicKey: "user.location",
      }),
      writer.remember({
        type: "fact",
        content: "用户搬到了上海",
        topicKey: "user.location",
      }),
      writer.remember({
        type: "fact",
        content: "用户搬到了北京",
        topicKey: "user.location",
      }),
    ]);

    const active = await service.list({ status: "active" });
    const all = await service.list();
    expect(active).toHaveLength(1);
    expect(active[0]?.content).toBe("用户搬到了北京");
    expect(all).toHaveLength(3);

    const chain = await service.getEvolutionChain(active[0]!.id);
    expect(chain.map((item) => item.content)).toEqual([
      "用户在杭州",
      "用户搬到了上海",
      "用户搬到了北京",
    ]);
  });

  it("新建成功但归档旧记忆失败时抛出 MemoryWriteTransactionError 暴露未完成状态", async () => {
    const { writer, store } = createWriter();
    const first = await writer.remember({
      type: "fact",
      content: "用户在杭州",
      topicKey: "user.location",
    });
    store.failNextSaveOnId = first.memory.id;

    await expect(
      writer.remember({
        type: "fact",
        content: "用户搬到了上海",
        topicKey: "user.location",
      }),
    ).rejects.toMatchObject({
      name: "MemoryWriteTransactionError",
      failedArchiveIds: [first.memory.id],
    });

    // 确认错误类型可被 instanceof 识别
    try {
      store.failNextSaveOnId = first.memory.id;
      await writer.remember({
        type: "fact",
        content: "用户搬到了深圳",
        topicKey: "user.location",
      });
    } catch (error) {
      expect(error).toBeInstanceOf(MemoryWriteTransactionError);
      expect((error as MemoryWriteTransactionError).createdMemoryId).toBeTruthy();
    }
  });
});

describe("createMemory & isMemoryExpired", () => {
  it("来源渠道、会话类型、演化链与过期时间会进入领域对象", () => {
    const memory = createMemory({
      content: "测试",
      source: "collector",
      sessionKind: "standard",
      topicKey: "daily.summary",
      supersedes: "old-id",
      expiresAt: "2026-12-09T00:00:00.000Z",
      createdAt: "2026-12-08T08:00:00.000Z",
    });

    expect(memory).toMatchObject({
      source: "collector",
      sessionKind: "standard",
      topicKey: "daily.summary",
      supersedes: "old-id",
      expiresAt: "2026-12-09T00:00:00.000Z",
    });
    expect(isMemoryExpired(memory, "2026-12-08T23:59:59.000Z")).toBe(false);
    expect(isMemoryExpired(memory, "2026-12-09T00:00:00.000Z")).toBe(true);
  });
});
