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
  ENVIRONMENT_SCHEMA_VERSION,
  EnvironmentDomainError,
  isEnvironmentSettings,
  isSubjectIsolationAuditRecord,
  type EnvironmentSettings,
  type SubjectIsolationAuditRecord,
} from "../../domain/environment.js";
import type {
  EnvironmentAuditListOptions,
  EnvironmentStore,
} from "../../ports/environment-store.js";

/** FileEnvironmentStore 构造选项。 */
export interface FileEnvironmentStoreOptions {
  /** 数据根目录（存储位置：`<dataDir>/environment/`）。 */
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
 * 基于 `<dataDir>/environment/` 的原子 JSON + 追加式 JSONL 存储适配器。
 *
 * 损坏文件明确抛出 `EnvironmentDomainError("STORAGE_CORRUPTED", ...)`，绝不静默吞错。
 */
export class FileEnvironmentStore implements EnvironmentStore {
  private readonly envDir: string;
  private readonly settingsPath: string;
  private readonly auditPath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileEnvironmentStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new EnvironmentDomainError(
        "INVALID_INPUT",
        "FileEnvironmentStore 的 dataDir 不能为空",
      );
    }

    this.envDir = resolve(dataDir, "environment");
    this.settingsPath = resolve(this.envDir, "settings.json");
    this.auditPath = resolve(this.envDir, "audit.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  async loadSettings(): Promise<EnvironmentSettings | null> {
    let raw: string;
    try {
      raw = await readFile(this.settingsPath, "utf8");
    } catch (error) {
      if (isMissingFileError(error)) return null;
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new EnvironmentDomainError(
        "STORAGE_CORRUPTED",
        `环境感知设置文件 JSON 已损坏：${this.settingsPath}`,
        { cause: error },
      );
    }

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as Record<string, unknown>)["schemaVersion"] !== ENVIRONMENT_SCHEMA_VERSION ||
      (parsed as Record<string, unknown>)["type"] !== "environment-settings" ||
      !isEnvironmentSettings((parsed as Record<string, unknown>)["data"])
    ) {
      throw new EnvironmentDomainError(
        "STORAGE_CORRUPTED",
        `环境感知设置文件结构无效：${this.settingsPath}`,
      );
    }

    return (parsed as VersionedEnvelope<EnvironmentSettings>).data;
  }

  async saveSettings(settings: EnvironmentSettings): Promise<void> {
    const envelope: VersionedEnvelope<EnvironmentSettings> = {
      schemaVersion: ENVIRONMENT_SCHEMA_VERSION,
      type: "environment-settings",
      data: settings,
    };
    const serialized = `${JSON.stringify(envelope, null, 2)}\n`;
    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.settingsPath), { recursive: true });
      const tempPath = `${this.settingsPath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tempPath, serialized, "utf8");
        await rename(tempPath, this.settingsPath);
      } catch (error) {
        await unlink(tempPath).catch(() => undefined);
        throw error;
      }
    });
  }

  async appendAudit(record: SubjectIsolationAuditRecord): Promise<void> {
    const line = `${JSON.stringify(record)}\n`;
    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.auditPath), { recursive: true });
      await appendFile(this.auditPath, line, "utf8");
    });
  }

  async listAudits(
    options: EnvironmentAuditListOptions = {},
  ): Promise<readonly SubjectIsolationAuditRecord[]> {
    let raw: string;
    try {
      raw = await readFile(this.auditPath, "utf8");
    } catch (error) {
      if (isMissingFileError(error)) return [];
      throw error;
    }

    const sinceMs = options.since ? Date.parse(options.since) : NaN;
    const lines = raw.split(/\r?\n/u);
    const items: SubjectIsolationAuditRecord[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      const trimmed = lines[index]!.trim();
      if (!trimmed) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (error) {
        throw new EnvironmentDomainError(
          "STORAGE_CORRUPTED",
          `环境隔离审计日志第 ${index + 1} 行 JSON 已损坏：${this.auditPath}`,
          { cause: error },
        );
      }

      if (!isSubjectIsolationAuditRecord(parsed)) {
        throw new EnvironmentDomainError(
          "STORAGE_CORRUPTED",
          `环境隔离审计日志第 ${index + 1} 行结构无效：${this.auditPath}`,
        );
      }

      if (Number.isFinite(sinceMs) && Date.parse(parsed.at) < sinceMs) {
        continue;
      }
      items.push(parsed);
    }

    if (options.limit !== undefined && options.limit >= 0) {
      return items.slice(-options.limit);
    }
    return items;
  }
}

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}
