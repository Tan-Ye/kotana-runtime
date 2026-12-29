import {
  isMemoryExpired,
  type Memory,
  type MemoryStatus,
  type MemoryType,
} from "../domain/memory.js";
import type {
  MemoryRanker,
  MemoryRankQuery,
  RankedMemory,
} from "../ports/memory-ranker.js";
import type { MemoryStore } from "../ports/memory-store.js";
import { TopicMemoryRanker } from "./topic-memory-ranker.js";

/** 默认最多返回多少条记忆，与两个排序器的默认值保持一致。 */
const DEFAULT_LIMIT = 12;

/** 创建记忆检索服务所需的依赖。 */
export interface MemoryRetrieverOptions {
  /** 记忆持久化端口。 */
  readonly memoryStore: MemoryStore;
  /** 主排序器；通常是嵌入排序器，失败时降级到 fallbackRanker。 */
  readonly ranker: MemoryRanker;
  /** 降级排序器；未提供时使用本地主题词排序。 */
  readonly fallbackRanker?: MemoryRanker;
  /** 可选硬排除钩子；在进入主/降级排序器之前剔除记忆。 */
  readonly excludeMemory?: (memory: Memory) => boolean;
  /** 当前时间函数，用于判定记忆是否过期；测试时可注入固定时间。 */
  readonly now?: () => string;
}

/** 单次检索的选项。 */
export interface RetrieveMemoriesOptions {
  /** 查询文本；为空时按更新时间倒序。 */
  readonly text?: string;
  /** 期望命中的标签；只影响排序，不做硬过滤。 */
  readonly tags?: readonly string[];
  /** 最多返回多少条，缺省 12。 */
  readonly limit?: number;
  /** 只检索该状态的记忆，缺省 active。 */
  readonly status?: MemoryStatus;
  /**
   * 最低相关性分数门槛；查询文本非空时低于该分数的记忆视为未命中。
   *
   * 缺省只要求 `score > 0`；传入大于 0 的数值时要求 `score >= minScore`。
   */
  readonly minScore?: number;
  /**
   * 查询文本非空但没有任何记忆命中时，是否退回排序器给出的结果。
   *
   * 缺省 false：检索接口如实返回空；prompt 装配等场景需要「宁可给最近的记忆，
   * 也不要空白」时传 true。
   */
  readonly recentOnMiss?: boolean;
  /**
   * `recentOnMiss: true` 触发兜底时允许返回的记忆分类白名单。
   *
   * 未指定时保持兼容行为，退回排序器给出的全部结果；指定后只保留白名单分类，
   * 避免把临时事件或无关活动记忆注入当前对话。
   */
  readonly fallbackTypes?: readonly MemoryType[];
  /**
   * 是否包含已过期记忆；默认 false（过期条目不参与活跃召回）。
   *
   * 审计或回溯历史临时记忆时可显式传 true。
   */
  readonly includeExpired?: boolean;
  /** 单次检索的附加硬排除钩子（与构造级 excludeMemory 叠加生效）。 */
  readonly excludeMemory?: (memory: Memory) => boolean;
  /** 可选宿主扩展查询上下文，透传给 MemoryRankQuery.context。 */
  readonly context?: Readonly<Record<string, unknown>>;
}

/** 一次检索的结果。 */
export interface MemoryRetrievalResult {
  /** 排序后的记忆；带分数和命中的词，便于调用方解释排序理由。 */
  readonly memories: readonly RankedMemory[];
  /** 主排序器是否失败并使用了降级排序器。 */
  readonly degraded: boolean;
  /** 降级原因；未降级时不存在。 */
  readonly degradationReason?: string;
}

/**
 * 记忆检索应用服务。
 *
 * 把「列出 active 记忆 → 排序 → 主排序器失败时降级 → 按命中过滤」这段编排
 * 从宿主运行时收口到这里，宿主只负责传入排序器和决定无命中时是否退回最近记忆。
 */
export class MemoryRetriever {
  private readonly memoryStore: MemoryStore;
  private readonly ranker: MemoryRanker;
  private readonly fallbackRanker: MemoryRanker;
  private readonly excludeMemory: ((memory: Memory) => boolean) | undefined;
  private readonly now: () => string;

  /** 创建记忆检索服务。 */
  constructor(options: MemoryRetrieverOptions) {
    this.memoryStore = options.memoryStore;
    this.ranker = options.ranker;
    this.fallbackRanker = options.fallbackRanker ?? new TopicMemoryRanker();
    this.excludeMemory = options.excludeMemory;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 检索记忆；主排序器失败时自动降级，降级排序器自身失败时仍会抛错。 */
  async retrieve(
    options: RetrieveMemoriesOptions = {},
  ): Promise<MemoryRetrievalResult> {
    const limit = options.limit ?? DEFAULT_LIMIT;

    if (!Number.isInteger(limit) || limit < 0) {
      throw new Error("检索 limit 必须是非负整数");
    }

    if (
      options.minScore !== undefined &&
      (!Number.isFinite(options.minScore) || options.minScore < 0)
    ) {
      throw new Error("检索 minScore 必须是非负有限数字");
    }

    if (limit === 0) {
      return { memories: [], degraded: false };
    }

    const status = options.status ?? "active";
    const listed = await this.memoryStore.list({ status });
    const referenceTime = this.now();
    const memories = listed.filter((memory) => {
      if (options.includeExpired !== true && isMemoryExpired(memory, referenceTime)) {
        return false;
      }
      if (this.excludeMemory?.(memory)) {
        return false;
      }
      if (options.excludeMemory?.(memory)) {
        return false;
      }
      return true;
    });

    if (memories.length === 0) {
      return { memories: [], degraded: false };
    }

    const query: MemoryRankQuery = {
      ...(options.text === undefined ? {} : { text: options.text }),
      ...(options.tags === undefined ? {} : { tags: options.tags }),
      ...(options.context === undefined ? {} : { context: options.context }),
      limit,
    };
    let ranked: readonly RankedMemory[];
    let degraded = false;
    let degradationReason: string | undefined;

    try {
      ranked = await this.ranker.rank(memories, query);
    } catch (error) {
      degraded = true;
      degradationReason = error instanceof Error ? error.message : String(error);
      ranked = await this.fallbackRanker.rank(memories, query);
    }

    const text = (options.text ?? "").trim();
    const minScore = options.minScore ?? 0;
    const matched = text
      ? ranked.filter((entry) =>
          minScore > 0 ? entry.score >= minScore : entry.score > 0,
        )
      : ranked;

    let chosen = matched;
    if (matched.length === 0 && text && options.recentOnMiss) {
      const allowedTypes =
        options.fallbackTypes === undefined
          ? undefined
          : new Set(options.fallbackTypes);
      chosen =
        allowedTypes === undefined
          ? ranked
          : ranked.filter((entry) => allowedTypes.has(entry.memory.type));
    }

    return {
      memories: chosen,
      degraded,
      ...(degradationReason === undefined ? {} : { degradationReason }),
    };
  }
}
