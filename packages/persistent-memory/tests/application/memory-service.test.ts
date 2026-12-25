import { describe, expect, it } from "vitest";
import { MemoryService } from "../../src/application/memory-service.js";
import { createMemory, type Memory } from "../../src/domain/memory.js";
import type { MemoryStore } from "../../src/ports/memory-store.js";

class InMemoryMemoryStore implements MemoryStore {
  readonly memories = new Map<string, Memory>();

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
    this.memories.set(memory.id, memory);
  }

  async list(): Promise<readonly Memory[]> {
    return [...this.memories.values()];
  }

  async delete(memoryId: string): Promise<boolean> {
    return this.memories.delete(memoryId);
  }

  async search(): Promise<readonly Memory[]> {
    return [...this.memories.values()];
  }
}

describe("MemoryService", () => {
  it("使用领域函数创建并持久化记忆", async () => {
    const store = new InMemoryMemoryStore();
    const service = new MemoryService({
      memoryStore: store,
      now: () => "2026-11-21T04:00:00.000Z",
    });

    const memory = await service.create({
      id: "memory-service-001",
      type: "fact",
      content: "  用户常住上海  ",
    });

    expect(memory).toMatchObject({
      id: "memory-service-001",
      content: "用户常住上海",
      createdAt: "2026-11-21T04:00:00.000Z",
      updatedAt: "2026-11-21T04:00:00.000Z",
    });
    await expect(service.get(memory.id)).resolves.toEqual(memory);
  });

  it("更新和归档记忆时使用统一时间并保存结果", async () => {
    const store = new InMemoryMemoryStore();
    const service = new MemoryService({
      memoryStore: store,
      now: () => "2026-11-21T05:00:00.000Z",
    });
    await service.create({
      id: "memory-service-002",
      content: "原始内容",
      createdAt: "2026-11-21T04:00:00.000Z",
    });

    const updated = await service.update("memory-service-002", {
      content: "更新后的内容",
    });
    const archived = await service.archive("memory-service-002");

    expect(updated.content).toBe("更新后的内容");
    expect(updated.updatedAt).toBe("2026-11-21T05:00:00.000Z");
    expect(archived.status).toBe("archived");
    expect(archived.updatedAt).toBe("2026-11-21T05:00:00.000Z");
    await expect(service.get("memory-service-002")).resolves.toEqual(archived);
  });

  it("对不存在的记忆返回明确错误", async () => {
    const service = new MemoryService({
      memoryStore: new InMemoryMemoryStore(),
    });

    await expect(service.update("missing-memory", { content: "新内容" })).rejects.toThrow(
      "记忆不存在：missing-memory",
    );
    await expect(service.archive("missing-memory")).rejects.toThrow(
      "记忆不存在：missing-memory",
    );
  });

  it("归档已归档记忆时不重复写入", async () => {
    const store = new InMemoryMemoryStore();
    const service = new MemoryService({ memoryStore: store });
    const memory = createMemory({
      id: "memory-service-003",
      content: "已归档记忆",
      status: "archived",
      createdAt: "2026-11-21T04:00:00.000Z",
    });
    await store.create(memory);

    await expect(service.archive(memory.id)).resolves.toEqual(memory);
  });

  it("真正删除记忆，重复删除返回 false", async () => {
    const store = new InMemoryMemoryStore();
    const service = new MemoryService({ memoryStore: store });
    await service.create({ id: "memory-service-004", content: "待删除" });

    await expect(service.delete("memory-service-004")).resolves.toBe(true);
    await expect(service.get("memory-service-004")).resolves.toBeNull();
    await expect(service.delete("memory-service-004")).resolves.toBe(false);
    await expect(service.delete("   ")).rejects.toThrow("记忆 ID 不能为空");
  });

  it("导出全部记忆为带版本号的 JSON 文本", async () => {
    const store = new InMemoryMemoryStore();
    const service = new MemoryService({
      memoryStore: store,
      now: () => "2026-11-21T06:00:00.000Z",
    });
    await service.create({
      id: "memory-service-005",
      type: "fact",
      content: "用户常住上海",
      source: "cli",
    });

    const exported = JSON.parse(await service.exportAll());

    expect(exported).toMatchObject({
      schemaVersion: 1,
      exportedAt: "2026-11-21T06:00:00.000Z",
      count: 1,
    });
    expect(exported.memories[0]).toMatchObject({
      id: "memory-service-005",
      source: "cli",
      content: "用户常住上海",
    });
  });

  it("archiveExpired 批量归档已过期的 active 记忆并跳过长期与未过期记忆", async () => {
    const store = new InMemoryMemoryStore();
    const service = new MemoryService({
      memoryStore: store,
      now: () => "2026-12-10T00:00:00.000Z",
    });

    await service.create({
      id: "expired-1",
      content: "昨天的临时状态",
      expiresAt: "2026-12-09T23:59:59.000Z",
    });
    await service.create({
      id: "valid-1",
      content: "明天的临时状态",
      expiresAt: "2026-12-11T00:00:00.000Z",
    });
    await service.create({
      id: "permanent-1",
      content: "长期偏好",
    });

    const result = await service.archiveExpired();

    expect(result.count).toBe(1);
    expect(result.archivedIds).toEqual(["expired-1"]);
    await expect(service.get("expired-1")).resolves.toMatchObject({
      status: "archived",
    });
    await expect(service.get("valid-1")).resolves.toMatchObject({
      status: "active",
    });
    await expect(service.get("permanent-1")).resolves.toMatchObject({
      status: "active",
    });
  });

  it("getEvolutionChain 按从旧到新追溯替代链并防止环路死循环", async () => {
    const store = new InMemoryMemoryStore();
    const service = new MemoryService({ memoryStore: store });

    await service.create({
      id: "v1",
      content: "第一版",
      status: "archived",
      supersededBy: "v2",
    });
    await service.create({
      id: "v2",
      content: "第二版",
      status: "archived",
      supersedes: "v1",
      supersededBy: "v3",
    });
    await service.create({
      id: "v3",
      content: "第三版",
      supersedes: "v2",
    });

    const chainFromMiddle = await service.getEvolutionChain("v2");
    expect(chainFromMiddle.map((item) => item.id)).toEqual(["v1", "v2", "v3"]);

    // 构造人为环路验证防死循环保护
    await service.create({
      id: "loop-a",
      content: "环 A",
      supersedes: "loop-b",
      supersededBy: "loop-b",
    });
    await service.create({
      id: "loop-b",
      content: "环 B",
      supersedes: "loop-a",
      supersededBy: "loop-a",
    });
    const loopChain = await service.getEvolutionChain("loop-a");
    expect(loopChain.map((item) => item.id)).toEqual(["loop-b", "loop-a"]);
  });
});
