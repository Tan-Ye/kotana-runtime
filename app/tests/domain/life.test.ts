import { describe, expect, it } from "vitest";
import {
  EMOTION_SPECS,
  applyActivityOutcomeToState,
  applyEmotionStimulus,
  canInterruptAttention,
  canSendLightShare,
  createDefaultLifeSettings,
  createInitialLifeState,
  evolveLifeState,
  isInDndWindow,
  isLifeSettings,
  mergeLifeSettings,
  recordLightShareSent,
  transitionAttention,
  type LifeActivityRecord,
} from "../../src/domain/life.js";
import {
  evaluateActivityDecision,
  pickExplorationBand,
} from "../../src/domain/life-decision.js";

const BASE_TIME = "2026-12-29T10:00:00.000Z";

function makeCompletedRecord(
  kind: LifeActivityRecord["kind"],
  endedAt: string,
  id = `act-${kind}`,
): LifeActivityRecord {
  return {
    schemaVersion: 1,
    id,
    kind,
    status: "completed",
    startedAt: endedAt,
    endedAt,
    summary: `完成 ${kind}`,
    reason: "测试记录",
    usedApi: kind === "read_book" || kind === "write_note" || kind === "write_diary",
    cognitionLevel: kind === "rest" ? "L0" : kind === "organize_memory" ? "L1" : "L3",
    outputFiles: [],
    evidenceIds: [`life:activity:${id}`],
    memoryIds: [],
  };
}

describe("LifeState 潜意识演化", () => {
  it("多情绪共存且按各自半衰期指数衰减回归基线", () => {
    const initial = createInitialLifeState(BASE_TIME);
    const stimulated = applyEmotionStimulus(
      initial,
      { joy: 0.4, surprise: 0.5, tension: 0.4 },
      BASE_TIME,
    );

    expect(stimulated.emotions.joy).toBeGreaterThan(initial.emotions.joy);
    expect(stimulated.emotions.surprise).toBeGreaterThan(initial.emotions.surprise);
    expect(stimulated.emotions.tension).toBeGreaterThan(initial.emotions.tension);

    // 经过 surprise 的 1 个半衰期（20 分钟）
    const halfLifeMs = EMOTION_SPECS.surprise.halfLifeMs;
    const afterIso = new Date(Date.parse(BASE_TIME) + halfLifeMs).toISOString();
    const evolved = evolveLifeState(stimulated, halfLifeMs, {
      nowIso: afterIso,
      offline: false,
    });

    const expectedSurprise =
      EMOTION_SPECS.surprise.baseline +
      (stimulated.emotions.surprise - EMOTION_SPECS.surprise.baseline) * 0.5;
    expect(evolved.emotions.surprise).toBeCloseTo(expectedSurprise, 3);
    // joy 半衰期更长（90 分钟），仍显著高于 baseline
    expect(evolved.emotions.joy).toBeGreaterThan(EMOTION_SPECS.joy.baseline + 0.25);
  });

  it("重复刺激在 30 分钟窗口内递减，防止情绪锁死极值", () => {
    const s0 = createInitialLifeState(BASE_TIME);
    const s1 = applyEmotionStimulus(s0, { joy: 0.2 }, BASE_TIME);
    const s2 = applyEmotionStimulus(
      s1,
      { joy: 0.2 },
      "2026-12-29T10:05:00.000Z",
    );
    const s3 = applyEmotionStimulus(
      s2,
      { joy: 0.2 },
      "2026-12-29T10:10:00.000Z",
    );

    const d1 = s1.emotions.joy - s0.emotions.joy;
    const d2 = s2.emotions.joy - s1.emotions.joy;
    const d3 = s3.emotions.joy - s2.emotions.joy;
    expect(d1).toBeGreaterThan(d2);
    expect(d2).toBeGreaterThan(d3);
  });

  it("离线 24 小时不累积负面情绪，也不增加孤单/焦虑需求", () => {
    const initial = applyEmotionStimulus(
      createInitialLifeState(BASE_TIME),
      { tension: 0.35, confusion: 0.25, disappointment: 0.2 },
      BASE_TIME,
    );
    const fatigued = {
      ...initial,
      energy: 0.4,
      needs: { ...initial.needs, rest: 0.65, social: 0.3, curiosity: 0.4 },
    };

    const after24h = evolveLifeState(fatigued, 24 * 3_600_000, {
      nowIso: "2026-12-30T10:00:00.000Z",
      offline: true,
    });

    expect(after24h.emotions.tension).toBeLessThanOrEqual(fatigued.emotions.tension);
    expect(after24h.emotions.confusion).toBeLessThanOrEqual(fatigued.emotions.confusion);
    expect(after24h.emotions.disappointment).toBeLessThanOrEqual(
      fatigued.emotions.disappointment,
    );
    expect(after24h.needs.social).toBe(fatigued.needs.social);
    expect(after24h.needs.curiosity).toBe(fatigued.needs.curiosity);
    expect(after24h.energy).toBeGreaterThan(fatigued.energy);
    expect(after24h.energy).toBeLessThanOrEqual(0.75);
    expect(after24h.needs.rest).toBeLessThan(fatigued.needs.rest);
  });
});

