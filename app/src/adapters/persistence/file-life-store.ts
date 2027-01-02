import { randomUUID } from "node:crypto";
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import {
  isBookReadingDossier,
  type BookReadingDossier,
} from "../../domain/book-reading.js";
import {
  isSourceRecommendation,
  type SourceRecommendation,
} from "../../domain/source-recommendation.js";
import {
  LIFE_SCHEMA_VERSION,
  LifeDomainError,
  isLifeActivityRecord,
  isLifeCheckpoint,
  isLifeGoal,
  isLifeSettings,
  isLifeState,
  isReadingProgressEntry,
  type LifeActivityRecord,
  type LifeCheckpoint,
  type LifeGoal,
  type LifeSettings,
  type LifeState,
  type ReadingProgressEntry,
} from "../../domain/life.js";
import type {
  LifeActivityListOptions,
  LifeStore,
} from "../../ports/life-store.js";

/** FileLifeStore 构造选项。 */
export interface FileLifeStoreOptions {
  /** 数据根目录（显式注入）。 */
  readonly dataDir: string;
  /** 共享写入队列；未提供时创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

interface VersionedEnvelope<T> {
  readonly schemaVersion: 1;
  readonly type: string;
  readonly data: T;
}

/**
 * 基于 `<dataDir>/life/` 的原子 JSON + 追加式 JSONL 存储适配器。
 *
 * 损坏文件会明确抛出 `LifeDomainError("STORAGE_CORRUPTED", ...)`，绝不静默吞错。
 */
export class FileLifeStore implements LifeStore {
  private readonly lifeDir: string;
  private readonly statePath: string;
  private readonly settingsPath: string;
  private readonly goalsPath: string;
  private readonly readingProgressPath: string;
  private readonly bookDossiersPath: string;
  private readonly sourceRecommendationsPath: string;
  private readonly checkpointPath: string;
  private readonly activityLogPath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileLifeStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new LifeDomainError(
        "INVALID_PATH",
        "FileLifeStore 的 dataDir 不能为空",
      );
    }

    this.lifeDir = resolve(dataDir, "life");
    this.statePath = resolve(this.lifeDir, "state.json");
    this.settingsPath = resolve(this.lifeDir, "settings.json");
    this.goalsPath = resolve(this.lifeDir, "goals.json");
    this.readingProgressPath = resolve(this.lifeDir, "reading-progress.json");
    this.bookDossiersPath = resolve(this.lifeDir, "book-dossiers.json");
    this.sourceRecommendationsPath = resolve(
      this.lifeDir,
      "source-recommendations.json",
    );
    this.checkpointPath = resolve(this.lifeDir, "checkpoint.json");
    this.activityLogPath = resolve(this.lifeDir, "activity-log.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  async loadState(): Promise<LifeState | null> {
    return this.readEnvelope("life-state", this.statePath, isLifeState);
  }

  async saveState(state: LifeState): Promise<void> {
    await this.writeEnvelope("life-state", this.statePath, state);
  }

  async loadSettings(): Promise<LifeSettings | null> {
    return this.readEnvelope("life-settings", this.settingsPath, isLifeSettings);
  }

  async saveSettings(settings: LifeSettings): Promise<void> {
    await this.writeEnvelope("life-settings", this.settingsPath, settings);
  }

  async loadGoals(): Promise<readonly LifeGoal[]> {
    const data = await this.readEnvelope(
      "life-goals",
      this.goalsPath,
      (value): value is LifeGoal[] =>
        Array.isArray(value) && value.every((item) => isLifeGoal(item)),
    );
    return data ?? [];
  }

  async saveGoals(goals: readonly LifeGoal[]): Promise<void> {
    await this.writeEnvelope("life-goals", this.goalsPath, [...goals]);
  }

  async loadReadingProgress(): Promise<readonly ReadingProgressEntry[]> {
    const data = await this.readEnvelope(
      "life-reading-progress",
      this.readingProgressPath,
      (value): value is ReadingProgressEntry[] =>
        Array.isArray(value) &&
        value.every((item) => isReadingProgressEntry(item)),
    );
    return data ?? [];
  }

  async saveReadingProgress(
    entries: readonly ReadingProgressEntry[],
  ): Promise<void> {
    await this.writeEnvelope(
      "life-reading-progress",
      this.readingProgressPath,
      [...entries],
    );
  }

  async loadBookDossiers(): Promise<readonly BookReadingDossier[]> {
    const data = await this.readEnvelope(
      "life-book-dossiers",
      this.bookDossiersPath,
      (value): value is BookReadingDossier[] =>
        Array.isArray(value) && value.every((item) => isBookReadingDossier(item)),
    );
    return data ?? [];
  }

