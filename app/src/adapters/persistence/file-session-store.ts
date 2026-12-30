import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Session } from "../../domain/session.js";
import { loadRuntimeConfig } from "../../runtime/config.js";
import type { SessionStore } from "../../ports/session-store.js";
import { FileWriteQueue } from "persistent-memory/adapters";

/** 会话文件使用的当前数据格式版本。 */
const SESSION_SCHEMA_VERSION = 1;

/** 会话文件所在的目录名称。 */
const SESSIONS_DIRECTORY_NAME = "sessions";

/** 文件会话存储的配置。 */
export interface FileSessionStoreOptions {
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
  /** Kotana 数据根目录；未提供时从运行时配置解析。 */
  dataDir?: string;
}

/** 会话文件的外层结构，用于支持未来的数据迁移。 */
interface SessionDocument {
  /** 文件格式版本，而不是领域模型版本。 */
  schemaVersion: number;
  /** 文件中保存的领域对象类型。 */
  type: "session";
  /** 会话领域对象。 */
  session: Session;
}

/** 文件存储实现，用 JSON 文件保存单个会话快照。 */
export class FileSessionStore implements SessionStore {
  /** 存放会话 JSON 文件的绝对目录。 */
  private readonly sessionsDir: string;

  /** 当前文件存储实例的写入队列。 */
  private readonly writeQueue: FileWriteQueue;

  /**
   * 创建文件存储实例。
   * 构造函数不执行异步文件操作，目录会在第一次写入或读取时创建。
   */
  constructor(options: FileSessionStoreOptions = {}) {
    const dataDir = options.dataDir ?? loadRuntimeConfig().dataDir;
    this.sessionsDir = resolve(dataDir, SESSIONS_DIRECTORY_NAME);
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 创建存储目录；目录已存在时不做修改。 */
  private async ensureSessionsDirectory(): Promise<void> {
    await mkdir(this.sessionsDir, { recursive: true });
  }

  /** 将会话 ID 编码为安全的文件名，避免 ID 影响目录结构。 */
  private getSessionPath(sessionId: string): string {
    const normalizedId = sessionId.trim();

    if (!normalizedId) {
      throw new Error("会话 ID 不能为空");
    }

    if (normalizedId.toLowerCase() === "active") {
      throw new Error("会话 ID 不能使用保留名称：active");
    }

    return resolve(
      this.sessionsDir,
      `${encodeURIComponent(normalizedId)}.json`,
    );
  }

  /** 将领域对象包装成带版本的文件文档。 */
  private createDocument(session: Session): SessionDocument {
    return {
      schemaVersion: SESSION_SCHEMA_VERSION,
      type: "session",
      session,
    };
  }

  /**
   * 解析会话文件并检查最小结构。
   * 文件损坏时抛出错误，避免静默丢失用户数据。
   */
  private parseDocument(content: string, filePath: string): Session {
    let value: unknown;

    try {
      value = JSON.parse(content);
    } catch (error) {
      throw new Error(`会话文件不是有效 JSON：${filePath}`, { cause: error });
    }

    if (!isSessionDocument(value)) {
      throw new Error(`会话文件格式无效：${filePath}`);
    }

    return value.session;
  }

  /** 写入临时文件后替换目标文件，避免直接写入半截 JSON。 */
  private async writeAtomically(
    filePath: string,
    document: SessionDocument,
  ): Promise<void> {
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    const content = `${JSON.stringify(document, null, 2)}\n`;

    try {
      await writeFile(temporaryPath, content, "utf8");
      await rename(temporaryPath, filePath);
    } finally {
      // rename 成功后临时文件已不存在；失败时清理残留临时文件。
      await unlink(temporaryPath).catch(() => undefined);
    }
  }

  /** 创建新会话，已存在相同 ID 时拒绝覆盖。 */
  async create(session: Session): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await this.ensureSessionsDirectory();
      const filePath = this.getSessionPath(session.id);
      const content = `${JSON.stringify(this.createDocument(session), null, 2)}\n`;

      try {
        // wx 保证创建操作不会覆盖已有文件。
        await writeFile(filePath, content, { encoding: "utf8", flag: "wx" });
      } catch (error) {
        if (isFileExistsError(error)) {
          throw new Error(`会话已存在：${session.id}`, { cause: error });
        }

        throw error;
      }
    });
  }

  /** 按 ID 读取会话；文件不存在时返回 null。 */
  async get(sessionId: string): Promise<Session | null> {
    await this.writeQueue.drain();
    await this.ensureSessionsDirectory();
    const filePath = this.getSessionPath(sessionId);

    try {
      const content = await readFile(filePath, "utf8");
      return this.parseDocument(content, filePath);
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return null;
      }

      throw error;
    }
  }

  /** 保存会话快照，允许新增或覆盖。 */
  async save(session: Session): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await this.ensureSessionsDirectory();
      await this.writeAtomically(
        this.getSessionPath(session.id),
        this.createDocument(session),
      );
    });
  }

  /** 列出所有有效会话；文件损坏时整体失败而不是跳过数据。 */
  async list(): Promise<readonly Session[]> {
    await this.writeQueue.drain();
    await this.ensureSessionsDirectory();
    const files = (await readdir(this.sessionsDir))
      .filter((fileName) => fileName.endsWith(".json") && fileName !== "active.json")
      .sort();

    const sessions: Session[] = [];

    for (const fileName of files) {
      const filePath = resolve(this.sessionsDir, fileName);
      const content = await readFile(filePath, "utf8");
      sessions.push(this.parseDocument(content, filePath));
    }

    return sessions;
  }

  /** 删除会话；不存在时返回 false。 */
  async delete(sessionId: string): Promise<boolean> {
    return this.writeQueue.enqueue(async () => {
      const filePath = this.getSessionPath(sessionId);

      try {
        await unlink(filePath);
        return true;
      } catch (error) {
        if (isFileNotFoundError(error)) {
          return false;
        }

        throw error;
      }
    });
  }
}

