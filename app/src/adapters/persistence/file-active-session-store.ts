import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadRuntimeConfig } from "../../runtime/config.js";
import type { ActiveSessionStore } from "../../ports/active-session-store.js";
import { FileWriteQueue } from "persistent-memory/adapters";

/** 活动会话指针文件的数据格式版本。 */
const ACTIVE_SESSION_SCHEMA_VERSION = 1;

/** 会话文件所在目录；与 FileSessionStore 保持一致。 */
const SESSIONS_DIRECTORY_NAME = "sessions";

/** 活动会话指针文件名。 */
const ACTIVE_SESSION_FILE_NAME = "active.json";

/** 文件活动会话指针存储的配置。 */
export interface FileActiveSessionStoreOptions {
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
  /** Kotana 数据根目录；未提供时从运行时配置解析。 */
  dataDir?: string;
}

/** 活动会话指针文件的外层结构。 */
interface ActiveSessionDocument {
  /** 文件格式版本，而不是领域模型版本。 */
  schemaVersion: number;
  /** 当前活动会话 ID；null 表示尚未选择。 */
  activeSessionId: string | null;
  /** 指针最近一次更新时间。 */
  updatedAt: string;
}

/**
 * 使用本地 JSON 文件保存活动会话指针。
 *
 * 该文件与会话文件放在同一目录，读写复用同一个 FileWriteQueue，
 * 避免与 FileSessionStore 并发写入时互相打断。
 */
export class FileActiveSessionStore implements ActiveSessionStore {
  /** 会话目录的绝对路径。 */
  private readonly sessionsDir: string;

  /** 当前实例使用的写入队列。 */
  private readonly writeQueue: FileWriteQueue;

  /** 创建活动会话指针存储；构造函数不执行异步文件操作。 */
  constructor(options: FileActiveSessionStoreOptions = {}) {
    const dataDir = options.dataDir ?? loadRuntimeConfig().dataDir;
    this.sessionsDir = resolve(dataDir, SESSIONS_DIRECTORY_NAME);
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 指针文件路径。 */
  private get filePath(): string {
    return resolve(this.sessionsDir, ACTIVE_SESSION_FILE_NAME);
  }

  /** 读取当前活动会话 ID；文件不存在时返回 null。 */
  async read(): Promise<string | null> {
    await this.writeQueue.drain();

    try {
      const content = await readFile(this.filePath, "utf8");
      const document = parseDocument(content, this.filePath);
      return document.activeSessionId;
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return null;
      }

      throw error;
    }
  }

  /** 写入活动会话 ID；null 表示删除指针文件。 */
  async write(sessionId: string | null): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(this.sessionsDir, { recursive: true });

      if (sessionId === null) {
        await unlink(this.filePath).catch((error: unknown) => {
          if (!isFileNotFoundError(error)) {
            throw error;
          }
        });
        return;
      }

      const document: ActiveSessionDocument = {
        schemaVersion: ACTIVE_SESSION_SCHEMA_VERSION,
        activeSessionId: sessionId.trim(),
        updatedAt: new Date().toISOString(),
      };

      await this.writeAtomically(document);
    });
  }

  /** 写入临时文件后替换目标文件，避免留下半截 JSON。 */
  private async writeAtomically(document: ActiveSessionDocument): Promise<void> {
    const filePath = this.filePath;
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    const content = `${JSON.stringify(document, null, 2)}\n`;

    try {
      await writeFile(temporaryPath, content, "utf8");
      await rename(temporaryPath, filePath);
    } finally {
      await unlink(temporaryPath).catch(() => undefined);
    }
  }
}

/** 解析并校验活动会话指针文件。文件损坏时抛出可读错误。 */
function parseDocument(content: string, filePath: string): ActiveSessionDocument {
  let value: unknown;

  try {
    value = JSON.parse(content);
  } catch (error) {
    throw new Error(`活动会话指针不是有效 JSON：${filePath}`, { cause: error });
  }

  if (!isActiveSessionDocument(value)) {
    throw new Error(`活动会话指针格式无效：${filePath}`);
  }

  return value;
}

/** 校验活动会话指针的最小结构。 */
function isActiveSessionDocument(
  value: unknown,
): value is ActiveSessionDocument {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    record.schemaVersion === ACTIVE_SESSION_SCHEMA_VERSION &&
    (record.activeSessionId === null ||
      typeof record.activeSessionId === "string") &&
    typeof record.updatedAt === "string"
  );
}

/** 判断未知错误是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
