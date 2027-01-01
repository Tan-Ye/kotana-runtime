import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import type { BlockedActionAuditEvent } from "../../domain/risk-policy.js";
import type { BlockedActionAudit } from "../../ports/blocked-action-audit.js";

/** 文件阻断审计的配置。 */
export interface FileBlockedActionAuditOptions {
  /** Kotana 数据根目录。 */
  readonly dataDir: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

/**
 * 用 JSONL 保存阻断审计。
 *
 * 文件位于 `<dataDir>/risk/blocked-actions.jsonl`；只追加，不重写。
 * 与派活记录分开存放，避免被当成失败任务。
 */
export class FileBlockedActionAudit implements BlockedActionAudit {
  private readonly filePath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileBlockedActionAuditOptions) {
    this.filePath = resolve(
      options.dataDir,
      "risk",
      "blocked-actions.jsonl",
    );
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 追加一条阻断事实。 */
  append(event: BlockedActionAuditEvent): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      await appendFile(this.filePath, `${JSON.stringify(event)}\n`, "utf8");
    });
  }

  /** 读取全部阻断事实；文件不存在时返回空数组。 */
  async readAll(): Promise<readonly BlockedActionAuditEvent[]> {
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

    const events: BlockedActionAuditEvent[] = [];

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
          `阻断审计不是有效 JSON：${this.filePath} 第 ${index + 1} 行`,
          { cause: error },
        );
      }

      const event = parseEvent(value);

      if (event === undefined) {
        throw new Error(
          `阻断审计格式无效：${this.filePath} 第 ${index + 1} 行`,
        );
      }

      events.push(event);
    }

    return events;
  }
}

/** 解析并校验一条审计事件；损坏行由调用方报错，不静默跳过。 */
function parseEvent(value: unknown): BlockedActionAuditEvent | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;

  if (
    record["schemaVersion"] !== 1 ||
    typeof record["at"] !== "string" ||
    (record["source"] !== "rule" && record["source"] !== "model") ||
    typeof record["action"] !== "string" ||
    typeof record["category"] !== "string" ||
    typeof record["title"] !== "string" ||
    typeof record["reason"] !== "string" ||
    typeof record["matched"] !== "string" ||
    typeof record["channel"] !== "string"
  ) {
    return undefined;
  }

  if (
    ![
      "system-files",
      "system-settings",
      "delete",
      "payment",
      "third-party-message",
      "install-uninstall",
      "shutdown-restart",
    ].includes(record["category"])
  ) {
    return undefined;
  }

  if (!["cli", "qq", "web", "system", "unknown"].includes(record["channel"])) {
    return undefined;
  }

  if (
    record["policyAction"] !== undefined &&
    record["policyAction"] !== "hard_block" &&
    record["policyAction"] !== "require_approval"
  ) {
    return undefined;
  }

  if (
    record["approvalOutcome"] !== undefined &&
    record["approvalOutcome"] !== "approved" &&
    record["approvalOutcome"] !== "rejected" &&
    record["approvalOutcome"] !== "expired" &&
    record["approvalOutcome"] !== "denied_untrusted"
  ) {
    return undefined;
  }

  if (
    record["approvalId"] !== undefined &&
    typeof record["approvalId"] !== "string"
  ) {
    return undefined;
  }

  return record as unknown as BlockedActionAuditEvent;
}

/** 判断未知错误是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
