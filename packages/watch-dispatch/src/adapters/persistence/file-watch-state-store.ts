import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { WatchDispatchError } from "../../domain/errors.js";
import {
  EMPTY_WATCH_STATE,
  type WatchState,
  type WatchStateStore,
} from "../../ports/watch-state-store.js";
import type { WriteQueue } from "../../ports/write-queue.js";
import { SerialWriteQueue } from "./serial-write-queue.js";

/** 状态文件格式版本。 */
const STATE_SCHEMA_VERSION = 1;

/** 状态文件名。 */
const STATE_FILE_NAME = "watch-state.json";

/** 最多保留的指纹数；超出后淘汰最早处理的记录。 */
const MAX_PROCESSED_FINGERPRINTS = 5_000;

/** 文件状态存储选项。 */
export interface FileWatchStateStoreOptions {
  /** Kotana 数据根目录。 */
  readonly dataDir: string;
  /** 共享写入队列；未提供时使用独立队列。 */
  readonly writeQueue?: WriteQueue;
  /** 最多保留的指纹数。 */
  readonly maxProcessed?: number;
}

/** 用单个 JSON 文件保存已处理文件指纹。 */
export class FileWatchStateStore implements WatchStateStore {
  private readonly filePath: string;
  private readonly writeQueue: WriteQueue;
  private readonly maxProcessed: number;
  private cache: WatchState | undefined;

  /** 创建状态存储。 */
  constructor(options: FileWatchStateStoreOptions) {
    const dataDir =
      typeof options?.dataDir === "string" ? options.dataDir.trim() : "";

    if (!dataDir || dataDir.includes("\0") || !isAbsolute(dataDir)) {
      throw new WatchDispatchError(
        "INVALID_CONFIG",
        "FileWatchStateStore 的 dataDir 必须是非空绝对路径",
      );
    }

    const maxProcessed = options.maxProcessed ?? MAX_PROCESSED_FINGERPRINTS;
    if (!Number.isInteger(maxProcessed) || maxProcessed < 1) {
      throw new WatchDispatchError(
        "INVALID_CONFIG",
        "FileWatchStateStore 的 maxProcessed 必须是正整数",
      );
    }

    this.filePath = resolve(dataDir, "watch", STATE_FILE_NAME);
    this.writeQueue = options.writeQueue ?? new SerialWriteQueue();
    this.maxProcessed = maxProcessed;
  }

  /** 读取状态；文件不存在时返回空状态副本。 */
  async load(): Promise<WatchState> {
    await this.writeQueue.drain();
    const state = await this.readState();
    return { schemaVersion: 1, processed: { ...state.processed } };
  }

  /** 记录一个指纹；保留最近处理的那部分。 */
  async markProcessed(fingerprint: string, at: string): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      // 在写入队列内部读取，保证并发登记的指纹不会互相覆盖。
      const current = await this.readState();
      const entries = Object.entries(current.processed).filter(
        ([key]) => key !== fingerprint,
      );
      entries.push([fingerprint, at]);

      const kept =
        entries.length > this.maxProcessed
          ? entries.slice(-this.maxProcessed)
          : entries;

      const next: WatchState = {
        schemaVersion: 1,
        processed: Object.fromEntries(kept),
      };
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      const content = `${JSON.stringify(
        { ...next, type: "watch-state" },
        null,
        2,
      )}\n`;

      try {
        await writeFile(temporaryPath, content, "utf8");
        await rename(temporaryPath, this.filePath);
        this.cache = next;
      } finally {
        await unlink(temporaryPath).catch(() => undefined);
      }
    });
  }

  /** 读取或复用缓存；调用方负责先等待写入队列。 */
  private async readState(): Promise<WatchState> {
    if (this.cache !== undefined) {
      return this.cache;
    }

    try {
      const content = await readFile(this.filePath, "utf8");
      let value: unknown;

      try {
        value = JSON.parse(content);
      } catch (error) {
        throw new Error(`自动派单去重状态不是有效 JSON：${this.filePath}`, {
          cause: error,
        });
      }

      if (!isStateDocument(value)) {
        throw new Error(`自动派单去重状态格式无效：${this.filePath}`);
      }

      this.cache = { schemaVersion: 1, processed: value.processed };
      return this.cache;
    } catch (error) {
      if (isFileNotFoundError(error)) {
        this.cache = EMPTY_WATCH_STATE;
        return this.cache;
      }

      throw error;
    }
  }
}

/** 校验文件结构。 */
function isStateDocument(
  value: unknown,
): value is {
  readonly schemaVersion: number;
  readonly type: "watch-state";
  readonly processed: Record<string, string>;
} {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;
  const processed = record["processed"];

  return (
    record["schemaVersion"] === STATE_SCHEMA_VERSION &&
    record["type"] === "watch-state" &&
    typeof processed === "object" &&
    processed !== null &&
    !Array.isArray(processed) &&
    Object.values(processed).every((item) => typeof item === "string")
  );
}

/** 判断是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
