import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileMemoryStore } from "../../../src/adapters/persistence/file-memory-store.js";
import { archiveMemory, createMemory } from "../../../src/domain/memory.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function createTemporaryDataDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "persistent-memory-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("FileMemoryStore", () => {
  it("支持创建、读取、更新和重启后恢复记忆", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileMemoryStore({ dataDir });
    const memory = createMemory({
      id: "memory-001",
      type: "fact",
      content: "用户常住上海",
      tags: ["用户", "地点"],
      createdAt: "2026-11-20T04:00:00.000Z",
    });

    await store.create(memory);
    await expect(new FileMemoryStore({ dataDir }).get(memory.id)).resolves.toEqual(
      memory,
    );

    const archived = archiveMemory(memory, "2026-11-20T05:00:00.000Z");
    await store.save(archived);
    await expect(store.get(memory.id)).resolves.toEqual(archived);
  });

  it("按 active 状态和内容执行确定性搜索", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileMemoryStore({ dataDir });
    const matching = createMemory({
      id: "memory-002",
      content: "用户喜欢喝茶",
      tags: ["饮食"],
      createdAt: "2026-11-20T04:00:00.000Z",
    });
    const archived = archiveMemory(
      createMemory({
        id: "memory-003",
        content: "用户曾经喜欢喝茶",
        createdAt: "2026-11-20T04:00:00.000Z",
      }),
      "2026-11-20T05:00:00.000Z",
    );

    await store.create(matching);
    await store.create(archived);

    await expect(
      store.search("用户喜欢喝茶", { status: "active", limit: 5 }),
    ).resolves.toEqual([matching]);
    await expect(store.list({ status: "archived" })).resolves.toEqual([archived]);
  });

  it("使用带版本的原始记忆文件格式", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const memory = createMemory({
      id: "memory-004",
      content: "原始记忆",
      createdAt: "2026-11-20T04:00:00.000Z",
    });
    const store = new FileMemoryStore({ dataDir });

    await store.create(memory);

    const content = await readFile(
      join(dataDir, "memories", "memory-004.json"),
      "utf8",
    );
    expect(JSON.parse(content)).toEqual({
      schemaVersion: 1,
      type: "memory",
      memory,
    });
  });

  it("真正删除记忆文件，重复删除返回 false", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileMemoryStore({ dataDir });
    const memory = createMemory({
      id: "memory-delete-001",
      content: "待删除的记忆",
      createdAt: "2026-11-20T04:00:00.000Z",
    });
    await store.create(memory);

    await expect(store.delete(memory.id)).resolves.toBe(true);
    await expect(store.get(memory.id)).resolves.toBeNull();
    await expect(store.delete(memory.id)).resolves.toBe(false);
  });

  it("按来源会话类型筛选记忆", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileMemoryStore({ dataDir });
    const companion = createMemory({
      id: "memory-filter-001",
      content: "喜欢雨天",
      source: "qq",
      sessionKind: "companion",
      createdAt: "2026-11-20T04:00:00.000Z",
    });
    await store.create(companion);
    await store.create(
      createMemory({
        id: "memory-filter-002",
        content: "整理周报",
        source: "collector",
        sessionKind: "standard",
        createdAt: "2026-11-20T05:00:00.000Z",
      }),
    );

    await expect(
      store.list({ source: "qq", sessionKind: "companion" }),
    ).resolves.toEqual([companion]);
  });

  it("发现损坏的 JSON 文件时抛出错误", async () => {    const dataDir = await createTemporaryDataDirectory();
    const memoriesDir = join(dataDir, "memories");
    await mkdir(memoriesDir, { recursive: true });
    await writeFile(join(memoriesDir, "broken.json"), "不是 JSON", "utf8");

    await expect(new FileMemoryStore({ dataDir }).list()).rejects.toThrow(
      "记忆文件不是有效 JSON",
    );
  });

  it("dataDir 为空时拒绝创建", () => {
    expect(() => new FileMemoryStore({ dataDir: "   " })).toThrow(
      "dataDir 不能为空",
    );
  });

  it("重复 list 命中快照且能感知外部修改或删除", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileMemoryStore({ dataDir });
    const mem = createMemory({
      id: "memory-cache-001",
      content: "初始内容",
      createdAt: "2026-11-20T04:00:00.000Z",
    });

    await store.create(mem);
    await expect(store.list()).resolves.toEqual([mem]);
    await expect(store.list()).resolves.toEqual([mem]);

    // 外部直接覆盖为损坏内容后，list 必须能感知并报错，不返回旧快照。
    const filePath = join(dataDir, "memories", "memory-cache-001.json");
    await writeFile(filePath, "损坏的外部写入", "utf8");
    await expect(store.list()).rejects.toThrow("记忆文件不是有效 JSON");
  });

  it("支持持久化演化链/过期字段、无损读取旧 schemaVersion 1 文件与按主题键/过期筛选", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const memoriesDir = join(dataDir, "memories");
    await mkdir(memoriesDir, { recursive: true });

    // 写入一份不含阶段 2 新字段的旧格式文件
    await writeFile(
      join(memoriesDir, "legacy-001.json"),
      JSON.stringify({
        schemaVersion: 1,
        type: "memory",
        memory: {
          id: "legacy-001",
          type: "fact",
          content: "旧格式记忆",
          status: "active",
          metadata: { key: "legacy.topic" },
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
        },
      }),
      "utf8",
    );

    const store = new FileMemoryStore({ dataDir });
    const modern = createMemory({
      id: "modern-001",
      type: "event",
      content: "带过期时间的临时记忆",
      topicKey: "temp.task",
      supersedes: "legacy-001",
      expiresAt: "2026-11-02T00:00:00.000Z",
      createdAt: "2026-11-01T00:00:00.000Z",
    });
    await store.create(modern);

    await expect(store.list({ topicKey: "legacy.topic" })).resolves.toMatchObject([
      { id: "legacy-001" },
    ]);
    await expect(store.list({ topicKey: "temp.task" })).resolves.toEqual([modern]);
    await expect(
      store.list({ includeExpired: false, now: "2026-11-03T00:00:00.000Z" }),
    ).resolves.toMatchObject([{ id: "legacy-001" }]);
  });

  it("runExclusive 支持可重入内部读写并串行阻塞外部并发操作", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileMemoryStore({ dataDir });
    const order: string[] = [];

    const first = store.runExclusive(async () => {
      order.push("tx1:start");
      await store.create(
        createMemory({
          id: "tx-1",
          content: "事务一",
          createdAt: "2026-11-20T04:00:00.000Z",
        }),
      );
      const listed = await store.list();
      expect(listed).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 15));
      order.push("tx1:end");
    });

    const second = store.runExclusive(async () => {
      order.push("tx2:start");
      await store.create(
        createMemory({
          id: "tx-2",
          content: "事务二",
          createdAt: "2026-11-20T04:01:00.000Z",
        }),
      );
      order.push("tx2:end");
    });

    await Promise.all([first, second]);
    expect(order).toEqual(["tx1:start", "tx1:end", "tx2:start", "tx2:end"]);
  });
});
