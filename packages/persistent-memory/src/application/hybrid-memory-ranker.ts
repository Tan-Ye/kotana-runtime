import type { Memory, MemoryType } from "../domain/memory.js";
import type {
  MemoryRanker,
  MemoryRankQuery,
  RankedMemory,
} from "../ports/memory-ranker.js";
import {
  TopicMemoryRanker,
  type MemoryScoreAdjustInput,
} from "./topic-memory-ranker.js";

/** 创建混合检索排序器所需的选项。 */
export interface HybridMemoryRankerOptions {
  /** 主语义排序器（通常为 EmbeddingMemoryRanker）。 */
  readonly semanticRanker: MemoryRanker;
  /** 本地词项/标签排序器；未提供时使用 TopicMemoryRanker。 */
  readonly lexicalRanker?: MemoryRanker;
  /** 语义分权重，默认 0.7。 */
  readonly semanticWeight?: number;
  /** 本地词项分权重，默认 0.3。 */
  readonly lexicalWeight?: number;
  /**
   * 时间新鲜度加权上限，默认 0.1。
   *
   * 仅作用于已有语义或词项命中的记忆，避免无关的近期记忆被强行抬高。
   */
  readonly recencyWeight?: number;
  /** 时间新鲜度半衰期（天），默认 30 天。 */
  readonly recencyHalfLifeDays?: number;
  /** 按记忆分类调整最终权重，默认略微偏向偏好/指令/事实类长期记忆。 */
  readonly typeWeights?: Readonly<Partial<Record<MemoryType, number>>>;
  /** 可选硬排除钩子；在调用语义/词项排序器之前剔除记忆。 */
  readonly excludeMemory?: (memory: Memory) => boolean;
  /** 可选综合评分调整钩子；未提供时保持原有时间衰减与分类加权。 */
  readonly scoreAdjuster?: (input: MemoryScoreAdjustInput) => number;
  /** 默认最多返回多少条记忆，缺省 12。 */
  readonly limit?: number;
  /** 当前时间函数，便于测试注入固定时钟。 */
  readonly now?: () => string;
}

/** 默认最多返回多少条记忆。 */
const DEFAULT_LIMIT = 12;

/** 默认语义权重。 */
const DEFAULT_SEMANTIC_WEIGHT = 0.7;

/** 默认本地词项权重。 */
const DEFAULT_LEXICAL_WEIGHT = 0.3;

/** 默认时间新鲜度加权系数。 */
const DEFAULT_RECENCY_WEIGHT = 0.1;

/** 默认时间新鲜度半衰期（天）。 */
const DEFAULT_RECENCY_HALF_LIFE_DAYS = 30;

/** 一天的毫秒数。 */
const MS_PER_DAY = 86_400_000;

/** 默认的记忆分类权重表。 */
const DEFAULT_TYPE_WEIGHTS: Readonly<Record<MemoryType, number>> = {
  preference: 1.15,
  instruction: 1.15,
  fact: 1.1,
  note: 1.0,
  event: 0.95,
};

/**
 * 混合记忆排序器（Hybrid Search）。
 *
 * 将语义相似度排序与本地主题词/标签排序融合，并在有命中的记忆上叠加
 * 温和的时间新鲜度衰减与分类权重：
 * - 专有名词、路径、软件名、标签等精确字面特征由词项排序补足；
 * - 跨措辞、同义表达由语义排序补足；
 * - 语义排序器抛错时不吞异常，交由上层 `MemoryRetriever` 标记 `degraded`
 *   并退回纯本地主题词排序。
 */
export class HybridMemoryRanker implements MemoryRanker {
  private readonly semanticRanker: MemoryRanker;
  private readonly lexicalRanker: MemoryRanker;
  private readonly semanticWeight: number;
  private readonly lexicalWeight: number;
  private readonly recencyWeight: number;
  private readonly recencyHalfLifeDays: number;
  private readonly typeWeights: Readonly<Record<MemoryType, number>>;
  private readonly excludeMemory: ((memory: Memory) => boolean) | undefined;
  private readonly scoreAdjuster:
    | ((input: MemoryScoreAdjustInput) => number)
    | undefined;
  private readonly limit: number;
  private readonly now: () => string;

