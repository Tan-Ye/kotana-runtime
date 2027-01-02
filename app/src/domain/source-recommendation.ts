/**
 * 自主探索发现的候选资料源推荐（`source-recommendation`）纯领域模型与门禁规则。
 *
 * 本模块零 I/O、零适配器依赖，负责：
 * 1. 严格校验与规范化候选资料源 URL（仅允许无内嵌凭据的 http/https 绝对地址）；
 * 2. 强接地提取：仅接受本次探索实际抓取过的 URL，杜绝模型编造第三方网址；
 * 3. 去重保护：跳过已订阅/已收藏 URL 以及已存在（含 pending/approved/dismissed）的推荐记录；
 * 4. 审批状态流转：只能从 `pending` 转为 `approved` 或 `dismissed`，严禁重复裁决。
 */
import { createDomainId } from "./identity.js";
import { LifeDomainError } from "./life.js";
import {
  isSafeHttpUrl,
  type TopicExplorationRecommendedSource,
  type TopicExplorationSource,
} from "./topic-exploration.js";

/** 候选资料源持久化版本号。 */
export const SOURCE_RECOMMENDATION_SCHEMA_VERSION = 1 as const;

/** 候选资料源历史记录总上限（超出时优先淘汰最早已处理记录，尽量保留 pending）。 */
export const MAX_SOURCE_RECOMMENDATIONS = 60;

/** 单次自主探索最多产出的候选资料源条数。 */
export const MAX_RECOMMENDATIONS_PER_ACTIVITY = 2;

/** 推荐资料源目标列表类型。 */
export type RecommendedSourceKind = "feed" | "bookmark";

/** 推荐资料源审批状态。 */
export type SourceRecommendationStatus = "pending" | "approved" | "dismissed";

/** 一条经强接地校验的候选资料源推荐记录。 */
export interface SourceRecommendation {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly kind: RecommendedSourceKind;
  readonly url: string;
  readonly title: string;
  readonly reason: string;
  readonly topic: string;
  readonly sourceActivityId: string;
  readonly evidenceIds: readonly string[];
  readonly status: SourceRecommendationStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly decidedAt?: string;
  readonly decisionNote?: string;
}

/** 创建候选资料源推荐的输入。 */
export interface CreateSourceRecommendationInput {
  readonly kind: RecommendedSourceKind;
  readonly url: string;
  readonly title: string;
  readonly reason: string;
  readonly topic: string;
  readonly sourceActivityId: string;
  readonly evidenceIds?: readonly string[];
  readonly nowIso: string;
}

/** 裁决候选资料源推荐的输入。 */
export interface DecideSourceRecommendationDomainInput {
  readonly decision: "approve" | "dismiss";
  readonly kind?: RecommendedSourceKind;
  readonly note?: string;
  readonly nowIso: string;
}

/** 规范化安全的 http/https 推荐 URL；非法或含内嵌凭据时抛错。 */
export function normalizeRecommendationUrl(url: string): string {
  if (!isSafeHttpUrl(url)) {
    throw new LifeDomainError(
      "INVALID_STATE",
      `候选资料源地址必须是无内嵌凭据的 http/https 绝对 URL：${url}`,
    );
  }
  return new URL(url.trim()).toString();
}

/** 运行时严格校验 SourceRecommendation 结构完整性。 */
export function isSourceRecommendation(
  value: unknown,
): value is SourceRecommendation {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record["schemaVersion"] !== SOURCE_RECOMMENDATION_SCHEMA_VERSION) {
    return false;
  }
  if (
    record["kind"] !== "feed" &&
    record["kind"] !== "bookmark"
  ) {
    return false;
  }
  if (
    record["status"] !== "pending" &&
    record["status"] !== "approved" &&
    record["status"] !== "dismissed"
  ) {
    return false;
  }
  if (!isSafeHttpUrl(record["url"])) {
    return false;
  }
  if (
    typeof record["id"] !== "string" ||
    !record["id"].trim() ||
    typeof record["title"] !== "string" ||
    !record["title"].trim() ||
    typeof record["reason"] !== "string" ||
    !record["reason"].trim() ||
    typeof record["topic"] !== "string" ||
    typeof record["sourceActivityId"] !== "string" ||
    !record["sourceActivityId"].trim() ||
    typeof record["createdAt"] !== "string" ||
    typeof record["updatedAt"] !== "string"
  ) {
    return false;
  }
  if (
    !Array.isArray(record["evidenceIds"]) ||
    !record["evidenceIds"].every((item) => typeof item === "string")
  ) {
    return false;
  }
  if (
    record["decidedAt"] !== undefined &&
    typeof record["decidedAt"] !== "string"
  ) {
    return false;
  }
  if (
    record["decisionNote"] !== undefined &&
    typeof record["decisionNote"] !== "string"
  ) {
    return false;
  }
  return true;
}