  async saveBookDossiers(
    dossiers: readonly BookReadingDossier[],
  ): Promise<void> {
    await this.writeEnvelope(
      "life-book-dossiers",
      this.bookDossiersPath,
      [...dossiers],
    );
  }

  async loadSourceRecommendations(): Promise<readonly SourceRecommendation[]> {
    const loaded = await this.readEnvelope(
      "life-source-recommendations",
      this.sourceRecommendationsPath,
      (value): value is readonly SourceRecommendation[] =>
        Array.isArray(value) &&
        value.every((item) => isSourceRecommendation(item)),
    );
    return loaded ?? [];
  }

  async saveSourceRecommendations(
    items: readonly SourceRecommendation[],
  ): Promise<void> {
    await this.writeEnvelope(
      "life-source-recommendations",
      this.sourceRecommendationsPath,
      [...items],
    );
  }

  async loadCheckpoint(): Promise<LifeCheckpoint | null> {
    return this.readEnvelope(
      "life-checkpoint",
      this.checkpointPath,
      isLifeCheckpoint,
    );
  }

  async saveCheckpoint(checkpoint: LifeCheckpoint): Promise<void> {
    await this.writeEnvelope("life-checkpoint", this.checkpointPath, checkpoint);
  }

  async clearCheckpoint(): Promise<void> {
    await this.writeQueue.enqueue(async () => {
      try {
        await unlink(this.checkpointPath);
      } catch (error) {
        if (!isEnoent(error)) {
          throw error;
        }
      }
    });
  }

  async appendActivity(record: LifeActivityRecord): Promise<void> {
    await this.writeQueue.enqueue(async () => {
      await mkdir(this.lifeDir, { recursive: true });
      await appendFile(
        this.activityLogPath,
        `${JSON.stringify(record)}\n`,
        "utf8",
      );
    });
  }

  async listActivities(
    options: LifeActivityListOptions = {},
  ): Promise<readonly LifeActivityRecord[]> {
    await this.writeQueue.drain();

    let raw: string;
    try {
      raw = await readFile(this.activityLogPath, "utf8");
    } catch (error) {
      if (isEnoent(error)) {
        return [];
      }
      throw error;
    }

    const sinceMs = options.since ? Date.parse(options.since) : NaN;
    const records: LifeActivityRecord[] = [];
    const lines = raw.split(/\r?\n/u);

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!.trim();
      if (!line) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        throw new LifeDomainError(
          "STORAGE_CORRUPTED",
          `自主活动日志第 ${index + 1} 行不是有效 JSON：${this.activityLogPath}`,
          { cause: error },
        );
      }

      if (!isLifeActivityRecord(parsed)) {
        throw new LifeDomainError(
          "STORAGE_CORRUPTED",
          `自主活动日志第 ${index + 1} 行格式无效：${this.activityLogPath}`,
        );
      }

      if (Number.isFinite(sinceMs) && Date.parse(parsed.endedAt) < sinceMs) {
        continue;
      }

      records.push(parsed);
    }

    if (options.limit !== undefined && options.limit >= 0) {
      return records.slice(-options.limit);
    }
    return records;
  }

  private async readEnvelope<T>(
    expectedType: string,
    filePath: string,
    guard: (value: unknown) => value is T,
  ): Promise<T | null> {
    await this.writeQueue.drain();

    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if (isEnoent(error)) {
        return null;
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new LifeDomainError(
        "STORAGE_CORRUPTED",
        `生活状态文件不是有效 JSON：${filePath}`,
        { cause: error },
      );
    }

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      throw new LifeDomainError(
        "STORAGE_CORRUPTED",
        `生活状态文件外层结构无效：${filePath}`,
      );
    }

    const envelope = parsed as Partial<VersionedEnvelope<unknown>>;
    if (
      envelope.schemaVersion !== LIFE_SCHEMA_VERSION ||
      envelope.type !== expectedType ||
      !guard(envelope.data)
    ) {
      throw new LifeDomainError(
        "STORAGE_CORRUPTED",
        `生活状态文件格式或版本不匹配（${expectedType}）：${filePath}`,
      );
    }

    return envelope.data;
  }

  private async writeEnvelope<T>(
    type: string,
    filePath: string,
    data: T,
  ): Promise<void> {
    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.${randomUUID()}.tmp`;
      const payload: VersionedEnvelope<T> = {
        schemaVersion: LIFE_SCHEMA_VERSION,
        type,
        data,
      };

      try {
        await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
        await rename(tempPath, filePath);
      } finally {
        await unlink(tempPath).catch(() => undefined);
      }
    });
  }
}

function isEnoent(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
