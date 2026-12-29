import type {
  EmbeddingCache,
  Memory,
  MemoryService,
  MemorySource,
  MemoryType,
  MemoryWriteResult,
  MemoryWriter,
} from "persistent-memory";
import {
  DEFAULT_ARCHIVED_SUMMARY_WEIGHT,
  DEFAULT_DEMOTED_WEIGHT,
  guardExperienceWrite,
  isLocalOnlyMemory,
  readExperienceMetadata,
  stripLegacyFlag,
  withExperienceMetadata,
  type ExperienceMetadata,
  type ExperiencePrivacy,
  type ExperienceSource,
  type ExperienceSubjectType,
  type ExperienceVerification,
} from "../domain/experience.js";

/** 创建 `ExperienceService` 所需的依赖。 */
export interface ExperienceServiceOptions {
  readonly memoryService: MemoryService;
  readonly memoryWriter: MemoryWriter;
  /** 可选派生向量持久化缓存，用于删除或隐私升级时清理向量。 */
  readonly embeddingCache?: Pick<EmbeddingCache, "deleteMany">;
  /** 可选进程内 L1 向量缓存失效回调。 */
  readonly invalidateEmbedding?: (memoryId: string) => void;
  /** 当前时间函数，便于测试注入固定时钟。 */
  readonly now?: () => string;
}

/** 记录一条经历/记忆的输入。 */
export interface RecordExperienceInput {
  readonly type?: MemoryType;
  readonly content: string;
  readonly tags?: readonly string[];
  readonly topicKey?: string;
  readonly channelSource?: MemorySource;
  readonly sessionKind?: "companion" | "standard";
  readonly expiresAt?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly subjectType?: ExperienceSubjectType;
  readonly subjectId?: string;
  readonly source?: ExperienceSource;
  readonly confidence?: number;
  readonly importance?: number;
  readonly occurredAt?: string;
  readonly evidenceIds?: readonly string[];
  readonly privacy?: ExperiencePrivacy;
  readonly verification?: ExperienceVerification;
  readonly birthRecord?: boolean;
  readonly individualId?: string;
}

/** 记录经历后的结果。 */
export interface RecordExperienceResult {
  readonly writeResult: MemoryWriteResult;
  readonly experience: ExperienceMetadata;
  readonly guardReasons: readonly string[];
}

/** 批量归档摘要结果。 */
export interface ArchiveWithSummaryResult {
  readonly summary: Memory;
  readonly archivedIds: readonly string[];
  readonly privacy: ExperiencePrivacy;
  readonly usedExternalSummarizer: boolean;
}

/** 一级遗忘批量降权结果。 */
export interface DemoteStaleResult {
  readonly demotedIds: readonly string[];
  readonly skippedBirthIds: readonly string[];
  readonly count: number;
}

const MS_PER_DAY = 86_400_000;

/**
 * 经历与记忆治理应用服务（Stage 2 Experience Layer）。
 *
 * 负责：
 * 1. 事件到经历的受门禁写入（主体隔离、真伪边界、证据约束）；
 * 2. 冲突保留（`disputed`）与显式裁决（`superseded`）；
 * 3. 三级遗忘（降权 → 归档摘要 → 确认删除并清理派生向量缓存）；
 * 4. 隐私级别变更（切为 `local_only` 时同步清除派生向量缓存）。
 */
export class ExperienceService {
  private readonly memoryService: MemoryService;
  private readonly memoryWriter: MemoryWriter;
  private readonly embeddingCache: Pick<EmbeddingCache, "deleteMany"> | undefined;
  private readonly invalidateEmbedding: ((memoryId: string) => void) | undefined;
  private readonly now: () => string;

