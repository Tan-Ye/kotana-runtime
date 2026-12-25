import { describe, expect, it } from "vitest";

import * as persistentMemoryAdapters from "../src/adapters.js";
import * as persistentMemory from "../src/index.js";

/**
 * 根入口 "." 只导出零 I/O 副作用的领域模型、端口、纯函数、应用服务与排序器；
 * 适配器已隔离到 "./adapters"，环境变量配置已下沉到宿主层。
 */
const EXPECTED_CORE_EXPORTS = [
  "MAX_MEMORY_CONTENT_LENGTH",
  "archiveMemory",
  "createMemory",
  "isMemoryExpired",
  "readMemoryTopicKey",
  "updateMemory",
  "MemoryService",
  "MemoryWriteTransactionError",
  "MemoryWriter",
  "MemoryRetriever",
  "TopicMemoryRanker",
  "EmbeddingMemoryRanker",
  "HybridMemoryRanker",
] as const;

const EXPECTED_ADAPTER_EXPORTS = [
  "FileEmbeddingCache",
  "FileMemoryStore",
  "FileWriteQueue",
  "SiliconFlowEmbeddingProvider",
  "SiliconFlowEmbeddingError",
] as const;

describe("公开 API", () => {
  it("根入口 '.' 只保留零副作用的领域与应用服务导出", () => {
    expect(Object.keys(persistentMemory).sort()).toEqual(
      [...EXPECTED_CORE_EXPORTS].sort(),
    );
  });

  it("适配器入口 './adapters' 完整导出文件与远程嵌入适配器", () => {
    expect(Object.keys(persistentMemoryAdapters).sort()).toEqual(
      [...EXPECTED_ADAPTER_EXPORTS].sort(),
    );
  });
});
