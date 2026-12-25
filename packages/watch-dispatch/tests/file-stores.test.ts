import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileWatchRecordStore } from "../src/adapters/persistence/file-watch-record-store.js";
import { FileWatchSettingsStore } from "../src/adapters/persistence/file-watch-settings-store.js";
import { FileWatchStateStore } from "../src/adapters/persistence/file-watch-state-store.js";
import type { WatchTriggerRecord } from "../src/domain/watch-record.js";

const temporaryDirectories: string[] = [];

/** 建一个临时数据目录。 */
async function makeDataDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "watch-dispatch-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

/** 构造一条触发记录。 */
function makeRecord(
  overrides: Partial<WatchTriggerRecord> = {},
): WatchTriggerRecord {
  return {
    schemaVersion: 1,
    id: "watch-1",
    at: "2026-12-09T00:00:00.000Z",
    updatedAt: "2026-12-09T00:00:00.000Z",
    status: "triggered",
    ruleId: "rule-1",
    ruleName: "会议记录整理",
    directory: "D:\\meetings",
    fileName: "周会.md",
    filePath: "D:\\meetings\\周会.md",
    fingerprint: "abc",
    taskText: "整理 周会.md",
    ...overrides,
  };
}

describe("FileWatchRecordStore", () => {
  it("同一 ID 的后续快照覆盖先写，重启后仍可读到终态", async () => {
    const dataDir = await makeDataDir();
    const store = new FileWatchRecordStore({ dataDir });
    await store.append(makeRecord());
    await store.append(
      makeRecord({
        status: "completed",
        updatedAt: "2026-12-09T00:00:05.000Z",
        dispatchId: "dispatch-1",
        agentName: "dsh",
      }),
    );

    const reopened = new FileWatchRecordStore({ dataDir });
    const records = await reopened.list(10);

    expect(records).toHaveLength(1);
    expect(records[0]?.status).toBe("completed");
    expect(records[0]?.dispatchId).toBe("dispatch-1");
    expect(records[0]?.agentName).toBe("dsh");
  });

  it("坏行明确报错，不伪装成空记录", async () => {
    const dataDir = await makeDataDir();
    const store = new FileWatchRecordStore({ dataDir });
    await store.append(makeRecord());
    await appendFile(join(dataDir, "watch", "records.jsonl"), "{bad json}\n", "utf8");

    await expect(store.list()).rejects.toThrow(/JSON 无效/u);
  });
});

describe("FileWatchSettingsStore / FileWatchStateStore", () => {
  it("文件不存在时默认关闭，保存后可读回", async () => {
    const dataDir = await makeDataDir();
    const settingsStore = new FileWatchSettingsStore({ dataDir });

    expect((await settingsStore.load()).enabled).toBe(false);

    await settingsStore.save({
      enabled: true,
      rules: [
        {
          id: "rule-1",
          name: "会议记录",
          directory: "D:\\meetings",
          pattern: "*.md",
          promptTemplate: "整理 {{fileName}}",
          enabled: true,
        },
      ],
    });

    const loaded = await settingsStore.load();
    expect(loaded.enabled).toBe(true);
    expect(loaded.rules[0]?.pattern).toBe("*.md");
    expect(JSON.parse(await readFile(join(dataDir, "watch.json"), "utf8")).type).toBe(
      "watch",
    );
  });

  it("指纹状态落盘并可在新实例读回", async () => {
    const dataDir = await makeDataDir();
    const store = new FileWatchStateStore({ dataDir });
    await store.markProcessed("fp-1", "2026-12-09T00:00:00.000Z");
    await store.markProcessed("fp-2", "2026-12-09T00:00:01.000Z");

    const reopened = new FileWatchStateStore({ dataDir });
    const state = await reopened.load();

    expect(state.processed["fp-1"]).toBe("2026-12-09T00:00:00.000Z");
    expect(state.processed["fp-2"]).toBe("2026-12-09T00:00:01.000Z");
  });
});