  constructor(options: ExperienceServiceOptions) {
    this.memoryService = options.memoryService;
    this.memoryWriter = options.memoryWriter;
    this.embeddingCache = options.embeddingCache;
    this.invalidateEmbedding = options.invalidateEmbedding;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 经过主体隔离与真伪门禁写入一条经历/记忆。 */
  async recordExperience(
    input: RecordExperienceInput,
  ): Promise<RecordExperienceResult> {
    const guarded = guardExperienceWrite({
      content: input.content,
      ...(input.type === undefined ? {} : { type: input.type }),
      ...(input.channelSource === undefined
        ? {}
        : { channelSource: input.channelSource }),
      ...(input.subjectType === undefined
        ? {}
        : { subjectType: input.subjectType }),
      ...(input.subjectId === undefined ? {} : { subjectId: input.subjectId }),
      ...(input.source === undefined ? {} : { source: input.source }),
      ...(input.confidence === undefined
        ? {}
        : { confidence: input.confidence }),
      ...(input.importance === undefined
        ? {}
        : { importance: input.importance }),
      occurredAt: input.occurredAt ?? this.now(),
      ...(input.evidenceIds === undefined
        ? {}
        : { evidenceIds: input.evidenceIds }),
      ...(input.privacy === undefined ? {} : { privacy: input.privacy }),
      ...(input.verification === undefined
        ? {}
        : { verification: input.verification }),
      ...(input.birthRecord === undefined
        ? {}
        : { birthRecord: input.birthRecord }),
      ...(input.individualId === undefined
        ? {}
        : { individualId: input.individualId }),
    });

    const writeResult = await this.memoryWriter.remember({
      ...(input.type === undefined ? {} : { type: input.type }),
      content: input.content,
      ...(input.tags === undefined ? {} : { tags: input.tags }),
      ...(input.channelSource === undefined
        ? {}
        : { source: input.channelSource }),
      ...(input.sessionKind === undefined
        ? {}
        : { sessionKind: input.sessionKind }),
      ...(input.topicKey === undefined ? {} : { topicKey: input.topicKey }),
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      metadata: withExperienceMetadata(input.metadata, guarded.metadata),
    });

    return {
      writeResult,
      experience: guarded.metadata,
      guardReasons: guarded.reasons,
    };
  }

  /** 列出当前处于冲突保留状态（`disputed`）的活跃记忆。 */
  async listConflicts(): Promise<readonly Memory[]> {
    const active = await this.memoryService.list({ status: "active" });
    return active.filter((memory) => {
      const meta = readExperienceMetadata(memory);
      return (
        meta.verification === "disputed" || meta.conflict?.status === "disputed"
      );
    });
  }

  /** 显式标记两条活跃记忆存在冲突，双方均保留并互链。 */
  async markConflict(
    memoryIdA: string,
    memoryIdB: string,
    reason?: string,
  ): Promise<{ readonly first: Memory; readonly second: Memory }> {
    const idA = memoryIdA.trim();
    const idB = memoryIdB.trim();
    if (!idA || !idB || idA === idB) {
      throw new Error("标记冲突需要两条不同的记忆 ID");
    }

    return this.memoryService.runExclusive(async () => {
      const first = await this.requireActiveMemory(idA);
      const second = await this.requireActiveMemory(idB);
      const markedAt = this.now();
      const conflictReason = reason?.trim() || "两段记忆存在结论冲突，待核实";

      const metaA = readExperienceMetadata(first);
      const metaB = readExperienceMetadata(second);

      const updatedFirst = await this.memoryService.update(first.id, {
        metadata: withExperienceMetadata(first.metadata, {
          ...stripLegacyFlag(metaA),
          verification: "disputed",
          conflict: {
            status: "disputed",
            relatedMemoryIds: [
              ...new Set([...(metaA.conflict?.relatedMemoryIds ?? []), second.id]),
            ],
            reason: conflictReason,
            markedAt,
          },
        }),
      });
      const updatedSecond = await this.memoryService.update(second.id, {
        metadata: withExperienceMetadata(second.metadata, {
          ...stripLegacyFlag(metaB),
          verification: "disputed",
          conflict: {
            status: "disputed",
            relatedMemoryIds: [
              ...new Set([...(metaB.conflict?.relatedMemoryIds ?? []), first.id]),
            ],
            reason: conflictReason,
            markedAt,
          },
        }),
      });

      return { first: updatedFirst, second: updatedSecond };
    });
  }

  /**
   * 裁决冲突：保留胜出记忆（标 `confirmed`），将其余记忆标 `superseded` 并归档保留追溯。
   */
  async resolveConflict(input: {
    readonly winnerId: string;
    readonly loserIds: readonly string[];
    readonly reason?: string;
  }): Promise<{ readonly winner: Memory; readonly supersededIds: readonly string[] }> {
    const winnerId = input.winnerId.trim();
    const loserIds = [
      ...new Set(input.loserIds.map((id) => id.trim()).filter(Boolean)),
    ].filter((id) => id !== winnerId);

    if (!winnerId || loserIds.length === 0) {
      throw new Error("解决冲突需要指定保留记忆 ID 与至少一条替代记忆 ID");
    }

    return this.memoryService.runExclusive(async () => {
      const winner = await this.requireActiveMemory(winnerId);
      const markedAt = this.now();
      const resolveReason = input.reason?.trim() || "已确认保留胜出结论";

      const winnerMeta = stripLegacyFlag(readExperienceMetadata(winner));
      const { conflict: _cleared, ...winnerWithoutConflict } = winnerMeta;
      const updatedWinner = await this.memoryService.update(winner.id, {
        metadata: withExperienceMetadata(winner.metadata, {
          ...winnerWithoutConflict,
          verification: "confirmed",
        }),
      });

      const supersededIds: string[] = [];
      for (const loserId of loserIds) {
        const loser = await this.memoryService.get(loserId);
        if (!loser) {
          continue;
        }
        const loserMeta = stripLegacyFlag(readExperienceMetadata(loser));
        await this.memoryService.update(loser.id, {
          metadata: withExperienceMetadata(loser.metadata, {
            ...loserMeta,
            conflict: {
              status: "superseded",
              relatedMemoryIds: [winner.id],
              reason: resolveReason,
              markedAt,
            },
          }),
        });
        await this.memoryService.archive(loser.id, {
          supersededBy: winner.id,
        });
        supersededIds.push(loser.id);
      }

      return { winner: updatedWinner, supersededIds };
    });
  }

  /** 一级遗忘：保留原文与 active 状态，降低检索权重。 */
  async demoteMemory(input: {
    readonly memoryId: string;
    readonly weightMultiplier?: number;
    readonly reason?: string;
    readonly allowBirthRecord?: boolean;
  }): Promise<Memory> {
    const weight = input.weightMultiplier ?? DEFAULT_DEMOTED_WEIGHT;
    if (!Number.isFinite(weight) || weight <= 0 || weight >= 1) {
      throw new Error("降权系数 weightMultiplier 必须在 (0, 1) 之间");
    }

    return this.memoryService.runExclusive(async () => {
      const memory = await this.requireActiveMemory(input.memoryId);
      const meta = readExperienceMetadata(memory);
      if (meta.birthRecord && input.allowBirthRecord !== true) {
        throw new Error("出生记录受保护，默认不可降权");
      }

      const updatedAt = this.now();
      return this.memoryService.update(memory.id, {
        metadata: withExperienceMetadata(memory.metadata, {
          ...stripLegacyFlag(meta),
          forgetting: {
            stage: "demoted",
            weightMultiplier: Math.round(weight * 1000) / 1000,
            updatedAt,
            ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
          },
        }),
      });
    });
  }

  /** 批量扫描并降权超过指定年龄且重要性较低的活跃记忆（自动跳过出生记忆）。 */
  async demoteStaleMemories(input: {
    readonly maxAgeDays?: number;
    readonly maxImportance?: number;
    readonly weightMultiplier?: number;
  } = {}): Promise<DemoteStaleResult> {
    const maxAgeDays = input.maxAgeDays ?? 30;
    const maxImportance = input.maxImportance ?? 0.45;
    const weightMultiplier = input.weightMultiplier ?? DEFAULT_DEMOTED_WEIGHT;
    const nowIso = this.now();
    const nowMs = Date.parse(nowIso);

    const demotedIds: string[] = [];
    const skippedBirthIds: string[] = [];

    await this.memoryService.runExclusive(async () => {
      const active = await this.memoryService.list({ status: "active" });

      for (const memory of active) {
        const meta = readExperienceMetadata(memory);
        if (meta.forgetting?.stage === "demoted" || meta.forgetting?.stage === "archived_summary") {
          continue;
        }
        const refMs = Date.parse(meta.occurredAt || memory.updatedAt);
        const ageDays = Number.isFinite(refMs) ? (nowMs - refMs) / MS_PER_DAY : 0;
        if (ageDays < maxAgeDays || meta.importance > maxImportance) {
          continue;
        }
        if (meta.birthRecord) {
          skippedBirthIds.push(memory.id);
          continue;
        }

        await this.memoryService.update(memory.id, {
          metadata: withExperienceMetadata(memory.metadata, {
            ...stripLegacyFlag(meta),
            forgetting: {
              stage: "demoted",
              weightMultiplier,
              updatedAt: nowIso,
              reason: `超过 ${maxAgeDays} 天且重要性低于 ${maxImportance}，已降低检索权重`,
            },
          }),
        });
        demotedIds.push(memory.id);
      }
    });

    return {
      demotedIds,
      skippedBirthIds,
      count: demotedIds.length,
    };
  }

  /**
   * 二级遗忘：将多条记忆压缩为一条摘要记忆并归档原条目。
   *
   * 隐私铁律：待摘要集合中只要包含任意一条 `local_only` 记忆，
   * 严禁调用外部 `summarizer`，强制使用纯本地确定性摘要，且新摘要自动继承 `local_only`。
   */
  async archiveWithSummary(input: {
    readonly memoryIds: readonly string[];
    readonly summaryContent?: string;
    readonly summarizer?: (memories: readonly Memory[]) => Promise<string>;
    readonly reason?: string;
  }): Promise<ArchiveWithSummaryResult> {
    const ids = [
      ...new Set(input.memoryIds.map((id) => id.trim()).filter(Boolean)),
    ];
    if (ids.length === 0) {
      throw new Error("归档摘要至少需要一条记忆 ID");
    }

    return this.memoryService.runExclusive(async () => {
      const sources: Memory[] = [];
      for (const id of ids) {
        sources.push(await this.requireActiveMemory(id));
      }

      const sourceMetas = sources.map((memory) => readExperienceMetadata(memory));
      const hasLocalOnly = sources.some((memory) => isLocalOnlyMemory(memory));
      const hasPrivate = sourceMetas.some((meta) => meta.privacy === "private");
      const summaryPrivacy: ExperiencePrivacy = hasLocalOnly
        ? "local_only"
        : hasPrivate
          ? "private"
          : "public";

      let usedExternalSummarizer = false;
      let summaryText = input.summaryContent?.trim() ?? "";

      if (!summaryText) {
        if (!hasLocalOnly && input.summarizer !== undefined) {
          summaryText = (await input.summarizer(sources)).trim();
          usedExternalSummarizer = true;
        }
        if (!summaryText) {
          summaryText = buildLocalArchiveSummary(sources);
        }
      }

      // 主体一致时继承该主体，否则归为 unknown 防止混主体。
      const distinctSubjectTypes = new Set(sourceMetas.map((meta) => meta.subjectType));
      const distinctSubjectIds = new Set(sourceMetas.map((meta) => meta.subjectId));
      const subjectType: ExperienceSubjectType =
        distinctSubjectTypes.size === 1 ? sourceMetas[0]!.subjectType : "unknown";
      const subjectId =
        distinctSubjectIds.size === 1 ? sourceMetas[0]!.subjectId : "unknown";
      const updatedAt = this.now();
      const maxImportance = Math.max(...sourceMetas.map((meta) => meta.importance));
      const avgConfidence =
        sourceMetas.reduce((acc, meta) => acc + meta.confidence, 0) /
        sourceMetas.length;

      const summaryMeta: ExperienceMetadata = {
        schemaVersion: 1,
        subjectId,
        subjectType,
        source: "reflection",
        confidence: Math.round(avgConfidence * 1000) / 1000,
        importance: Math.round(maxImportance * 1000) / 1000,
        occurredAt: updatedAt,
        evidenceIds: ids,
        privacy: summaryPrivacy,
        verification: sourceMetas.every((meta) => meta.verification === "confirmed")
          ? "confirmed"
          : "unverified",
        forgetting: {
          stage: "archived_summary",
          weightMultiplier: DEFAULT_ARCHIVED_SUMMARY_WEIGHT,
          updatedAt,
          summaryOfIds: ids,
          ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
        },
      };

      const summary = await this.memoryService.create({
        type: "note",
        content: summaryText,
        tags: ["归档摘要"],
        source: "system",
        metadata: withExperienceMetadata(undefined, summaryMeta),
      });

      const archivedIds: string[] = [];
      for (const source of sources) {
        const meta = stripLegacyFlag(readExperienceMetadata(source));
        await this.memoryService.update(source.id, {
          metadata: withExperienceMetadata(source.metadata, {
            ...meta,
            forgetting: {
              stage: "archived_summary",
              weightMultiplier: 0,
              updatedAt,
              summarizedIntoId: summary.id,
              ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
            },
          }),
        });
        await this.memoryService.archive(source.id, {
          supersededBy: summary.id,
        });
        archivedIds.push(source.id);
      }

      if (hasLocalOnly) {
        await this.purgeEmbeddingCache(archivedIds);
      }

      return {
        summary,
        archivedIds,
        privacy: summaryPrivacy,
        usedExternalSummarizer,
      };
    });
  }

  /** 修改记忆的隐私级别；升级为 `local_only` 时立即清除派生向量缓存。 */
  async setPrivacy(
    memoryId: string,
    privacy: ExperiencePrivacy,
  ): Promise<Memory> {
    const updated = await this.memoryService.runExclusive(async () => {
      const memory = await this.memoryService.get(memoryId.trim());
      if (!memory) {
        throw new Error(`记忆不存在：${memoryId.trim()}`);
      }
      const meta = stripLegacyFlag(readExperienceMetadata(memory));
      return this.memoryService.update(memory.id, {
        metadata: withExperienceMetadata(memory.metadata, {
          ...meta,
          privacy,
        }),
      });
    });

    if (privacy === "local_only") {
      await this.purgeEmbeddingCache([updated.id]);
    }

    return updated;
  }

  /** 三级遗忘：需显式 `confirm: true` 二次确认后物理删除并清除派生向量缓存。 */
  async deleteWithConfirmation(input: {
    readonly memoryId: string;
    readonly confirm: boolean;
  }): Promise<boolean> {
    if (input.confirm !== true) {
      throw new Error("永久删除记忆需要 confirm=true 二次确认");
    }

    const memoryId = input.memoryId.trim();
    const deleted = await this.memoryService.delete(memoryId);
    await this.purgeEmbeddingCache([memoryId]);
    return deleted;
  }

  /** 清理指定记忆在 L1 / L2 派生向量缓存中的记录（失败不阻断主流程）。 */
  async purgeEmbeddingCache(memoryIds: readonly string[]): Promise<void> {
    const ids = [...new Set(memoryIds.map((id) => id.trim()).filter(Boolean))];
    if (ids.length === 0) {
      return;
    }

    for (const id of ids) {
      try {
        this.invalidateEmbedding?.(id);
      } catch {
        // 派生内存缓存清理失败不应影响主流程。
      }
    }

    try {
      await this.embeddingCache?.deleteMany?.(ids);
    } catch {
      // 派生磁盘缓存清理失败不应影响主流程。
    }
  }

  private async requireActiveMemory(memoryId: string): Promise<Memory> {
    const id = memoryId.trim();
    const memory = await this.memoryService.get(id);
    if (!memory) {
      throw new Error(`记忆不存在：${id}`);
    }
    if (memory.status !== "active") {
      throw new Error(`记忆已归档，无法执行此操作：${id}`);
    }
    return memory;
  }
}

/** 生成不依赖任何外部模型的确定性本地归档摘要。 */
function buildLocalArchiveSummary(sources: readonly Memory[]): string {
  const snippetLimit = Math.max(24, Math.floor(700 / Math.max(1, sources.length)));
  const items = sources.map((memory) => {
    const compact = memory.content.replace(/\s+/gu, " ").trim();
    return compact.length > snippetLimit
      ? `${compact.slice(0, snippetLimit)}…`
      : compact;
  });
  const text = `归档摘要（共 ${sources.length} 条）：${items.join("；")}`;
  return text.length > 960 ? `${text.slice(0, 959)}…` : text;
}
