import type { Memory, MemorySource, MemoryType, TopicConflictResolution } from "persistent-memory";
import { isOwnerDesktopActivityText } from "./environment.js";

/** ExperienceMetadata 当前结构版本号。 */
export const EXPERIENCE_SCHEMA_VERSION = 1 as const;

/** 记忆归属主体类型。 */
export type ExperienceSubjectType =
  | "self"
  | "owner"
  | "person"
  | "environment"
  | "unknown";

/** 经历/记忆的形成来源。 */
export type ExperienceSource =
  | "observed"
  | "conversation"
  | "action_result"
  | "reading"
  | "reflection"
  | "inference"
  | "imagination";

/** 隐私外发级别；`local_only` 严禁发往外部模型或外部向量服务。 */
export type ExperiencePrivacy = "public" | "private" | "local_only";

/** 真伪核实状态。 */
export type ExperienceVerification = "confirmed" | "unverified" | "disputed";

/** 三级遗忘所处的生命周期阶段。 */
export type ExperienceForgettingStage = "active" | "demoted" | "archived_summary";

/** 冲突保留与替代关系元数据。 */
export interface ExperienceConflictMeta {
  readonly status: "disputed" | "superseded";
  readonly relatedMemoryIds: readonly string[];
  readonly reason?: string;
  readonly markedAt: string;
}

/** 遗忘降权或归档摘要元数据。 */
export interface ExperienceForgettingMeta {
  readonly stage: ExperienceForgettingStage;
  readonly weightMultiplier: number;
  readonly updatedAt: string;
  readonly summarizedIntoId?: string;
  readonly summaryOfIds?: readonly string[];
  readonly reason?: string;
}

/**
 * 存放在 `memory.metadata.kotana` 命名空间下的经历元数据。
 *
 * 与 Stage 1 出生记忆字段（`birthRecord`、`individualId`）完全向后兼容，
 * 旧记忆没有 `metadata.kotana` 时仅在读取侧投影为 `unknown` / `unverified`。
 */
export interface ExperienceMetadata {
  readonly schemaVersion: 1;
  readonly subjectId: string;
  readonly subjectType: ExperienceSubjectType;
  readonly source: ExperienceSource;
  readonly confidence: number;
  readonly importance: number;
  readonly occurredAt: string;
  readonly evidenceIds: readonly string[];
  readonly privacy: ExperiencePrivacy;
  readonly verification: ExperienceVerification;
  readonly conflict?: ExperienceConflictMeta;
  readonly forgetting?: ExperienceForgettingMeta;
  /** Stage 1 出生记忆兼容标记。 */
  readonly birthRecord?: boolean;
  /** Stage 1 出生记忆关联的个体 ID。 */
  readonly individualId?: string;
}

/** 读取侧兼容解析结果；标明是否为历史无元数据的旧记忆。 */
export interface ResolvedExperienceMetadata extends ExperienceMetadata {
  readonly isLegacy: boolean;
}

/** 写入门禁输入。 */
export interface ExperienceWriteInput {
  readonly content: string;
  readonly type?: MemoryType;
  readonly channelSource?: MemorySource;
  readonly subjectType?: ExperienceSubjectType;
  readonly subjectId?: string;
  readonly source?: ExperienceSource;
  readonly confidence?: number;
  readonly importance?: number;
  readonly occurredAt?: string;
  readonly evidenceIds?: readonly string[];
  readonly privacy?: ExperiencePrivacy;
  readonly verification?: ExperienceVerification;
  readonly conflict?: ExperienceConflictMeta;
  readonly forgetting?: ExperienceForgettingMeta;
  readonly birthRecord?: boolean;
  readonly individualId?: string;
}

/** 写入门禁输出结果。 */
export interface ExperienceGuardResult {
  readonly metadata: ExperienceMetadata;
  readonly adjusted: boolean;
  readonly reasons: readonly string[];
}

