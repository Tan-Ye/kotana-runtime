import { resolve } from "node:path";
import { CompanionPresenceError } from "../../domain/errors.js";
import {
  isProactiveChannelId,
  type ProactiveChannelId,
} from "../../domain/proactive.js";
import {
  isValidIsoTimestamp,
  normalizeIsoTimestamp,
} from "../../domain/time.js";
import type {
  ProactiveActivityStore,
  ProactiveChannelActivity,
} from "../../ports/proactive-activity-store.js";
import type { WriteQueue } from "../../ports/write-queue.js";
import { readJsonFile, writeJsonFileAtomic } from "./atomic-json.js";
import { SerialWriteQueue } from "./serial-write-queue.js";

/** 活跃记录文件格式版本。 */
const ACTIVITY_SCHEMA_VERSION = 1;

/** 活跃记录文件名。 */
const ACTIVITY_FILE_NAME = "proactive-activity.json";

/** 文件活跃记录存储配置。 */
export interface FileProactiveActivityStoreOptions {
  /** 调用方决定的数据根目录。 */
  readonly dataDir: string;
  /** 共享写入队列。 */
  readonly writeQueue?: WriteQueue;
}

/** 活跃记录文件的外层结构。 */
interface ProactiveActivityDocument {
  readonly schemaVersion: number;
  readonly type: "proactive-activity";
  readonly activity: ProactiveChannelActivity;
}

/** 用单个 JSON 文件记录最近一次渠道活跃。 */
export class FileProactiveActivityStore implements ProactiveActivityStore {
  private readonly filePath: string;
  private readonly writeQueue: WriteQueue;

  /** 创建文件活跃记录存储。 */
  constructor(options: FileProactiveActivityStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new CompanionPresenceError(
        "INVALID_CONFIG",
        "FileProactiveActivityStore 的 dataDir 不能为空",
      );
    }

    this.filePath = resolve(dataDir, ACTIVITY_FILE_NAME);
    this.writeQueue = options.writeQueue ?? new SerialWriteQueue();
  }

  /** 读取最近活跃渠道；文件不存在时返回 null。 */
  async load(): Promise<ProactiveChannelActivity | null> {
    const document = await readJsonFile({
      filePath: this.filePath,
      writeQueue: this.writeQueue,
      label: "主动关心活跃记录",
      validate: isDocument,
    });

    return document === null ? null : document.activity;
  }

  /** 记录一次渠道活跃；后写覆盖先写，写入前校验渠道与 ISO 时间。 */
  async touch(channel: ProactiveChannelId, at: string): Promise<void> {
    if (!isProactiveChannelId(channel)) {
      throw new CompanionPresenceError(
        "INVALID_CHANNEL",
        `不支持的投递渠道：${String(channel)}`,
      );
    }

    const normalizedAt = normalizeIsoTimestamp(at, "活跃时间");
    await writeJsonFileAtomic({
      filePath: this.filePath,
      writeQueue: this.writeQueue,
      payload: {
        schemaVersion: ACTIVITY_SCHEMA_VERSION,
        type: "proactive-activity",
        activity: { channel, at: normalizedAt },
      } satisfies ProactiveActivityDocument,
    });
  }
}

/** 校验文件结构。 */
function isDocument(value: unknown): value is ProactiveActivityDocument {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const activity = record.activity as Record<string, unknown> | undefined;

  return (
    record.schemaVersion === ACTIVITY_SCHEMA_VERSION &&
    record.type === "proactive-activity" &&
    typeof activity === "object" &&
    activity !== null &&
    isProactiveChannelId(activity.channel) &&
    typeof activity.at === "string" &&
    isValidIsoTimestamp(activity.at)
  );
}
