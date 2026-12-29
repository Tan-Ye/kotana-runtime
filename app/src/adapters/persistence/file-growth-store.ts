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
  GROWTH_SCHEMA_VERSION,
  GrowthDomainError,
  isGrowthAuditRecord,
  isInterestItem,
  isLongTermGoal,
  isPersonalWork,
  isReflectionReport,
  isVerifiedSkill,
  type GrowthAuditRecord,
  type InterestItem,
  type LongTermGoal,
  type PersonalWork,
  type ReflectionReport,
  type VerifiedSkill,
} from "../../domain/growth.js";
import type {
  GrowthAuditListOptions,
  GrowthStore,
  ReflectionListOptions,
} from "../../ports/growth-store.js";

/** FileGrowthStore 构造选项。 */
export interface FileGrowthStoreOptions {
  /** 数据根目录（存储位置：`<dataDir>/growth/`）。 */
  readonly dataDir: string;
  /** 共享写入队列。 */
  readonly writeQueue?: FileWriteQueue;
}

interface VersionedEnvelope<T> {
  readonly schemaVersion: 1;
  readonly type: string;
  readonly data: T;
}

/**
 * 基于 `<dataDir>/growth/` 的原子 JSON + 追加式 JSONL 适配器。
 *
 * 损坏文件会明确抛出 `GrowthDomainError("STORAGE_CORRUPTED", ...)`，绝不静默吞错。
 */
