import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileLifeStore } from "../../../src/adapters/persistence/file-life-store.js";
import {
  LifeDomainError,
  createDefaultLifeSettings,
  createInitialLifeState,
  createLifeGoal,
  type LifeActivityRecord,
} from "../../../src/domain/life.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kotana-life-store-"));
  tempDirs.push(dir);
  return dir;
}

describe("FileLifeStore", () => {
  it("原子读写 state、settings、goals、readingProgress 与 checkpoint", async () => {
    const dataDir = await makeTempDir();
    const store = new FileLifeStore({ dataDir });
    const nowIso = "2026-12-29T12:00:00.000Z";

    expect(await store.loadState()).toBeNull();
    expect(await store.loadSettings()).toBeNull();
    expect(await store.loadGoals()).toEqual([]);
    expect(await store.loadReadingProgress()).toEqual([]);
    expect(await store.loadCheckpoint()).toBeNull();

    const state = createInitialLifeState(nowIso);
    const settings = createDefaultLifeSettings();
    const goal = createLifeGoal({
      title: "理解信息熵",
      question: "为什么压缩极限与熵一致？",
      sourceActivityId: "act-1",
      relatedFiles: ["Books/info.md"],
      nowIso,
    });

    await store.saveState(state);
    await store.saveSettings(settings);
    await store.saveGoals([goal]);
    await store.saveReadingProgress([
      {
        relativePath: "Books/info.md",
        title: "信息论导论",
        charOffset: 1200,
        totalChars: 4000,
        completed: false,
        chunksRead: 1,
        lastReadAt: nowIso,
        lastExcerptHash: "abc123",
      },
    ]);
    await store.saveCheckpoint({
      schemaVersion: 1,
      savedAt: nowIso,
      reason: "shutdown",
      activityKind: "read_book",
      bookPath: "Books/info.md",
      charOffset: 1200,
      note: "停机保存阅读断点",
    });

    expect(await store.loadState()).toEqual(state);
    expect(await store.loadSettings()).toEqual(settings);
    expect(await store.loadGoals()).toEqual([goal]);
    expect((await store.loadReadingProgress())[0]?.charOffset).toBe(1200);
    expect((await store.loadCheckpoint())?.reason).toBe("shutdown");

    await store.clearCheckpoint();
    expect(await store.loadCheckpoint()).toBeNull();
  });

  it("支持追加式 activity-log.jsonl 与 since/limit 筛选，损坏行显式抛错", async () => {
    const dataDir = await makeTempDir();
    const store = new FileLifeStore({ dataDir });

    const r1: LifeActivityRecord = {
      schemaVersion: 1,
      id: "act-1",
      kind: "rest",
      status: "completed",
      startedAt: "2026-12-29T08:00:00.000Z",
      endedAt: "2026-12-29T08:05:00.000Z",
      summary: "短暂休息",
      reason: "精力偏低",
      usedApi: false,
      cognitionLevel: "L0",
      outputFiles: [],
      evidenceIds: ["life:activity:act-1"],
      memoryIds: [],
    };
    const r2: LifeActivityRecord = {
      ...r1,
      id: "act-2",
      endedAt: "2026-12-29T12:00:00.000Z",
      summary: "午后休息",
    };

    await store.appendActivity(r1);
    await store.appendActivity(r2);

    expect(await store.listActivities({ limit: 1 })).toEqual([r2]);
    expect(
      await store.listActivities({ since: "2026-12-29T10:00:00.000Z" }),
    ).toEqual([r2]);

    await mkdir(join(dataDir, "life"), { recursive: true });
    await writeFile(join(dataDir, "life", "state.json"), "{broken", "utf8");
    await expect(store.loadState()).rejects.toBeInstanceOf(LifeDomainError);
    await expect(store.loadState()).rejects.toMatchObject({
      code: "STORAGE_CORRUPTED",
    });

    await writeFile(
      join(dataDir, "life", "activity-log.jsonl"),
      `${JSON.stringify(r1)}\n{not-json}\n`,
      "utf8",
    );
    await expect(store.listActivities()).rejects.toMatchObject({
      code: "STORAGE_CORRUPTED",
    });
  });
});
