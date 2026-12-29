import { createHash } from "node:crypto";
import type { Memory } from "../domain/memory.js";
import type {
  EmbeddingCache,
  EmbeddingCacheEntry,
} from "../ports/embedding-cache.js";
import type { EmbeddingProvider } from "../ports/embedding-provider.js";
import type {
  MemoryRanker,
  MemoryRankQuery,
  RankedMemory,
} from "../ports/memory-ranker.js";

/** 创建嵌入排序器所需的选项。 */
export interface EmbeddingMemoryRankerOptions {
  /** 文本嵌入实现；切换供应商时只替换这一项。 */
  readonly embedding: EmbeddingProvider;
  /** 可选派生向量持久化缓存；提供后重启无需全量重算已有记忆的向量。 */
  readonly cache?: EmbeddingCache;
  /** 默认最多返回多少条记忆。 */
  readonly limit?: number;
  /**
   * 低于该余弦相似度的记忆按无关处理（记 0 分）。
   *
   * bge 系列模型对完全无关的中文句子通常也给出 0.2~0.35 的相似度，
   * 所以不能直接用「大于 0」当命中条件，需要一个下限。
   */
  readonly minScore?: number;
  /** 进程内 L1 向量缓存最多保留多少条记忆的向量。 */
  readonly cacheLimit?: number;
  /** 当前时间函数，用于写入派生缓存时间戳，便于测试注入。 */
  readonly now?: () => string;
  /**
   * 外发嵌入前的文本脱敏钩子。
   *
   * 宿主可在此剔除密钥、令牌、私人路径或敏感标识后再送入第三方 `/embeddings` 接口；
   * L1/L2 缓存的 `contentHash` 也会基于脱敏后的文本计算，更换脱敏规则后自动失效重算。
   */
  readonly redactBeforeEmbed?: (text: string) => string;
  /**
   * 可选硬排除钩子；在读取/写入 L1/L2 缓存及调用外部 `embedding.embed()` 之前剔除记忆。
   *
   * 例如宿主可在此剔除 `local_only` 记忆，确保其绝不外发到远程嵌入服务。
   */
  readonly excludeMemory?: (memory: Memory) => boolean;
}

/** 默认最多返回多少条记忆。 */
const DEFAULT_LIMIT = 12;

/** 默认相关度下限；对 bge-m3 是一个保守的起点。 */
const DEFAULT_MIN_SCORE = 0.35;

/** 默认进程内缓存条目上限。 */
const DEFAULT_CACHE_LIMIT = 512;

/** 单条记忆送去做嵌入时的最大字符数，避免超长记忆浪费配额。 */
const MAX_EMBED_CHARS = 1_000;

/**
 * 基于嵌入向量的语义记忆排序器。
 *
 * 排序本身是余弦相似度；为了让本地读取与进程重启不重复消耗配额：
 * 1. 进程内按 `id + model + contentHash` 维护 L1 内存缓存；
 * 2. 若注入了 `EmbeddingCache`（如 `FileEmbeddingCache`），则作为 L2 派生缓存，
 *    校验 `model`、`contentHash` 与 `dimension` 后直接复用；
 * 3. L2 缓存读写失败不会阻断检索，保证派生缓存永远不影响主流程。
 *
 * 这个实现不吞嵌入接口异常：网络失败会抛给调用方，
 * 由应用层决定是提示用户还是退回主题词排序。
 */
export class EmbeddingMemoryRanker implements MemoryRanker {
  /** 使用的嵌入实现。 */
  readonly embedding: EmbeddingProvider;

  private readonly persistentCache: EmbeddingCache | undefined;
  private readonly limit: number;
  private readonly minScore: number;
  private readonly cacheLimit: number;
  private readonly now: () => string;
  private readonly redactBeforeEmbed: ((text: string) => string) | undefined;
  private readonly excludeMemory: ((memory: Memory) => boolean) | undefined;
  private readonly memoryCache = new Map<string, readonly number[]>();

  /** 创建嵌入排序器。 */
  constructor(options: EmbeddingMemoryRankerOptions) {
    this.embedding = options.embedding;
    this.persistentCache = options.cache;
    this.limit = Math.max(0, options.limit ?? DEFAULT_LIMIT);
    this.minScore = options.minScore ?? DEFAULT_MIN_SCORE;
    this.cacheLimit = Math.max(1, options.cacheLimit ?? DEFAULT_CACHE_LIMIT);
    this.now = options.now ?? (() => new Date().toISOString());
    this.redactBeforeEmbed = options.redactBeforeEmbed;
    this.excludeMemory = options.excludeMemory;
  }

  /** 清除指定记忆在进程内 L1 向量缓存中的全部条目。 */
  invalidate(memoryId: string): void {
    const prefix = `${memoryId.trim()}|`;
    if (prefix === "|") {
      return;
    }

    for (const key of this.memoryCache.keys()) {
      if (key.startsWith(prefix)) {
        this.memoryCache.delete(key);
      }
    }
  }

