import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileInboundLedger } from "../../../src/adapters/persistence/file-inbound-ledger.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

async function createTemporaryDataDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "kotana-inbound-ledger-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("FileInboundLedger", () => {
  it("第一次见到返回 true，重复投递返回 false", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const ledger = new FileInboundLedger({ dataDir });

    await expect(ledger.remember("bilibili", "msg-1")).resolves.toBe(true);
    await expect(ledger.remember("bilibili", "msg-1")).resolves.toBe(false);
    await expect(ledger.has("bilibili", "msg-1")).resolves.toBe(true);
  });

  it("不同渠道的同名消息互不影响", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const ledger = new FileInboundLedger({ dataDir });

    await expect(ledger.remember("bilibili", "42")).resolves.toBe(true);
    await expect(ledger.remember("qq", "42")).resolves.toBe(true);
  });

  it("重启后仍然记得处理过的消息", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const first = new FileInboundLedger({ dataDir });
    await first.remember("bilibili", "msg-9");

    const second = new FileInboundLedger({ dataDir });
    await expect(second.remember("bilibili", "msg-9")).resolves.toBe(false);
  });

  it("prune 只删除超过保留期的记录", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const ledger = new FileInboundLedger({ dataDir });
    await ledger.remember("bilibili", "old", "2026-01-01T00:00:00.000Z");
    await ledger.remember("bilibili", "fresh", "2026-11-23T00:00:00.000Z");

    const removed = await ledger.prune(60 * 60 * 1000, new Date("2026-11-23T00:00:10.000Z"));

    expect(removed).toBe(1);
    await expect(ledger.has("bilibili", "old")).resolves.toBe(false);
    await expect(ledger.has("bilibili", "fresh")).resolves.toBe(true);
  });

  it("渠道名里的特殊字符会被替换成安全文件名", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const ledger = new FileInboundLedger({ dataDir });

    await expect(ledger.remember("bilibili/live:123", "x")).resolves.toBe(true);
    const reloaded = new FileInboundLedger({ dataDir });
    await expect(reloaded.remember("bilibili/live:123", "x")).resolves.toBe(false);
  });
});