export class FileGrowthStore implements GrowthStore {
  private readonly growthDir: string;
  private readonly interestsPath: string;
  private readonly goalsPath: string;
  private readonly worksPath: string;
  private readonly skillsPath: string;
  private readonly syncedIdsPath: string;
  private readonly reflectionsPath: string;
  private readonly auditPath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileGrowthStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new GrowthDomainError(
        "INVALID_INPUT",
        "FileGrowthStore 的 dataDir 不能为空",
      );
    }

    this.growthDir = resolve(dataDir, "growth");
    this.interestsPath = resolve(this.growthDir, "interests.json");
    this.goalsPath = resolve(this.growthDir, "goals.json");
    this.worksPath = resolve(this.growthDir, "works.json");
    this.skillsPath = resolve(this.growthDir, "skills.json");
    this.syncedIdsPath = resolve(this.growthDir, "synced-activities.json");
    this.reflectionsPath = resolve(this.growthDir, "reflections.jsonl");
    this.auditPath = resolve(this.growthDir, "audit.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  async loadInterests(): Promise<readonly InterestItem[]> {
    return (
      (await this.readEnvelope(
        "growth-interests",
        this.interestsPath,
        (value): value is InterestItem[] =>
          Array.isArray(value) && value.every(isInterestItem),
      )) ?? []
    );
  }

  async saveInterests(items: readonly InterestItem[]): Promise<void> {
    await this.writeEnvelope("growth-interests", this.interestsPath, [...items]);
  }

  async loadGoals(): Promise<readonly LongTermGoal[]> {
    return (
      (await this.readEnvelope(
        "growth-goals",
        this.goalsPath,
        (value): value is LongTermGoal[] =>
          Array.isArray(value) && value.every(isLongTermGoal),
      )) ?? []
    );
  }

  async saveGoals(goals: readonly LongTermGoal[]): Promise<void> {
    await this.writeEnvelope("growth-goals", this.goalsPath, [...goals]);
  }

  async loadWorks(): Promise<readonly PersonalWork[]> {
    return (
      (await this.readEnvelope(
        "growth-works",
        this.worksPath,
        (value): value is PersonalWork[] =>
          Array.isArray(value) && value.every(isPersonalWork),
      )) ?? []
    );
  }

  async saveWorks(works: readonly PersonalWork[]): Promise<void> {
    await this.writeEnvelope("growth-works", this.worksPath, [...works]);
  }

  async loadSkills(): Promise<readonly VerifiedSkill[]> {
    return (
      (await this.readEnvelope(
        "growth-skills",
        this.skillsPath,
        (value): value is VerifiedSkill[] =>
          Array.isArray(value) && value.every(isVerifiedSkill),
      )) ?? []
    );
  }

  async saveSkills(skills: readonly VerifiedSkill[]): Promise<void> {
    await this.writeEnvelope("growth-skills", this.skillsPath, [...skills]);
  }

  async loadSyncedActivityIds(): Promise<readonly string[]> {
    return (
      (await this.readEnvelope(
        "growth-synced-activities",
        this.syncedIdsPath,
        (value): value is string[] =>
          Array.isArray(value) && value.every((item) => typeof item === "string"),
      )) ?? []
    );
  }

  async saveSyncedActivityIds(ids: readonly string[]): Promise<void> {
    await this.writeEnvelope(
      "growth-synced-activities",
      this.syncedIdsPath,
      [...new Set(ids)].slice(-500),
    );
  }

  async appendReflection(report: ReflectionReport): Promise<void> {
    await this.appendJsonl(this.reflectionsPath, report);
  }

  async listReflections(
    options: ReflectionListOptions = {},
  ): Promise<readonly ReflectionReport[]> {
    const all = await this.readJsonl(
      this.reflectionsPath,
      "反思报告日志",
      isReflectionReport,
    );
    const filtered = options.period
      ? all.filter((item) => item.period === options.period)
      : all;
    if (options.limit !== undefined && options.limit >= 0) {
      return filtered.slice(-options.limit);
    }
    return filtered;
  }

  async appendAudit(record: GrowthAuditRecord): Promise<void> {
    await this.appendJsonl(this.auditPath, record);
  }

  async listAudits(
    options: GrowthAuditListOptions = {},
  ): Promise<readonly GrowthAuditRecord[]> {
    const all = await this.readJsonl(
      this.auditPath,
      "成长审计日志",
      isGrowthAuditRecord,
    );
    const sinceMs = options.since ? Date.parse(options.since) : NaN;
    const filtered = Number.isFinite(sinceMs)
      ? all.filter((item) => Date.parse(item.at) >= sinceMs)
      : all;
    if (options.limit !== undefined && options.limit >= 0) {
      return filtered.slice(-options.limit);
    }
    return filtered;
  }

  private async appendJsonl(filePath: string, value: unknown): Promise<void> {
    await this.writeQueue.enqueue(async () => {
      await mkdir(this.growthDir, { recursive: true });
      await appendFile(filePath, `${JSON.stringify(value)}\n`, "utf8");
    });
  }

  private async readJsonl<T>(
    filePath: string,
    label: string,
    guard: (value: unknown) => value is T,
  ): Promise<readonly T[]> {
    await this.writeQueue.drain();
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if (isEnoent(error)) return [];
      throw error;
    }

    const items: T[] = [];
    const lines = raw.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!.trim();
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        throw new GrowthDomainError(
          "STORAGE_CORRUPTED",
          `${label}第 ${i + 1} 行不是有效 JSON：${filePath}`,
          { cause: error },
        );
      }
      if (!guard(parsed)) {
        throw new GrowthDomainError(
          "STORAGE_CORRUPTED",
          `${label}第 ${i + 1} 行格式无效：${filePath}`,
        );
      }
      items.push(parsed);
    }
    return items;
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
      if (isEnoent(error)) return null;
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new GrowthDomainError(
        "STORAGE_CORRUPTED",
        `成长状态文件不是有效 JSON：${filePath}`,
        { cause: error },
      );
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new GrowthDomainError(
        "STORAGE_CORRUPTED",
        `成长状态文件外层结构无效：${filePath}`,
      );
    }

    const envelope = parsed as Partial<VersionedEnvelope<unknown>>;
    if (
      envelope.schemaVersion !== GROWTH_SCHEMA_VERSION ||
      envelope.type !== expectedType ||
      !guard(envelope.data)
    ) {
      throw new GrowthDomainError(
        "STORAGE_CORRUPTED",
        `成长状态文件格式或版本不匹配（${expectedType}）：${filePath}`,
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
        schemaVersion: GROWTH_SCHEMA_VERSION,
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