/** 一级遗忘（降权）默认权重乘数。 */
export const DEFAULT_DEMOTED_WEIGHT = 0.35;

/** 二级遗忘（归档摘要）默认权重乘数。 */
export const DEFAULT_ARCHIVED_SUMMARY_WEIGHT = 0.75;

const SUBJECT_TYPES = new Set<ExperienceSubjectType>([
  "self",
  "owner",
  "person",
  "environment",
  "unknown",
]);

const EXPERIENCE_SOURCES = new Set<ExperienceSource>([
  "observed",
  "conversation",
  "action_result",
  "reading",
  "reflection",
  "inference",
  "imagination",
]);

const PRIVACY_LEVELS = new Set<ExperiencePrivacy>([
  "public",
  "private",
  "local_only",
]);

const VERIFICATIONS = new Set<ExperienceVerification>([
  "confirmed",
  "unverified",
  "disputed",
]);

const DEFAULT_IMPORTANCE_BY_TYPE: Readonly<Record<MemoryType, number>> = {
  instruction: 0.7,
  preference: 0.65,
  fact: 0.6,
  event: 0.55,
  note: 0.5,
};

/** 命中这些表达时，内容归属于用户/开发者而非 Kotana 自身。 */
const OWNER_SUBJECT_PATTERN =
  /(?:^|[，。；\s])(?:用户|主人|开发者)(?:喜欢|偏好|习惯|常住|住在|讨厌|不想|希望|要求|使用|养了|计划|打算|觉得|认为|的|去|在|对|喝|吃|爱)/u;

/** 命中想象/虚构/脑洞表达，禁止标为已确认亲身经历。 */
const IMAGINATION_PATTERN =
  /(?:想象|虚构|脑洞|假设|假如|小说里|梦里|编造|幻想)/u;

/** 命中计划/未来/推测/未完成表达，禁止标为已确认事实或已完成亲身经历。 */
const NON_CONFIRMED_PATTERN =
  /(?:计划|打算|准备去|准备读|准备看|准备写|准备做|想要|以后要|下周|明天|预计|待办|未完成|还没读|还没看|还没做|尚未完成|尚未读完|猜测|推测|可能|大概|也许|似乎|应该会|估计|推断)/u;

/** 亲身经历型来源；标为 self + confirmed 时必须具备至少一条证据 ID。 */
const EVIDENCE_REQUIRED_SELF_SOURCES = new Set<ExperienceSource>([
  "observed",
  "action_result",
  "reading",
]);

/** 判断记忆是否已包含 `metadata.kotana` 结构。 */
export function hasExperienceMetadata(
  target: Pick<Memory, "metadata"> | { readonly metadata?: Readonly<Record<string, unknown>> },
): boolean {
  return isRecord(target.metadata?.["kotana"]);
}

/**
 * 兼容读取一条记忆的 `ExperienceMetadata`。
 *
 * - 旧记忆（无 `metadata.kotana`）：纯投影返回，`subjectType` 与 `subjectId`
 *   严格标为 `"unknown"`，`verification` 标为 `"unverified"`，绝不默认归入 `"self"`。
 * - Stage 1 出生记忆（部分字段）：保留 `birthRecord` 与 `individualId`，并补齐
 *   `subjectId`、`confidence`、`importance`、`occurredAt`、`evidenceIds`、`privacy`。
 */
