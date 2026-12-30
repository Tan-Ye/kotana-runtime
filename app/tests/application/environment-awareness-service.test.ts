import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileEnvironmentStore } from "../../src/adapters/persistence/file-environment-store.js";
import { EnvironmentAwarenessService } from "../../src/application/environment-awareness-service.js";
import { EnvironmentDomainError } from "../../src/domain/environment.js";
import { LocalPromptAssembler } from "../../src/application/prompt-assembler.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kotana-env-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("EnvironmentAwarenessService & FileEnvironmentStore", () => {
  it("separates owner observations from self activities and gracefully handles unreachable collector", async () => {
    const dir = await makeTempDir();
    const store = new FileEnvironmentStore({ dataDir: dir });
    const service = new EnvironmentAwarenessService({
      store,
      activityCollector: {
        status: async () => {
          throw new Error("collector offline");
        },
      },
      activityContext: {
        getDigest: async () => undefined,
        getLatestReport: async () => undefined,
      },
      lifeSnapshotReader: async () => ({
        attentionFocus: "active_autonomous_activity",
        activeActivityKind: "read_book",
        recentCompletedCount: 2,
        recentSummaries: ["阅读本地书籍第一章"],
      }),
      now: () => "2026-12-30T14:00:00",
    });

    const snap = await service.observe({ forceRefresh: true });
    expect(snap.collector.available).toBe(false);
    expect(snap.collector.probeState).toBe("unreachable");
    expect(snap.ownerActivity.actor).toBe("owner");
    expect(snap.ownerActivity.presence).toBe("unknown");
    expect(snap.selfActivity.actor).toBe("self");
    expect(snap.selfActivity.recentCompletedCount).toBe(2);

    const audits = await service.listAudits();
    expect(audits.some((item) => item.kind === "snapshot.refreshed")).toBe(true);
  });

  it("exposes owner focus decision hints and records deferred share audits", async () => {
    const dir = await makeTempDir();
    const store = new FileEnvironmentStore({ dataDir: dir });
    const service = new EnvironmentAwarenessService({
      store,
      activityCollector: {
        status: async () => ({
          running: true,
          paused: false,
          dataDir: dir,
          dbPath: join(dir, "events.db"),
          todayTotal: 40,
          totalEvents: 100,
          probeState: "running",
        }),
      },
      activityContext: {
        getDigest: async () => "主要使用 VS Code 和网易云音乐",
        getLatestReport: async () => ({
          from: 0,
          to: 1,
          text: "",
          analysis: {
            from: 0,
            to: 1,
            spanMs: 3_600_000,
            activeMs: 2_400_000,
            idleMs: 100_000,
            unrecordedMs: 1_100_000,
            switches: 8,
            clickCount: 150,
            apps: [
              { name: "VS Code", apps: ["Code.exe"], category: "coding", ms: 1_800_000 },
              { name: "网易云音乐", apps: ["cloudmusic.exe"], category: "music", ms: 600_000 },
            ],
            searches: [],
            focus: { longestMs: 1_500_000, longestApp: "VS Code", avgSegmentMs: 600_000 },
            gaps: [],
            lastActivity: Date.parse("2026-12-30T13:58:00"),
          },
        }),
      },
      now: () => "2026-12-30T14:00:00",
    });

    const hint = await service.getDecisionHint();
    expect(hint?.userPresence).toBe("focused");
    expect(hint?.isUserMediaActive).toBe(true);
    expect(hint?.suppressLightShareWhenOwnerFocused).toBe(true);

    await service.recordShareDeferredForFocus("用户专注中暂缓轻分享");
    const snap = await service.observe();
    expect(snap.isolationStats.deferredSharesDueToFocus).toBe(1);

    const promptCtx = await service.getPromptContext();
    expect(promptCtx).toBeDefined();
    const assembler = new LocalPromptAssembler();
    const prompt = assembler.assemble({ mode: "leisure", environment: promptCtx! });
    expect(prompt).toContain("环境感知与主客体边界");
    expect(prompt).toContain("不是你听过或看过的内容");
  });

  it("throws STORAGE_CORRUPTED when settings file is broken", async () => {
    const dir = await makeTempDir();
    await mkdir(join(dir, "environment"), { recursive: true });
    await writeFile(join(dir, "environment", "settings.json"), "{not valid", "utf8");
    const store = new FileEnvironmentStore({ dataDir: dir });
    await expect(store.loadSettings()).rejects.toThrow(EnvironmentDomainError);
  });
});
