import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { resolve } from "node:path";
import type {
  RunLogEvent,
  RunLogEventType,
} from "../../domain/run-log.js";
import { loadRuntimeConfig } from "../../runtime/config.js";
import type { RunLogFilter, RunLogger } from "../../ports/run-logger.js";
import { FileWriteQueue } from "persistent-memory/adapters";

/** 文件运行日志适配器的配置。 */
export interface FileRunLoggerOptions {
  /** Kotana 数据根目录；未提供时从运行时配置解析。 */
  dataDir?: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  writeQueue?: FileWriteQueue;
  /** 单个日志文件的上限字节数，超过后轮转；缺省 2 MiB。 */
  maxBytesPerFile?: number;
  /** 保留多少个历史日志文件；缺省 5 个。 */
  maxRotatedFiles?: number;
}

/**
 * 使用 JSON Lines 文件保存运行日志。
 *
 * 同一个实例内的追加操作通过队列串行化，避免多个异步调用交错写入。
 * JSON Lines 文件是原始日志事实来源，查询只负责读取和筛选，不维护额外索引。
 */
export class FileRunLogger implements RunLogger {
  /** 运行日志文件的绝对路径。 */
  private readonly filePath: string;

  /** 日志目录；轮转后的历史文件也放在这里。 */
  private readonly logDir: string;

  /** 文件写入队列。 */
  private readonly writeQueue: FileWriteQueue;

  /** 单个文件的上限字节数。 */
  private readonly maxBytesPerFile: number;

  /** 保留的历史文件数量。 */
  private readonly maxRotatedFiles: number;

  /** 创建文件运行日志适配器。 */
  constructor(options: FileRunLoggerOptions = {}) {
    const dataDir = options.dataDir ?? loadRuntimeConfig().dataDir;
    this.logDir = resolve(dataDir, "logs");
    this.filePath = resolve(this.logDir, "run-events.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
    this.maxBytesPerFile = options.maxBytesPerFile ?? 2 * 1024 * 1024;
    this.maxRotatedFiles = options.maxRotatedFiles ?? 5;
  }

  /** 追加一条日志；同一个实例内的写入按调用顺序串行执行。 */
  append(event: RunLogEvent): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(this.logDir, { recursive: true });
      await this.rotateIfNeeded();
      await appendFile(this.filePath, `${JSON.stringify(event)}\n`, "utf8");
    });
  }

  /**
   * 超过上限就把当前文件改名归档，再删掉最旧的历史文件。
   * 只按大小轮转，不按天——运行日志是排障用的，日切意义不大。
   */
  private async rotateIfNeeded(): Promise<void> {
    let size = 0;

    try {
      size = (await stat(this.filePath)).size;
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return;
      }
      throw error;
    }

    if (size < this.maxBytesPerFile) {
      return;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    await rename(
      this.filePath,
      resolve(this.logDir, `run-events.${stamp}.jsonl`),
    );
    await this.pruneRotatedFiles();
  }

  /** 历史文件按文件名（即时间）从旧到新删，只保留最近 N 个。 */
  private async pruneRotatedFiles(): Promise<void> {
    const entries = await readdir(this.logDir);
    const rotated = entries
      .filter(
        (name) =>
          name !== "run-events.jsonl" &&
          name.startsWith("run-events.") &&
          name.endsWith(".jsonl"),
      )
      .sort();

    const overflow = rotated.length - this.maxRotatedFiles;
    for (const name of rotated.slice(0, Math.max(overflow, 0))) {
      await unlink(resolve(this.logDir, name));
    }
  }

  /** 查询已持久化的日志；文件不存在时返回空数组。 */
  async query(filter: RunLogFilter = {}): Promise<readonly RunLogEvent[]> {
    // 等待已经提交的追加操作，避免读到不完整的结果。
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

    const events: RunLogEvent[] = [];
    const lines = content.split(/\r?\n/);

    for (const [index, line] of lines.entries()) {
      if (!line.trim()) {
        continue;
      }

      const fileLine = index + 1;
      let value: unknown;

      try {
        value = JSON.parse(line);
      } catch (error) {
        throw new Error(
          `运行日志文件不是有效 JSON：${this.filePath}（第 ${fileLine} 行）`,
          { cause: error },
        );
      }

      if (!isRunLogEvent(value)) {
        throw new Error(
          `运行日志事件格式无效：${this.filePath}（第 ${fileLine} 行）`,
        );
      }

      if (matchesFilter(value, filter)) {
        events.push(value);
      }
    }

    return events;
  }
}

/** 判断日志事件是否满足全部筛选条件。 */
function matchesFilter(
  event: RunLogEvent,
  filter: RunLogFilter,
): boolean {
  return (
    (filter.runId === undefined || event.runId === filter.runId) &&
    (filter.sessionId === undefined || event.sessionId === filter.sessionId) &&
    (filter.taskId === undefined || event.taskId === filter.taskId) &&
    (filter.eventType === undefined || event.eventType === filter.eventType)
  );
}

/** 校验从 JSON 解析出的最小运行日志结构。 */
function isRunLogEvent(value: unknown): value is RunLogEvent {
  if (!isRecord(value)) {
    return false;
  }

  if (
    value.schemaVersion !== 1 ||
    typeof value.eventId !== "string" ||
    !isRunLogEventType(value.eventType) ||
    !isRunLogLevel(value.level) ||
    typeof value.occurredAt !== "string" ||
    typeof value.runId !== "string" ||
    !isRecord(value.payload)
  ) {
    return false;
  }

  return (
    (value.sessionId === undefined || typeof value.sessionId === "string") &&
    (value.taskId === undefined || typeof value.taskId === "string")
  );
}

/** 判断未知值是否为已支持的运行日志事件类型。 */
function isRunLogEventType(value: unknown): value is RunLogEventType {
  return (
    value === "run.started" ||
    value === "run.completed" ||
    value === "run.failed" ||
    value === "run.cancelled" ||
    value === "session.created" ||
    value === "message.appended" ||
    value === "provider.requested" ||
    value === "provider.responded" ||
    value === "tool.completed" ||
    value === "tool.failed" ||
    value === "command.approval_requested" ||
    value === "command.approved" ||
    value === "command.rejected" ||
    value === "command.executed" ||
    value === "command.failed" ||
    value === "memory.rank.degraded" ||
    value === "memory.capture.failed" ||
    value === "conversation.summarized"
  );
}

/** 判断未知值是否为已支持的运行日志级别。 */
function isRunLogLevel(value: unknown): boolean {
  return (
    value === "debug" ||
    value === "info" ||
    value === "warn" ||
    value === "error"
  );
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