export function readExperienceMetadata(
  memory: Pick<Memory, "type" | "source" | "metadata" | "createdAt">,
): ResolvedExperienceMetadata {
  const rawKotana = readRawKotana(memory.metadata);

  if (rawKotana === undefined) {
    return {
      isLegacy: true,
      schemaVersion: EXPERIENCE_SCHEMA_VERSION,
      subjectId: "unknown",
      subjectType: "unknown",
      source: mapLegacyChannelSource(memory.source),
      confidence: 0.5,
      importance: DEFAULT_IMPORTANCE_BY_TYPE[memory.type] ?? 0.5,
      occurredAt: memory.createdAt,
      evidenceIds: [],
      privacy: "private",
      verification: "unverified",
    };
  }

  const isBirthRecord = rawKotana["birthRecord"] === true;
  const individualId =
    typeof rawKotana["individualId"] === "string" && rawKotana["individualId"].trim()
      ? rawKotana["individualId"].trim()
      : undefined;

  const subjectType = parseSubjectType(rawKotana["subjectType"]) ?? "unknown";
  const rawSubjectId = readNonEmptyString(rawKotana["subjectId"]);
  const subjectId =
    rawSubjectId ??
    (subjectType === "self" && individualId !== undefined
      ? individualId
      : subjectType);

  const source =
    parseExperienceSource(rawKotana["source"]) ??
    mapLegacyChannelSource(memory.source);
  const confidence = clampUnit(
    typeof rawKotana["confidence"] === "number"
      ? rawKotana["confidence"]
      : isBirthRecord
        ? 1
        : 0.5,
  );
  const importance = clampUnit(
    typeof rawKotana["importance"] === "number"
      ? rawKotana["importance"]
      : isBirthRecord
        ? 1
        : (DEFAULT_IMPORTANCE_BY_TYPE[memory.type] ?? 0.5),
  );
  const occurredAt =
    readNonEmptyString(rawKotana["occurredAt"]) ?? memory.createdAt;
  const evidenceIds = normalizeEvidenceIds(
    rawKotana["evidenceIds"],
    isBirthRecord && individualId !== undefined
      ? [`birth:${individualId}`]
      : [],
  );
  const privacy = parsePrivacy(rawKotana["privacy"]) ?? "private";
  const verification = parseVerification(rawKotana["verification"]) ?? "unverified";
  const conflict = parseConflictMeta(rawKotana["conflict"]);
  const forgetting = parseForgettingMeta(rawKotana["forgetting"]);

  return {
    isLegacy: false,
    schemaVersion: EXPERIENCE_SCHEMA_VERSION,
    subjectId,
    subjectType,
    source,
    confidence,
    importance,
    occurredAt,
    evidenceIds,
    privacy,
    verification,
    ...(conflict === undefined ? {} : { conflict }),
    ...(forgetting === undefined ? {} : { forgetting }),
    ...(isBirthRecord ? { birthRecord: true } : {}),
    ...(individualId === undefined ? {} : { individualId }),
  };
}

/**
 * 判断记忆、候选对象或元数据对象是否标记为 `local_only`。
 *
 * `local_only` 记忆严禁送往任何外部模型或外部向量接口。
 */
export function isLocalOnlyMemory(
  target:
    | { readonly metadata?: Readonly<Record<string, unknown>> }
    | Readonly<Record<string, unknown>>
    | undefined,
): boolean {
  if (target === undefined) {
    return false;
  }

  const metadata =
    "metadata" in target &&
    (target.metadata === undefined || isRecord(target.metadata))
      ? target.metadata
      : target;
  const kotana = readRawKotana(metadata);
  return kotana?.["privacy"] === "local_only";
}

/** 在外发模型或向量服务前过滤掉全部 `local_only` 记忆。 */
export function filterOutboundMemories<
  T extends { readonly metadata?: Readonly<Record<string, unknown>> },
>(memories: readonly T[]): readonly T[] {
  return memories.filter((memory) => !isLocalOnlyMemory(memory));
}

/** 提取用于写入查重与主题覆盖隔离的主体作用域键（`${subjectType}:${subjectId}`）。 */
export function getExperienceScopeKey(input: {
  readonly metadata?: Readonly<Record<string, unknown>>;
}): string {
  const kotana = readRawKotana(input.metadata);
  if (kotana === undefined) {
    return "unknown:unknown";
  }

  const subjectType = parseSubjectType(kotana["subjectType"]) ?? "unknown";
  const individualId = readNonEmptyString(kotana["individualId"]);
  const subjectId =
    readNonEmptyString(kotana["subjectId"]) ??
    (subjectType === "self" && individualId !== undefined
      ? individualId
      : subjectType);

  return `${subjectType}:${subjectId}`;
}

