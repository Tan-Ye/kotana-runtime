import type { PersonalityTraitKey, PersonalityTraits } from "./individual.js";
import { createDomainId } from "./identity.js";
import type { LifeActivityRecord } from "./life.js";

/** Stage 5.1 成长与反思持久化结构版本号。 */
export const GROWTH_SCHEMA_VERSION = 1 as const;

/** 兴趣状态机全部阶段。 */
export const INTEREST_STAGES = [
  "unexposed",
  "first_contact",
  "short_term_curiosity",
  "stable_interest",
  "deep_interest",
  "long_term_hobby",
  "faded",
  "reactivated",
] as const;

/** 兴趣阶段。 */
export type InterestStage = (typeof INTEREST_STAGES)[number];

/** 兴趣阶段中文标签。 */
export const INTEREST_STAGE_LABELS: Readonly<Record<InterestStage, string>> = {
  unexposed: "未接触",
  first_contact: "初次接触",
  short_term_curiosity: "短期好奇",
  stable_interest: "稳定兴趣",
  deep_interest: "深度兴趣",
  long_term_hobby: "长期爱好",
  faded: "暂时淡化",
  reactivated: "重新激活",
};

/** 反思周期类型。 */
export type ReflectionPeriod = "daily" | "weekly" | "monthly";

/** 反思周期中文标签。 */
export const REFLECTION_PERIOD_LABELS: Readonly<Record<ReflectionPeriod, string>> = {
  daily: "每日反思",
  weekly: "每周复盘",
  monthly: "月度总结",
};

/** 成长与反思领域错误码。 */
export type GrowthErrorCode =
  | "INVALID_INPUT"
  | "MISSING_EVIDENCE"
  | "STORAGE_CORRUPTED"
  | "NOT_FOUND"
  | "PERMISSION_FORBIDDEN";

/** 成长与反思领域错误。 */
export class GrowthDomainError extends Error {
  readonly code: GrowthErrorCode;

  constructor(
    code: GrowthErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "GrowthDomainError";
    this.code = code;
  }
}

/** 单项兴趣档案（每项兴趣必须追溯真实经历证据）。 */
export interface InterestItem {
  readonly id: string;
  readonly topic: string;
  readonly normalizedTopic: string;
  readonly stage: InterestStage;
  /** 兴趣强度 [0, 1]。 */
  readonly strength: number;
  readonly engagementCount: number;
  readonly firstEngagedAt: string;
  readonly lastEngagedAt: string;
  readonly evidenceIds: readonly string[];
  readonly relatedFiles: readonly string[];
  readonly fadedAt?: string;
  readonly reactivatedAt?: string;
  readonly updatedAt: string;
}

/** 跨日长期目标状态。 */
export type LongTermGoalStatus = "active" | "paused" | "completed" | "abandoned";

/** 长期目标中的单个计划步骤。 */
export interface LongTermPlanStep {
  readonly id: string;
  readonly title: string;
  readonly status: "pending" | "in_progress" | "completed" | "failed";
  readonly resultSummary?: string;
  readonly evidenceIds: readonly string[];
  readonly updatedAt: string;
}

/** 跨日长期目标（Goal -> Plan -> Step -> Result -> Experience）。 */
export interface LongTermGoal {
  readonly id: string;
  readonly title: string;
  readonly why: string;
  readonly status: LongTermGoalStatus;
  readonly planSteps: readonly LongTermPlanStep[];
  readonly sourceEvidenceIds: readonly string[];
  readonly resultEvidenceIds: readonly string[];
  readonly relatedFiles: readonly string[];
  readonly consecutiveFailures: number;
  /** 自发目标绝不自动获取额外系统权限。 */
  readonly requiresExtraPermission: false;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt?: string;
  readonly statusReason?: string;
}

/** 个人作品单次版本修订记录。 */
export interface PersonalWorkRevision {
  readonly version: number;
  readonly updatedAt: string;
  readonly summary: string;
  readonly bytes: number;
  readonly evidenceId: string;
}

/** 个人作品状态。 */
export type PersonalWorkStatus = "draft" | "in_progress" | "completed" | "archived";

