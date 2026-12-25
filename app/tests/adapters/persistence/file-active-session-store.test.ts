import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileActiveSessionStore } from "../../../src/adapters/persistence/file-active-session-store.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

/** 创建临时数据目录。 */
async function makeDataDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "kotana-active-session-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("FileActiveSessionStore", () => {
  it("没有指针文件时返回 null", async () => {
    const store = new FileActiveSessionStore({ dataDir: await makeDataDir() });

    await expect(store.read()).resolves.toBeNull();
  });

  it("写入后可以读回活动会话 ID", async () => {
    const store = new FileActiveSessionStore({ dataDir: await makeDataDir() });

    await store.write("session-1");

    await expect(store.read()).resolves.toBe("session-1");
  });

  it("写入 null 会清除指针", async () => {
    const store = new FileActiveSessionStore({ dataDir: await makeDataDir() });
    await store.write("session-1");

    await store.write(null);

    await expect(store.read()).resolves.toBeNull();
  });

  it("指针文件损坏时抛出可读错误", async () => {
    const dataDir = await makeDataDir();
    const store = new FileActiveSessionStore({ dataDir });
    await store.write("session-1");
    await writeFile(join(dataDir, "sessions", "active.json"), "{ 不是 JSON", "utf8");

    await expect(store.read()).rejects.toThrow("活动会话指针不是有效 JSON");
  });
});