/**
 * 写入门禁：强制执行主体隔离、真伪边界与证据约束。
 *
 * 1. 用户偏好/采集活动绝不混入 `self`；
 * 2. 计划/未来/推测/想象/未完成内容绝不标为 `confirmed` 亲身经历；
 * 3. `self` 的已确认亲身经历（observed / action_result / reading）必须有证据 ID。
 */
export function guardExperienceWrite(
  input: ExperienceWriteInput,
): ExperienceGuardResult {
  const reasons: string[] = [];
  const text = input.content.trim();
  const isBirthRecord = input.birthRecord === true;

  let subjectType: ExperienceSubjectType =
    input.subjectType && SUBJECT_TYPES.has(input.subjectType)
      ? input.subjectType
      : "unknown";
  let subjectId =
    readNonEmptyString(input.subjectId) ??
    (subjectType === "self" && readNonEmptyString(input.individualId)
      ? readNonEmptyString(input.individualId)!
      : subjectType);

  let source: ExperienceSource =
    input.source && EXPERIENCE_SOURCES.has(input.source)
      ? input.source
      : mapLegacyChannelSource(input.channelSource);

  let verification: ExperienceVerification =
    input.verification && VERIFICATIONS.has(input.verification)
      ? input.verification
      : "unverified";

  let confidence = clampUnit(
    input.confidence ?? (verification === "confirmed" ? 0.85 : 0.6),
  );
  const importance = clampUnit(
    input.importance ??
      (isBirthRecord
        ? 1
        : (DEFAULT_IMPORTANCE_BY_TYPE[input.type ?? "note"] ?? 0.5)),
  );
  const privacy: ExperiencePrivacy =
    input.privacy && PRIVACY_LEVELS.has(input.privacy)
      ? input.privacy
      : "private";
  const evidenceIds = normalizeEvidenceIds(input.evidenceIds, []);
  const occurredAt = normalizeTimestampOrNow(input.occurredAt);

  // --- 主体隔离 ---
  const hasEnvOrCollectorEvidence = evidenceIds.some(
    (id) => id.startsWith("collector:") || id.startsWith("env:"),
  );
  const hasSelfLifeEvidence = evidenceIds.some((id) => id.startsWith("life:"));
  // 带真实 qqwin: 证据的主动发送记录或带真实 life: 证据的阅读/探索记录本身属于
  // Kotana 已执行的自身事实；其引用的正文或研究摘要可能包含「可能/推测/开发者认为」
  // 等字样，不应误降级为 unverified 或归入 owner（仍保留 local_only 与采集隔离红线）。
  const hasVerifiedQqWinSendEvidence =
    !hasEnvOrCollectorEvidence &&
    source === "action_result" &&
    evidenceIds.some((id) => id.startsWith("qqwin:"));
  const hasVerifiedLifeReadingEvidence =
    !hasEnvOrCollectorEvidence &&
    hasSelfLifeEvidence &&
    source === "reading";
  const exemptFromTextDowngrade =
    hasVerifiedQqWinSendEvidence || hasVerifiedLifeReadingEvidence;

  if (
    (input.channelSource === "collector" || hasEnvOrCollectorEvidence) &&
    subjectType === "self"
  ) {
    subjectType = "owner";
    subjectId = "owner";
    reasons.push("环境与桌面采集证据归属用户活动，已从 self 隔离为 owner");
  }

  if (
    !isBirthRecord &&
    subjectType === "self" &&
    source === "observed" &&
    !hasSelfLifeEvidence &&
    isOwnerDesktopActivityText(text)
  ) {
    subjectType = "owner";
    subjectId = "owner";
    reasons.push("桌面或音视频消费活动归属于用户，已从 self 隔离为 owner");
  }

  if (
    !isBirthRecord &&
    !exemptFromTextDowngrade &&
    subjectType === "self" &&
    OWNER_SUBJECT_PATTERN.test(text)
  ) {
    subjectType = "owner";
    subjectId = "owner";
    reasons.push("正文属于用户偏好或事实，已从 self 隔离为 owner");
  }

  // --- 真伪边界 ---
  if (source === "imagination") {
    if (verification === "confirmed") {
      verification = "unverified";
      reasons.push("想象内容不能标为 confirmed");
    }
    if (confidence > 0.3) {
      confidence = 0.3;
      reasons.push("想象内容置信度上限已钳制为 0.3");
    }
  } else if (
    !isBirthRecord &&
    !exemptFromTextDowngrade &&
    subjectType === "self" &&
    IMAGINATION_PATTERN.test(text) &&
    (source === "observed" || source === "action_result" || source === "reading")
  ) {
    source = "imagination";
    verification = "unverified";
    confidence = Math.min(confidence, 0.3);
    reasons.push("检测到虚构/想象表述，已标为 imagination 与 unverified");
  } else if (source === "inference") {
    if (verification === "confirmed") {
      verification = "unverified";
      reasons.push("推断内容不能标为 confirmed");
    }
    if (confidence > 0.6) {
      confidence = 0.6;
      reasons.push("推断内容置信度上限已钳制为 0.6");
    }
  } else if (
    !isBirthRecord &&
    !exemptFromTextDowngrade &&
    NON_CONFIRMED_PATTERN.test(text)
  ) {
    if (verification === "confirmed") {
      verification = "unverified";
      reasons.push("检测到计划/推测/未完成表述，已标为 unverified");
    }
    if (
      source === "observed" ||
      source === "action_result" ||
      source === "reading"
    ) {
      source = "inference";
      confidence = Math.min(confidence, 0.6);
      reasons.push("计划或推测类内容不能标为直接观察或执行结果，已转为 inference");
    }
  }

  // --- 证据约束 ---
  if (
    subjectType === "self" &&
    EVIDENCE_REQUIRED_SELF_SOURCES.has(source) &&
    verification === "confirmed" &&
    evidenceIds.length === 0
  ) {
    verification = "unverified";
    confidence = Math.min(confidence, 0.65);
    reasons.push("self 的已确认亲身经历缺少 evidenceIds，已转为 unverified");
  }

  const metadata: ExperienceMetadata = {
    schemaVersion: EXPERIENCE_SCHEMA_VERSION,
    subjectId,
    subjectType,
    source,
    confidence,
    importance,
    occurredAt,
    evidenceIds,
    privacy,
    verification,
    ...(input.conflict === undefined ? {} : { conflict: input.conflict }),
    ...(input.forgetting === undefined ? {} : { forgetting: input.forgetting }),
    ...(isBirthRecord ? { birthRecord: true } : {}),
    ...(readNonEmptyString(input.individualId) === undefined
      ? {}
      : { individualId: readNonEmptyString(input.individualId)! }),
  };

  return {
    metadata,
    adjusted: reasons.length > 0,
    reasons,
  };
}

