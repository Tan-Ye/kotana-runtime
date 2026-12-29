import { describe, expect, it } from "vitest";
import {
  GrowthDomainError,
  applyInterestDecay,
  appendWorkRevision,
  createLongTermGoal,
  createPersonalWork,
  deriveMonthlyPersonalityProposal,
  evaluateStalledGoals,
  formatReflectionPeriodKey,
  recordGoalStepOutcome,
  recordInterestEngagement,
  recordVerifiedSkillExecution,
} from "../../src/domain/growth.js";
import type { LifeActivityRecord } from "../../src/domain/life.js";

function makeAct(id: string, kind: LifeActivityRecord["kind"], at: string): LifeActivityRecord {
  return {
    schemaVersion: 1,
    id,
    kind,
    status: "completed",
    startedAt: at,
    endedAt: at,
    summary: `完成 ${kind}`,
    reason: "测试",
    usedApi: kind !== "rest",
    cognitionLevel: kind === "rest" ? "L0" : "L3",
    outputFiles: [],
    evidenceIds: [`life:activity:${id}`],
    memoryIds: [],
  };
}

describe("Growth 领域模型", () => {
  it("兴趣状态机支持跨日晋级、幂等防重、14天淡化与重新激活", () => {
    expect(() =>
      recordInterestEngagement(undefined, {
        topic: "信息论",
        evidenceId: "",
        nowIso: "2026-12-01T10:00:00.000Z",
      }),
    ).toThrow(GrowthDomainError);

    let r = recordInterestEngagement(undefined, {
      topic: "信息论",
      evidenceId: "ev-1",
      nowIso: "2026-12-01T10:00:00.000Z",
    });
    expect(r.item.stage).toBe("first_contact");

    // 同一证据幂等不重复计次
    const dup = recordInterestEngagement(r.item, {
      topic: "信息论",
      evidenceId: "ev-1",
      nowIso: "2026-12-01T11:00:00.000Z",
    });
    expect(dup.item.engagementCount).toBe(1);

    r = recordInterestEngagement(r.item, {
      topic: "信息论",
      evidenceId: "ev-2",
      nowIso: "2026-12-02T10:00:00.000Z",
    });
    expect(r.item.stage).toBe("short_term_curiosity");

    r = recordInterestEngagement(r.item, {
      topic: "信息论",
      evidenceId: "ev-3",
      nowIso: "2026-12-03T10:00:00.000Z",
    });
    r = recordInterestEngagement(r.item, {
      topic: "信息论",
      evidenceId: "ev-4",
      nowIso: "2026-12-05T10:00:00.000Z",
    });
    expect(r.item.stage).toBe("stable_interest");

    // 超过 14 天未接触 -> 暂时淡化
    const decayed = applyInterestDecay([r.item], "2026-12-25T10:00:00.000Z", 14);
    expect(decayed.items[0]?.stage).toBe("faded");
    expect(decayed.fadedTopics).toEqual(["信息论"]);

    // 再次真实接触 -> 重新激活
    const reactivated = recordInterestEngagement(decayed.items[0], {
      topic: "信息论",
      evidenceId: "ev-5",
      nowIso: "2026-12-26T10:00:00.000Z",
    });
    expect(reactivated.item.stage).toBe("reactivated");
    expect(reactivated.item.reactivatedAt).toBe("2026-12-26T10:00:00.000Z");
  });

  it("跨日目标拒绝额外权限申请，连续 3 次失败自动暂停，停滞目标自动暂停", () => {
    expect(() =>
      createLongTermGoal({
        title: "越权目标",
        why: "测试",
        requiresExtraPermission: true,
        nowIso: "2026-12-01T10:00:00.000Z",
      }),
    ).toThrow(GrowthDomainError);

    let goal = createLongTermGoal({
      title: "完成读书合辑",
      why: "梳理长期思考脉络",
      planSteps: ["整理提纲", "撰写正文"],
      nowIso: "2026-12-01T10:00:00.000Z",
    });
    const step1 = goal.planSteps[0]!;
    const step2 = goal.planSteps[1]!;

    // 完成步骤无证据必须拒绝
    expect(() =>
      recordGoalStepOutcome(goal, {
        stepId: step1.id,
        succeeded: true,
        summary: "完成了",
        evidenceIds: [],
        nowIso: "2026-12-02T10:00:00.000Z",
      }),
    ).toThrow(GrowthDomainError);

    // 连续失败 3 次 -> 自动暂停
    goal = recordGoalStepOutcome(goal, {
      stepId: step1.id,
      succeeded: false,
      summary: "失败1",
      nowIso: "2026-12-02T10:00:00.000Z",
    });
    goal = recordGoalStepOutcome(goal, {
      stepId: step1.id,
      succeeded: false,
      summary: "失败2",
      nowIso: "2026-12-03T10:00:00.000Z",
    });
    goal = recordGoalStepOutcome(goal, {
      stepId: step1.id,
      succeeded: false,
      summary: "失败3",
      nowIso: "2026-12-04T10:00:00.000Z",
    });
    expect(goal.status).toBe("paused");

    // 成功后恢复并全部完成
    goal = recordGoalStepOutcome(goal, {
      stepId: step1.id,
      succeeded: true,
      summary: "完成提纲",
      evidenceIds: ["home:Works/outline.md"],
      nowIso: "2026-12-05T10:00:00.000Z",
    });
    expect(goal.status).toBe("active");
    goal = recordGoalStepOutcome(goal, {
      stepId: step2.id,
      succeeded: true,
      summary: "完成正文",
      evidenceIds: ["home:Works/essay.md"],
      nowIso: "2026-12-06T10:00:00.000Z",
    });
    expect(goal.status).toBe("completed");

    const stalledGoal = createLongTermGoal({
      title: "长期停滞目标",
      why: "测试自动暂停",
      nowIso: "2026-12-01T10:00:00.000Z",
    });
    const stalled = evaluateStalledGoals([stalledGoal], "2026-12-20T10:00:00.000Z", 14);
    expect(stalled.goals[0]?.status).toBe("paused");
    expect(stalled.pausedIds).toEqual([stalledGoal.id]);
  });

  it("技能验证必须带证据；周期键与月度人格微调提案符合硬上限", () => {
    expect(() =>
      recordVerifiedSkillExecution(undefined, {
        name: "本地阅读",
        category: "reading",
        evidenceId: "  ",
        nowIso: "2026-12-29T10:00:00.000Z",
      }),
    ).toThrow(GrowthDomainError);

    const skill = recordVerifiedSkillExecution(undefined, {
      name: "本地阅读",
      category: "reading",
      evidenceId: "life:activity:a1",
      nowIso: "2026-12-29T10:00:00.000Z",
    });
    expect(skill.verified).toBe(true);
    expect(skill.verifiedExecutionCount).toBe(1);

    expect(formatReflectionPeriodKey("daily", "2026-12-29T10:00:00+08:00")).toBe(
      "2026-12-29",
    );
    expect(formatReflectionPeriodKey("monthly", "2026-12-29T10:00:00+08:00")).toBe(
      "2026-12",
    );
    expect(formatReflectionPeriodKey("weekly", "2026-12-29T10:00:00+08:00")).toMatch(
      /^\d{4}-W\d{2}$/,
    );

    const work = appendWorkRevision(
      createPersonalWork({
        title: "数字手记",
        motivation: "记录想法",
        filePath: "Works/note.md",
        bytes: 120,
        revisionSummary: "初稿",
        evidenceId: "ev-w1",
        nowIso: "2026-12-10T10:00:00.000Z",
      }),
      {
        summary: "扩写第二版",
        bytes: 260,
        evidenceId: "ev-w2",
        nowIso: "2026-12-15T10:00:00.000Z",
      },
    );

    const proposal = deriveMonthlyPersonalityProposal({
      activities: [
        makeAct("a1", "read_book", "2026-12-05T10:00:00.000Z"),
        makeAct("a2", "read_book", "2026-12-08T10:00:00.000Z"),
        makeAct("a3", "write_note", "2026-12-10T10:00:00.000Z"),
        makeAct("a4", "write_diary", "2026-12-12T10:00:00.000Z"),
      ],
      works: [work],
      completedGoalsCount: 1,
      periodKey: "2026-12",
    });

    expect(proposal).not.toBeNull();
    for (const delta of Object.values(proposal!.deltas)) {
      expect(Math.abs(delta!)).toBeLessThanOrEqual(0.02);
    }
    expect(proposal!.evidenceIds.length).toBeGreaterThanOrEqual(3);
  });
});
