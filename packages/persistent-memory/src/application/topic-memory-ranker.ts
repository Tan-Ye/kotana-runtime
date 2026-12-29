import type { Memory } from "../domain/memory.js";
import type {
  MemoryRanker,
  MemoryRankQuery,
  RankedMemory,
} from "../ports/memory-ranker.js";

/** 默认最多返回多少条记忆。 */
const DEFAULT_LIMIT = 12;

/** 英文、数字与下划线组成的词。 */
const LATIN_PATTERN = /[a-z0-9_]+/g;

/** 连续中文片段。 */
const CJK_PATTERN = /[\u3400-\u9fff]+/g;

/** 标签命中时的加权倍数。 */
const TAG_WEIGHT = 1.5;

/** 传给可选综合评分调整钩子的单条记忆打分上下文。 */
export interface MemoryScoreAdjustInput {
  /** 原始记忆对象。 */
  readonly memory: Memory;
  /** 调整前的基础相关度分（> 0）。 */
  readonly baseScore: number;
  /** 归一化语义相似度分（0~1，纯词项排序时为 0）。 */
  readonly semanticScore: number;
  /** 归一化词项相关度分（0~1）。 */
  readonly lexicalScore: number;
  /** 本条命中的词或标签。 */
  readonly matched: readonly string[];
  /** 原始排序查询。 */
  readonly query: MemoryRankQuery;
  /** 当前参考时间戳（毫秒）。 */
  readonly nowMs: number;
}

/** TopicMemoryRanker 的可选配置。 */
export interface TopicMemoryRankerOptions {
  /** 可选硬排除钩子；返回 true 的记忆不参与排序与结果返回。 */
  readonly excludeMemory?: (memory: Memory) => boolean;
  /** 可选综合评分调整钩子；未提供时保持原有 2 位小数词项评分。 */
  readonly scoreAdjuster?: (input: MemoryScoreAdjustInput) => number;
  /** 当前时间函数，供 scoreAdjuster 计算时效使用。 */
  readonly now?: () => string;
  /** 默认最多返回多少条记忆，缺省 12。 */
  readonly limit?: number;
}

/**
 * 基于主题词的本地记忆排序器。
 *
 * 打分规则刻意保持简单可解释：
 * 1. 中文按二元组切词（「本周日志」→ 本周、周日、日志），英文按单词切；
 * 2. 内容命中记 1 分，标签命中记 1.5 分；
 * 3. 用 sqrt(词数) 归一，避免长记忆只因为字多就赢；
 * 4. 同分时新的记忆在前，保证结果稳定。
 *
 * 这个实现不假装自己是语义检索：它只处理字面重叠，
 * 真正的语义排序留给未来实现同一端口的嵌入适配器。
 */
export class TopicMemoryRanker implements MemoryRanker {
  private readonly excludeMemory: ((memory: Memory) => boolean) | undefined;
  private readonly scoreAdjuster:
    | ((input: MemoryScoreAdjustInput) => number)
    | undefined;
  private readonly now: () => string;
  private readonly limit: number;

  /** 创建本地主题词记忆排序器；无参时保持原有默认行为。 */
  constructor(options: TopicMemoryRankerOptions = {}) {
    this.excludeMemory = options.excludeMemory;
    this.scoreAdjuster = options.scoreAdjuster;
    this.now = options.now ?? (() => new Date().toISOString());
    this.limit = Math.max(0, options.limit ?? DEFAULT_LIMIT);
  }

  /** 按主题词重叠度排序记忆。 */
  async rank(
    memories: readonly Memory[],
    query: MemoryRankQuery,
  ): Promise<readonly RankedMemory[]> {
    const filtered = this.excludeMemory
      ? memories.filter((memory) => !this.excludeMemory!(memory))
      : memories;
    const tokens = new Set(tokenize(query.text ?? ""));
    const tagFilters = (query.tags ?? [])
      .map((tag) => tag.trim().toLowerCase())
      .filter(Boolean);
    const limit = Math.max(0, query.limit ?? this.limit);

    if (limit === 0 || filtered.length === 0) {
      return [];
    }

    const nowMs = Date.parse(this.now());
    const ranked = filtered.map((memory) => {
      const matched: string[] = [];
      let score = 0;

      if (tokens.size > 0) {
        const memoryTokens = tokenize(memory.content);
        let hits = 0;

        for (const token of tokens) {
          if (memoryTokens.has(token)) {
            hits += 1;
            matched.push(token);
          }
        }

        score += hits / Math.sqrt(memoryTokens.size || 1);
      }

      const memoryTags = (memory.tags ?? []).map((tag) => tag.toLowerCase());

      for (const tag of tagFilters) {
        if (memoryTags.includes(tag)) {
          score += TAG_WEIGHT;
          matched.push(`#${tag}`);
        }
      }

      if (tokens.size > 0) {
        for (const tag of memoryTags) {
          for (const token of tokens) {
            if (tag.includes(token) && !matched.includes(`#${tag}`)) {
              score += TAG_WEIGHT * 0.5;
              matched.push(`#${tag}`);
              break;
            }
          }
        }
      }

      let finalScore: number;
      if (this.scoreAdjuster !== undefined && score > 0) {
        const lexicalNorm = score / (score + 1);
        const adjusted = this.scoreAdjuster({
          memory,
          baseScore: score,
          semanticScore: 0,
          lexicalScore: lexicalNorm,
          matched,
          query,
          nowMs,
        });
        finalScore = roundTo(
          Number.isFinite(adjusted) ? Math.max(0, adjusted) : 0,
          4,
        );
      } else {
        finalScore = round(score);
      }

      return { memory, score: finalScore, matched };
    });

    ranked.sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }
      if (left.memory.updatedAt !== right.memory.updatedAt) {
        return right.memory.updatedAt.localeCompare(left.memory.updatedAt);
      }
      return left.memory.id.localeCompare(right.memory.id);
    });

    return ranked.slice(0, limit);
  }
}

/** 把一段文本切成用于比较的主题词集合。 */
export function tokenize(text: string): ReadonlySet<string> {
  const normalized = text.toLowerCase();
  const tokens = new Set<string>();

  for (const word of normalized.match(LATIN_PATTERN) ?? []) {
    if (word.length >= 2) {
      tokens.add(word);
    }
  }

  for (const run of normalized.match(CJK_PATTERN) ?? []) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }

    for (let index = 0; index < run.length - 1; index += 1) {
      tokens.add(run.slice(index, index + 2));
    }
  }

  return tokens;
}

/** 保留两位小数，避免浮点尾差进入日志和测试。 */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 保留指定小数位。 */
function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