/**
 * 合并写入 `metadata.kotana`，完整保留 `metadata` 其他键与 `kotana` 内已有扩展字段。
 */
export function withExperienceMetadata(
  baseMetadata: Readonly<Record<string, unknown>> | undefined,
  experience: ExperienceMetadata,
  extraKotana?: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const existingKotana = readRawKotana(baseMetadata) ?? {};
  const mergedKotana: Record<string, unknown> = {
    ...existingKotana,
    ...experience,
    ...(extraKotana ?? {}),
  };

  // 若显式传入的对象不包含 conflict / forgetting，保持调用方意图（支持清除 conflict）。
  if (experience.conflict === undefined) {
    delete mergedKotana["conflict"];
  }
  if (experience.forgetting === undefined) {
    delete mergedKotana["forgetting"];
  }

  return {
    ...(baseMetadata ?? {}),
    kotana: mergedKotana,
  };
}

/**
 * 构造同主题冲突裁决策略，供 `MemoryWriter` 使用：
 * - 若已有已确认结论且新结论未核实或置信度明显更低 → 双边保留并标 `disputed`；
 * - 否则走替代演化链，为被归档旧记忆补充 `conflict.status = "superseded"`。
 */
export function createExperienceTopicConflictResolver(
  now: () => string = () => new Date().toISOString(),
): (input: {
  readonly candidate: {
    readonly content: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
    readonly source?: MemorySource;
  };
  readonly existing: readonly Memory[];
  readonly now: string;
}) => TopicConflictResolution {
  return ({ candidate, existing, now: refNow }) => {
    const markedAt = refNow || now();
    const existingResolved = existing.map((memory) => ({
      memory,
      meta: readExperienceMetadata(memory),
    }));
    const candidateKotana = readRawKotana(candidate.metadata);
    const incomingVerification =
      parseVerification(candidateKotana?.["verification"]) ?? "unverified";
    const incomingConfidence =
      typeof candidateKotana?.["confidence"] === "number"
        ? clampUnit(candidateKotana["confidence"])
        : incomingVerification === "confirmed"
          ? 0.85
          : 0.5;

    const strongExisting = existingResolved.find(
      ({ meta }) =>
        meta.verification === "confirmed" &&
        (incomingVerification !== "confirmed" ||
          incomingConfidence + 0.1 < meta.confidence),
    );

    if (strongExisting !== undefined) {
      const reason =
        incomingVerification !== "confirmed"
          ? "新信息尚未核实，与已确认结论冲突，保留双方来源"
          : "新信息置信度明显低于已有确认结论，保留双方来源";
      const existingIds = existing.map((memory) => memory.id);

      const candidateBase = readRawKotana(candidate.metadata) ?? {};
      const candidateMeta: Record<string, unknown> = {
        ...candidateBase,
        verification: "disputed",
        conflict: {
          status: "disputed",
          relatedMemoryIds: existingIds,
          reason,
          markedAt,
        } satisfies ExperienceConflictMeta,
      };

      return {
        action: "dispute",
        candidateMetadata: {
          ...(candidate.metadata ?? {}),
          kotana: candidateMeta,
        },
        updateExistingMetadata: (oldMemory, created) => {
          const oldMeta = readExperienceMetadata(oldMemory);
          const relatedIds = [
            ...new Set([
              ...(oldMeta.conflict?.relatedMemoryIds ?? []),
              created.id,
            ]),
          ];
          return withExperienceMetadata(oldMemory.metadata, {
            ...stripLegacyFlag(oldMeta),
            verification: "disputed",
            conflict: {
              status: "disputed",
              relatedMemoryIds: relatedIds,
              reason,
              markedAt,
            },
          });
        },
        reason,
      };
    }

    return {
      action: "replace",
      updateArchivedMetadata: (oldMemory, created) => {
        const oldMeta = readExperienceMetadata(oldMemory);
        return withExperienceMetadata(oldMemory.metadata, {
          ...stripLegacyFlag(oldMeta),
          conflict: {
            status: "superseded",
            relatedMemoryIds: [created.id],
            reason: "已被更新或更高置信度的同主题结论替代",
            markedAt,
          },
        });
      },
      reason: "同主题结论已更新，旧结论已归档保留",
    };
  };
}