  /** 按语义相似度排序记忆。 */
  async rank(
    memories: readonly Memory[],
    query: MemoryRankQuery,
  ): Promise<readonly RankedMemory[]> {
    const limit = Math.max(0, query.limit ?? this.limit);
    const text = (query.text ?? "").trim();
    const eligible = this.excludeMemory
      ? memories.filter((memory) => !this.excludeMemory!(memory))
      : memories;
    const ordered = [...eligible].sort(compareByRecency);

    if (limit === 0 || ordered.length === 0) {
      return [];
    }

    // 没有查询文本时退化为按时间倒序，不消耗嵌入配额。
    if (!text) {
      return ordered
        .slice(0, limit)
        .map((memory) => ({ memory, score: 0, matched: [] }));
    }

    const modelKey = buildModelKey(this.embedding);
    const queryText = applyRedaction(text, this.redactBeforeEmbed);
    const prepared = ordered.map((memory) => {
      const sourceText = applyRedaction(
        embedText(memory),
        this.redactBeforeEmbed,
      );
      const contentHash = sha256Hex(sourceText);
      return {
        memory,
        sourceText,
        contentHash,
        l1Key: buildL1CacheKey(memory.id, modelKey, contentHash),
      };
    });

    // 先检查进程内 L1 缓存；未命中再尝试读取 L2 派生持久化缓存。
    let missing = prepared.filter((item) => !this.memoryCache.has(item.l1Key));

    if (missing.length > 0 && this.persistentCache !== undefined) {
      const persisted = await readPersistentCacheSafely(
        this.persistentCache,
        missing.map((item) => item.memory.id),
      );

      const stillMissing: typeof missing = [];
      for (const item of missing) {
        const entry = persisted.get(item.memory.id);
        if (
          entry !== undefined &&
          entry.model === modelKey &&
          entry.contentHash === item.contentHash &&
          entry.vector.length === entry.dimension &&
          entry.vector.length > 0
        ) {
          setL1Cache(this.memoryCache, item.l1Key, entry.vector, this.cacheLimit);
        } else {
          stillMissing.push(item);
        }
      }
      missing = stillMissing;
    }

    const inputs = [queryText, ...missing.map((item) => item.sourceText)];
    const vectors = await this.embedding.embed({ inputs });

    if (vectors.length !== inputs.length) {
      throw new Error(
        `嵌入结果数量不匹配：期望 ${inputs.length} 条，实际 ${vectors.length} 条`,
      );
    }

    const queryVector = vectors[0] ?? [];
    const computedVectors = vectors.slice(1);
    const toPersist = new Map<string, EmbeddingCacheEntry>();
    const timestamp = this.now();

    missing.forEach((item, index) => {
      const vector = computedVectors[index];
      if (!vector || vector.length === 0) {
        return;
      }

      setL1Cache(this.memoryCache, item.l1Key, vector, this.cacheLimit);
      if (this.persistentCache !== undefined) {
        toPersist.set(item.memory.id, {
          contentHash: item.contentHash,
          model: modelKey,
          dimension: vector.length,
          vector,
          updatedAt: timestamp,
        });
      }
    });

    if (toPersist.size > 0 && this.persistentCache !== undefined) {
      await writePersistentCacheSafely(this.persistentCache, toPersist);
    }

    const ranked = prepared.map((item) => {
      const vector = this.memoryCache.get(item.l1Key);
      const similarity = vector ? cosine(queryVector, vector) : 0;
      const score = similarity >= this.minScore ? round(similarity, 2) : 0;

      return { memory: item.memory, score, matched: [] };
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

/** 构造模型缓存键；更换提供方或模型后旧缓存自动失效。 */
function buildModelKey(embedding: EmbeddingProvider): string {
  const model = embedding.model?.trim() || "default";
  return `${embedding.name}:${model}`;
}

/** 构造进程内 L1 缓存键。 */
function buildL1CacheKey(
  memoryId: string,
  modelKey: string,
  contentHash: string,
): string {
  return `${memoryId}|${modelKey}|${contentHash}`;
}

/** 计算参与嵌入文本的 SHA-256 摘要。 */
function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** 写入 L1 缓存，并在超过容量上限时淘汰最早插入的条目。 */
function setL1Cache(
  cache: Map<string, readonly number[]>,
  key: string,
  vector: readonly number[],
  cacheLimit: number,
): void {
  cache.set(key, vector);

  while (cache.size > cacheLimit) {
    const oldest = cache.keys().next();
    if (oldest.done) {
      return;
    }
    cache.delete(oldest.value);
  }
}

/** 安全读取 L2 派生缓存；失败时视为全部未命中，不阻断主检索。 */
async function readPersistentCacheSafely(
  cache: EmbeddingCache,
  memoryIds: readonly string[],
): Promise<ReadonlyMap<string, EmbeddingCacheEntry>> {
  try {
    return await cache.getMany(memoryIds);
  } catch {
    return new Map();
  }
}

/** 安全写入 L2 派生缓存；失败时忽略，不影响本次检索结果返回。 */
async function writePersistentCacheSafely(
  cache: EmbeddingCache,
  entries: ReadonlyMap<string, EmbeddingCacheEntry>,
): Promise<void> {
  try {
    await cache.setMany(entries);
  } catch {
    // 派生缓存写失败不应影响正常记忆检索。
  }
}

/** 截断过长的记忆正文，只取开头部分参与向量计算。 */
function embedText(memory: Memory): string {
  return memory.content.slice(0, MAX_EMBED_CHARS);
}

/** 若配置了外发脱敏钩子则先脱敏，空结果用占位符避免上游接口拒收空文本。 */
function applyRedaction(
  text: string,
  redact: ((value: string) => string) | undefined,
): string {
  if (redact === undefined) {
    return text;
  }

  const redacted = redact(text).trim();
  return redacted.length > 0 ? redacted : "[REDACTED]";
}

/** 计算余弦相似度；任一向量为零向量时返回 0。 */
function cosine(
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

/** 按更新时间倒序；同时间时按 id 保证稳定。 */
function compareByRecency(left: Memory, right: Memory): number {
  if (left.updatedAt !== right.updatedAt) {
    return right.updatedAt.localeCompare(left.updatedAt);
  }

  return left.id.localeCompare(right.id);
}

/** 保留指定小数位，避免浮点尾差进入界面。 */
function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
