import { describe, expect, it } from "vitest";
import { createMemory } from "persistent-memory";
import {
  computeExperienceScore,
  inferQuerySubjectHints,
} from "../../src/domain/experience-ranking.js";
import {
  filterOutboundMemories,
  getExperienceScopeKey,
  guardExperienceWrite,
  isLocalOnlyMemory,
  readExperienceMetadata,
  withExperienceMetadata,
} from "../../src/domain/experience.js";

const NOW = "2026-12-29T10:00:00.000Z";
const NOW_MS = Date.parse(NOW);

describe("ExperienceMetadata 与兼容读取", () => {
  it("100% 兼容读取无 metadata.kotana 的旧记忆，且主体严格标为 unknown", () => {
    const legacy = createMemory({
      id: "legacy-1",
      type: "preference",
      content: "喜欢晚上写代码",
      source: "cli",
      createdAt: "2026-11-01T00:00:00.000Z",
    });

    const meta = readExperienceMetadata(legacy);
    expect(meta.isLegacy).toBe(true);
    expect(meta.schemaVersion).toBe(1);
    expect(meta.subjectType).toBe("unknown");
    expect(meta.subjectId).toBe("unknown");
    expect(meta.source).toBe("conversation");
    expect(meta.verification).toBe("unverified");
    expect(meta.privacy).toBe("private");
    expect(meta.evidenceIds).toEqual([]);
    expect(meta.occurredAt).toBe("2026-11-01T00:00:00.000Z");
  });

  it("100% 兼容读取 Stage 1 出生记忆并无损保留 birthRecord 与 individualId", () => {
    const birth = createMemory({
      id: "birth-1",
      type: "event",
      content: "首次启动初始化诞生（全新诞生模式，当前尚未命名）。",
      tags: ["individual", "birth"],
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectType: "self",
          source: "observed",
          verification: "confirmed",
          birthRecord: true,
          individualId: "ind-uuid-123",
        },
      },
      createdAt: "2026-12-20T08:00:00.000Z",
    });

    const meta = readExperienceMetadata(birth);
    expect(meta.isLegacy).toBe(false);
    expect(meta.subjectType).toBe("self");
    expect(meta.subjectId).toBe("ind-uuid-123");
    expect(meta.birthRecord).toBe(true);
    expect(meta.individualId).toBe("ind-uuid-123");
    expect(meta.confidence).toBe(1);
    expect(meta.importance).toBe(1);
    expect(meta.evidenceIds).toEqual(["birth:ind-uuid-123"]);
    expect(meta.verification).toBe("confirmed");

    const merged = withExperienceMetadata(birth.metadata, {
      schemaVersion: 1,
      subjectId: meta.subjectId,
      subjectType: meta.subjectType,
      source: meta.source,
      confidence: meta.confidence,
      importance: meta.importance,
      occurredAt: meta.occurredAt,
      evidenceIds: meta.evidenceIds,
      privacy: "private",
      verification: meta.verification,
      birthRecord: true,
      individualId: "ind-uuid-123",
    });
    expect((merged["kotana"] as Record<string, unknown>)["birthRecord"]).toBe(true);
    expect((merged["kotana"] as Record<string, unknown>)["individualId"]).toBe("ind-uuid-123");
  });
});