/** 创建一条新的待确认候选资料源推荐记录。 */
export function createSourceRecommendation(
  input: CreateSourceRecommendationInput,
): SourceRecommendation {
  const url = normalizeRecommendationUrl(input.url);
  const title = cleanSingleLine(input.title, 100);
  const reason = cleanSingleLine(input.reason, 220);
  const topic = cleanSingleLine(input.topic, 80) || "主题探索";
  const sourceActivityId = input.sourceActivityId.trim();
  if (!title) {
    throw new LifeDomainError("INVALID_STATE", "候选资料源标题不能为空。");
  }
  if (!reason) {
    throw new LifeDomainError("INVALID_STATE", "候选资料源推荐理由不能为空。");
  }
  if (!sourceActivityId) {
    throw new LifeDomainError("INVALID_STATE", "候选资料源缺少来源活动 ID。");
  }
  const evidenceIds = [
    ...new Set(
      (input.evidenceIds ?? [
        `life:activity:${sourceActivityId}`,
        `web:url:${url}`,
      ]).filter((item) => item.trim().length > 0),
    ),
  ];

  return {
    schemaVersion: SOURCE_RECOMMENDATION_SCHEMA_VERSION,
    id: `src-${createDomainId()}`,
    kind: input.kind,
    url,
    title,
    reason,
    topic,
    sourceActivityId,
    evidenceIds,
    status: "pending",
    createdAt: input.nowIso,
    updatedAt: input.nowIso,
  };
}

/**
 * 从一次主题探索结果中提取强接地的候选资料源推荐：
 * - 仅保留 normalized URL 严格属于本次实际抓取来源列表（`sources`）且安全的项；
 * - 跳过已配置在 `existingSettingsUrls` 中的订阅/书签 URL；
 * - 跳过已存在于 `existingRecommendations` 中（含 pending / approved / dismissed）的 URL，
 *   确保被用户忽略的来源不会被反复推荐；
 * - 单次最多返回 `MAX_RECOMMENDATIONS_PER_ACTIVITY`（2）条。
 */
export function extractCandidateSourcesFromExploration(input: {
  readonly sources: readonly TopicExplorationSource[];
  readonly recommended: readonly TopicExplorationRecommendedSource[];
  readonly activityId: string;
  readonly topic: string;
  readonly nowIso: string;
  readonly existingSettingsUrls: readonly string[];
  readonly existingRecommendations: readonly SourceRecommendation[];
}): readonly SourceRecommendation[] {
  if (input.recommended.length === 0 || input.sources.length === 0) {
    return [];
  }

  const allowedUrlSet = new Set<string>();
  const sourceTitleByUrl = new Map<string, string>();
  for (const src of input.sources) {
    if (isSafeHttpUrl(src.finalUrl)) {
      const normalizedFinal = new URL(src.finalUrl.trim()).toString();
      allowedUrlSet.add(normalizedFinal);
      if (src.title.trim()) {
        sourceTitleByUrl.set(normalizedFinal, src.title.trim());
      }
    }
    if (isSafeHttpUrl(src.url)) {
      const normalizedReq = new URL(src.url.trim()).toString();
      allowedUrlSet.add(normalizedReq);
      if (src.title.trim() && !sourceTitleByUrl.has(normalizedReq)) {
        sourceTitleByUrl.set(normalizedReq, src.title.trim());
      }
    }
  }

  const blockedUrlSet = new Set<string>();
  for (const rawUrl of input.existingSettingsUrls) {
    if (isSafeHttpUrl(rawUrl)) {
      blockedUrlSet.add(new URL(rawUrl.trim()).toString());
    }
  }
  for (const entry of input.existingRecommendations) {
    if (isSafeHttpUrl(entry.url)) {
      blockedUrlSet.add(new URL(entry.url.trim()).toString());
    }
  }

  const created: SourceRecommendation[] = [];
  for (const candidate of input.recommended) {
    if (created.length >= MAX_RECOMMENDATIONS_PER_ACTIVITY) break;
    if (!isSafeHttpUrl(candidate.url)) continue;
    const normalizedUrl = new URL(candidate.url.trim()).toString();
    if (!allowedUrlSet.has(normalizedUrl)) continue;
    if (blockedUrlSet.has(normalizedUrl)) continue;

    const title =
      cleanSingleLine(candidate.title, 100) ||
      cleanSingleLine(sourceTitleByUrl.get(normalizedUrl) ?? "", 100) ||
      normalizedUrl;
    const reason =
      cleanSingleLine(candidate.reason, 220) ||
      `在探索「${cleanSingleLine(input.topic, 40) || "主题"}」时实际查阅过，值得长期关注。`;

    blockedUrlSet.add(normalizedUrl);
    created.push(
      createSourceRecommendation({
        kind: candidate.kind === "feed" ? "feed" : "bookmark",
        url: normalizedUrl,
        title,
        reason,
        topic: input.topic,
        sourceActivityId: input.activityId,
        evidenceIds: [
          `life:activity:${input.activityId}`,
          `web:url:${normalizedUrl}`,
        ],
        nowIso: input.nowIso,
      }),
    );
  }

  return created;
}

