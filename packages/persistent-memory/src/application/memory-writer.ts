import {
  isMemoryExpired,
  readMemoryTopicKey,
  type CreateMemoryInput,
  type Memory,
  type MemorySessionKind,
  type MemorySource,
  type MemoryType,
} from "../domain/memory.js";
import type { EmbeddingProvider } from "../ports/embedding-provider.js";
import type { MemoryService } from "./memory-service.js";
import { tokenize } from "./topic-memory-ranker.js";

/** 默认本地词项近似度阈值（Sørensen–Dice 系数）。 */
const DEFAULT_LEXICAL_THRESHOLD = 0.85;

/** 默认语义嵌入余弦近似度阈值。 */
const DEFAULT_SEMANTIC_THRESHOLD = 0.88;

/** 一条待写入的候选记忆；可以由模型抽取、会话收尾或派活结果产生。 */
export interface MemoryCandidate {
  /** 记忆分类，缺省 note。 */
  readonly type?: MemoryType;
  /** 一句话原始记忆内容。 */
  readonly content: string;
  /** 便于检索的标签。 */
  readonly tags?: readonly string[];
  /** 记忆来源渠道。 */
  readonly source?: MemorySource;
  /** 记忆所属会话类型。 */
  readonly sessionKind?: MemorySessionKind;
  /**
   * 显式主题键，例如 `user.location`、`activity:2026-12-08`。
   *
   * 同一个主题键只保留最新结论：新内容会写入 `supersedes` 并归档旧结论
   * （写入 `supersededBy`），避免「旧结论和新结论并存」。
   */
  readonly topicKey?: string;
  /** 兼容旧调用方的主题键别名；同时传入时以 `topicKey` 为准。 */
  readonly key?: string;
  /** 可选过期时间（ISO 8601）；适用于临时状态或按天摘要。 */
  readonly expiresAt?: string;
  /** 其它扩展元数据。 */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** 可选正文长度上限；未指定时遵循领域默认上限（1000 字符）。 */
  readonly maxContentLength?: number;
}

/**
 * 近似度查重命中时的处理策略：
 * - `skip`：跳过重复写入，返回已有记忆（默认）；
 * - `merge`：保留已有记忆，合并标签并刷新更新时间；
 * - `replace`：写入新记忆并归档旧记忆，建立 `supersedes`/`supersededBy` 演化链。
 */
export type NearDuplicateStrategy = "skip" | "merge" | "replace";

/** 同主题键结论冲突时的处理决策。 */
export type TopicConflictResolution =
  | "replace"
  | "skip"
  | {
      readonly action: "dispute";
      readonly candidateMetadata?: Readonly<Record<string, unknown>>;
      readonly updateExistingMetadata?: (
        existing: Memory,
        created: Memory,
      ) => Readonly<Record<string, unknown>>;
      readonly reason?: string;
    }
  | {
      readonly action: "replace";
      readonly updateArchivedMetadata?: (
        existing: Memory,
        created: Memory,
      ) => Readonly<Record<string, unknown>>;
      readonly reason?: string;
    };

/** 近似度查重与冲突检测配置。 */
export interface NearDuplicateOptions {
  /** 是否启用近似度查重；传入本对象时默认 true。 */
  readonly enabled?: boolean;
  /** 本地词项相似度阈值（0~1），默认 0.85。 */
  readonly lexicalThreshold?: number;
  /** 可选嵌入提供方；本地未命中时用余弦相似度检测语义近似。 */
  readonly embedding?: EmbeddingProvider;
  /** 语义嵌入余弦相似度阈值（0~1），默认 0.88。 */
  readonly semanticThreshold?: number;
  /** 命中高度近似条目时的处理策略，默认 `skip`。 */
  readonly strategy?: NearDuplicateStrategy;
  /** 是否只在相同 `MemoryType` 内检测近似重复，默认 true。 */
  readonly sameTypeOnly?: boolean;
  /** 可选：判断待写入候选是否允许送入外部嵌入接口（false 时仅做本地词项查重）。 */
  readonly canEmbedCandidate?: (candidate: MemoryCandidate) => boolean;
  /** 可选：判断已有活跃记忆是否允许送入外部嵌入接口。 */
  readonly canEmbedMemory?: (memory: Memory) => boolean;
}

