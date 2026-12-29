import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type {
  EmbeddingCache,
  EmbeddingCacheEntry,
} from "../../ports/embedding-cache.js";
import { FileWriteQueue } from "./file-write-queue.js";

/** 派生向量缓存文件使用的当前数据格式版本。 */
const EMBEDDING_CACHE_SCHEMA_VERSION = 1;

/** 默认最多保留多少条记忆的派生向量。 */
const DEFAULT_MAX_ENTRIES = 2_048;

/** 创建本地派生向量缓存所需的选项。 */
export interface FileEmbeddingCacheOptions {
  /** 宿主数据根目录；缓存固定写入 `<dataDir>/memories/.cache/embeddings.json`。 */
  readonly dataDir: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
  /** 缓存最多保留的条目数，默认 2048。 */
  readonly maxEntries?: number;
  /** 缓存文件损坏被自动丢弃重建时的可选回调，便于宿主记诊断日志。 */
  readonly onCorrupted?: (reason: string) => void;
}

/** 磁盘上保存的派生向量缓存文档结构。 */
interface EmbeddingCacheDocument {
  readonly schemaVersion: number;
  readonly type: "embedding-cache";
  readonly entries: Record<string, EmbeddingCacheEntry>;
}

/**
 * 基于本地 JSON 文件的派生向量缓存。
 *
 * 向量缓存只作为加速层，不是记忆事实来源：
 * - 文件落在 `<dataDir>/memories/.cache/embeddings.json`，不混入原始记忆 JSON 目录；
 * - 写入采用临时文件 + `rename` 原子替换，经 `FileWriteQueue` 串行化；
 * - 读取遇到缺失、坏 JSON 或不兼容 schema 时安全丢弃为空，等待增量重建，
 *   不阻断记忆检索。
 */
export class FileEmbeddingCache implements EmbeddingCache {
  private readonly cachePath: string;
  private readonly writeQueue: FileWriteQueue;
  private readonly maxEntries: number;
  private readonly onCorrupted: ((reason: string) => void) | undefined;

  private loaded = false;
  private readonly entries = new Map<string, EmbeddingCacheEntry>();

  /** 创建本地派生向量缓存。 */
  constructor(options: FileEmbeddingCacheOptions) {
    const dataDir = options.dataDir.trim();

    if (!dataDir) {
      throw new Error("FileEmbeddingCache 的 dataDir 不能为空");
    }

    const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error("FileEmbeddingCache 的 maxEntries 必须是正整数");
    }

    this.cachePath = resolve(dataDir, "memories", ".cache", "embeddings.json");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
    this.maxEntries = maxEntries;
    this.onCorrupted = options.onCorrupted;
  }

  /** 批量读取缓存条目。 */
  async getMany(
    memoryIds: readonly string[],
  ): Promise<ReadonlyMap<string, EmbeddingCacheEntry>> {
    await this.writeQueue.drain();
    await this.ensureLoaded();

    const result = new Map<string, EmbeddingCacheEntry>();
    for (const id of memoryIds) {
      const entry = this.entries.get(id);
      if (entry !== undefined) {
        result.set(id, entry);
      }
    }

    return result;
  }

  /** 批量写入或更新缓存条目，并原子落盘。 */
  async setMany(entries: ReadonlyMap<string, EmbeddingCacheEntry>): Promise<void> {
    if (entries.size === 0) {
      return;
    }

    await this.writeQueue.enqueue(async () => {
      await this.ensureLoaded();

      for (const [memoryId, entry] of entries) {
        if (!memoryId.trim() || !isValidEntry(entry)) {
          continue;
        }
        this.entries.set(memoryId, entry);
      }

      this.trimToLimit();
      await this.persistAtomically();
    });
  }

  /** 批量删除指定记忆 ID 的派生向量缓存条目，并原子落盘。 */
  async deleteMany(memoryIds: readonly string[]): Promise<void> {
    if (memoryIds.length === 0) {
      return;
    }

    await this.writeQueue.enqueue(async () => {
      await this.ensureLoaded();

      let changed = false;
      for (const rawId of memoryIds) {
        const memoryId = rawId.trim();
        if (memoryId && this.entries.delete(memoryId)) {
          changed = true;
        }
      }

      if (changed) {
        await this.persistAtomically();
      }
    });
  }

  /** 懒加载磁盘缓存；文件不存在或损坏时安全重置为空。 */
  private async ensureLoaded(): Promise<void> {
    if (this.loaded) {
      return;
    }

    this.loaded = true;

    let raw: string;
    try {
      raw = await readFile(this.cachePath, "utf8");
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return;
      }
      this.onCorrupted?.(
        `读取派生向量缓存失败，将自动重建：${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      this.onCorrupted?.(
        `派生向量缓存 JSON 已损坏，将自动重建：${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }

    if (!isCacheDocument(parsed)) {
      this.onCorrupted?.("派生向量缓存格式或版本不兼容，将自动重建");
      return;
    }

    for (const [memoryId, entry] of Object.entries(parsed.entries)) {
      if (memoryId.trim() && isValidEntry(entry)) {
        this.entries.set(memoryId, entry);
      }
    }

    this.trimToLimit();
  }

  /** 超出条目上限时按 updatedAt 淘汰最旧的派生缓存。 */
  private trimToLimit(): void {
    if (this.entries.size <= this.maxEntries) {
      return;
    }

    const sorted = [...this.entries.entries()].sort((left, right) =>
      left[1].updatedAt.localeCompare(right[1].updatedAt),
    );
    const removeCount = this.entries.size - this.maxEntries;

    for (let index = 0; index < removeCount; index += 1) {
      const target = sorted[index];
      if (target) {
        this.entries.delete(target[0]);
      }
    }
  }

  /** 原子写入缓存文件。 */
  private async persistAtomically(): Promise<void> {
    await mkdir(dirname(this.cachePath), { recursive: true });
    const document: EmbeddingCacheDocument = {
      schemaVersion: EMBEDDING_CACHE_SCHEMA_VERSION,
      type: "embedding-cache",
      entries: Object.fromEntries(this.entries),
    };
    const temporaryPath = `${this.cachePath}.${randomUUID()}.tmp`;
    const content = `${JSON.stringify(document)}\n`;

    try {
      await writeFile(temporaryPath, content, "utf8");
      await rename(temporaryPath, this.cachePath);
    } finally {
      await unlink(temporaryPath).catch(() => undefined);
    }
  }
}

/** 校验缓存文档外层结构。 */
function isCacheDocument(value: unknown): value is EmbeddingCacheDocument {
  if (!isRecord(value)) {
    return false;
  }

  return (
    value.schemaVersion === EMBEDDING_CACHE_SCHEMA_VERSION &&
    value.type === "embedding-cache" &&
    isRecord(value.entries)
  );
}

/** 校验单条派生向量缓存条目。 */
function isValidEntry(value: unknown): value is EmbeddingCacheEntry {
  if (!isRecord(value)) {
    return false;
  }

  if (
    typeof value.contentHash !== "string" ||
    !value.contentHash ||
    typeof value.model !== "string" ||
    !value.model ||
    typeof value.dimension !== "number" ||
    !Number.isInteger(value.dimension) ||
    value.dimension <= 0 ||
    typeof value.updatedAt !== "string" ||
    !value.updatedAt ||
    !Array.isArray(value.vector) ||
    value.vector.length !== value.dimension
  ) {
    return false;
  }

  return value.vector.every(
    (item) => typeof item === "number" && Number.isFinite(item),
  );
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 判断错误是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