/**
 * 合并现有与新增候选资料源记录：
 * - 按规范化 URL 去重，冲突时保留现有记录；
 * - 总量超过 `MAX_SOURCE_RECOMMENDATIONS` 时，优先淘汰最早的已处理（approved/dismissed）记录，
 *   尽量完整保留 `pending` 待确认记录。
 */
export function mergeSourceRecommendations(
  current: readonly SourceRecommendation[],
  incoming: readonly SourceRecommendation[],
): readonly SourceRecommendation[] {
  const byUrl = new Map<string, SourceRecommendation>();
  for (const item of current) {
    const key = safeNormalizeKey(item.url);
    if (!byUrl.has(key)) {
      byUrl.set(key, item);
    }
  }
  for (const item of incoming) {
    const key = safeNormalizeKey(item.url);
    if (!byUrl.has(key)) {
      byUrl.set(key, item);
    }
  }

  const merged = [...byUrl.values()];
  if (merged.length <= MAX_SOURCE_RECOMMENDATIONS) {
    return merged;
  }

  const overflow = merged.length - MAX_SOURCE_RECOMMENDATIONS;
  const resolvedIndices = merged
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.status !== "pending")
    .sort(
      (a, b) =>
        Date.parse(a.item.updatedAt) - Date.parse(b.item.updatedAt),
    );

  const dropSet = new Set<number>();
  for (const entry of resolvedIndices) {
    if (dropSet.size >= overflow) break;
    dropSet.add(entry.index);
  }
  if (dropSet.size < overflow) {
    const pendingIndices = merged
      .map((item, index) => ({ item, index }))
      .filter(({ item, index }) => item.status === "pending" && !dropSet.has(index))
      .sort(
        (a, b) =>
          Date.parse(a.item.updatedAt) - Date.parse(b.item.updatedAt),
      );
    for (const entry of pendingIndices) {
      if (dropSet.size >= overflow) break;
      dropSet.add(entry.index);
    }
  }

  return merged.filter((_item, index) => !dropSet.has(index));
}

/** 对一条待确认候选资料源执行用户裁决（批准加入或忽略）。 */
export function decideSourceRecommendation(
  entry: SourceRecommendation,
  input: DecideSourceRecommendationDomainInput,
): SourceRecommendation {
  if (entry.status !== "pending") {
    throw new LifeDomainError("INVALID_STATE", "该候选资料源已经处理过了。");
  }
  const note = input.note ? cleanSingleLine(input.note, 160) : "";
  return {
    ...entry,
    kind: input.kind ?? entry.kind,
    status: input.decision === "approve" ? "approved" : "dismissed",
    decidedAt: input.nowIso,
    updatedAt: input.nowIso,
    ...(note ? { decisionNote: note } : {}),
  };
}

function cleanSingleLine(raw: string, maxChars: number): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(0, maxChars).trim();
}

function safeNormalizeKey(url: string): string {
  const trimmed = url.trim();
  if (isSafeHttpUrl(trimmed)) {
    return new URL(trimmed).toString();
  }
  return trimmed;
}
