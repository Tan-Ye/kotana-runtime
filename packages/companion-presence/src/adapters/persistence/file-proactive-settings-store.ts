import { resolve } from "node:path";
import { CompanionPresenceError } from "../../domain/errors.js";
import {
  DEFAULT_PROACTIVE_SETTINGS,
  MAX_PROACTIVE_INTERVAL_MINUTES,
  MIN_PROACTIVE_INTERVAL_MINUTES,
  isProactiveDeliveryRecord,
  type ProactiveSettings,
} from "../../domain/proactive.js";
import { isValidIsoTimestamp } from "../../domain/time.js";
import type { ProactiveSettingsStore } from "../../ports/proactive-settings-store.js";
import type { WriteQueue } from "../../ports/write-queue.js";
import { readJsonFile, writeJsonFileAtomic } from "./atomic-json.js";
import { SerialWriteQueue } from "./serial-write-queue.js";

/** 设置文件格式版本。 */
const SETTINGS_SCHEMA_VERSION = 1;

/** 主动关心设置文件名。 */
const SETTINGS_FILE_NAME = "proactive.json";

/** 文件主动关心设置存储。 */
export interface FileProactiveSettingsStoreOptions {
  /** 调用方决定的数据根目录。 */
  readonly dataDir: string;
  /** 共享写入队列。 */
  readonly writeQueue?: WriteQueue;
}

/** 设置文件的外层结构。 */
interface ProactiveSettingsDocument {
  readonly schemaVersion: number;
  readonly type: "proactive";
  readonly settings: ProactiveSettings;
}

/** 用单个 JSON 文件保存主动关心设置。 */
export class FileProactiveSettingsStore implements ProactiveSettingsStore {
  private readonly filePath: string;
  private readonly writeQueue: WriteQueue;

  /** 创建设置存储。 */
  constructor(options: FileProactiveSettingsStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new CompanionPresenceError(
        "INVALID_CONFIG",
        "FileProactiveSettingsStore 的 dataDir 不能为空",
      );
    }

    this.filePath = resolve(dataDir, SETTINGS_FILE_NAME);
    this.writeQueue = options.writeQueue ?? new SerialWriteQueue();
  }

  /** 读取设置；文件不存在时使用默认关闭。 */
  async load(): Promise<ProactiveSettings> {
    const document = await readJsonFile({
      filePath: this.filePath,
      writeQueue: this.writeQueue,
      label: "主动关心设置",
      validate: isDocument,
    });

    if (document === null) {
      return DEFAULT_PROACTIVE_SETTINGS;
    }

    const settings = document.settings;
    return {
      enabled: settings.enabled,
      intervalMinutes: settings.intervalMinutes,
      ...(settings.lastTriggeredAt === undefined
        ? {}
        : { lastTriggeredAt: settings.lastTriggeredAt }),
      ...(settings.lastDelivery === undefined
        ? {}
        : { lastDelivery: settings.lastDelivery }),
    };
  }

  /** 原子保存设置。 */
  async save(settings: ProactiveSettings): Promise<void> {
    await writeJsonFileAtomic({
      filePath: this.filePath,
      writeQueue: this.writeQueue,
      payload: {
        schemaVersion: SETTINGS_SCHEMA_VERSION,
        type: "proactive",
        settings,
      } satisfies ProactiveSettingsDocument,
    });
  }
}

/** 校验文件结构，并与领域间隔范围及时间格式保持一致。 */
function isDocument(value: unknown): value is ProactiveSettingsDocument {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;
  const settings = record.settings as Record<string, unknown> | undefined;

  return (
    record.schemaVersion === SETTINGS_SCHEMA_VERSION &&
    record.type === "proactive" &&
    typeof settings === "object" &&
    settings !== null &&
    typeof settings.enabled === "boolean" &&
    typeof settings.intervalMinutes === "number" &&
    Number.isFinite(settings.intervalMinutes) &&
    settings.intervalMinutes >= MIN_PROACTIVE_INTERVAL_MINUTES &&
    settings.intervalMinutes <= MAX_PROACTIVE_INTERVAL_MINUTES &&
    (settings.lastTriggeredAt === undefined ||
      (typeof settings.lastTriggeredAt === "string" &&
        isValidIsoTimestamp(settings.lastTriggeredAt))) &&
    (settings.lastDelivery === undefined ||
      isProactiveDeliveryRecord(settings.lastDelivery))
  );
}