/** 去除读取侧附加的 `isLegacy` 标记，便于回写落盘。 */
export function stripLegacyFlag(
  meta: ResolvedExperienceMetadata,
): ExperienceMetadata {
  const { isLegacy: _ignored, ...rest } = meta;
  return rest;
}

function readRawKotana(
  metadata: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> | undefined {
  const kotana = metadata?.["kotana"];
  return isRecord(kotana) ? kotana : undefined;
}

function mapLegacyChannelSource(source: MemorySource | undefined): ExperienceSource {
  switch (source) {
    case "collector":
      return "observed";
    case "cli":
    case "qq":
    case "web":
      return "conversation";
    default:
      return "inference";
  }
}

function parseSubjectType(value: unknown): ExperienceSubjectType | undefined {
  return typeof value === "string" && SUBJECT_TYPES.has(value as ExperienceSubjectType)
    ? (value as ExperienceSubjectType)
    : undefined;
}

function parseExperienceSource(value: unknown): ExperienceSource | undefined {
  return typeof value === "string" && EXPERIENCE_SOURCES.has(value as ExperienceSource)
    ? (value as ExperienceSource)
    : undefined;
}

function parsePrivacy(value: unknown): ExperiencePrivacy | undefined {
  return typeof value === "string" && PRIVACY_LEVELS.has(value as ExperiencePrivacy)
    ? (value as ExperiencePrivacy)
    : undefined;
}

function parseVerification(value: unknown): ExperienceVerification | undefined {
  return typeof value === "string" && VERIFICATIONS.has(value as ExperienceVerification)
    ? (value as ExperienceVerification)
    : undefined;
}

function parseConflictMeta(value: unknown): ExperienceConflictMeta | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const status = value["status"];
  if (status !== "disputed" && status !== "superseded") {
    return undefined;
  }
  const markedAt = readNonEmptyString(value["markedAt"]);
  if (!markedAt) {
    return undefined;
  }
  const relatedMemoryIds = Array.isArray(value["relatedMemoryIds"])
    ? value["relatedMemoryIds"].filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : [];
  const reason = readNonEmptyString(value["reason"]);

  return {
    status,
    relatedMemoryIds: [...new Set(relatedMemoryIds)],
    ...(reason === undefined ? {} : { reason }),
    markedAt,
  };
}