describe("注意力优先级与轻分享限流", () => {
  it("严格遵守 emergency_stop > user_conversation > active_autonomous_activity > idle_background", () => {
    const idle = createInitialLifeState(BASE_TIME);
    const working = transitionAttention(idle, {
      focus: "active_autonomous_activity",
      activityId: "a1",
      activityKind: "read_book",
      focusDepth: 0.7,
      interruptible: true,
      nowIso: BASE_TIME,
    });
    const talking = transitionAttention(working, {
      focus: "user_conversation",
      nowIso: BASE_TIME,
    });
    const stopped = transitionAttention(talking, {
      focus: "emergency_stop",
      nowIso: BASE_TIME,
    });

    expect(canInterruptAttention(working.attention, "user_conversation")).toBe(true);
    expect(canInterruptAttention(working.attention, "emergency_stop")).toBe(true);
    expect(canInterruptAttention(talking.attention, "active_autonomous_activity")).toBe(false);
    expect(canInterruptAttention(talking.attention, "emergency_stop")).toBe(true);
    expect(canInterruptAttention(stopped.attention, "user_conversation")).toBe(false);
  });

  it("支持跨午夜免打扰、4h 冷却与每日上限判断", () => {
    const settings = createDefaultLifeSettings();
    expect(isInDndWindow(23, 23, 8)).toBe(true);
    expect(isInDndWindow(2, 23, 8)).toBe(true);
    expect(isInDndWindow(8, 23, 8)).toBe(false);
    expect(isInDndWindow(14, 23, 8)).toBe(false);

    // 构造本地时间 14:00
    const localNoon = new Date(2026, 11, 29, 14, 0, 0).toISOString();
    const localTwoHoursLater = new Date(2026, 11, 29, 16, 0, 0).toISOString();
    const localFiveHoursLater = new Date(2026, 11, 29, 19, 0, 0).toISOString();
    const localNight = new Date(2026, 11, 29, 23, 30, 0).toISOString();

    const initial = createInitialLifeState(localNoon).shareState;
    expect(canSendLightShare(initial, settings, localNoon).allowed).toBe(true);
    expect(canSendLightShare(initial, settings, localNight).allowed).toBe(false);

    const after1 = recordLightShareSent(initial, localNoon);
    expect(canSendLightShare(after1, settings, localTwoHoursLater).allowed).toBe(false);
    expect(canSendLightShare(after1, settings, localFiveHoursLater).allowed).toBe(true);

    const after3 = { ...after1, sharesToday: 3, lastSharedAt: new Date(2026, 11, 29, 1, 0, 0).toISOString() };
    expect(canSendLightShare(after3, settings, localFiveHoursLater).allowed).toBe(false);
  });
});

