import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import {
  isFactLogId,
  type FactLogId,
  type StorageAlertState,
} from "../../domain/storage-health.js";
import type {
  FactLogClearFileResult,
  FactLogProbe,
  RawFactLogStat,
  StorageAlertStateStore,
} from "../../ports/fact-log-store.js";

/** 文件事实日志探测器配置。 */
export interface FileFactLogProbeOptions {
  /** Kotana 数据根目录。 */
  readonly dataDir: string;
  /** 共享文件写入队列，避免探测/清理与并发追加冲突。 */
  readonly writeQueue?: FileWriteQueue;
}

/**
 * 基于 Node 流式分块扫描的 JSONL 事实日志探测器。
 *
 * 不一次性把大文件读入内存；所有目标路径均限制在 `dataDir` 之内，
 * 拒绝任何路径穿越。
 */
export class FileFactLogProbe implements FactLogProbe {
  private readonly dataDir: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileFactLogProbeOptions) {
    this.dataDir = resolve(options.dataDir);
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 统计文件字节数与非空行数。 */
  async inspect(relativePath: string): Promise<RawFactLogStat> {
    await this.writeQueue.drain();
    const targetPath = this.resolveSafePath(relativePath);
    return inspectFile(targetPath);
  }

  /** 清理单个 JSONL 文件，返回释放字节数与清除的非空行数。 */
  clear(relativePath: string): Promise<FactLogClearFileResult> {
    return this.writeQueue.enqueue(async () => {
      const targetPath = this.resolveSafePath(relativePath);
      const before = await inspectFile(targetPath);

      if (!before.exists) {
        return { cleared: false, freedBytes: 0, clearedLines: 0 };
      }

      try {
        await unlink(targetPath);
      } catch (error) {
        if (isNotFoundError(error)) {
          return { cleared: false, freedBytes: 0, clearedLines: 0 };
        }
        throw error;
      }

      return {
        cleared: true,
        freedBytes: before.bytes,
        clearedLines: before.lines,
      };
    });
  }

  /** 将相对路径解析为绝对路径，拒绝任何逃逸出 `dataDir` 的路径。 */
  private resolveSafePath(relativePath: string): string {
    if (!relativePath || relativePath.trim() === "" || isAbsolute(relativePath)) {
      throw new Error(`事实日志路径必须是相对路径：${relativePath}`);
    }

    const resolved = resolve(this.dataDir, relativePath);
    const rel = relative(this.dataDir, resolved);

    if (
      rel === "" ||
      rel === ".." ||
      rel.startsWith(`..${sep}`) ||
      isAbsolute(rel)
    ) {
      throw new Error(`事实日志路径越界：${relativePath}`);
    }

    return resolved;
  }
}

/** 告警防打扰状态文件适配器（`<dataDir>/runtime/storage-health-alert.json`）。 */
export class FileStorageAlertStateStore implements StorageAlertStateStore {
  private readonly filePath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileFactLogProbeOptions) {
    this.filePath = resolve(
      options.dataDir,
      "runtime",
      "storage-health-alert.json",
    );
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 读取告警冷却状态；不存在返回 null，损坏时抛错。 */
  async load(): Promise<StorageAlertState | null> {
    await this.writeQueue.drain();

    let content: string;
    try {
      content = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNotFoundError(error)) {
        return null;
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      throw new Error(`存储预警状态文件不是有效 JSON：${this.filePath}`, {
        cause: error,
      });
    }

    const state = parseAlertState(parsed);
    if (state === null) {
      throw new Error(`存储预警状态文件格式无效：${this.filePath}`);
    }

    return state;
  }

  /** 原子写入告警冷却状态。 */
  save(state: StorageAlertState): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.${randomUUID()}.tmp`;
      const content = `${JSON.stringify(state, null, 2)}\n`;

      try {
        await writeFile(tempPath, content, "utf8");
        await rename(tempPath, this.filePath);
      } finally {
        await unlink(tempPath).catch(() => undefined);
      }
    });
  }

  /** 清除告警冷却状态文件。 */
  clear(): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      try {
        await unlink(this.filePath);
      } catch (error) {
        if (!isNotFoundError(error)) {
          throw error;
        }
      }
    });
  }
}

/** 探测文件大小并流式统计非空行数。 */
async function inspectFile(targetPath: string): Promise<RawFactLogStat> {
  let bytes: number;
  try {
    const info = await stat(targetPath);
    if (!info.isFile()) {
      return { exists: false, bytes: 0, lines: 0 };
    }
    bytes = info.size;
  } catch (error) {
    if (isNotFoundError(error)) {
      return { exists: false, bytes: 0, lines: 0 };
    }
    throw error;
  }

  if (bytes === 0) {
    return { exists: true, bytes: 0, lines: 0 };
  }

  const lines = await countNonEmptyLines(targetPath);
  return { exists: true, bytes, lines };
}

/**
 * 分块流式统计文件非空行数，避免把大型 JSONL 文件一次性读入内存。
 */
async function countNonEmptyLines(filePath: string): Promise<number> {
  return new Promise<number>((resolvePromise, reject) => {
    let lines = 0;
    let lineHasNonWhitespace = false;
    const stream = createReadStream(filePath);

    stream.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      for (let i = 0; i < buffer.length; i += 1) {
        const byte = buffer[i]!;
        if (byte === 0x0a /* \n */) {
          if (lineHasNonWhitespace) {
            lines += 1;
            lineHasNonWhitespace = false;
          }
        } else if (
          byte !== 0x0d /* \r */ &&
          byte !== 0x20 /* space */ &&
          byte !== 0x09 /* \t */
        ) {
          lineHasNonWhitespace = true;
        }
      }
    });

    stream.on("end", () => {
      if (lineHasNonWhitespace) {
        lines += 1;
      }
      resolvePromise(lines);
    });

    stream.on("error", reject);
  });
}

/** 校验持久化告警状态结构。 */
function parseAlertState(value: unknown): StorageAlertState | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  if (record["schemaVersion"] !== 1) {
    return null;
  }

  const lastNotifiedAt = record["lastNotifiedAt"];
  if (
    lastNotifiedAt !== undefined &&
    (typeof lastNotifiedAt !== "string" || Number.isNaN(Date.parse(lastNotifiedAt)))
  ) {
    return null;
  }

  const lastExceededIds = record["lastExceededIds"];
  if (
    lastExceededIds !== undefined &&
    (!Array.isArray(lastExceededIds) || !lastExceededIds.every(isFactLogId))
  ) {
    return null;
  }

  const lastTotalBytes = record["lastTotalBytes"];
  if (
    lastTotalBytes !== undefined &&
    (typeof lastTotalBytes !== "number" || !Number.isFinite(lastTotalBytes) || lastTotalBytes < 0)
  ) {
    return null;
  }

  const lastTotalLines = record["lastTotalLines"];
  if (
    lastTotalLines !== undefined &&
    (typeof lastTotalLines !== "number" || !Number.isFinite(lastTotalLines) || lastTotalLines < 0)
  ) {
    return null;
  }

  return {
    schemaVersion: 1,
    ...(typeof lastNotifiedAt === "string" ? { lastNotifiedAt } : {}),
    ...(Array.isArray(lastExceededIds)
      ? { lastExceededIds: lastExceededIds as FactLogId[] }
      : {}),
    ...(typeof lastTotalBytes === "number" ? { lastTotalBytes } : {}),
    ...(typeof lastTotalLines === "number" ? { lastTotalLines } : {}),
  };
}

/** 判断未知错误是否为文件不存在错误。 */
function isNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