/** 创建记忆写入器所需的选项。 */
export interface MemoryWriterOptions {
  /** 记忆应用服务。 */
  readonly memoryService: MemoryService;
  /** 可选近似度查重配置；未提供时保持精确去重 + 精确主题键覆盖。 */
  readonly nearDuplicate?: NearDuplicateOptions;
  /** 可选作用域键提取器（如按主体隔离）：不同作用域的记忆互不覆盖/去重/合并。 */
  readonly scopeKey?: (input: {
    readonly metadata?: Readonly<Record<string, unknown>>;
    readonly source?: MemorySource;
  }) => string | undefined;
  /** 可选同主题冲突策略：支持 replace（替代归档）、dispute（双边保留冲突）、skip。 */
  readonly resolveTopicConflict?: (input: {
    readonly candidate: MemoryCandidate;
    readonly existing: readonly Memory[];
    readonly now: string;
  }) => TopicConflictResolution;
  /** 当前时间函数，用于过滤已过期记忆；测试时可注入固定时间。 */
  readonly now?: () => string;
}

/** 一次写入的结果。 */
export interface MemoryWriteResult {
  /** created 新写入、updated 覆盖旧结论、merged 合并近似记忆、disputed 保留冲突、skipped 重复跳过。 */
  readonly action: "created" | "updated" | "merged" | "disputed" | "skipped";
  /** 当前生效的记忆；跳过时是被判重的旧记忆。 */
  readonly memory: Memory;
  /** 跳过、合并、冲突保留或替换原因，便于调用方记录日志。 */
  readonly reason?: string;
  /** 被替代的旧记忆 ID（仅在 updated 时存在）。 */
  readonly supersededMemoryId?: string;
  /** 被标记冲突的旧记忆 ID 列表（仅在 disputed 时存在）。 */
  readonly disputedMemoryIds?: readonly string[];
  /** 命中的近似度分数（仅在近似度查重命中时存在）。 */
  readonly similarity?: number;
}

/**
 * 跨文件复合写入中途失败时抛出的事务一致性错误。
 *
 * 典型场景：新记忆已落盘，但归档旧记忆失败。错误对象会显式携带
 * `createdMemoryId` 与 `failedArchiveIds`，便于上层告警或人工恢复。
 */
export class MemoryWriteTransactionError extends Error {
  /** 已成功创建的新记忆 ID。 */
  readonly createdMemoryId: string;
  /** 未能成功归档的旧记忆 ID 列表。 */
  readonly failedArchiveIds: readonly string[];

  constructor(
    message: string,
    details: {
      readonly createdMemoryId: string;
      readonly failedArchiveIds: readonly string[];
      readonly cause?: unknown;
    },
  ) {
    super(message, { cause: details.cause });
    this.name = "MemoryWriteTransactionError";
    this.createdMemoryId = details.createdMemoryId;
    this.failedArchiveIds = details.failedArchiveIds;
  }
}

/** 近似度匹配结果。 */
interface NearDuplicateMatch {
  readonly memory: Memory;
  readonly similarity: number;
  readonly method: "lexical" | "semantic";
}

/**
 * 带去重、近似度检测、演化链与事务级串行化的记忆写入器。
 *
 * 写入流程整体运行在 `memoryService.runExclusive()` 排他临界区内：
 * 1. 若候选带 `topicKey`（或兼容别名 `key`）且存在同键活跃记忆：
 *    - 分类与规范化正文相同 → 跳过；
 *    - 否则先创建新记忆（带 `topicKey` 与 `supersedes`），再归档旧记忆（写 `supersededBy`）。
 * 2. 分类 + 规范化正文完全相同 → 跳过；
 * 3. 若启用 `nearDuplicate`，按本地词项相似度（及可选嵌入语义相似度）检测高度近似条目，
 *    按 `skip` / `merge` / `replace` 策略处理；
 * 4. 其余情况新建记忆。
 *
 * 不在这里调用大模型抽取，也不决定什么时候抽记忆；抽取与触发时机属于宿主。
 */