/** 判断未知错误是否为文件已存在错误。 */
function isFileExistsError(error: unknown): error is NodeJS.ErrnoException {
  return isNodeErrorWithCode(error, "EEXIST");
}

/** 判断未知错误是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return isNodeErrorWithCode(error, "ENOENT");
}

/** 判断错误对象是否带有指定 Node.js 文件系统错误码。 */
function isNodeErrorWithCode(
  error: unknown,
  code: string,
): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

/** 校验从 JSON 解析出的最小会话文件结构。 */
function isSessionDocument(value: unknown): value is SessionDocument {
  if (!isRecord(value)) {
    return false;
  }

  if (
    value.schemaVersion !== SESSION_SCHEMA_VERSION ||
    value.type !== "session" ||
    !isRecord(value.session)
  ) {
    return false;
  }

  return (
    typeof value.session.id === "string" &&
    value.session.id.trim().length > 0 &&
    (value.session.title === undefined || typeof value.session.title === "string") &&
    (value.session.kind === undefined ||
      value.session.kind === "standard" ||
      value.session.kind === "companion") &&
    (value.session.status === "active" || value.session.status === "closed") &&
    Array.isArray(value.session.messages) &&
    value.session.messages.every(isValidMessageRecord) &&
    isOptionalSummary(value.session.summary) &&
    (value.session.metadata === undefined || isRecord(value.session.metadata)) &&
    typeof value.session.createdAt === "string" &&
    value.session.createdAt.trim().length > 0 &&
    typeof value.session.updatedAt === "string" &&
    value.session.updatedAt.trim().length > 0
  );
}

/** 逐项校验持久化消息记录的结构完整性（KRT-210）。 */
function isValidMessageRecord(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }

  const validRole =
    value.role === "system" ||
    value.role === "user" ||
    value.role === "assistant" ||
    value.role === "tool";

  if (
    typeof value.id !== "string" ||
    value.id.trim().length === 0 ||
    !validRole ||
    typeof value.content !== "string" ||
    typeof value.createdAt !== "string" ||
    value.createdAt.trim().length === 0
  ) {
    return false;
  }

  if (value.toolCallId !== undefined && typeof value.toolCallId !== "string") {
    return false;
  }

  if (value.metadata !== undefined && !isRecord(value.metadata)) {
    return false;
  }

  if (value.toolCalls !== undefined) {
    if (!Array.isArray(value.toolCalls) || !value.toolCalls.every(isValidToolCall)) {
      return false;
    }
  }

  return true;
}

/** 校验消息中的单个工具调用条目。 */
function isValidToolCall(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.trim().length > 0 &&
    typeof value.name === "string" &&
    value.name.trim().length > 0 &&
    isRecord(value.arguments)
  );
}

/** 可选摘要只校验最小结构；正文内容由领域层负责。 */
function isOptionalSummary(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }

  return (
    isRecord(value) &&
    typeof value.text === "string" &&
    typeof value.throughMessageId === "string" &&
    typeof value.updatedAt === "string"
  );
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
