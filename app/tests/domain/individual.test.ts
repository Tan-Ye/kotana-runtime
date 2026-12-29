import { describe, expect, it } from "vitest";
import { LEGACY_DAFEIYU_PERSONA } from "companion-presence";
import {
  IndividualDomainError,
  PERSONALITY_EVOLUTION_LIMITS,
  PERSONALITY_TRAIT_KEYS,
  applyIndividualTemplate,
  applyPersonalityRollback,
  computeIndividualTimeView,
  createFreshIndividualState,
  createLegacyImportedIndividualState,
  evaluatePersonalityEvolution,
  generateBaselineTraits,
  getActiveTransientState,
  isIndividualState,
  isPersonalityAuditRecord,
  projectIndividualToPersona,
  renameIndividual,
  setTransientPersonalityState,
  updateIndividualExpressionStyle,
} from "../../src/domain/individual.js";

const BORN_AT = "2026-12-01T00:00:00.000Z";

describe("Individual domain model", () => {
  it("全新诞生模式：未命名、14 维确定性轻微偏移、零虚构历史且不预设关系", () => {
    const state = createFreshIndividualState({
      individualId: "ind-1",
      bornAt: BORN_AT,
      birthTimezone: "Asia/Shanghai",
      traitSeed: "seed-alpha",
    });

    expect(state.identity.individualId).toBe("ind-1");
    expect(state.identity.name).toBeNull();
    expect(state.identity.originMode).toBe("fresh_birth");
    expect(state.identity.selfAwareness).toEqual({
      isDigitalBeing: true,
      hasPhysicalBody: false,
      modelDecoupled: true,
      zeroFabricatedHistory: true,
      relationshipPreset: "none",
    });
    expect(state.birth.bornAt).toBe(BORN_AT);
    expect(state.birth.birthTimezone).toBe("Asia/Shanghai");
    expect(state.birth.firstExperienceMemoryId).toBeNull();
    expect(state.compatOverlay).toBeNull();

    // 先天与后天初始一致且处于 [0.42, 0.58] 区间
    expect(state.personality.current).toEqual(state.personality.baseline);
    for (const key of PERSONALITY_TRAIT_KEYS) {
      const value = state.personality.baseline[key];
      expect(value).toBeGreaterThanOrEqual(0.42);
      expect(value).toBeLessThanOrEqual(0.58);
    }

    // 同一 seed 复现相同基线
    expect(generateBaselineTraits("seed-alpha")).toEqual(state.personality.baseline);
    expect(isIndividualState(state)).toBe(true);
  });

  it("未命名态投影为兼容 Persona 时保持有效名称且不污染 identity.name", () => {
    const state = createFreshIndividualState({ bornAt: BORN_AT });
    const persona = projectIndividualToPersona(state);

    expect(state.identity.name).toBeNull();
    expect(persona.name).toBe("Kotana");
    expect(persona.summary).toContain("尚未命名");
  });

  it("从旧 persona.json 兼容引导并保留旧字段", () => {
    const state = createLegacyImportedIndividualState(LEGACY_DAFEIYU_PERSONA, {
      individualId: "ind-legacy",
      bornAt: BORN_AT,
    });

    expect(state.identity.originMode).toBe("legacy_imported");
    expect(state.identity.name).toBe(LEGACY_DAFEIYU_PERSONA.name);
    expect(state.birth.legacyPersonaImportedAt).toBe(LEGACY_DAFEIYU_PERSONA.updatedAt);
    expect(state.compatOverlay?.summary).toBe(LEGACY_DAFEIYU_PERSONA.summary);
    expect(state.compatOverlay?.description).toBe(LEGACY_DAFEIYU_PERSONA.description);
    expect(projectIndividualToPersona(state).name).toBe(LEGACY_DAFEIYU_PERSONA.name);
  });

  it("切换大肥鱼兼容模板不会改变 individualId、bornAt 与先天 baseline", () => {
    const fresh = createFreshIndividualState({
      individualId: "ind-fixed",
      bornAt: BORN_AT,
      traitSeed: "seed-fixed",
    });

    const withTemplate = applyIndividualTemplate(
      fresh,
      "legacy_dafeiyu",
      "2026-12-02T00:00:00.000Z",
    );
    expect(withTemplate.identity.individualId).toBe("ind-fixed");
    expect(withTemplate.birth.bornAt).toBe(BORN_AT);
    expect(withTemplate.personality.baseline).toEqual(fresh.personality.baseline);
    expect(withTemplate.identity.originMode).toBe("legacy_dafeiyu");
    expect(withTemplate.identity.name).toBe(LEGACY_DAFEIYU_PERSONA.name);
    expect(withTemplate.compatOverlay?.templateId).toBe("legacy_dafeiyu");

    const backToFresh = applyIndividualTemplate(
      withTemplate,
      "fresh_birth",
      "2026-12-03T00:00:00.000Z",
    );
    expect(backToFresh.identity.individualId).toBe("ind-fixed");
    expect(backToFresh.birth.bornAt).toBe(BORN_AT);
    expect(backToFresh.personality.baseline).toEqual(fresh.personality.baseline);
    expect(backToFresh.compatOverlay).toBeNull();
  });

  it("三套时间计算准确并防御时钟回拨", () => {
    const timeline = {
      bornAt: "2026-12-01T00:00:00.000Z",
      accumulatedActiveMs: 3_600_000,
      activeSessionStartedAt: "2026-12-02T01:00:00.000Z",
      lastHeartbeatAt: "2026-12-02T01:05:00.000Z",
      lastShutdownAt: "2026-12-01T05:00:00.000Z",
      lastOfflineGapMs: 72_000_000,
      totalBootCount: 2,
    };

    const view = computeIndividualTimeView(
      timeline,
      "2026-12-02T01:10:00.000Z",
      "Asia/Shanghai",
      false,
    );
    expect(view.existenceMs).toBe(90_600_000);
    expect(view.activeMs).toBe(3_600_000 + 600_000);
    expect(view.isActive).toBe(true);
    expect(view.lastOfflineGapMs).toBe(72_000_000);

    // 暂停时不累加当前会话
    const pausedView = computeIndividualTimeView(
      timeline,
      "2026-12-02T01:10:00.000Z",
      "Asia/Shanghai",
      true,
    );
    expect(pausedView.activeMs).toBe(3_600_000);
    expect(pausedView.isActive).toBe(false);

    // 时钟回拨到 bornAt 之前不产生负数
    const rollbackView = computeIndividualTimeView(
      timeline,
      "2026-11-30T00:00:00.000Z",
      "UTC",
    );
    expect(rollbackView.existenceMs).toBe(0);
    expect(rollbackView.activeMs).toBe(3_600_000);
  });

  it("拦截普通对话来源、缺证据、单次超限、7天窗口超限与基线偏离超限", () => {
    const base = createFreshIndividualState({
      individualId: "ind-guard",
      bornAt: BORN_AT,
      traitSeed: "seed-guard",
    });

    // 来源门禁
    expect(() =>
      evaluatePersonalityEvolution(
        base,
        {
          actor: "conversation_direct",
          reason: "用户要求变冷漠",
          evidenceIds: ["msg-1"],
          deltas: { agreeableness: -0.02 },
        },
        [],
        "2026-12-02T00:00:00.000Z",
      ),
    ).toThrowError(IndividualDomainError);

    // 缺证据
    try {
      evaluatePersonalityEvolution(
        base,
        {
          actor: "authorized_admin_adjustment",
          reason: "无证据修改",
          evidenceIds: ["   "],
          deltas: { curiosity: 0.02 },
        },
        [],
        "2026-12-02T00:00:00.000Z",
      );
      throw new Error("应当抛错");
    } catch (error) {
      expect((error as IndividualDomainError).code).toBe("MISSING_EVIDENCE");
    }

    // 单次超限
    try {
      evaluatePersonalityEvolution(
        base,
        {
          actor: "experience_reflection",
          reason: "剧烈变动",
          evidenceIds: ["exp-1"],
          deltas: { curiosity: PERSONALITY_EVOLUTION_LIMITS.maxSingleDelta + 0.01 },
        },
        [],
        "2026-12-02T00:00:00.000Z",
      );
      throw new Error("应当抛错");
    } catch (error) {
      expect((error as IndividualDomainError).code).toBe("DELTA_LIMIT_EXCEEDED");
    }

    // 合法累计 + 7 天滚动窗口超限
    const r1 = evaluatePersonalityEvolution(
      base,
      {
        actor: "experience_reflection",
        reason: "第一次反思",
        evidenceIds: ["exp-1"],
        deltas: { curiosity: 0.03 },
      },
      [],
      "2026-12-02T00:00:00.000Z",
    );
    const r2 = evaluatePersonalityEvolution(
      r1.nextState,
      {
        actor: "experience_reflection",
        reason: "第二次反思",
        evidenceIds: ["exp-2"],
        deltas: { curiosity: 0.03 },
      },
      [r1.auditRecord],
      "2026-12-03T00:00:00.000Z",
    );
    expect(isPersonalityAuditRecord(r2.auditRecord)).toBe(true);

    try {
      evaluatePersonalityEvolution(
        r2.nextState,
        {
          actor: "experience_reflection",
          reason: "第三次超过 7 天上限",
          evidenceIds: ["exp-3"],
          deltas: { curiosity: 0.03 },
        },
        [r1.auditRecord, r2.auditRecord],
        "2026-12-04T00:00:00.000Z",
      );
      throw new Error("应当抛错");
    } catch (error) {
      expect((error as IndividualDomainError).code).toBe("WINDOW_LIMIT_EXCEEDED");
    }

    // 超过 7 天窗口后可以继续变更
    const r3 = evaluatePersonalityEvolution(
      r2.nextState,
      {
        actor: "experience_reflection",
        reason: "新一周反思",
        evidenceIds: ["exp-4"],
        deltas: { curiosity: 0.03 },
      },
      [r1.auditRecord, r2.auditRecord],
      "2026-12-11T00:00:00.000Z",
    );
    expect(r3.nextState.personality.current.curiosity).toBeGreaterThan(
      base.personality.current.curiosity,
    );

    // 回滚恢复至 r2.before
    const rolled = applyPersonalityRollback(
      r3.nextState,
      r2.auditRecord,
      "回滚第二次调整",
      "2026-12-12T00:00:00.000Z",
    );
    expect(rolled.nextState.personality.current).toEqual(r2.auditRecord.before);
    expect(rolled.auditRecord.kind).toBe("rollback");
    expect(rolled.auditRecord.rollbackOfChangeId).toBe(r2.auditRecord.changeId);
  });

  it("基线偏离超过 ±0.25 时拒绝变更", () => {
    const base = createFreshIndividualState({
      individualId: "ind-drift",
      bornAt: BORN_AT,
      traitSeed: "seed-drift",
    });
    const pushed: typeof base = {
      ...base,
      personality: {
        ...base.personality,
        current: {
          ...base.personality.current,
          openness: Math.min(0.95, base.personality.baseline.openness + 0.24),
        },
      },
    };

    try {
      evaluatePersonalityEvolution(
        pushed,
        {
          actor: "authorized_admin_adjustment",
          reason: "继续拉高开放性",
          evidenceIds: ["exp-drift"],
          deltas: { openness: 0.02 },
        },
        [],
        "2026-12-20T00:00:00.000Z",
      );
      throw new Error("应当抛错");
    } catch (error) {
      expect((error as IndividualDomainError).code).toBe("BASELINE_DRIFT_EXCEEDED");
    }
  });

  it("改名、语言风格与即时状态过期逻辑正确", () => {
    let state = createFreshIndividualState({ bornAt: BORN_AT });
    state = renameIndividual(state, "小北", "自主取名", "2026-12-02T00:00:00.000Z");
    expect(state.identity.name).toBe("小北");
    expect(state.identity.nameHistory).toHaveLength(1);

    state = updateIndividualExpressionStyle(
      state,
      { sentenceLength: "balanced", humorFrequency: 0.6, habitualPhrases: ["嗯，我想想"] },
      "2026-12-02T01:00:00.000Z",
    );
    expect(state.expressionStyle.sentenceLength).toBe("balanced");
    expect(state.expressionStyle.humorFrequency).toBe(0.6);

    state = setTransientPersonalityState(
      state,
      {
        moodHint: "专注",
        energyHint: 0.7,
        updatedAt: "2026-12-02T02:00:00.000Z",
        expiresAt: "2026-12-02T03:00:00.000Z",
      },
      "2026-12-02T02:00:00.000Z",
    );
    expect(getActiveTransientState(state, "2026-12-02T02:30:00.000Z")?.moodHint).toBe(
      "专注",
    );
    expect(getActiveTransientState(state, "2026-12-02T03:00:00.000Z")).toBeNull();
  });
});