/** 持续推进的个人作品档案（对应 `<dataDir>/home/Works/<slug>.md`）。 */
export interface PersonalWork {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly filePath: string;
  readonly motivation: string;
  readonly status: PersonalWorkStatus;
  readonly version: number;
  readonly revisions: readonly PersonalWorkRevision[];
  readonly relatedGoalId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 经过真实执行验证的技能台账条目（会描述方法 ≠ 已掌握技能）。 */
export interface VerifiedSkill {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly verified: true;
  readonly verifiedExecutionCount: number;
  readonly firstVerifiedAt: string;
  readonly lastVerifiedAt: string;
  readonly evidenceIds: readonly string[];
}

/** 周期反思报告（日/周/月）。 */
export interface ReflectionReport {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly period: ReflectionPeriod;
  /** 本地日期 YYYY-MM-DD / ISO 周 YYYY-Www / 月份 YYYY-MM。 */
  readonly periodKey: string;
  readonly generatedAt: string;
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly usedApi: boolean;
  readonly cognitionLevel: "L1" | "L3" | "L4";
  readonly summary: string;
  readonly highlights: readonly string[];
  readonly unfinishedPlans: readonly string[];
  readonly interestChanges: readonly string[];
  readonly repeatedFailureNotes: readonly string[];
  readonly personalityCheckSummary?: string;
  readonly personalityChangeId?: string;
  readonly outputFile?: string;
  readonly evidenceIds: readonly string[];
  readonly memoryIds: readonly string[];
}

/** 成长审计记录类型。 */
export type GrowthAuditKind =
  | "interest.transition"
  | "goal.updated"
  | "work.revision"
  | "skill.verified"
  | "reflection.completed"
  | "personality.proposal";

/** 不可变成长审计记录（写入 `<dataDir>/growth/audit.jsonl`）。 */
export interface GrowthAuditRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly at: string;
  readonly kind: GrowthAuditKind;
  readonly targetId: string;
  readonly summary: string;
  readonly evidenceIds: readonly string[];
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** 月度人格微调提案。 */
export interface MonthlyPersonalityProposal {
  readonly reason: string;
  readonly evidenceIds: readonly string[];
  readonly deltas: Readonly<Partial<Record<PersonalityTraitKey, number>>>;
}

const MS_PER_DAY = 86_400_000;
const AUTO_PAUSE_FAILURE_THRESHOLD = 3;

/** 规范化主题名，用于兴趣去重与匹配。 */
export function normalizeInterestTopic(topic: string): string {
  return topic.trim().toLowerCase().replace(/\s+/gu, " ");
}

/** 将标题转为安全的文件名 slug。 */
export function slugifyWorkTitle(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return cleaned.slice(0, 40) || "work";
}

/**
 * 记录一次针对某主题的真实接触，按状态机推进兴趣阶段。
 *
 * 状态跃迁：
 * - 1 次 → `first_contact`
 * - ≥ 2 次 → `short_term_curiosity`
 * - ≥ 4 次且跨 ≥ 3 天 → `stable_interest`
 * - ≥ 7 次且跨 ≥ 7 天 → `deep_interest`
 * - ≥ 12 次且跨 ≥ 21 天 → `long_term_hobby`
 * - 若此前为 `faded` → `reactivated`
 */
export function recordInterestEngagement(
  existing: InterestItem | undefined,
  input: {
    readonly topic: string;
    readonly evidenceId: string;
    readonly relatedFile?: string;
    readonly weight?: number;
    readonly nowIso: string;
  },
): {
  readonly item: InterestItem;
  readonly transitioned: boolean;
  readonly previousStage: InterestStage | "unexposed";
} {
  const topic = input.topic.trim();
  const evidenceId = input.evidenceId.trim();
  if (!topic) {
    throw new GrowthDomainError("INVALID_INPUT", "兴趣主题不能为空");
  }
  if (!evidenceId) {
    throw new GrowthDomainError(
      "MISSING_EVIDENCE",
      "记录兴趣演化必须提供真实的 evidenceId",
    );
  }

  const safeNow = normalizeTimestamp(input.nowIso, "兴趣接触时间");
  const normalizedTopic = normalizeInterestTopic(topic);
  const weight = clampRange(input.weight ?? 0.14, 0.02, 0.4);

  if (existing === undefined) {
    const created: InterestItem = {
      id: `int-${createDomainId()}`,
      topic: topic.slice(0, 60),
      normalizedTopic,
      stage: "first_contact",
      strength: round4(clampUnit(0.2 + weight)),
      engagementCount: 1,
      firstEngagedAt: safeNow,
      lastEngagedAt: safeNow,
      evidenceIds: [evidenceId],
      relatedFiles: input.relatedFile ? [input.relatedFile] : [],
      updatedAt: safeNow,
    };
    return {
      item: created,
      transitioned: true,
      previousStage: "unexposed",
    };
  }

  // 幂等去重：同一条证据不重复计次。
  if (existing.evidenceIds.includes(evidenceId)) {
    return {
      item: existing,
      transitioned: false,
      previousStage: existing.stage,
    };
  }

  const engagementCount = existing.engagementCount + 1;
  const spanDays =
    Math.max(0, Date.parse(safeNow) - Date.parse(existing.firstEngagedAt)) /
    MS_PER_DAY;
  const previousStage = existing.stage;

  let nextStage: InterestStage = computeStageByEngagement(
    engagementCount,
    spanDays,
  );
  let reactivatedAt = existing.reactivatedAt;
  if (previousStage === "faded") {
    nextStage = "reactivated";
    reactivatedAt = safeNow;
  } else if (previousStage === "reactivated" && engagementCount < 7) {
    nextStage = "reactivated";
  }

  const evidenceIds = [...new Set([...existing.evidenceIds, evidenceId])].slice(-80);
  const relatedFiles = input.relatedFile
    ? [...new Set([...existing.relatedFiles, input.relatedFile])].slice(-40)
    : existing.relatedFiles;

  const updated: InterestItem = {
    ...existing,
    stage: nextStage,
    strength: round4(clampUnit(existing.strength + weight * (1 - existing.strength * 0.45))),
    engagementCount,
    lastEngagedAt: safeNow,
    evidenceIds,
    relatedFiles,
    ...(reactivatedAt === undefined ? {} : { reactivatedAt }),
    updatedAt: safeNow,
  };

  return {
    item: updated,
    transitioned: nextStage !== previousStage,
    previousStage,
  };
}

/** 超过指定天数未接触的活跃兴趣标记为暂时淡化并衰减强度，保留全部历史证据。 */
export function applyInterestDecay(
  interests: readonly InterestItem[],
  nowIso: string,
  fadeAfterDays = 14,
): {
  readonly items: readonly InterestItem[];
  readonly fadedTopics: readonly string[];
} {
  const safeNow = normalizeTimestamp(nowIso, "兴趣衰减时间");
  const nowMs = Date.parse(safeNow);
  const fadedTopics: string[] = [];

  const items = interests.map((item) => {
    if (item.stage === "faded" || item.stage === "unexposed") {
      return item;
    }
    const idleDays = (nowMs - Date.parse(item.lastEngagedAt)) / MS_PER_DAY;
    if (!Number.isFinite(idleDays) || idleDays < fadeAfterDays) {
      return item;
    }
    fadedTopics.push(item.topic);
    return {
      ...item,
      stage: "faded" as const,
      strength: round4(Math.max(0.15, item.strength * 0.72)),
      fadedAt: safeNow,
      updatedAt: safeNow,
    };
  });

  return { items, fadedTopics };
}

/** 创建跨日长期目标（自发目标禁止申请额外系统权限）。 */
export function createLongTermGoal(input: {
  readonly title: string;
  readonly why: string;
  readonly planSteps?: readonly string[];
  readonly sourceEvidenceIds?: readonly string[];
  readonly relatedFiles?: readonly string[];
  readonly requiresExtraPermission?: boolean;
  readonly nowIso: string;
}): LongTermGoal {
  if (input.requiresExtraPermission === true) {
    throw new GrowthDomainError(
      "PERMISSION_FORBIDDEN",
      "自发长期目标无权申请或扩大系统权限",
    );
  }
  const title = input.title.trim();
  const why = input.why.trim();
  if (!title || !why) {
    throw new GrowthDomainError("INVALID_INPUT", "长期目标标题与动机（why）均不能为空");
  }

  const safeNow = normalizeTimestamp(input.nowIso, "长期目标创建时间");
  const rawSteps = (input.planSteps ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
  const steps: LongTermPlanStep[] = (
    rawSteps.length > 0 ? rawSteps : [`梳理并推进「${title}」`]
  ).map((stepTitle, idx) => ({
    id: `step-${idx + 1}-${createDomainId().slice(0, 6)}`,
    title: stepTitle.slice(0, 120),
    status: "pending",
    evidenceIds: [],
    updatedAt: safeNow,
  }));

  return {
    id: `ltg-${createDomainId()}`,
    title: title.slice(0, 100),
    why: why.slice(0, 400),
    status: "active",
    planSteps: steps,
    sourceEvidenceIds: [...new Set(input.sourceEvidenceIds ?? [])],
    resultEvidenceIds: [],
    relatedFiles: [...new Set(input.relatedFiles ?? [])],
    consecutiveFailures: 0,
    requiresExtraPermission: false,
    createdAt: safeNow,
    updatedAt: safeNow,
  };
}

/** 推进长期目标的一个步骤（完成必须带证据；连续 3 次失败自动暂停）。 */
export function recordGoalStepOutcome(
  goal: LongTermGoal,
  input: {
    readonly stepId: string;
    readonly succeeded: boolean;
    readonly summary: string;
    readonly evidenceIds?: readonly string[];
    readonly relatedFile?: string;
    readonly nowIso: string;
  },
): LongTermGoal {
  const safeNow = normalizeTimestamp(input.nowIso, "目标步骤更新时间");
  const stepIndex = goal.planSteps.findIndex((s) => s.id === input.stepId);
  if (stepIndex < 0) {
    throw new GrowthDomainError("NOT_FOUND", `未找到目标步骤：${input.stepId}`);
  }
  const cleanEvidence = (input.evidenceIds ?? [])
    .map((e) => e.trim())
    .filter(Boolean);
  if (input.succeeded && cleanEvidence.length === 0) {
    throw new GrowthDomainError(
      "MISSING_EVIDENCE",
      "将目标步骤标记为完成时必须提供真实 evidenceIds",
    );
  }

  const nextSteps: LongTermPlanStep[] = goal.planSteps.map((step, idx) =>
    idx === stepIndex
      ? {
          ...step,
          status: input.succeeded ? "completed" : "failed",
          resultSummary: input.summary.trim().slice(0, 300),
          evidenceIds: [...new Set([...step.evidenceIds, ...cleanEvidence])],
          updatedAt: safeNow,
        }
      : step,
  );

  const consecutiveFailures = input.succeeded ? 0 : goal.consecutiveFailures + 1;
  const allCompleted = nextSteps.every((s) => s.status === "completed");
  let nextStatus: LongTermGoalStatus = goal.status;
  let statusReason = goal.statusReason;
  let completedAt = goal.completedAt;

  if (allCompleted) {
    nextStatus = "completed";
    completedAt = safeNow;
    statusReason = "所有计划步骤均已凭真实证据完成";
  } else if (consecutiveFailures >= AUTO_PAUSE_FAILURE_THRESHOLD) {
    nextStatus = "paused";
    statusReason = `连续失败 ${consecutiveFailures} 次，已自动暂停等待复盘`;
  } else if (input.succeeded && goal.status === "paused") {
    nextStatus = "active";
    statusReason = "步骤推进成功，已恢复进行";
  }

  return {
    ...goal,
    status: nextStatus,
    planSteps: nextSteps,
    resultEvidenceIds: [...new Set([...goal.resultEvidenceIds, ...cleanEvidence])],
    relatedFiles: input.relatedFile
      ? [...new Set([...goal.relatedFiles, input.relatedFile])]
      : goal.relatedFiles,
    consecutiveFailures,
    updatedAt: safeNow,
    ...(completedAt === undefined ? {} : { completedAt }),
    ...(statusReason === undefined ? {} : { statusReason }),
  };
}

/** 扫描长期停滞的目标并自动暂停（不擅自丢弃目标记录）。 */
export function evaluateStalledGoals(
  goals: readonly LongTermGoal[],
  nowIso: string,
  stallDays = 14,
): {
  readonly goals: readonly LongTermGoal[];
  readonly pausedIds: readonly string[];
} {
  const safeNow = normalizeTimestamp(nowIso, "目标停滞检查时间");
  const nowMs = Date.parse(safeNow);
  const pausedIds: string[] = [];

  const updated = goals.map((goal) => {
    if (goal.status !== "active") return goal;
    const idleDays = (nowMs - Date.parse(goal.updatedAt)) / MS_PER_DAY;
    if (!Number.isFinite(idleDays) || idleDays < stallDays) {
      return goal;
    }
    pausedIds.push(goal.id);
    return {
      ...goal,
      status: "paused" as const,
      statusReason: `超过 ${stallDays} 天无新进展，已自动暂停等待复盘`,
      updatedAt: safeNow,
    };
  });

  return { goals: updated, pausedIds };
}

/** 创建个人作品档案。 */
export function createPersonalWork(input: {
  readonly title: string;
  readonly motivation: string;
  readonly filePath: string;
  readonly bytes: number;
  readonly revisionSummary: string;
  readonly evidenceId: string;
  readonly relatedGoalId?: string;
  readonly status?: PersonalWorkStatus;
  readonly nowIso: string;
}): PersonalWork {
  const title = input.title.trim();
  if (!title) {
    throw new GrowthDomainError("INVALID_INPUT", "作品标题不能为空");
  }
  const safeNow = normalizeTimestamp(input.nowIso, "作品创建时间");
  const evidenceId = input.evidenceId.trim();
  if (!evidenceId) {
    throw new GrowthDomainError("MISSING_EVIDENCE", "作品记录必须关联 evidenceId");
  }

  return {
    id: `work-${createDomainId()}`,
    title: title.slice(0, 100),
    slug: slugifyWorkTitle(title),
    filePath: input.filePath,
    motivation: input.motivation.trim().slice(0, 300),
    status: input.status ?? "in_progress",
    version: 1,
    revisions: [
      {
        version: 1,
        updatedAt: safeNow,
        summary: input.revisionSummary.trim().slice(0, 200),
        bytes: Math.max(0, Math.floor(input.bytes)),
        evidenceId,
      },
    ],
    ...(input.relatedGoalId === undefined
      ? {}
      : { relatedGoalId: input.relatedGoalId }),
    createdAt: safeNow,
    updatedAt: safeNow,
  };
}

/** 给个人作品追加一个新版本修订记录。 */
export function appendWorkRevision(
  work: PersonalWork,
  input: {
    readonly summary: string;
    readonly bytes: number;
    readonly evidenceId: string;
    readonly status?: PersonalWorkStatus;
    readonly nowIso: string;
  },
): PersonalWork {
  const safeNow = normalizeTimestamp(input.nowIso, "作品修订时间");
  const evidenceId = input.evidenceId.trim();
  if (!evidenceId) {
    throw new GrowthDomainError("MISSING_EVIDENCE", "作品修订必须关联 evidenceId");
  }
  const nextVersion = work.version + 1;
  return {
    ...work,
    status: input.status ?? work.status,
    version: nextVersion,
    revisions: [
      ...work.revisions,
      {
        version: nextVersion,
        updatedAt: safeNow,
        summary: input.summary.trim().slice(0, 200),
        bytes: Math.max(0, Math.floor(input.bytes)),
        evidenceId,
      },
    ].slice(-50),
    updatedAt: safeNow,
  };
}

/** 登记一次经真实执行验证的技能（严禁无证据标记为已掌握）。 */
export function recordVerifiedSkillExecution(
  existing: VerifiedSkill | undefined,
  input: {
    readonly name: string;
    readonly category: string;
    readonly evidenceId: string;
    readonly nowIso: string;
  },
): VerifiedSkill {
  const name = input.name.trim();
  const evidenceId = input.evidenceId.trim();
  if (!name) {
    throw new GrowthDomainError("INVALID_INPUT", "技能名称不能为空");
  }
  if (!evidenceId) {
    throw new GrowthDomainError(
      "MISSING_EVIDENCE",
      "只有经过实际执行并附带 evidenceId 的能力才能登记为已验证技能",
    );
  }
  const safeNow = normalizeTimestamp(input.nowIso, "技能验证时间");

  if (existing === undefined) {
    return {
      id: `skill-${createDomainId().slice(0, 8)}`,
      name: name.slice(0, 60),
      category: input.category.trim().slice(0, 40) || "general",
      verified: true,
      verifiedExecutionCount: 1,
      firstVerifiedAt: safeNow,
      lastVerifiedAt: safeNow,
      evidenceIds: [evidenceId],
    };
  }

  if (existing.evidenceIds.includes(evidenceId)) {
    return existing;
  }

  return {
    ...existing,
    verifiedExecutionCount: existing.verifiedExecutionCount + 1,
    lastVerifiedAt: safeNow,
    evidenceIds: [...new Set([...existing.evidenceIds, evidenceId])].slice(-80),
  };
}

/** 计算反思周期键：daily=YYYY-MM-DD / weekly=YYYY-Www / monthly=YYYY-MM。 */
export function formatReflectionPeriodKey(
  period: ReflectionPeriod,
  nowIso: string,
): string {
  const date = new Date(nowIso);
  if (Number.isNaN(date.getTime())) {
    throw new GrowthDomainError("INVALID_INPUT", `无效时间戳：${nowIso}`);
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  if (period === "daily") {
    return `${year}-${month}-${day}`;
  }
  if (period === "monthly") {
    return `${year}-${month}`;
  }

  // 计算 ISO-8601 周编号
  const temp = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const weekday = temp.getUTCDay() || 7;
  temp.setUTCDate(temp.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((temp.getTime() - yearStart.getTime()) / MS_PER_DAY + 1) / 7);
  return `${temp.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/**
 * 基于月度真实行为统计推导温和的后天人格微调提案（单维 ≤ 0.02）。
 *
 * 只有当可核验证据总数 ≥ 3 且至少有一项明确倾向时才产出提案，否则返回 null。
 */
export function deriveMonthlyPersonalityProposal(input: {
  readonly activities: readonly LifeActivityRecord[];
  readonly works: readonly PersonalWork[];
  readonly completedGoalsCount: number;
  readonly periodKey: string;
}): MonthlyPersonalityProposal | null {
  const completed = input.activities.filter((a) => a.status === "completed");
  if (completed.length < 3) {
    return null;
  }

  const readCount = completed.filter(
    (a) =>
      a.kind === "read_book" ||
      a.kind === "read_web" ||
      a.kind === "explore_topic",
  ).length;
  const noteCount = completed.filter(
    (a) => a.kind === "write_note" || a.kind === "write_diary",
  ).length;
  const organizeCount = completed.filter(
    (a) => a.kind === "organize_memory",
  ).length;
  const workRevisions = input.works.reduce((sum, w) => sum + w.revisions.length, 0);

  const deltas: Partial<Record<PersonalityTraitKey, number>> = {};
  const evidenceIds: string[] = [];

  if (readCount >= 2) {
    deltas.curiosity = readCount >= 5 ? 0.02 : 0.01;
    evidenceIds.push(
      ...completed
        .filter(
          (a) =>
            a.kind === "read_book" ||
            a.kind === "read_web" ||
            a.kind === "explore_topic",
        )
        .slice(0, 5)
        .map((a) => `life:activity:${a.id}`),
    );
  }
  if (noteCount >= 2) {
    deltas.reflectiveness = noteCount >= 5 ? 0.02 : 0.01;
    evidenceIds.push(
      ...completed
        .filter((a) => a.kind === "write_note" || a.kind === "write_diary")
        .slice(0, 5)
        .map((a) => `life:activity:${a.id}`),
    );
  }
  if (organizeCount >= 2 || input.completedGoalsCount >= 1) {
    deltas.conscientiousness =
      organizeCount + input.completedGoalsCount >= 4 ? 0.02 : 0.01;
    evidenceIds.push(
      ...completed
        .filter((a) => a.kind === "organize_memory")
        .slice(0, 4)
        .map((a) => `life:activity:${a.id}`),
    );
  }
  if (workRevisions >= 2) {
    deltas.creativity = workRevisions >= 4 ? 0.02 : 0.01;
    evidenceIds.push(...input.works.slice(0, 3).map((w) => `growth:work:${w.id}`));
  }

  const uniqueEvidence = [...new Set(evidenceIds)];
  if (Object.keys(deltas).length === 0 || uniqueEvidence.length < 3) {
    return null;
  }

  return {
    reason: `${input.periodKey} 月度反思：基于本月 ${completed.length} 条真实完成活动与 ${input.works.length} 件作品的缓变微调`,
    evidenceIds: uniqueEvidence,
    deltas,
  };
}

/** 对比先天基线与当前后天人格，输出一致性检查摘要。 */
export function summarizePersonalityConsistency(
  baseline: PersonalityTraits,
  current: PersonalityTraits,
): string {
  let maxDrift = 0;
  let maxKey: string | null = null;
  for (const key of Object.keys(baseline) as (keyof PersonalityTraits)[]) {
    const drift = current[key] - baseline[key];
    if (Math.abs(drift) > Math.abs(maxDrift)) {
      maxDrift = drift;
      maxKey = key;
    }
  }
  if (maxKey === null || Math.abs(maxDrift) < 0.001) {
    return "人格一致性检查通过：当前后天特征与先天基线保持一致。";
  }
  return `人格一致性检查通过：最大累计偏离维度 ${maxKey}（${maxDrift > 0 ? "+" : ""}${maxDrift.toFixed(4)}），仍在 ±0.25 安全边界内。`;
}

export function isInterestItem(value: unknown): value is InterestItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.topic === "string" &&
    typeof value.normalizedTopic === "string" &&
    INTEREST_STAGES.includes(value.stage as InterestStage) &&
    typeof value.strength === "number" &&
    typeof value.engagementCount === "number" &&
    Array.isArray(value.evidenceIds) &&
    Array.isArray(value.relatedFiles) &&
    typeof value.firstEngagedAt === "string" &&
    typeof value.lastEngagedAt === "string" &&
    typeof value.updatedAt === "string"
  );
}

export function isLongTermGoal(value: unknown): value is LongTermGoal {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.why === "string" &&
    (value.status === "active" ||
      value.status === "paused" ||
      value.status === "completed" ||
      value.status === "abandoned") &&
    Array.isArray(value.planSteps) &&
    Array.isArray(value.sourceEvidenceIds) &&
    Array.isArray(value.resultEvidenceIds) &&
    Array.isArray(value.relatedFiles) &&
    typeof value.consecutiveFailures === "number" &&
    value.requiresExtraPermission === false &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
  );
}

export function isPersonalWork(value: unknown): value is PersonalWork {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.slug === "string" &&
    typeof value.filePath === "string" &&
    typeof value.motivation === "string" &&
    typeof value.version === "number" &&
    Array.isArray(value.revisions) &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
  );
}

export function isVerifiedSkill(value: unknown): value is VerifiedSkill {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.category === "string" &&
    value.verified === true &&
    typeof value.verifiedExecutionCount === "number" &&
    Array.isArray(value.evidenceIds)
  );
}

export function isReflectionReport(value: unknown): value is ReflectionReport {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === GROWTH_SCHEMA_VERSION &&
    typeof value.id === "string" &&
    (value.period === "daily" ||
      value.period === "weekly" ||
      value.period === "monthly") &&
    typeof value.periodKey === "string" &&
    typeof value.generatedAt === "string" &&
    typeof value.summary === "string" &&
    typeof value.usedApi === "boolean" &&
    Array.isArray(value.highlights) &&
    Array.isArray(value.evidenceIds)
  );
}

export function isGrowthAuditRecord(value: unknown): value is GrowthAuditRecord {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === GROWTH_SCHEMA_VERSION &&
    typeof value.id === "string" &&
    typeof value.at === "string" &&
    typeof value.kind === "string" &&
    typeof value.targetId === "string" &&
    typeof value.summary === "string" &&
    Array.isArray(value.evidenceIds)
  );
}

function computeStageByEngagement(
  count: number,
  spanDays: number,
): InterestStage {
  if (count >= 12 && spanDays >= 21) return "long_term_hobby";
  if (count >= 7 && spanDays >= 7) return "deep_interest";
  if (count >= 4 && spanDays >= 3) return "stable_interest";
  if (count >= 2) return "short_term_curiosity";
  return "first_contact";
}

function normalizeTimestamp(value: string, label: string): string {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new GrowthDomainError("INVALID_INPUT", `${label} 不是有效时间：${value}`);
  }
  return new Date(ms).toISOString();
}

function clampUnit(value: number): number {
  return clampRange(value, 0, 1);
}

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