export class MemoryWriter {
  private readonly memoryService: MemoryService;
  private readonly nearDuplicate: NearDuplicateOptions | undefined;
  private readonly scopeKey: MemoryWriterOptions["scopeKey"];
  private readonly resolveTopicConflict:
    | MemoryWriterOptions["resolveTopicConflict"]
    | undefined;
  private readonly now: () => string;

  /** 创建写入器。 */
  constructor(options: MemoryWriterOptions) {
    this.memoryService = options.memoryService;
    this.nearDuplicate = validateNearDuplicateOptions(options.nearDuplicate);
    this.scopeKey = options.scopeKey;
    this.resolveTopicConflict = options.resolveTopicConflict;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 在排他事务临界区内写入一条候选记忆。 */
  async remember(candidate: MemoryCandidate): Promise<MemoryWriteResult> {
    const content = candidate.content.trim();

    if (!content) {
      throw new Error("候选记忆内容不能为空");
    }

    return this.memoryService.runExclusive(async () => {
      const type = candidate.type ?? "note";
      const topicKey = resolveCandidateTopicKey(candidate);
      const referenceTime = this.now();
      const allActive = await this.memoryService.list({ status: "active" });
      const activeNonExpired = allActive.filter(
        (memory) => !isMemoryExpired(memory, referenceTime),
      );
      const candidateScope = this.scopeKey?.(candidate);
      const active =
        this.scopeKey === undefined
          ? activeNonExpired
          : activeNonExpired.filter(
              (memory) => this.scopeKey!(memory) === candidateScope,
            );
      const normalized = normalizeContent(content);

      // 1. 同主题键精确演化：保持单主题最新结论，支持 replace 或双边保留 dispute。
      if (topicKey !== undefined) {
        const existingByKey = active
          .filter((memory) => readMemoryTopicKey(memory) === topicKey)
          .sort(compareByRecency);

        if (existingByKey.length > 0) {
          const latest = existingByKey[0]!;
          const sameContent =
            latest.type === type &&
            normalizeContent(latest.content) === normalized;

          if (sameContent && existingByKey.length === 1) {
            return {
              action: "skipped",
              memory: latest,
              reason: "同主题结论没有变化",
            };
          }

          const resolution: TopicConflictResolution =
            this.resolveTopicConflict?.({
              candidate,
              existing: existingByKey,
              now: referenceTime,
            }) ?? "replace";

          if (resolution === "skip") {
            return {
              action: "skipped",
              memory: latest,
              reason: "同主题冲突策略保留已有结论",
            };
          }

          if (typeof resolution === "object" && resolution.action === "dispute") {
            return this.recordDisputedMemory({
              candidate,
              type,
              topicKey,
              content,
              existing: existingByKey,
              ...(resolution.candidateMetadata === undefined
                ? {}
                : { candidateMetadata: resolution.candidateMetadata }),
              ...(resolution.updateExistingMetadata === undefined
                ? {}
                : { updateExistingMetadata: resolution.updateExistingMetadata }),
              ...(resolution.reason === undefined
                ? {}
                : { reason: resolution.reason }),
            });
          }

          return this.replaceMemories({
            candidate,
            type,
            topicKey,
            content,
            existing: existingByKey,
            ...(typeof resolution === "object" &&
            resolution.updateArchivedMetadata !== undefined
              ? { updateArchivedMetadata: resolution.updateArchivedMetadata }
              : {}),
            ...(typeof resolution === "object" && resolution.reason !== undefined
              ? { reason: resolution.reason }
              : {}),
          });
        }
      }

      // 2. 精确「分类 + 规范化正文」去重。
      const duplicate = active.find(
        (memory) =>
          memory.type === type &&
          normalizeContent(memory.content) === normalized,
      );

      if (duplicate !== undefined) {
        return {
          action: "skipped",
          memory: duplicate,
          reason: "相同内容已存在",
        };
      }

      // 3. 可选近似度查重（本地词项 + 可选语义嵌入）。
      if (this.nearDuplicate !== undefined && this.nearDuplicate.enabled !== false) {
        const nearMatch = await findNearDuplicate(
          candidate,
          content,
          type,
          active,
          this.nearDuplicate,
        );

        if (nearMatch !== undefined) {
          return this.handleNearDuplicate({
            candidate,
            type,
            topicKey,
            content,
            match: nearMatch,
            strategy: this.nearDuplicate.strategy ?? "skip",
          });
        }
      }

      // 4. 创建全新记忆。
      const memory = await this.memoryService.create(
        toCreateInput(candidate, type, topicKey, content),
      );

      return { action: "created", memory };
    });
  }

  /** 处理近似度查重命中的候选记忆。 */
  private async handleNearDuplicate(input: {
    readonly candidate: MemoryCandidate;
    readonly type: MemoryType;
    readonly topicKey: string | undefined;
    readonly content: string;
    readonly match: NearDuplicateMatch;
    readonly strategy: NearDuplicateStrategy;
  }): Promise<MemoryWriteResult> {
    const similarityText = input.match.similarity.toFixed(2);
    const matched = input.match.memory;

    if (input.strategy === "skip") {
      return {
        action: "skipped",
        memory: matched,
        reason: `近似内容已存在（相似度 ${similarityText}）`,
        similarity: input.match.similarity,
      };
    }

    if (input.strategy === "merge") {
      const mergedTags = mergeTags(matched.tags, input.candidate.tags);
      const mergedTopicKey =
        matched.topicKey ?? readMemoryTopicKey(matched) ?? input.topicKey;
      const updated = await this.memoryService.update(matched.id, {
        ...(mergedTags === undefined ? {} : { tags: mergedTags }),
        ...(mergedTopicKey === undefined || matched.topicKey === mergedTopicKey
          ? {}
          : { topicKey: mergedTopicKey }),
        ...(input.candidate.expiresAt !== undefined &&
        matched.expiresAt === undefined
          ? { expiresAt: input.candidate.expiresAt }
          : {}),
      });

      return {
        action: "merged",
        memory: updated,
        reason: `已合并到近似记忆（相似度 ${similarityText}）`,
        similarity: input.match.similarity,
      };
    }

    // strategy === "replace"
    const effectiveTopicKey =
      input.topicKey ?? readMemoryTopicKey(matched);
    return this.replaceMemories({
      candidate: input.candidate,
      type: input.type,
      topicKey: effectiveTopicKey,
      content: input.content,
      existing: [matched],
      reason: `已替换近似记忆（相似度 ${similarityText}）`,
      similarity: input.match.similarity,
    });
  }

  /**
   * 写入新记忆但不归档旧记忆，双边保留并标记冲突元数据。
   */
  private async recordDisputedMemory(input: {
    readonly candidate: MemoryCandidate;
    readonly type: MemoryType;
    readonly topicKey: string;
    readonly content: string;
    readonly existing: readonly Memory[];
    readonly candidateMetadata?: Readonly<Record<string, unknown>>;
    readonly updateExistingMetadata?: (
      existing: Memory,
      created: Memory,
    ) => Readonly<Record<string, unknown>>;
    readonly reason?: string;
  }): Promise<MemoryWriteResult> {
    const createInput = toCreateInput(
      input.candidate,
      input.type,
      input.topicKey,
      input.content,
    );
    const created = await this.memoryService.create({
      ...createInput,
      metadata: {
        ...(createInput.metadata ?? {}),
        ...(input.candidateMetadata ?? {}),
      },
    });

    if (input.updateExistingMetadata !== undefined) {
      for (const oldMemory of input.existing) {
        const nextMetadata = input.updateExistingMetadata(oldMemory, created);
        await this.memoryService.update(oldMemory.id, {
          metadata: nextMetadata,
        });
      }
    }

    return {
      action: "disputed",
      memory: created,
      disputedMemoryIds: input.existing.map((memory) => memory.id),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    };
  }

  /**
   * 写入新记忆并归档旧记忆，建立双向替代链。
   *
   * 顺序为「先创建新记忆 → 再归档旧记忆并写入 `supersededBy`」：
   * 若归档阶段失败，抛出 `MemoryWriteTransactionError` 明确暴露未完成状态，
   * 不静默吞错。
   */
  private async replaceMemories(input: {
    readonly candidate: MemoryCandidate;
    readonly type: MemoryType;
    readonly topicKey: string | undefined;
    readonly content: string;
    readonly existing: readonly Memory[];
    readonly updateArchivedMetadata?: (
      existing: Memory,
      created: Memory,
    ) => Readonly<Record<string, unknown>>;
    readonly reason?: string;
    readonly similarity?: number;
  }): Promise<MemoryWriteResult> {
    const primaryOld = input.existing[0]!;
    const createInput = toCreateInput(
      input.candidate,
      input.type,
      input.topicKey,
      input.content,
    );
    const created = await this.memoryService.create({
      ...createInput,
      supersedes: primaryOld.id,
      metadata: {
        ...(createInput.metadata ?? {}),
        replaces: primaryOld.id,
      },
    });

    const failedArchiveIds: string[] = [];
    let firstError: unknown;

    for (const oldMemory of input.existing) {
      try {
        if (input.updateArchivedMetadata !== undefined) {
          const nextMetadata = input.updateArchivedMetadata(oldMemory, created);
          await this.memoryService.update(oldMemory.id, {
            metadata: nextMetadata,
          });
        }
        await this.memoryService.archive(oldMemory.id, {
          supersededBy: created.id,
        });
      } catch (error) {
        failedArchiveIds.push(oldMemory.id);
        if (firstError === undefined) {
          firstError = error;
        }
      }
    }

    if (failedArchiveIds.length > 0) {
      throw new MemoryWriteTransactionError(
        `新记忆已写入（${created.id}），但归档旧记忆失败（${failedArchiveIds.join(", ")}）`,
        {
          createdMemoryId: created.id,
          failedArchiveIds,
          cause: firstError,
        },
      );
    }

    return {
      action: "updated",
      memory: created,
      supersededMemoryId: primaryOld.id,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(input.similarity === undefined
        ? {}
        : { similarity: input.similarity }),
    };
  }
}

/** 校验近似度查重配置合法性。 */
function validateNearDuplicateOptions(
  options: NearDuplicateOptions | undefined,
): NearDuplicateOptions | undefined {
  if (options === undefined) {
    return undefined;
  }

  if (
    options.lexicalThreshold !== undefined &&
    (!Number.isFinite(options.lexicalThreshold) ||
      options.lexicalThreshold <= 0 ||
      options.lexicalThreshold > 1)
  ) {
    throw new Error("lexicalThreshold 必须是 (0, 1] 之间的有限数字");
  }

  if (
    options.semanticThreshold !== undefined &&
    (!Number.isFinite(options.semanticThreshold) ||
      options.semanticThreshold <= 0 ||
      options.semanticThreshold > 1)
  ) {
    throw new Error("semanticThreshold 必须是 (0, 1] 之间的有限数字");
  }

  return options;
}

/** 在活跃记忆中查找最高分的近似条目（先本地词项，未命中且配置嵌入时再测语义）。 */
async function findNearDuplicate(
  candidate: MemoryCandidate,
  content: string,
  type: MemoryType,
  active: readonly Memory[],
  options: NearDuplicateOptions,
): Promise<NearDuplicateMatch | undefined> {
  const candidates =
    options.sameTypeOnly === false
      ? active
      : active.filter((memory) => memory.type === type);

  if (candidates.length === 0) {
    return undefined;
  }

  const lexicalThreshold =
    options.lexicalThreshold ?? DEFAULT_LEXICAL_THRESHOLD;
  const candidateTokens = tokenize(content);
  let bestLexical: NearDuplicateMatch | undefined;

  if (candidateTokens.size > 0) {
    for (const memory of candidates) {
      const similarity = diceSimilarity(candidateTokens, tokenize(memory.content));
      if (
        similarity >= lexicalThreshold &&
        (bestLexical === undefined || similarity > bestLexical.similarity)
      ) {
        bestLexical = {
          memory,
          similarity: round(similarity, 4),
          method: "lexical",
        };
      }
    }
  }

  if (bestLexical !== undefined) {
    return bestLexical;
  }

  if (options.embedding === undefined) {
    return undefined;
  }

  // 隐私硬拦截：不允许外发嵌入的候选或已有记忆绝不送入远程 embedding.embed()。
  if (
    options.canEmbedCandidate !== undefined &&
    !options.canEmbedCandidate(candidate)
  ) {
    return undefined;
  }

  const embeddable =
    options.canEmbedMemory === undefined
      ? candidates
      : candidates.filter((memory) => options.canEmbedMemory!(memory));

  if (embeddable.length === 0) {
    return undefined;
  }

  const semanticThreshold =
    options.semanticThreshold ?? DEFAULT_SEMANTIC_THRESHOLD;

  try {
    const inputs = [content, ...embeddable.map((memory) => memory.content)];
    const vectors = await options.embedding.embed({ inputs });
    if (vectors.length !== inputs.length) {
      return undefined;
    }

    const queryVector = vectors[0] ?? [];
    let bestSemantic: NearDuplicateMatch | undefined;

    for (let index = 0; index < embeddable.length; index += 1) {
      const vector = vectors[index + 1];
      if (!vector || vector.length === 0) {
        continue;
      }

      const similarity = cosineSimilarity(queryVector, vector);
      if (
        similarity >= semanticThreshold &&
        (bestSemantic === undefined || similarity > bestSemantic.similarity)
      ) {
        bestSemantic = {
          memory: embeddable[index]!,
          similarity: round(similarity, 4),
          method: "semantic",
        };
      }
    }

    return bestSemantic;
  } catch {
    // 语义近似查重失败不阻断记忆写入，退回本地词项结果。
    return undefined;
  }
}

/** 计算两个词集合的 Sørensen–Dice 系数（0~1）。 */
function diceSimilarity(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): number {
  if (left.size === 0 || right.size === 0) {
    return 0;
  }

  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) {
      intersection += 1;
    }
  }

  return (2 * intersection) / (left.size + right.size);
}