describe("主体隔离与真伪边界门禁", () => {
  it("用户偏好与采集器活动绝不能混入 self", () => {
    const userPref = guardExperienceWrite({
      content: "用户喜欢周杰伦的歌",
      type: "preference",
      subjectType: "self",
      subjectId: "self",
      source: "conversation",
      verification: "confirmed",
      occurredAt: NOW,
    });
    expect(userPref.adjusted).toBe(true);
    expect(userPref.metadata.subjectType).toBe("owner");
    expect(userPref.metadata.subjectId).toBe("owner");

    const collectorAct = guardExperienceWrite({
      content: "今天活跃了 120 分钟",
      type: "event",
      channelSource: "collector",
      subjectType: "self",
      subjectId: "self",
      source: "observed",
      evidenceIds: ["collector:2026-12-29"],
      verification: "confirmed",
      occurredAt: NOW,
    });
    expect(collectorAct.adjusted).toBe(true);
    expect(collectorAct.metadata.subjectType).toBe("owner");
  });

  it("计划、未完成、推断与想象绝不能标为 confirmed 亲身经历", () => {
    const plan = guardExperienceWrite({
      content: "计划下周读完《三体》",
      subjectType: "self",
      source: "reading",
      evidenceIds: ["note:1"],
      verification: "confirmed",
      confidence: 0.95,
      occurredAt: NOW,
    });
    expect(plan.adjusted).toBe(true);
    expect(plan.metadata.verification).toBe("unverified");
    expect(plan.metadata.source).toBe("inference");
    expect(plan.metadata.confidence).toBeLessThanOrEqual(0.6);

    const dream = guardExperienceWrite({
      content: "我脑洞想象自己去海边散步",
      subjectType: "self",
      source: "observed",
      evidenceIds: ["session:1"],
      verification: "confirmed",
      confidence: 0.9,
      occurredAt: NOW,
    });
    expect(dream.adjusted).toBe(true);
    expect(dream.metadata.source).toBe("imagination");
    expect(dream.metadata.verification).toBe("unverified");
    expect(dream.metadata.confidence).toBeLessThanOrEqual(0.3);

    const inference = guardExperienceWrite({
      content: "明天天气不错",
      subjectType: "environment",
      source: "inference",
      verification: "confirmed",
      confidence: 0.95,
      occurredAt: NOW,
    });
    expect(inference.metadata.verification).toBe("unverified");
    expect(inference.metadata.confidence).toBeLessThanOrEqual(0.6);
  });

  it("self 的已确认亲身经历缺少 evidenceIds 时自动转为 unverified", () => {
    const noEvidence = guardExperienceWrite({
      content: "完成了一次代码重构",
      subjectType: "self",
      source: "action_result",
      verification: "confirmed",
      confidence: 0.9,
      evidenceIds: [],
      occurredAt: NOW,
    });
    expect(noEvidence.adjusted).toBe(true);
    expect(noEvidence.metadata.verification).toBe("unverified");
  });

  it("local_only 判断、过滤与作用域键正确", () => {
    const pub = createMemory({
      id: "p1",
      content: "公开",
      metadata: { kotana: { subjectType: "owner", subjectId: "owner", privacy: "public" } },
      createdAt: NOW,
    });
    const sec = createMemory({
      id: "s1",
      content: "私密仅本地",
      metadata: { kotana: { subjectType: "owner", subjectId: "owner", privacy: "local_only" } },
      createdAt: NOW,
    });
    expect(isLocalOnlyMemory(pub)).toBe(false);
    expect(isLocalOnlyMemory(sec)).toBe(true);
    expect(filterOutboundMemories([pub, sec]).map((m) => m.id)).toEqual(["p1"]);
    expect(getExperienceScopeKey(pub)).toBe("owner:owner");
    expect(getExperienceScopeKey({})).toBe("unknown:unknown");
  });
});

describe("Experience 综合评分", () => {
  it("重要性、可信度、主体匹配、时间与遗忘降权按预期拉开分数", () => {
    const highSelf = createMemory({
      id: "m-high",
      type: "event",
      content: "你自己首次诞生",
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectType: "self",
          subjectId: "self",
          source: "observed",
          confidence: 1,
          importance: 0.95,
          occurredAt: NOW,
          evidenceIds: ["birth:1"],
          privacy: "private",
          verification: "confirmed",
        },
      },
      createdAt: NOW,
    });
    const demotedLow = createMemory({
      id: "m-demoted",
      type: "note",
      content: "旧推断记录",
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectType: "unknown",
          subjectId: "unknown",
          source: "inference",
          confidence: 0.3,
          importance: 0.2,
          occurredAt: "2026-06-01T00:00:00.000Z",
          evidenceIds: [],
          privacy: "private",
          verification: "unverified",
          forgetting: {
            stage: "demoted",
            weightMultiplier: 0.35,
            updatedAt: NOW,
          },
        },
      },
      createdAt: "2026-06-01T00:00:00.000Z",
    });

    expect(inferQuerySubjectHints("你出生的时候发生了什么")).toEqual(["self"]);
    expect(inferQuerySubjectHints("我喜欢喝什么茶")).toEqual(["owner"]);

    const scoreHigh = computeExperienceScore({
      memory: highSelf,
      baseScore: 0.8,
      semanticScore: 0.8,
      lexicalScore: 0.5,
      matched: [],
      query: { text: "你出生的时候" },
      nowMs: NOW_MS,
    });
    const scoreDemoted = computeExperienceScore({
      memory: demotedLow,
      baseScore: 0.8,
      semanticScore: 0.8,
      lexicalScore: 0.5,
      matched: [],
      query: { text: "你出生的时候" },
      nowMs: NOW_MS,
    });
    expect(scoreHigh).toBeGreaterThan(scoreDemoted * 3);

    // baseScore <= 0 时永不强行抬高。
    expect(
      computeExperienceScore({
        memory: highSelf,
        baseScore: 0,
        semanticScore: 0,
        lexicalScore: 0,
        matched: [],
        query: { text: "无关" },
        nowMs: NOW_MS,
      }),
    ).toBe(0);
  });
});
