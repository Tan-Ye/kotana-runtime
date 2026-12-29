/** 单条记忆的派生向量缓存条目。 */
export interface EmbeddingCacheEntry {
  /** 参与嵌入的文本 SHA-256 摘要；正文变化后自动失效。 */
  readonly contentHash: string;
  /** 产生该向量的嵌入提供方与模型标识。 */
  readonly model: string;
  /** 向量维度，用于读取时校验完整性。 */
  readonly dimension: number;
  /** 嵌入向量数值数组。 */
  readonly vector: readonly number[];
  /** 缓存写入时间（ISO-8601 字符串）。 */
  readonly updatedAt: string;
}

/**
 * 派生向量缓存端口。
 *
 * 向量缓存属于可丢弃重建的派生数据，不是记忆事实来源；
 * 缓存缺失或损坏时实现应安全回退为空，不阻断正常检索。
 */
export interface EmbeddingCache {
  /** 批量读取指定记忆 ID 的缓存条目；未命中的 ID 不出现在结果中。 */
  getMany(
    memoryIds: readonly string[],
  ): Promise<ReadonlyMap<string, EmbeddingCacheEntry>>;

  /** 批量写入或覆盖缓存条目。 */
  setMany(entries: ReadonlyMap<string, EmbeddingCacheEntry>): Promise<void>;

  /** 可选：批量删除指定记忆 ID 的派生向量缓存条目（删除记忆或改为仅本地时使用）。 */
  deleteMany?(memoryIds: readonly string[]): Promise<void>;
}
