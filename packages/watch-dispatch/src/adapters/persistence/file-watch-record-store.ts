import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { WatchDispatchError } from "../../domain/errors.js";
import {
  isWatchTriggerRecord,
  type WatchTriggerRecord,
} from "../../domain/watch-record.js";
import type { WatchRecordStore } from "../../ports/watch-record-store.js";
import type { WriteQueue } from "../../ports/write-queue.js";
import { SerialWriteQueue } from "./serial-write-queue.js";

/** 触发记录文件名。 */
const RECORDS_FILE_NAME = "records.jsonl";

/** 文件记录存储选项。 */
export interface FileWatchRecordStoreOptions {
  /** Kotana 数据根目录。 */
  readonly dataDir: string;
  /** 共享写入队列；未提供时使用独立队列。 */
  readonly writeQueue?: WriteQueue;
}

/**
 * 用 JSONL 保存触发记录。
 *
 * 同一触发 ID 会先写「triggered」，结束后再写一条终态快照；读取时按 ID
 * 取最后一条，因此文件只追加、不重写，重启后仍可恢复完整时间线。
 */
export class FileWatchRecordStore implements WatchRecordStore {
  private readonly filePath: string;
  private readonly writeQueue: WriteQueue;

  /** 创建记录存储。 */
  constructor(options: FileWatchRecordStoreOptions) {
    const dataDir =
      typeof options?.dataDir === "string" ? options.dataDir.trim() : "";

    if (!dataDir || dataDir.includes("\0") || !isAbsolute(dataDir)) {
      throw new WatchDispatchError(
        "INVALID_CONFIG",
        "FileWatchRecordStore 的 dataDir 必须是非空绝对路径",
      );
    }

    this.filePath = resolve(dataDir, "watch", RECORDS_FILE_NAME);
    this.writeQueue = options.writeQueue ?? new SerialWriteQueue();
  }

  /** 追加一条记录快照（写入前校验合法性）。 */
  append(record: WatchTriggerRecord): Promise<void> {
    if (!isWatchTriggerRecord(record)) {
      return Promise.reject(
        new WatchDispatchError("INVALID_RECORD", "自动派单触发记录格式无效"),
      );
    }

    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      await appendFile(this.filePath, `${JSON.stringify(record)}\n`, "utf8");
    });
  }

  /** 读取最近记录，最新在前（按数值时间戳排序）。 */
  async list(limit = 50): Promise<readonly WatchTriggerRecord[]> {
    await this.writeQueue.drain();

    if (!Number.isInteger(limit) || limit < 0) {
      throw new RangeError("自动派单记录 limit 必须是非负整数");
    }

    if (limit === 0) {
      return [];
    }

    const records = new Map<string, WatchTriggerRecord>();

    for (const record of await this.readRecords()) {
      records.set(record.id, record);
    }

    return [...records.values()]
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
      .slice(0, limit);
  }

  /** 读取全部行；坏行明确报错，不能伪装成空日志。 */
  private async readRecords(): Promise<readonly WatchTriggerRecord[]> {
    let content: string;

    try {
      content = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return [];
      }

      throw new Error(`无法读取自动派单记录：${this.filePath}`, {
        cause: error,
      });
    }

    const records: WatchTriggerRecord[] = [];

    for (const [index, line] of content.split(/\r?\n/u).entries()) {
      if (line.trim() === "") {
        continue;
      }

      let parsed: unknown;

      try {
        parsed = JSON.parse(line);
      } catch (error) {
        throw new Error(
          `自动派单记录 JSON 无效：${this.filePath}:${index + 1}`,
          { cause: error },
        );
      }

      if (!isWatchTriggerRecord(parsed)) {
        throw new Error(
          `自动派单记录字段无效：${this.filePath}:${index + 1}`,
        );
      }

      records.push(parsed);
    }

    return records;
  }
}

/** 判断是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
