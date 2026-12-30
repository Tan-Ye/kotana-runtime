import { describe, expect, it } from "vitest";
import {
  DEFAULT_FOCUS_THRESHOLD_MS,
  classifyAppActivityCategory,
  classifyDayPart,
  deriveOwnerActivityObservation,
} from "../../src/domain/environment.js";
import { guardExperienceWrite } from "../../src/domain/experience.js";

describe("environment domain & subject isolation", () => {
  it("classifies media, coding, document, communication, and browsing apps", () => {
    expect(classifyAppActivityCategory("网易云音乐", "")).toBe("media_audio");
    expect(classifyAppActivityCategory("Spotify", "")).toBe("media_audio");
    expect(classifyAppActivityCategory("bilibili", "")).toBe("media_video");
    expect(classifyAppActivityCategory("PotPlayer", "")).toBe("media_video");
    expect(classifyAppActivityCategory("Visual Studio Code", "coding")).toBe("coding");
    expect(classifyAppActivityCategory("Obsidian", "")).toBe("document");
    expect(classifyAppActivityCategory("QQ", "")).toBe("communication");
    expect(classifyAppActivityCategory("Microsoft Edge", "browser")).toBe("browsing");
  });

  it("keeps presence unknown when collector analysis is absent", () => {
    const obs = deriveOwnerActivityObservation({
      nowIso: "2026-12-30T14:00:00",
      focusThresholdMs: DEFAULT_FOCUS_THRESHOLD_MS,
    });
    expect(obs.actor).toBe("owner");
    expect(obs.presence).toBe("unknown");
    expect(obs.primaryCategory).toBe("unknown");
    expect(obs.mediaActive).toBe(false);
    expect(obs.topActivities).toHaveLength(0);
  });

  it("detects focused state and media usage under actor=owner", () => {
    const obs = deriveOwnerActivityObservation({
      nowIso: "2026-12-30T14:00:00",
      focusThresholdMs: DEFAULT_FOCUS_THRESHOLD_MS,
      digest: "专注开发与听歌",
      analysis: {
        from: 0,
        to: 1,
        spanMs: 3_600_000,
        activeMs: 2_400_000,
        idleMs: 300_000,
        unrecordedMs: 900_000,
        switches: 12,
        clickCount: 220,
        apps: [
          { name: "Visual Studio Code", apps: ["Code.exe"], category: "coding", ms: 1_800_000 },
          { name: "网易云音乐", apps: ["cloudmusic.exe"], category: "music", ms: 600_000 },
        ],
        searches: [{ engine: "bing", query: "typescript" }],
        focus: { longestMs: 1_500_000, longestApp: "Visual Studio Code", avgSegmentMs: 500_000 },
        gaps: [],
        lastActivity: Date.parse("2026-12-30T13:55:00"),
      },
    });
    expect(obs.actor).toBe("owner");
    expect(obs.presence).toBe("focused");
    expect(obs.primaryCategory).toBe("coding");
    expect(obs.mediaActive).toBe(true);
    expect(obs.topActivities.every((item) => item.actor === "owner")).toBe(true);
  });

  it("classifies local day parts correctly", () => {
    expect(classifyDayPart("2026-12-30T08:00:00")).toBe("morning");
    expect(classifyDayPart("2026-12-30T14:00:00")).toBe("afternoon");
    expect(classifyDayPart("2026-12-30T20:00:00")).toBe("evening");
    expect(classifyDayPart("2026-12-30T23:30:00")).toBe("late_night");
    expect(classifyDayPart("2026-12-31T03:00:00")).toBe("late_night");
  });

  it("prevents collector/media desktop activities from entering self experiences", () => {
    const musicRes = guardExperienceWrite({
      content: "刚刚在网易云音乐听歌",
      subjectType: "self",
      source: "observed",
      verification: "confirmed",
      evidenceIds: ["env:2026-12-30"],
    });
    expect(musicRes.metadata.subjectType).toBe("owner");
    expect(musicRes.metadata.subjectId).toBe("owner");
    expect(musicRes.adjusted).toBe(true);

    const videoRes = guardExperienceWrite({
      content: "晚上在 B站 看视频放松了一会",
      subjectType: "self",
      source: "observed",
      verification: "confirmed",
      evidenceIds: ["obs-1"],
    });
    expect(videoRes.metadata.subjectType).toBe("owner");
    expect(videoRes.adjusted).toBe(true);

    // 真正的 Kotana 自身自主活动（带 life: 证据）不受误伤
    const selfLifeRes = guardExperienceWrite({
      content: "阅读完《时间简史》第一章并写下笔记",
      subjectType: "self",
      source: "reading",
      verification: "confirmed",
      evidenceIds: ["life:act-1"],
    });
    expect(selfLifeRes.metadata.subjectType).toBe("self");
  });
});