/** 计算两个向量的余弦相似度。 */
function cosineSimilarity(
  left: readonly number[],
  right: readonly number[],
): number {
  const length = Math.min(left.length, right.length);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;

  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }

  if (leftNorm === 0 || rightNorm === 0) {
    return 0;
  }

  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

/** 合并新旧标签并去重；两边都无标签时返回 undefined。 */
function mergeTags(
  existing: readonly string[] | undefined,
  incoming: readonly string[] | undefined,
): readonly string[] | undefined {
  const merged = [
    ...new Set(
      [...(existing ?? []), ...(incoming ?? [])]
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];

  return merged.length > 0 ? merged : undefined;
}

/** 解析候选记忆的主题键：`topicKey` 优先，兼容旧字段 `key`。 */
function resolveCandidateTopicKey(
  candidate: MemoryCandidate,
): string | undefined {
  const direct = candidate.topicKey?.trim();
  if (direct) {
    return direct;
  }

  const legacy = candidate.key?.trim();
  return legacy || undefined;
}

/** 把候选记忆转换成领域创建输入。 */
function toCreateInput(
  candidate: MemoryCandidate,
  type: MemoryType,
  topicKey: string | undefined,
  content: string,
): CreateMemoryInput {
  return {
    type,
    content,
    ...(candidate.tags === undefined ? {} : { tags: candidate.tags }),
    ...(candidate.source === undefined ? {} : { source: candidate.source }),
    ...(candidate.sessionKind === undefined
      ? {}
      : { sessionKind: candidate.sessionKind }),
    ...(topicKey === undefined ? {} : { topicKey }),
    ...(candidate.expiresAt === undefined
      ? {}
      : { expiresAt: candidate.expiresAt }),
    ...(candidate.maxContentLength === undefined
      ? {}
      : { maxContentLength: candidate.maxContentLength }),
    ...(candidate.metadata === undefined && topicKey === undefined
      ? {}
      : {
          metadata: {
            ...(candidate.metadata ?? {}),
            ...(topicKey === undefined ? {} : { key: topicKey }),
          },
        }),
  };
}

/** 按更新时间倒序；同时间时按 id 保证稳定。 */
function compareByRecency(left: Memory, right: Memory): number {
  if (left.updatedAt !== right.updatedAt) {
    return right.updatedAt.localeCompare(left.updatedAt);
  }

  return left.id.localeCompare(right.id);
}

/** 用于判重的规范化文本：压缩空白、统一大小写、去掉包裹的标点。 */
function normalizeContent(content: string): string {
  return content
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/gu, " ")
    .replace(/^["'“”‘’「」]+|["'“”‘’「」]+$/gu, "");
}

/** 保留指定小数位。 */
function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
