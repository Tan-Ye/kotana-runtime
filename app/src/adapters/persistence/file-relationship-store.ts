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
  RELATIONSHIP_SCHEMA_VERSION,
  RelationshipDomainError,
  isPersonProfile,
  isRelationshipAuditRecord,
  isSocialInteractionRecord,
  isSocialSettings,
  type PersonProfile,
  type RelationshipAuditRecord,
  type SocialInteractionRecord,
  type SocialSettings,
} from "../../domain/relationship.js";
import type {
  RelationshipAuditListOptions,
  RelationshipStore,
  SocialInteractionListOptions,
} from "../../ports/relationship-store.js";

/** FileRelationshipStore 构造选项。 */
export interface FileRelationshipStoreOptions {
  /** 数据根目录（存储位置：`<dataDir>/relations/`）。 */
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
 * 基于 `<dataDir>/relations/` 的原子 JSON + 追加式 JSONL 存储适配器。
 *
 * 损坏文件明确抛出 `RelationshipDomainError("STORAGE_CORRUPTED", ...)`，绝不静默吞错。
 */
export class FileRelationshipStore implements RelationshipStore {
  private readonly relationsDir: string;
  private readonly profilesPath: string;
  private readonly settingsPath: string;
  private readonly interactionsPath: string;
  private readonly auditPath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileRelationshipStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new RelationshipDomainError(
        "INVALID_INPUT",
        "FileRelationshipStore 的 dataDir 不能为空",
      );
    }

    this.relationsDir = resolve(dataDir, "relations");
    this.profilesPath = resolve(this.relationsDir, "profiles.json");
    this.settingsPath = resolve(this.relationsDir, "settings.json");
    this.interactionsPath = resolve(this.relationsDir, "interactions.jsonl");
    this.auditPath = resolve(this.relationsDir, "audit.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  async loadProfiles(): Promise<readonly PersonProfile[]> {
    return (
      (await this.readEnvelope(
        "relationship-profiles",
        this.profilesPath,
        (value): value is PersonProfile[] =>
          Array.isArray(value) && value.every(isPersonProfile),
      )) ?? []
    );
  }

  async saveProfiles(profiles: readonly PersonProfile[]): Promise<void> {
    await this.writeEnvelope("relationship-profiles", this.profilesPath, [...profiles]);
  }

  async loadSettings(): Promise<SocialSettings | null> {
    return this.readEnvelope("relationship-settings", this.settingsPath, isSocialSettings);
  }

  async saveSettings(settings: SocialSettings): Promise<void> {
    await this.writeEnvelope("relationship-settings", this.settingsPath, settings);
  }

  async appendInteraction(record: SocialInteractionRecord): Promise<void> {
    await this.appendJsonl(this.interactionsPath, record);
  }

  async listInteractions(
    options: SocialInteractionListOptions = {},
  ): Promise<readonly SocialInteractionRecord[]> {
    const all = await this.readJsonl(
      this.interactionsPath,
      "社交互动日志",
      isSocialInteractionRecord,
    );
    const filtered = options.personId
      ? all.filter((item) => item.personId === options.personId)
      : all;
    if (options.limit !== undefined && options.limit >= 0) {
      return filtered.slice(-options.limit);
    }
    return filtered;
  }

  async appendAudit(record: RelationshipAuditRecord): Promise<void> {
    await this.appendJsonl(this.auditPath, record);
  }

  async listAudits(
    options: RelationshipAuditListOptions = {},
  ): Promise<readonly RelationshipAuditRecord[]> {
    const all = await this.readJsonl(
      this.auditPath,
      "人际与社交审计日志",
      isRelationshipAuditRecord,
    );
    const sinceMs = options.since ? Date.parse(options.since) : NaN;
    const filtered = all.filter((item) => {
      if (options.personId && item.personId !== options.personId) return false;
      if (Number.isFinite(sinceMs) && Date.parse(item.at) < sinceMs) return false;
      return true;
    });
    if (options.limit !== undefined && options.limit >= 0) {
      return filtered.slice(-options.limit);
    }
    return filtered;
  }

  private async readEnvelope<T>(
    expectedType: string,
    filePath: string,
    guard: (value: unknown) => value is T,
  ): Promise<T | null> {
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if (isMissingFileError(error)) {
        return null;
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new RelationshipDomainError(
        "STORAGE_CORRUPTED",
        `人际关系数据文件 JSON 已损坏：${filePath}`,
        { cause: error },
      );
    }

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as Record<string, unknown>)["schemaVersion"] !== RELATIONSHIP_SCHEMA_VERSION ||
      (parsed as Record<string, unknown>)["type"] !== expectedType ||
      !guard((parsed as Record<string, unknown>)["data"])
    ) {
      throw new RelationshipDomainError(
        "STORAGE_CORRUPTED",
        `人际关系数据文件结构无效：${filePath}`,
      );
    }

    return (parsed as VersionedEnvelope<T>).data;
  }

  private async writeEnvelope<T>(
    type: string,
    filePath: string,
    data: T,
  ): Promise<void> {
    const envelope: VersionedEnvelope<T> = {
      schemaVersion: RELATIONSHIP_SCHEMA_VERSION,
      type,
      data,
    };
    const serialized = `${JSON.stringify(envelope, null, 2)}\n`;

    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tempPath, serialized, "utf8");
        await rename(tempPath, filePath);
      } catch (error) {
        await unlink(tempPath).catch(() => undefined);
        throw error;
      }
    });
  }

  private async appendJsonl(filePath: string, record: unknown): Promise<void> {
    const line = `${JSON.stringify(record)}\n`;
    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      await appendFile(filePath, line, "utf8");
    });
  }

  private async readJsonl<T>(
    filePath: string,
    label: string,
    guard: (value: unknown) => value is T,
  ): Promise<readonly T[]> {
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if (isMissingFileError(error)) {
        return [];
      }
      throw error;
    }

    const lines = raw.split(/\r?\n/u);
    const items: T[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      const trimmed = lines[index]!.trim();
      if (!trimmed) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (error) {
        throw new RelationshipDomainError(
          "STORAGE_CORRUPTED",
          `${label}第 ${index + 1} 行 JSON 已损坏：${filePath}`,
          { cause: error },
        );
      }

      if (!guard(parsed)) {
        throw new RelationshipDomainError(
          "STORAGE_CORRUPTED",
          `${label}第 ${index + 1} 行结构无效：${filePath}`,
        );
      }
      items.push(parsed);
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