describe("行为效用决策与对照实验", () => {
  it("相同资源条件下，内部状态变化真实改变活动选择", () => {
    const baseState = createInitialLifeState(BASE_TIME);
    const common = {
      nowIso: new Date(2026, 11, 29, 14, 0, 0).toISOString(),
      paused: false,
      autonomousApiAllowed: true,
      recentActivities: [] as readonly LifeActivityRecord[],
      openGoals: [],
      unreadBooks: [{ relativePath: "Books/algo.md", title: "算法笔记", started: true }],
      hasOrganizableMemories: true,
      hasDiaryToday: false,
      hasActivitiesToday: true,
      explorationSeed: 0.2,
    };

    // 状态 A：精力充沛 + 高求知欲 → 读本地书
    const curiousState = {
      ...baseState,
      energy: 0.9,
      needs: { ...baseState.needs, curiosity: 0.95, novelty: 0.7, order: 0.15, rest: 0.1 },
    };
    const decisionA = evaluateActivityDecision({ ...common, state: curiousState });
    expect(decisionA.chosen?.kind).toBe("read_book");

    // 状态 B：精力枯竭 + 高紧张 → 休息恢复
    const tiredState = applyEmotionStimulus(
      {
        ...baseState,
        energy: 0.18,
        needs: { ...baseState.needs, curiosity: 0.4, order: 0.2, rest: 0.92 },
      },
      { tension: 0.65 },
      BASE_TIME,
    );
    const decisionB = evaluateActivityDecision({ ...common, state: tiredState });
    expect(decisionB.chosen?.kind).toBe("rest");

    // 状态 C：高秩序需求 + 精力中等 → 整理记忆
    const orderState = {
      ...baseState,
      energy: 0.68,
      needs: { ...baseState.needs, curiosity: 0.15, novelty: 0.1, order: 0.96, rest: 0.15 },
    };
    const decisionC = evaluateActivityDecision({ ...common, state: orderState });
    expect(decisionC.chosen?.kind).toBe("organize_memory");
  });

  it("预算受限时硬排除付费活动，仅保留纯本地整理或休息", () => {
    const state = {
      ...createInitialLifeState(BASE_TIME),
      energy: 0.6,
      needs: { ...createInitialLifeState(BASE_TIME).needs, curiosity: 0.9, order: 0.75 },
    };

    const decision = evaluateActivityDecision({
      state,
      nowIso: new Date(2026, 11, 29, 14, 0, 0).toISOString(),
      paused: false,
      autonomousApiAllowed: false,
      recentActivities: [],
      openGoals: [],
      unreadBooks: [{ relativePath: "Books/a.md", title: "A", started: false }],
      hasOrganizableMemories: true,
      hasDiaryToday: false,
      hasActivitiesToday: true,
    });

    expect(decision.chosen?.requiresApi).toBe(false);
    expect(decision.excluded.some((item) => item.kind === "read_book")).toBe(true);
    expect(decision.excluded.some((item) => item.kind === "write_note")).toBe(true);
  });

  it("连续重复惩罚防死循环，且 70/20/10 探索分带分布符合预期", () => {
    expect(pickExplorationBand(0.3, BASE_TIME)).toBe("exploit");
    expect(pickExplorationBand(0.8, BASE_TIME)).toBe("extend");
    expect(pickExplorationBand(0.95, BASE_TIME)).toBe("explore");

    const state = applyActivityOutcomeToState(createInitialLifeState(BASE_TIME), {
      kind: "read_book",
      completed: true,
      nowIso: "2026-12-29T09:00:00.000Z",
    });

    const recent = [
      makeCompletedRecord("read_book", "2026-12-29T08:00:00.000Z", "r1"),
      makeCompletedRecord("read_book", "2026-12-29T08:30:00.000Z", "r2"),
      makeCompletedRecord("read_book", "2026-12-29T09:00:00.000Z", "r3"),
    ];

    const decision = evaluateActivityDecision({
      state: { ...state, needs: { ...state.needs, order: 0.7, curiosity: 0.55 } },
      nowIso: "2026-12-29T10:00:00.000Z",
      paused: false,
      autonomousApiAllowed: true,
      recentActivities: recent,
      openGoals: [],
      unreadBooks: [{ relativePath: "Books/a.md", title: "A", started: true }],
      hasOrganizableMemories: true,
      hasDiaryToday: false,
      hasActivitiesToday: true,
      explorationSeed: 0.2,
    });

    const readScore = decision.scores.find((s) => s.candidate.kind === "read_book");
    expect(readScore?.breakdown.repetitionPenalty).toBeGreaterThan(0.3);
    expect(decision.chosen?.kind).not.toBe("read_book");
  });

  it("LifeSettings 兼容旧版配置、去重规范化网页 URL 并拒绝非法/内嵌凭据地址", () => {
    const legacy = {
      schemaVersion: 1,
      enabled: true,
      autonomousApiEnabled: true,
      shareEnabled: true,
      tickIntervalMs: 30_000,
      decisionIntervalMs: 300_000,
      shareCooldownMs: 3_600_000,
      maxSharesPerDay: 3,
      dndStartHour: 23,
      dndEndHour: 8,
    };
    expect(isLifeSettings(legacy)).toBe(true);

    const defaults = createDefaultLifeSettings();
    expect(defaults.webExploreEnabled).toBe(false);
    expect(defaults.webFeedUrls).toEqual([]);
    expect(defaults.webBookmarkUrls).toEqual([]);

    const merged = mergeLifeSettings(defaults, {
      webExploreEnabled: true,
      webFeedUrls: [
        " https://example.com/rss.xml ",
        "https://example.com/rss.xml",
      ],
      webBookmarkUrls: ["https://docs.example/guide"],
    });
    expect(merged.webFeedUrls).toEqual(["https://example.com/rss.xml"]);
    expect(merged.webBookmarkUrls).toEqual(["https://docs.example/guide"]);

    expect(() =>
      mergeLifeSettings(defaults, {
        webFeedUrls: ["ftp://example.com/rss.xml"],
      }),
    ).toThrow("生活引擎配置参数超出合法范围");
    expect(() =>
      mergeLifeSettings(defaults, {
        webBookmarkUrls: ["https://alice:secret@example.com/private"],
      }),
    ).toThrow("生活引擎配置参数超出合法范围");
    expect(() =>
      mergeLifeSettings(defaults, {
        webFeedUrls: ["   "],
      }),
    ).toThrow("网页与订阅源列表不允许包含空字符串");
  });

  it("read_web 在 skipped 或 failed 后进入 30 分钟冷却期，避免空刷外网", () => {
    const baseState = {
      ...createInitialLifeState(BASE_TIME),
      energy: 0.9,
      needs: {
        ...createInitialLifeState(BASE_TIME).needs,
        curiosity: 0.95,
        novelty: 0.95,
      },
    };
    const skippedAttempt: LifeActivityRecord = {
      ...makeCompletedRecord("read_web", "2026-12-29T09:50:00.000Z", "w-skip"),
      status: "skipped",
    };
    const failedAttempt: LifeActivityRecord = {
      ...makeCompletedRecord("read_web", "2026-12-29T09:55:00.000Z", "w-fail"),
      status: "failed",
    };

    for (const attempt of [skippedAttempt, failedAttempt]) {
      const decision = evaluateActivityDecision({
        state: baseState,
        nowIso: BASE_TIME,
        paused: false,
        autonomousApiAllowed: true,
        recentActivities: [attempt],
        openGoals: [],
        unreadBooks: [],
        hasOrganizableMemories: false,
        hasDiaryToday: false,
        hasActivitiesToday: false,
        webExploreEnabled: true,
        webExploreAllowed: true,
        webTargets: [{ kind: "feed", url: "https://example.com/rss.xml" }],
        explorationSeed: 0.95,
      });
      expect(
        decision.excluded.some(
          (item) => item.kind === "read_web" && item.reason.includes("冷却期"),
        ),
      ).toBe(true);
    }
  });

  it("read_web 活动完成后降低求知/新鲜感需求并提升满意度", () => {
    const initial = {
      ...createInitialLifeState(BASE_TIME),
      needs: {
        ...createInitialLifeState(BASE_TIME).needs,
        curiosity: 0.8,
        novelty: 0.8,
      },
    };
    const next = applyActivityOutcomeToState(initial, {
      kind: "read_web",
      completed: true,
      nowIso: BASE_TIME,
      createdGoal: true,
    });
    expect(next.needs.curiosity).toBeLessThan(initial.needs.curiosity);
    expect(next.needs.novelty).toBeLessThan(initial.needs.novelty);
    expect(next.emotions.satisfaction).toBeGreaterThan(
      initial.emotions.satisfaction,
    );
  });
});
