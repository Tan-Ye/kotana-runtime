import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import {
  isApprovalRequest,
  isApprovalResponder,
  isStatus,
  type ApprovalAuditEvent,
} from "../../domain/approval.js";
import type { ApprovalStore } from "../../ports/approval-store.js";

/** 文件审批审计存储的配置。 */
export interface FileApprovalStoreOptions {
  /** Kotana 数据根目录。 */
  readonly dataDir: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

/**
 * 用 JSONL 保存审批审计。
 *
 * 文件位于 `<dataDir>/approvals/approvals.jsonl`；只追加，不重写。
 * pending 本身不落盘，避免重启后假装还能继续等待。
 */
export class FileApprovalStore implements ApprovalStore {
  private readonly filePath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileApprovalStoreOptions) {
    this.filePath = resolve(options.dataDir, "approvals", "approvals.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 追加一条审计事件。 */
  append(event: ApprovalAuditEvent): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      await appendFile(this.filePath, `${JSON.stringify(event)}\n`, "utf8");
    });
  }

  /** 读取全部审计事件；文件不存在时返回空数组。 */
  async readAll(): Promise<readonly ApprovalAuditEvent[]> {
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

    const events: ApprovalAuditEvent[] = [];

    for (const [index, raw] of content.split(/\r?\n/u).entries()) {
      const line = raw.trim();

      if (line === "") {
        continue;
      }

      let value: unknown;

      try {
        value = JSON.parse(line);
      } catch (error) {
        throw new Error(
          `审批审计不是有效 JSON：${this.filePath} 第 ${index + 1} 行`,
          { cause: error },
        );
      }

      const event = parseEvent(value);

      if (event === undefined) {
        throw new Error(
          `审批审计格式无效：${this.filePath} 第 ${index + 1} 行`,
        );
      }

      events.push(event);
    }

    return events;
  }
}

/** 解析并校验一条审计事件；损坏行由调用方报错，不静默跳过。 */
function parseEvent(value: unknown): ApprovalAuditEvent | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;

  if (record["schemaVersion"] !== 1 || typeof record["at"] !== "string") {
    return undefined;
  }

  if (record["kind"] === "requested") {
    return isApprovalRequest(record["request"]) &&
      record["request"].status === "pending"
      ? (record as unknown as ApprovalAuditEvent)
      : undefined;
  }

  if (record["kind"] === "resolved") {
    const responder = record["responder"];

    if (
      typeof record["id"] === "string" &&
      (record["status"] === "approved" || record["status"] === "rejected") &&
      isApprovalResponder(responder) &&
      isStatus(record["status"])
    ) {
      return record as unknown as ApprovalAuditEvent;
    }

    return undefined;
  }

  if (record["kind"] === "expired") {
    const reason = record["reason"];

    if (
      typeof record["id"] === "string" &&
      (reason === "timeout" || reason === "shutdown" || reason === "recovered")
    ) {
      return record as unknown as ApprovalAuditEvent;
    }
  }

  return undefined;
}

/** 判断未知错误是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