function parseForgettingMeta(value: unknown): ExperienceForgettingMeta | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const stage = value["stage"];
  if (stage !== "active" && stage !== "demoted" && stage !== "archived_summary") {
    return undefined;
  }
  const updatedAt = readNonEmptyString(value["updatedAt"]);
  if (!updatedAt) {
    return undefined;
  }
  const weightMultiplier =
    typeof value["weightMultiplier"] === "number" && Number.isFinite(value["weightMultiplier"])
      ? Math.max(0, Math.min(1, value["weightMultiplier"]))
      : stage === "demoted"
        ? DEFAULT_DEMOTED_WEIGHT
        : stage === "archived_summary"
          ? DEFAULT_ARCHIVED_SUMMARY_WEIGHT
          : 1;
  const summarizedIntoId = readNonEmptyString(value["summarizedIntoId"]);
  const reason = readNonEmptyString(value["reason"]);
  const summaryOfIds = Array.isArray(value["summaryOfIds"])
    ? value["summaryOfIds"].filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      )
    : undefined;

  return {
    stage,
    weightMultiplier,
    updatedAt,
    ...(summarizedIntoId === undefined ? {} : { summarizedIntoId }),
    ...(summaryOfIds === undefined ? {} : { summaryOfIds: [...new Set(summaryOfIds)] }),
    ...(reason === undefined ? {} : { reason }),
  };
}

function normalizeEvidenceIds(
  value: unknown,
  fallback: readonly string[],
): readonly string[] {
  if (!Array.isArray(value)) {
    return [...fallback];
  }
  const normalized = [
    ...new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
  return normalized.length > 0 ? normalized : [...fallback];
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0.5;
  }
  return Math.round(Math.max(0, Math.min(1, value)) * 1000) / 1000;
}

function normalizeTimestampOrNow(value: string | undefined): string {
  const raw = value?.trim();
  if (raw && Number.isFinite(Date.parse(raw))) {
    return new Date(raw).toISOString();
  }
  return new Date().toISOString();
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
