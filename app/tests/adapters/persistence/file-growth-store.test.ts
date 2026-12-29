import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileGrowthStore } from "../../../src/adapters/persistence/file-growth-store.js";
import {
  GrowthDomainError,
  createLongTermGoal,
  createPersonalWork,
  recordInterestEngagement,
  recordVerifiedSkillExecution,
} from "../../../src/domain/growth.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("FileGrowthStore", () => {
  it("原子读写全部成长数据与 JSONL 反思/审计日志，损坏显式抛错", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-growth-store-"));
    tempDirs.push(dataDir);
    const store = new FileGrowthStore({ dataDir });
    const nowIso = "2026-12-29T10:00:00.000Z";

    const interest = recordInterestEngagement(undefined, {
      topic: "认知科学",
      evidenceId: "ev-1",
      nowIso,
    }).item;
    const goal = createLongTermGoal({
      title: "整理月度观察",
      why: "保持连续性",
      nowIso,
    });
    const work = createPersonalWork({
      title: "观察随笔",
      motivation: "整理真实经历",
      filePath: "Works/essay.md",
      bytes: 128,
      revisionSummary: "初稿",
      evidenceId: "ev-w1",
      nowIso,
    });
    const skill = recordVerifiedSkillExecution(undefined, {
      name: "本地笔记与写作",
      category: "writing",
      evidenceId: "ev-s1",
      nowIso,
    });

    await store.saveInterests([interest]);
    await store.saveGoals([goal]);
    await store.saveWorks([work]);
    await store.saveSkills([skill]);
    await store.saveSyncedActivityIds(["act-1", "act-1", "act-2"]);
    await store.appendReflection({
      schemaVersion: 1,
      id: "ref-1",
      period: "daily",
      periodKey: "2026-12-29",
      generatedAt: nowIso,
      rangeStart: "2026-12-28T10:00:00.000Z",
      rangeEnd: nowIso,
      usedApi: false,
      cognitionLevel: "L1",
      summary: "今日完成 2 项活动。",
      highlights: ["完成 1 次阅读"],
      unfinishedPlans: [],
      interestChanges: ["认知科学 -> first_contact"],
      repeatedFailureNotes: [],
      evidenceIds: ["life:activity:act-1"],
      memoryIds: [],
    });
    await store.appendAudit({
      schemaVersion: 1,
      id: "aud-1",
      at: nowIso,
      kind: "interest.transition",
      targetId: interest.id,
      summary: "初次接触认知科学",
      evidenceIds: ["ev-1"],
    });

    expect(await store.loadInterests()).toEqual([interest]);
    expect(await store.loadGoals()).toEqual([goal]);
    expect(await store.loadWorks()).toEqual([work]);
    expect(await store.loadSkills()).toEqual([skill]);
    expect(await store.loadSyncedActivityIds()).toEqual(["act-1", "act-2"]);
    expect(await store.listReflections({ period: "daily" })).toHaveLength(1);
    expect(await store.listAudits({ limit: 5 })).toHaveLength(1);

    await mkdir(join(dataDir, "growth"), { recursive: true });
    await writeFile(join(dataDir, "growth", "interests.json"), "{bad", "utf8");
    await expect(store.loadInterests()).rejects.toBeInstanceOf(GrowthDomainError);
    await expect(store.loadInterests()).rejects.toMatchObject({
      code: "STORAGE_CORRUPTED",
    });
  });
});
