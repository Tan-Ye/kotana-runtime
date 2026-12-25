import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileEmbeddingCache } from "../../../src/adapters/persistence/file-embedding-cache.js";
import { FileMemoryStore } from "../../../src/adapters/persistence/file-memory-store.js";
import { createMemory } from "../../../src/domain/memory.js";
import type { EmbeddingCacheEntry } from "../../../src/ports/embedding-cache.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function createTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "persistent-memory-cache-"));
  temporaryDirectories.push(directory);
  return directory;
}

function makeEntry(
  overrides: Partial<EmbeddingCacheEntry> = {},
): EmbeddingCacheEntry {
  return {
    contentHash: "hash-001",
    model: "siliconflow:BAAI/bge-m3",
    dimension: 3,
    vector: [1, 0, 0],
    updatedAt: "2026-12-24T00:00:00.000Z",
    ...overrides,
  };
}

describe("FileEmbeddingCache", () => {
  it("支持持久化写入并在新实例重启后读取命中", async () => {
    const dataDir = await createTempDir();
    const entry = makeEntry();
    const writer = new FileEmbeddingCache({ dataDir });

    await writer.setMany(new Map([["mem-1", entry]]));

    const reader = new FileEmbeddingCache({ dataDir });
    const loaded = await reader.getMany(["mem-1", "mem-missing"]);

    expect(loaded.size).toBe(1);
    expect(loaded.get("mem-1")).toEqual(entry);
  });

  it("缓存文件损坏时不阻断检索，自动丢弃并在下次写入时覆盖修复", async () => {
    const dataDir = await createTempDir();
    const cacheDir = join(dataDir, "memories", ".cache");
    await mkdir(cacheDir, { recursive: true });
    await writeFile(join(cacheDir, "embeddings.json"), "{坏JSON", "utf8");

    const reasons: string[] = [];
    const cache = new FileEmbeddingCache({
      dataDir,
      onCorrupted: (reason) => reasons.push(reason),
    });

    const loaded = await cache.getMany(["mem-1"]);
    expect(loaded.size).toBe(0);
    expect(reasons).toHaveLength(1);

    const fresh = makeEntry({ contentHash: "hash-fresh" });
    await cache.setMany(new Map([["mem-1", fresh]]));

    const reloaded = await new FileEmbeddingCache({ dataDir }).getMany(["mem-1"]);
    expect(reloaded.get("mem-1")).toEqual(fresh);
  });

  it("超出 maxEntries 时按 updatedAt 淘汰最旧条目", async () => {
    const dataDir = await createTempDir();
    const cache = new FileEmbeddingCache({ dataDir, maxEntries: 2 });

    await cache.setMany(
      new Map([
        ["old", makeEntry({ updatedAt: "2026-12-01T00:00:00.000Z" })],
        ["mid", makeEntry({ updatedAt: "2026-12-10T00:00:00.000Z" })],
        ["new", makeEntry({ updatedAt: "2026-12-20T00:00:00.000Z" })],
      ]),
    );

    const reloaded = await new FileEmbeddingCache({ dataDir }).getMany([
      "old",
      "mid",
      "new",
    ]);
    expect(reloaded.has("old")).toBe(false);
    expect(reloaded.has("mid")).toBe(true);
    expect(reloaded.has("new")).toBe(true);
  });

  it("缓存文件落在 .cache 子目录，不影响 FileMemoryStore 列出原始记忆", async () => {
    const dataDir = await createTempDir();
    const store = new FileMemoryStore({ dataDir });
    const cache = new FileEmbeddingCache({ dataDir });
    const mem = createMemory({
      id: "mem-1",
      content: "用户常住上海",
      createdAt: "2026-12-24T00:00:00.000Z",
    });

    await store.create(mem);
    await cache.setMany(new Map([["mem-1", makeEntry()]]));

    await expect(store.list()).resolves.toEqual([mem]);
  });

  it("拒绝空 dataDir 或非法 maxEntries", () => {
    expect(() => new FileEmbeddingCache({ dataDir: "  " })).toThrow(
      "dataDir 不能为空",
    );
    expect(
      () => new FileEmbeddingCache({ dataDir: "D:/tmp", maxEntries: 0 }),
    ).toThrow("maxEntries 必须是正整数");
  });
});
