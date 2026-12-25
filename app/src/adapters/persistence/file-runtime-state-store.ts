import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { ModeState } from "../../domain/mode.js";
import type { RuntimeState } from "../../domain/runtime-state.js";
import type { Task, TaskStatus } from "../../domain/task.js";
import { loadRuntimeConfig } from "../../runtime/config.js";
import type { RuntimeStateStore } from "../../ports/runtime-state-store.js";
import { FileWriteQueue } from "persistent-memory/adapters";

/** 运行状态文件使用的当前数据格式版本。 */
const RUNTIME_STATE_SCHEMA_VERSION = 1;

/** 文件运行状态存储的配置。 */
export interface FileRuntimeStateStoreOptions {
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
  /** Kotana 数据根目录；未提供时从运行时配置解析。 */
  dataDir?: string;
}

/** 运行状态文件的外层结构，用于支持未来的数据迁移。 */
interface RuntimeStateDocument {
  /** 文件格式版本，而不是领域模型版本。 */
  schemaVersion: number;
  /** 文件中保存的领域对象类型。 */
  type: "runtime-state";
  /** 运行状态快照。 */
  state: RuntimeState;
}

/** 使用单个 JSON 文件保存 Mode 和 Task 状态快照。 */
export class FileRuntimeStateStore implements RuntimeStateStore {
  /** 运行状态文件的绝对路径。 */
  private readonly filePath: string;

  /** 当前文件存储实例的写入队列。 */
  private readonly writeQueue: FileWriteQueue;

  /** 创建文件运行状态存储。 */
  constructor(options: FileRuntimeStateStoreOptions = {}) {
    const dataDir = options.dataDir ?? loadRuntimeConfig().dataDir;
    this.filePath = resolve(dataDir, "runtime", "state.json");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 将运行状态包装成带版本的文件文档。 */
  private createDocument(state: RuntimeState): RuntimeStateDocument {
    return {
      schemaVersion: RUNTIME_STATE_SCHEMA_VERSION,
      type: "runtime-state",
      state,
    };
  }

  /** 读取当前状态；文件不存在时返回 null。 */
  async get(): Promise<RuntimeState | null> {
    await this.writeQueue.drain();
    try {
      const content = await readFile(this.filePath, "utf8");
      return this.parseDocument(content);
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return null;
      }

      throw error;
    }
  }

  /** 原子覆盖保存状态，避免留下半截 JSON 文件。 */
  async save(state: RuntimeState): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });

      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      const content = `${JSON.stringify(this.createDocument(state), null, 2)}\n`;

      try {
        await writeFile(temporaryPath, content, "utf8");
        await rename(temporaryPath, this.filePath);
      } finally {
        // rename 成功后临时文件已不存在；失败时清理残留临时文件。
        await unlink(temporaryPath).catch(() => undefined);
      }
    });
  }

  /** 解析并校验运行状态文件。 */
  private parseDocument(content: string): RuntimeState {
    let value: unknown;

    try {
      value = JSON.parse(content);
    } catch (error) {
      throw new Error(`运行状态文件不是有效 JSON：${this.filePath}`, {
        cause: error,
      });
    }

    if (!isRuntimeStateDocument(value)) {
      throw new Error(`运行状态文件格式无效：${this.filePath}`);
    }

    return value.state;
  }
}

/** 校验从 JSON 解析出的最小运行状态文件结构。 */
function isRuntimeStateDocument(
  value: unknown,
): value is RuntimeStateDocument {
  if (!isRecord(value)) {
    return false;
  }

  return (
    value.schemaVersion === RUNTIME_STATE_SCHEMA_VERSION &&
    value.type === "runtime-state" &&
    isRuntimeState(value.state)
  );
}

/** 校验运行状态快照结构。 */
function isRuntimeState(value: unknown): value is RuntimeState {
  if (!isRecord(value)) {
    return false;
  }

  return (
    isModeState(value.mode) &&
    Array.isArray(value.tasks) &&
    value.tasks.every(isTask) &&
    typeof value.updatedAt === "string"
  );
}

/** 校验模式状态结构。 */
function isModeState(value: unknown): value is ModeState {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.id === "string" &&
    (value.mode === "leisure" || value.mode === "work") &&
    typeof value.changedAt === "string"
  );
}

/** 校验任务结构。 */
function isTask(value: unknown): value is Task {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    isTaskStatus(value.status) &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string" &&
    isOptionalString(value.description) &&
    isOptionalRecord(value.metadata) &&
    isOptionalCheckpoint(value.checkpoint)
  );
}

/** 校验可选的任务检查点结构。 */
function isOptionalCheckpoint(
  value: unknown,
): value is Task["checkpoint"] | undefined {
  if (value === undefined) {
    return true;
  }

  return (
    isRecord(value) &&
    typeof value.summary === "string" &&
    typeof value.recordedAt === "string"
  );
}

/** 判断未知值是否为合法任务状态。 */
function isTaskStatus(value: unknown): value is TaskStatus {
  return (
    value === "pending" ||
    value === "running" ||
    value === "paused" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
  );
}

/** 判断可选字段是否未设置或为字符串。 */
function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

/** 判断可选字段是否未设置或为普通对象。 */
function isOptionalRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> | undefined {
  return value === undefined || isRecord(value);
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 判断未知错误是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