  /** 创建混合记忆排序器。 */
  constructor(options: HybridMemoryRankerOptions) {
    this.semanticRanker = options.semanticRanker;
    this.lexicalRanker = options.lexicalRanker ?? new TopicMemoryRanker();
    this.semanticWeight = validateNonNegativeNumber(
      options.semanticWeight ?? DEFAULT_SEMANTIC_WEIGHT,
      "semanticWeight",
    );
    this.lexicalWeight = validateNonNegativeNumber(
      options.lexicalWeight ?? DEFAULT_LEXICAL_WEIGHT,
      "lexicalWeight",
    );
    this.recencyWeight = validateNonNegativeNumber(
      options.recencyWeight ?? DEFAULT_RECENCY_WEIGHT,
      "recencyWeight",
    );
    this.recencyHalfLifeDays = validatePositiveNumber(
      options.recencyHalfLifeDays ?? DEFAULT_RECENCY_HALF_LIFE_DAYS,
      "recencyHalfLifeDays",
    );
    this.typeWeights = {
      ...DEFAULT_TYPE_WEIGHTS,
      ...(options.typeWeights ?? {}),
    };
    this.excludeMemory = options.excludeMemory;
    this.scoreAdjuster = options.scoreAdjuster;
    this.limit = Math.max(0, options.limit ?? DEFAULT_LIMIT);
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 按语义 + 词项/标签 + 时效与分类权重综合排序记忆。 */
  async rank(
    memories: readonly Memory[],
    query: MemoryRankQuery,
  ): Promise<readonly RankedMemory[]> {
    const limit = Math.max(0, query.limit ?? this.limit);
    const eligible = this.excludeMemory
      ? memories.filter((memory) => !this.excludeMemory!(memory))
      : memories;

    if (limit === 0 || eligible.length === 0) {
      return [];
    }

    const text = (query.text ?? "").trim();
    const hasTags = (query.tags ?? []).some((tag) => tag.trim().length > 0);

    // 无文本也无标签时按时间倒序退化，不消耗远程嵌入配额。
    if (!text && !hasTags) {
      return [...eligible]
        .sort(compareByRecency)
        .slice(0, limit)
        .map((memory) => ({ memory, score: 0, matched: [] }));
    }

    const fullQuery: MemoryRankQuery = {
      ...(query.text === undefined ? {} : { text: query.text }),
      ...(query.tags === undefined ? {} : { tags: query.tags }),
      ...(query.context === undefined ? {} : { context: query.context }),
      limit: eligible.length,
    };

    // 只有存在查询文本时才调用语义排序；纯标签筛选直接走词项排序即可。
    const [semanticResults, lexicalResults] = await Promise.all([
      text ? this.semanticRanker.rank(eligible, fullQuery) : Promise.resolve([]),
      this.lexicalRanker.rank(eligible, fullQuery),
    ]);

    const semanticById = new Map<string, RankedMemory>();
    for (const entry of semanticResults) {
      semanticById.set(entry.memory.id, entry);
    }

    const lexicalById = new Map<string, RankedMemory>();
    for (const entry of lexicalResults) {
      lexicalById.set(entry.memory.id, entry);
    }

    const nowMs = Date.parse(this.now());
    const ranked = eligible.map((memory) => {
      const semantic = semanticById.get(memory.id);
      const lexical = lexicalById.get(memory.id);
      const semanticScore = clampUnit(semantic?.score ?? 0);
      const lexicalRaw = Math.max(0, lexical?.score ?? 0);
      const lexicalNorm = lexicalRaw > 0 ? lexicalRaw / (lexicalRaw + 1) : 0;

      const baseScore =
        this.semanticWeight * semanticScore +
        this.lexicalWeight * lexicalNorm;

      const matched = mergeMatched(
        semantic?.matched ?? [],
        lexical?.matched ?? [],
      );

      if (baseScore <= 0) {
        return { memory, score: 0, matched };
      }

      let score: number;
      if (this.scoreAdjuster !== undefined) {
        const adjusted = this.scoreAdjuster({
          memory,
          baseScore,
          semanticScore,
          lexicalScore: lexicalNorm,
          matched,
          query,
          nowMs,
        });
        score = round(
          Number.isFinite(adjusted) ? Math.max(0, adjusted) : 0,
          4,
        );
      } else {
        const recencyDecay = computeRecencyDecay(
          memory.updatedAt,
          nowMs,
          this.recencyHalfLifeDays,
        );
        const recencyFactor = 1 + this.recencyWeight * recencyDecay;
        const typeMultiplier = this.typeWeights[memory.type] ?? 1;
        score = round(baseScore * recencyFactor * typeMultiplier, 3);
      }

      return { memory, score, matched };
    });

    ranked.sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }
      return compareByRecency(left.memory, right.memory);
    });

    return ranked.slice(0, limit);
  }
}

/** 计算指数时间衰减系数，范围 (0, 1]；时间无法解析时返回 0。 */
function computeRecencyDecay(
  updatedAt: string,
  nowMs: number,
  halfLifeDays: number,
): number {
  const updatedMs = Date.parse(updatedAt);
  if (!Number.isFinite(updatedMs) || !Number.isFinite(nowMs)) {
    return 0;
  }

  const ageDays = Math.max(0, (nowMs - updatedMs) / MS_PER_DAY);
  return 0.5 ** (ageDays / halfLifeDays);
}

/** 合并并去重两个排序器的命中词列表。 */
function mergeMatched(
  semanticMatched: readonly string[],
  lexicalMatched: readonly string[],
): readonly string[] {
  if (semanticMatched.length === 0) {
    return lexicalMatched;
  }

  if (lexicalMatched.length === 0) {
    return semanticMatched;
  }

  return [...new Set([...semanticMatched, ...lexicalMatched])];
}

/** 将语义分钳制到 [0, 1]，防止异常实现产出负分或超界分值。 */
function clampUnit(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(1, value);
}

/** 校验非负有限数字参数。 */
function validateNonNegativeNumber(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} 必须是非负有限数字`);
  }
  return value;
}

/** 校验正有限数字参数。 */
function validatePositiveNumber(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} 必须是正有限数字`);
  }
  return value;
}

/** 按更新时间倒序；同时间时按 id 保证稳定。 */
function compareByRecency(left: Memory, right: Memory): number {
  if (left.updatedAt !== right.updatedAt) {
    return right.updatedAt.localeCompare(left.updatedAt);
  }
  return left.id.localeCompare(right.id);
}

/** 保留指定小数位，避免浮点尾差影响排序与测试断言。 */
function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
