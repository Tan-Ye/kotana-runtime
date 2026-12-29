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
  IndividualDomainError,
  isIndividualState,
  isPersonalityAuditRecord,
  type IndividualState,
  type PersonalityAuditRecord,
} from "../../domain/individual.js";
import type {
  IndividualStateStore,
  PersonalityAuditListOptions,
  PersonalityAuditStore,
} from "../../ports/individual-store.js";

/** 个体状态文件格式版本。 */
const INDIVIDUAL_STATE_SCHEMA_VERSION = 1;

/** 个体状态文件相对路径。 */
const INDIVIDUAL_STATE_RELATIVE_PATH = ["individual", "state.json"] as const;

/** 人格变更审计 JSONL 相对路径。 */
const PERSONALITY_AUDIT_RELATIVE_PATH = [
  "individual",
  "personality-audit.jsonl",
] as const;

/** 个体状态文件外层文档结构。 */
interface IndividualStateDocument {
  readonly schemaVersion: number;
  readonly type: "individual-state";
  readonly state: IndividualState;
}

/** 本地文件个体状态存储配置。 */
export interface FileIndividualStateStoreOptions {
  /** 数据根目录（显式传入，避免适配器反向依赖 runtime/config）。 */
  readonly dataDir: string;
  /** 共享写入队列；未提供时使用独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

/** 使用原子 JSON 文件保存 `<dataDir>/individual/state.json`。 */
export class FileIndividualStateStore implements IndividualStateStore {
  private readonly filePath: string;
  private readonly writeQueue: FileWriteQueue;

  /** 创建个体状态文件存储。 */
  constructor(options: FileIndividualStateStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new IndividualDomainError(
        "INVALID_IDENTITY",
        "FileIndividualStateStore 的 dataDir 不能为空",
      );
    }

    this.filePath = resolve(dataDir, ...INDIVIDUAL_STATE_RELATIVE_PATH);
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 读取个体状态；文件不存在返回 null，损坏明确报错。 */
  async load(): Promise<IndividualState | null> {
    await this.writeQueue.drain();

    let content: string;
    try {
      content = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return null;
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      throw new IndividualDomainError(
        "STORAGE_CORRUPTED",
        `个体状态文件不是有效 JSON：${this.filePath}`,
        { cause: error },
      );
    }

    if (!isIndividualStateDocument(parsed)) {
      throw new IndividualDomainError(
        "STORAGE_CORRUPTED",
        `个体状态文件格式无效：${this.filePath}`,
      );
    }

    return parsed.state;
  }

  /** 原子覆盖保存个体状态。 */
  async save(state: IndividualState): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      const document: IndividualStateDocument = {
        schemaVersion: INDIVIDUAL_STATE_SCHEMA_VERSION,
        type: "individual-state",
        state,
      };
      const content = `${JSON.stringify(document, null, 2)}\n`;

      try {
        await writeFile(temporaryPath, content, "utf8");
        await rename(temporaryPath, this.filePath);
      } finally {
        await unlink(temporaryPath).catch(() => undefined);
      }
    });
  }
}

/** 本地 JSONL 人格审计存储配置。 */
export interface FilePersonalityAuditStoreOptions {
  /** 数据根目录。 */
  readonly dataDir: string;
  /** 共享写入队列；未提供时使用独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

/** 使用追加式 JSONL 保存 `<dataDir>/individual/personality-audit.jsonl`。 */
export class FilePersonalityAuditStore implements PersonalityAuditStore {
  private readonly filePath: string;
  private readonly writeQueue: FileWriteQueue;

  /** 创建人格审计文件存储。 */
  constructor(options: FilePersonalityAuditStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new IndividualDomainError(
        "INVALID_IDENTITY",
        "FilePersonalityAuditStore 的 dataDir 不能为空",
      );
    }

    this.filePath = resolve(dataDir, ...PERSONALITY_AUDIT_RELATIVE_PATH);
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 追加一条不可变审计记录。 */
  async append(record: PersonalityAuditRecord): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      await appendFile(this.filePath, `${JSON.stringify(record)}\n`, "utf8");
    });
  }

  /** 按条件读取审计记录列表；任意行损坏都会明确报错。 */
  async list(
    options: PersonalityAuditListOptions = {},
  ): Promise<readonly PersonalityAuditRecord[]> {
    await this.writeQueue.drain();

    let content: string;
    try {
      content = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return [];
      }
      throw error;
    }

    const sinceMs = options.since ? Date.parse(options.since) : NaN;
    const records: PersonalityAuditRecord[] = [];
    const lines = content.split(/\r?\n/u);

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!.trim();
      if (!line) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        throw new IndividualDomainError(
          "STORAGE_CORRUPTED",
          `人格审计文件第 ${index + 1} 行不是有效 JSON：${this.filePath}`,
          { cause: error },
        );
      }

      if (!isPersonalityAuditRecord(parsed)) {
        throw new IndividualDomainError(
          "STORAGE_CORRUPTED",
          `人格审计文件第 ${index + 1} 行格式无效：${this.filePath}`,
        );
      }

      if (Number.isFinite(sinceMs) && Date.parse(parsed.occurredAt) < sinceMs) {
        continue;
      }

      records.push(parsed);
    }

    if (options.limit !== undefined && options.limit >= 0) {
      return records.slice(-options.limit);
    }

    return records;
  }

  /** 按 changeId 查找单条审计记录。 */
  async getById(changeId: string): Promise<PersonalityAuditRecord | null> {
    const id = changeId.trim();
    if (!id) return null;
    const records = await this.list();
    return records.find((item) => item.changeId === id) ?? null;
  }
}

/** 校验个体状态文档外层结构。 */
function isIndividualStateDocument(
  value: unknown,
): value is IndividualStateDocument {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.schemaVersion === INDIVIDUAL_STATE_SCHEMA_VERSION &&
    record.type === "individual-state" &&
    isIndividualState(record.state)
  );
}

/** 判断是否为文件不存在错误（ENOENT）。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
