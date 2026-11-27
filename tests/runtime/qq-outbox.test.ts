import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readOutbox, startQqOutbox } from "../../src/runtime/qq-outbox.js";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kotana-outbox-"));

  tempDirs.push(dir);

  return dir;
}

function entry(id: string, text: string): string {
  return `${JSON.stringify({ id, at: "2026-11-27T18:00:00.000Z", text })}\n`;
}

async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const startedAt = Date.now();

  while (!condition() && Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("readOutbox", () => {
  it("解析完整行并跳过坏行", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "qq.jsonl");

    await writeFile(filePath, `${entry("a", "第一条")}不是 JSON\n${entry("b", "第二条")}`, "utf8");

    const entries = await readOutbox(filePath);

    expect(entries.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("文件不存在时返回空数组", async () => {
    const dir = await createTempDir();

    await expect(readOutbox(join(dir, "missing.jsonl"))).resolves.toEqual([]);
  });
});

describe("startQqOutbox", () => {
  it("把新消息推出去并记录已推送", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "qq.jsonl");
    const sent: string[] = [];

    await writeFile(filePath, entry("m1", "今天过得怎么样？"), "utf8");

    const outbox = startQqOutbox({
      filePath,
      intervalMs: 10,
      send: async (text) => {
        sent.push(text);
      },
    });

    await waitFor(() => sent.length > 0);
    outbox.stop();

    expect(sent).toEqual(["今天过得怎么样？"]);

    const sentLog = await readFile(`${filePath}.sent`, "utf8");
    expect(sentLog.trim()).toBe("m1");
  });

  it("同一消息不会被推送两次", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "qq.jsonl");
    const sent: string[] = [];

    await writeFile(filePath, entry("m1", "只发一次"), "utf8");
    await writeFile(`${filePath}.sent`, "m1\n", "utf8");

    const outbox = startQqOutbox({
      filePath,
      intervalMs: 10,
      send: async (text) => {
        sent.push(text);
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 60));
    outbox.stop();

    expect(sent).toEqual([]);
  });

  it("发送失败时不标记已推送，下一轮重试", async () => {
    const dir = await createTempDir();
    const filePath = join(dir, "qq.jsonl");
    const sent: string[] = [];
    let failOnce = true;

    await writeFile(filePath, entry("m1", "重试一次"), "utf8");

    const outbox = startQqOutbox({
      filePath,
      intervalMs: 10,
      send: async (text) => {
        if (failOnce) {
          failOnce = false;
          throw new Error("网络抖动");
        }

        sent.push(text);
      },
    });

    await waitFor(() => sent.length > 0);
    outbox.stop();

    expect(sent).toEqual(["重试一次"]);
  });
});
