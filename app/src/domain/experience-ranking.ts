import type { MemoryScoreAdjustInput, MemoryType } from "persistent-memory";
import {
  DEFAULT_ARCHIVED_SUMMARY_WEIGHT,
  DEFAULT_DEMOTED_WEIGHT,
  readExperienceMetadata,
  type ExperienceSource,
  type ExperienceSubjectType,
  type ExperienceVerification,
} from "./experience.js";

const MS_PER_DAY = 86_400_000;
const RECENCY_HALF_LIFE_DAYS = 30;

const VERIFICATION_WEIGHT: Readonly<Record<ExperienceVerification, number>> = {
  confirmed: 1.05,
  unverified: 0.9,
  disputed: 0.78,
};

const SOURCE_WEIGHT: Readonly<Record<ExperienceSource, number>> = {
  observed: 1.0,
  action_result: 1.0,
  reading: 1.0,
  conversation: 1.0,
  reflection: 0.95,
  inference: 0.82,
  imagination: 0.6,
};

const TYPE_WEIGHT: Readonly<Record<MemoryType, number>> = {
  preference: 1.12,
  instruction: 1.12,
  fact: 1.08,
  event: 1.02,
  note: 1.0,
};

const SELF_QUERY_HINT =
  /(?:你自己|你出生|你诞生|你做过|你完成了|你经历过|你派活|你的出生|你的名字)/u;
const OWNER_QUERY_HINT =
  /(?:我喜欢|我的|我平时|我住|我习惯|用户喜欢|用户住|用户习惯|用户偏好|用户常住)/u;

/** 根据查询句识别主客体相关性线索。 */
export function inferQuerySubjectHints(
  text: string | undefined,
): readonly ExperienceSubjectType[] {
  const trimmed = (text ?? "").trim();
  if (!trimmed) {
    return [];
  }

  const hints: ExperienceSubjectType[] = [];
  if (SELF_QUERY_HINT.test(trimmed)) {
    hints.push("self");
  }
  if (OWNER_QUERY_HINT.test(trimmed)) {
    hints.push("owner");
  }
  return hints;
}

/**
 * 综合检索评分：语义/词项相关度 × 重要性 × 时间相关性 × 可信度 × 主体相关性 × 遗忘降权 × 类型权重。
 *
 * - 无相关命中（`baseScore <= 0`）直接返回 0，避免高重要性无关记忆硬挤上下文；
 * - `local_only` 记忆即使误入也强制返回 0（主拦截仍在上游 `excludeMemory`）。
 */
export function computeExperienceScore(input: MemoryScoreAdjustInput): number {
  if (!Number.isFinite(input.baseScore) || input.baseScore <= 0) {
    return 0;
  }

  const meta = readExperienceMetadata(input.memory);
  if (meta.privacy === "local_only") {
    return 0;
  }

  const importanceFactor = 0.75 + 0.5 * meta.importance;
  const referenceIso = meta.occurredAt || input.memory.updatedAt;
  const referenceMs = Date.parse(referenceIso);
  const ageDays =
    Number.isFinite(referenceMs) && Number.isFinite(input.nowMs)
      ? Math.max(0, (input.nowMs - referenceMs) / MS_PER_DAY)
      : RECENCY_HALF_LIFE_DAYS;
  const recencyFactor = 0.85 + 0.3 * 0.5 ** (ageDays / RECENCY_HALF_LIFE_DAYS);

  const confidenceFactor = 0.7 + 0.35 * meta.confidence;
  const verificationFactor = VERIFICATION_WEIGHT[meta.verification] ?? 0.9;
  const sourceFactor = SOURCE_WEIGHT[meta.source] ?? 0.9;

  const subjectFactor = resolveSubjectFactor(meta.subjectType, meta.subjectId, input.query);

  const forgettingFactor =
    meta.forgetting?.stage === "demoted"
      ? (meta.forgetting.weightMultiplier ?? DEFAULT_DEMOTED_WEIGHT)
      : meta.forgetting?.stage === "archived_summary"
        ? (meta.forgetting.weightMultiplier ?? DEFAULT_ARCHIVED_SUMMARY_WEIGHT)
        : 1.0;

  const typeFactor = TYPE_WEIGHT[input.memory.type] ?? 1.0;

  const score =
    input.baseScore *
    importanceFactor *
    recencyFactor *
    confidenceFactor *
    verificationFactor *
    sourceFactor *
    subjectFactor *
    forgettingFactor *
    typeFactor;

  return Math.round(Math.max(0, score) * 10_000) / 10_000;
}

/** 创建供 `HybridMemoryRanker` / `TopicMemoryRanker` 使用的综合评分调整器。 */
export function createExperienceScoreAdjuster(): (
  input: MemoryScoreAdjustInput,
) => number {
  return (input) => computeExperienceScore(input);
}

function resolveSubjectFactor(
  subjectType: ExperienceSubjectType,
  subjectId: string,
  query: MemoryScoreAdjustInput["query"],
): number {
  const preferredTypes = readStringArray(query.context?.["preferredSubjectTypes"]);
  const preferredIds = readStringArray(query.context?.["preferredSubjectIds"]);
  const hints =
    preferredTypes.length > 0 ? preferredTypes : inferQuerySubjectHints(query.text);

  if (preferredIds.includes(subjectId) || hints.includes(subjectType)) {
    return 1.12;
  }

  return 1.0;
}

function readStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}
