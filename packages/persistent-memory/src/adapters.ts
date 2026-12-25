/**
 * `persistent-memory/adapters` 适配器入口。
 *
 * 集中导出涉及本地文件系统 I/O 与远程 HTTP 协议的具体适配器，
 * 仅供宿主装配层引入；领域模型、端口与纯应用服务请从 `persistent-memory` 导入。
 */

export {
  FileEmbeddingCache,
  type FileEmbeddingCacheOptions,
} from "./adapters/persistence/file-embedding-cache.js";
export {
  FileMemoryStore,
  type FileMemoryStoreOptions,
} from "./adapters/persistence/file-memory-store.js";
export { FileWriteQueue } from "./adapters/persistence/file-write-queue.js";
export {
  SiliconFlowEmbeddingError,
  SiliconFlowEmbeddingProvider,
  type SiliconFlowEmbeddingOptions,
} from "./adapters/embeddings/siliconflow-embedding-provider.js";
