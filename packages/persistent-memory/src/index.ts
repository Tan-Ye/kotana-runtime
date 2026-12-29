/**
 * `persistent-memory` 根公开入口（零 I/O 副作用）。
 *
 * 只导出领域模型、端口接口、纯函数、应用服务与排序器；
 * 文件存储、写入队列与远程嵌入适配器已收口至 `persistent-memory/adapters`。
 */

export {
  MAX_MEMORY_CONTENT_LENGTH,
  archiveMemory,
  createMemory,
  isMemoryExpired,
  readMemoryTopicKey,
  updateMemory,
  type ArchiveMemoryOptions,
  type CreateMemoryInput,
  type Memory,
  type MemorySessionKind,
  type MemorySource,
  type MemoryStatus,
  type MemoryType,
  type UpdateMemoryInput,
} from "./domain/memory.js";

export type {
  EmbeddingCache,
  EmbeddingCacheEntry,
} from "./ports/embedding-cache.js";
export type {
  EmbeddingProvider,
  EmbeddingRequest,
} from "./ports/embedding-provider.js";
export type {
  MemoryListOptions,
  MemorySearchOptions,
  MemoryStore,
} from "./ports/memory-store.js";
export type {
  MemoryRanker,
  MemoryRankQuery,
  RankedMemory,
} from "./ports/memory-ranker.js";

export {
  MemoryService,
  type ArchiveExpiredOptions,
  type ArchiveExpiredResult,
  type CreateMemoryCommand,
  type MemoryServiceOptions,
  type UpdateMemoryCommand,
} from "./application/memory-service.js";
export {
  MemoryWriteTransactionError,
  MemoryWriter,
  type MemoryCandidate,
  type MemoryWriteResult,
  type MemoryWriterOptions,
  type NearDuplicateOptions,
  type NearDuplicateStrategy,
  type TopicConflictResolution,
} from "./application/memory-writer.js";
export {
  MemoryRetriever,
  type MemoryRetrievalResult,
  type MemoryRetrieverOptions,
  type RetrieveMemoriesOptions,
} from "./application/memory-retriever.js";
export {
  TopicMemoryRanker,
  type MemoryScoreAdjustInput,
  type TopicMemoryRankerOptions,
} from "./application/topic-memory-ranker.js";
export {
  EmbeddingMemoryRanker,
  type EmbeddingMemoryRankerOptions,
} from "./application/embedding-memory-ranker.js";
export {
  HybridMemoryRanker,
  type HybridMemoryRankerOptions,
} from "./application/hybrid-memory-ranker.js";
