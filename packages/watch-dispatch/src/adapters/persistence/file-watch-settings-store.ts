import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { WatchDispatchError } from "../../domain/errors.js";
import {
  DEFAULT_WATCH_SETTINGS,
  validateWatchSettings,
  type WatchSettings,
} from "../../domain/watch.js";
import type { WatchSettingsStore } from "../../ports/watch-settings-store.js";
import type { WriteQueue } from "../../ports/write-queue.js";
import { SerialWriteQueue } from "./serial-write-queue.js";

/** 设置文件格式版本。 */
const SETTINGS_SCHEMA_VERSION = 1;

/** 自动派单设置文件名。 */
const SETTINGS_FILE_NAME = "watch.json";

/** 文件设置存储选项。 */
export interface FileWatchSettingsStoreOptions {
  /** Kotana 数据根目录。 */
  readonly dataDir: string;
  /** 共享写入队列；未提供时使用独立队列。 */
  readonly writeQueue?: WriteQueue;
}

/** 用单个 JSON 文件保存自动派单设置。 */
export class FileWatchSettingsStore implements WatchSettingsStore {
  private readonly filePath: string;
  private readonly writeQueue: WriteQueue;

  /** 创建设置存储。 */
  constructor(options: FileWatchSettingsStoreOptions) {
    const dataDir =
      typeof options?.dataDir === "string" ? options.dataDir.trim() : "";

    if (!dataDir || dataDir.includes("\0") || !isAbsolute(dataDir)) {
      throw new WatchDispatchError(
        "INVALID_CONFIG",
        "FileWatchSettingsStore 的 dataDir 必须是非空绝对路径",
      );
    }

    this.filePath = resolve(dataDir, SETTINGS_FILE_NAME);
    this.writeQueue = options.writeQueue ?? new SerialWriteQueue();
  }

  /** 读取设置；文件不存在时默认关闭，损坏时明确报错。 */
  async load(): Promise<WatchSettings> {
    await this.writeQueue.drain();

    try {
      const content = await readFile(this.filePath, "utf8");
      let value: unknown;

      try {
        value = JSON.parse(content);
      } catch (error) {
        throw new Error(`自动派单设置不是有效 JSON：${this.filePath}`, {
          cause: error,
        });
      }

      if (!isDocument(value)) {
        throw new Error(`自动派单设置格式无效：${this.filePath}`);
      }

      return validateWatchSettings(value.settings);
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return DEFAULT_WATCH_SETTINGS;
      }

      throw error;
    }
  }

  /** 原子保存设置。 */
  async save(settings: WatchSettings): Promise<void> {
    const validated = validateWatchSettings(settings);

    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      const content = `${JSON.stringify(
        {
          schemaVersion: SETTINGS_SCHEMA_VERSION,
          type: "watch",
          settings: validated,
        },
        null,
        2,
      )}\n`;

      try {
        await writeFile(temporaryPath, content, "utf8");
        await rename(temporaryPath, this.filePath);
      } finally {
        await unlink(temporaryPath).catch(() => undefined);
      }
    });
  }
}

/** 校验文件结构。 */
function isDocument(
  value: unknown,
): value is {
  readonly schemaVersion: number;
  readonly type: "watch";
  readonly settings: WatchSettings;
} {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    record["schemaVersion"] === SETTINGS_SCHEMA_VERSION &&
    record["type"] === "watch" &&
    typeof record["settings"] === "object" &&
    record["settings"] !== null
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
