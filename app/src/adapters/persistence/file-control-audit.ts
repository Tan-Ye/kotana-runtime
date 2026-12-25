import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import type { ControlAuditEntry } from "../../control-plane/audit.js";
import type { ControlAuditStore } from "../../ports/control-audit.js";

/** 文件控制面审计的配置。 */
export interface FileControlAuditOptions {
  /** Kotana 数据根目录。 */
  readonly dataDir: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

/**
 * 用 JSONL 保存控制面审计。
 *
 * 文件位于 `<dataDir>/control/audit.jsonl`；只追加，不重写。
 * 与阻断审计、审批审计一样，损坏行必须报错，不能静默跳过。
 */
export class FileControlAudit implements ControlAuditStore {
  private readonly filePath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileControlAuditOptions) {
    this.filePath = resolve(options.dataDir, "control", "audit.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 追加一条审计记录。 */
  append(entry: ControlAuditEntry): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      await appendFile(this.filePath, `${JSON.stringify(entry)}\n`, "utf8");
    });
  }

  /** 读取全部审计记录；文件不存在时返回空数组。 */
  async readAll(): Promise<readonly ControlAuditEntry[]> {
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

    const entries: ControlAuditEntry[] = [];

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
          `控制面审计不是有效 JSON：${this.filePath} 第 ${index + 1} 行`,
          { cause: error },
        );
      }

      const entry = parseEntry(value);

      if (entry === undefined) {
        throw new Error(
          `控制面审计格式无效：${this.filePath} 第 ${index + 1} 行`,
        );
      }

      entries.push(entry);
    }

    return entries;
  }
}

/** 解析并校验一条审计记录；损坏行由调用方报错。 */
function parseEntry(value: unknown): ControlAuditEntry | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;

  if (
    record["schemaVersion"] !== 1 ||
    typeof record["at"] !== "string" ||
    typeof record["source"] !== "string" ||
    typeof record["method"] !== "string" ||
    (record["target"] !== null && typeof record["target"] !== "string") ||
    !["read", "write", "dangerous"].includes(String(record["risk"])) ||
    ![
      "ok",
      "error",
      "confirmation-required",
      "rate-limited",
      "too-large",
    ].includes(String(record["outcome"])) ||
    typeof record["params"] !== "string" ||
    typeof record["result"] !== "string" ||
    typeof record["durationMs"] !== "number" ||
    !Number.isFinite(record["durationMs"]) ||
    (record["error"] !== undefined && typeof record["error"] !== "string")
  ) {
    return undefined;
  }

  return record as unknown as ControlAuditEntry;
}

/** 判断未知错误是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
