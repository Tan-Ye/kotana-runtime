import { appendFile, mkdir, readFile, readdir, unlink } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  isLocalDateKey,
  localDateKey,
  parseUsageRecord,
  type UsageRecord,
} from "../../domain/usage.js";
import {
  UsageStoreError,
  type UsageRange,
  type UsageStore,
} from "../../ports/usage-store.js";
import type { WriteQueue } from "../../ports/write-queue.js";
import { SerialWriteQueue } from "./serial-write-queue.js";

/** 用量日文件前缀。 */
const FILE_PREFIX = "usage-";

/** 用量日文件后缀。 */
const FILE_SUFFIX = ".jsonl";

/** 文件用量存储选项。 */
export interface FileUsageStoreOptions {
  /** 调用方决定的数据根目录。 */
  readonly dataDir: string;
  /** 共享写入队列。 */
  readonly writeQueue?: WriteQueue;
}

/**
 * 按本地日期分文件的用量存储。
 *
 * 明细写入 `<dataDir>/usage/usage-YYYY-MM-DD.jsonl`，避免单个文件无限增长；
 * 清理只删除整日文件，不重写仍保留的记录。
 */
export class FileUsageStore implements UsageStore {
  private readonly usageDir: string;
  private readonly writeQueue: WriteQueue;

  constructor(options: FileUsageStoreOptions) {
    const dataDir =
      typeof options?.dataDir === "string" ? options.dataDir.trim() : "";

    if (!dataDir || dataDir.includes("\0") || !isAbsolute(dataDir)) {
      throw new Error("FileUsageStore 的 dataDir 必须是非空绝对路径");
    }

    this.usageDir = resolve(dataDir, "usage");
    this.writeQueue = options.writeQueue ?? new SerialWriteQueue();
  }

  /** 追加到记录所属日期的文件（写入前严格校验日期键防路径遍历）。 */
  append(record: UsageRecord): Promise<void> {
    if (!isLocalDateKey(record.date)) {
      return Promise.reject(
        new Error(`用量记录日期键非法：${String(record.date)}`),
      );
    }

    return this.writeQueue.enqueue(async () => {
      await mkdir(this.usageDir, { recursive: true });
      await appendFile(
        this.filePathOf(record.date),
        `${JSON.stringify(record)}\n`,
        "utf8",
      );
    });
  }

  /** 读取范围内所有日文件，按精确时间范围 `[from, to]` 过滤并按数值时间戳升序。 */
  async list(range: UsageRange): Promise<readonly UsageRecord[]> {
    const fromMs = range.from.getTime();
    const toMs = range.to.getTime();
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
      throw new Error("用量查询时间范围无效");
    }

    await this.writeQueue.drain();
    const records: UsageRecord[] = [];

    for (const dateKey of dateKeysBetween(range.from, range.to)) {
      const filePath = this.filePathOf(dateKey);
      const content = await readUsageFile(filePath);

      for (const [index, line] of content.split(/\r?\n/u).entries()) {
        if (line.trim() === "") {
          continue;
        }

        let parsed: unknown;

        try {
          parsed = JSON.parse(line);
        } catch (error) {
          throw new UsageStoreError(
            "CORRUPT",
            `用量记录不是有效 JSON：${filePath}:${index + 1}`,
            filePath,
            index + 1,
            { cause: error },
          );
        }

        const record = parseUsageRecord(parsed);

        if (record === null) {
          throw new UsageStoreError(
            "CORRUPT",
            `用量记录格式无效：${filePath}:${index + 1}`,
            filePath,
            index + 1,
          );
        }

        if (record.date !== dateKey) {
          throw new UsageStoreError(
            "CORRUPT",
            `用量记录日期与文件不一致：${filePath}:${index + 1}`,
            filePath,
            index + 1,
          );
        }

        const recordMs = Date.parse(record.at);
        if (recordMs >= fromMs && recordMs <= toMs) {
          records.push(record);
        }
      }
    }

    return records.sort(
      (left, right) => Date.parse(left.at) - Date.parse(right.at),
    );
  }

  /** 列出存在的日文件日期。 */
  async availableDates(): Promise<readonly string[]> {
    await this.writeQueue.drain();

    let names: string[];

    try {
      names = await readdir(this.usageDir);
    } catch (error) {
      if (isNodeError(error, "ENOENT")) {
        return [];
      }
      throw new UsageStoreError(
        "READ_FAILED",
        `无法读取用量目录：${this.usageDir}`,
        this.usageDir,
        undefined,
        { cause: error },
      );
    }

    return names
      .flatMap((name): string[] => {
        if (!name.startsWith(FILE_PREFIX) || !name.endsWith(FILE_SUFFIX)) {
          return [];
        }
        const key = name.slice(FILE_PREFIX.length, -FILE_SUFFIX.length);
        return /^\d{4}-\d{2}-\d{2}$/u.test(key) ? [key] : [];
      })
      .sort();
  }

  /** 在写入队列内串行删除保留期之外的整日文件，避免与 append 竞态。 */
  cleanup(retentionDays: number, now: Date): Promise<number> {
    if (!Number.isInteger(retentionDays) || retentionDays < 1) {
      return Promise.reject(new Error("用量保留天数必须是正整数"));
    }
    if (Number.isNaN(now.getTime())) {
      return Promise.reject(new Error("无法识别的清理基准时间"));
    }

    return this.writeQueue.enqueue(async () => {
      const cutoff = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
      );
      cutoff.setDate(cutoff.getDate() - (retentionDays - 1));
      const cutoffKey = localDateKey(cutoff);
      let removed = 0;

      for (const key of await this.readAvailableDateKeys()) {
        if (key >= cutoffKey) {
          continue;
        }

        try {
          await unlink(this.filePathOf(key));
          removed += 1;
        } catch (error) {
          if (!isNodeError(error, "ENOENT")) {
            throw error;
          }
        }
      }

      return removed;
    });
  }

  /** 内部读取日文件键（供队列内与 availableDates 复用）。 */
  private async readAvailableDateKeys(): Promise<readonly string[]> {
    let names: string[];

    try {
      names = await readdir(this.usageDir);
    } catch (error) {
      if (isNodeError(error, "ENOENT")) {
        return [];
      }
      throw new UsageStoreError(
        "READ_FAILED",
        `无法读取用量目录：${this.usageDir}`,
        this.usageDir,
        undefined,
        { cause: error },
      );
    }

    return names
      .flatMap((name): string[] => {
        if (!name.startsWith(FILE_PREFIX) || !name.endsWith(FILE_SUFFIX)) {
          return [];
        }
        const key = name.slice(FILE_PREFIX.length, -FILE_SUFFIX.length);
        return isLocalDateKey(key) ? [key] : [];
      })
      .sort();
  }

  /** 某一天的明细文件路径。 */
  private filePathOf(dateKey: string): string {
    return join(this.usageDir, `${FILE_PREFIX}${dateKey}${FILE_SUFFIX}`);
  }
}

/** 读取日文件；只有文件不存在时视为空。 */
async function readUsageFile(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      return "";
    }

    throw new UsageStoreError(
      "READ_FAILED",
      `无法读取用量文件：${filePath}`,
      filePath,
      undefined,
      { cause: error },
    );
  }
}

/** 枚举范围内每个本地日期键。 */
function dateKeysBetween(from: Date, to: Date): readonly string[] {
  const keys: string[] = [];
  const cursor = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());

  while (cursor.getTime() <= end.getTime()) {
    keys.push(localDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }

  return keys;
}

function isNodeError(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}
