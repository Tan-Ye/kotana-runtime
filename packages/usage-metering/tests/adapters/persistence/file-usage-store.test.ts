import { describe, expect, it } from "vitest";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileUsageStore } from "../../../src/adapters/persistence/file-usage-store.js";
import {
  createModelCallUsageRecord,
  type UsageRecord,
} from "../../../src/domain/usage.js";
import { UsageStoreError } from "../../../src/ports/usage-store.js";

async function makeDataDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "usage-metering-"));
}

function record(at: string): UsageRecord {
  return createModelCallUsageRecord({
    id: `call-${at}`,
    at,
    provider: "deepseek",
    model: "deepseek-chat",
    channel: "qq",
    durationMs: 1,
    usage: { inputTokens: 1, outputTokens: 2 },
  });
}

describe("FileUsageStore", () => {
  it("按本地日期分文件写入并读取", async () => {
    const dataDir = await makeDataDir();
    const store = new FileUsageStore({ dataDir });
    const first = record("2026-12-08T02:00:00.000Z");
    const second = record("2026-12-09T02:00:00.000Z");

    await store.append(first);
    await store.append(second);

    const files = (await readdir(join(dataDir, "usage"))).sort();
    expect(files).toEqual([
      "usage-2026-12-08.jsonl",
      "usage-2026-12-09.jsonl",
    ]);

    const records = await store.list({
      from: new Date(2026, 11, 8),
      to: new Date(2026, 11, 9, 23, 59),
    });
    expect(records.map((item) => item.id)).toEqual([first.id, second.id]);
    await expect(store.availableDates()).resolves.toEqual([
      "2026-12-08",
      "2026-12-09",
    ]);
  });

  it("损坏行明确报错，不静默跳过", async () => {
    const dataDir = await makeDataDir();
    const store = new FileUsageStore({ dataDir });
    await store.append(record("2026-12-09T02:00:00.000Z"));
    await writeFile(
      join(dataDir, "usage", "usage-2026-12-09.jsonl"),
      "{broken\n",
      "utf8",
    );

    await expect(
      store.list({
        from: new Date(2026, 11, 9),
        to: new Date(2026, 11, 9, 23, 59),
      }),
    ).rejects.toBeInstanceOf(UsageStoreError);
  });

  it("滚动清理只删除保留期之外的整日文件", async () => {
    const dataDir = await makeDataDir();
    const store = new FileUsageStore({ dataDir });

    await store.append(record("2026-12-01T02:00:00.000Z"));
    await store.append(record("2026-12-09T02:00:00.000Z"));

    const removed = await store.cleanup(3, new Date(2026, 11, 9, 12));

    expect(removed).toBe(1);
    await expect(store.availableDates()).resolves.toEqual(["2026-12-09"]);
  });
});
