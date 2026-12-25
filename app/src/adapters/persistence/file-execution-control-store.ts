/**
 * 用本地 JSON 文件保存急停状态：`<dataDir>/execution-control.json`。
 *
 * 读取是同步的，Runtime 组装完成时即可参与新任务放行判断；写入走共享
 * 文件写入队列，避免与同一数据目录下的其它写入互相覆盖。
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import {
  createExecutionControlState,
  isExecutionControlState,
  type ExecutionControlState,
} from "../../domain/execution-control.js";
import type { ExecutionControlStore } from "../../ports/execution-control-store.js";

/** 适配器选项。 */
export interface FileExecutionControlStoreOptions {
  /** Kotana 数据根目录。 */
  readonly dataDir: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

/** 数据文件版本。 */
const SCHEMA_VERSION = 1;

/** 基于本地 JSON 的执行控制状态存储。 */
export class FileExecutionControlStore implements ExecutionControlStore {
  private readonly filePath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileExecutionControlStoreOptions) {
    this.filePath = join(resolve(options.dataDir), "execution-control.json");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 同步读取；文件不存在时返回未暂停，文件损坏时显式抛错，避免静默解除急停。 */
  load(): ExecutionControlState {
    if (!existsSync(this.filePath)) {
      return createExecutionControlState();
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, "utf8"));
    } catch (error) {
      throw new Error(`执行控制文件不是有效 JSON：${this.filePath}`, { cause: error });
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`执行控制文件格式无效：${this.filePath}`);
    }

    const record = parsed as Record<string, unknown>;

    if (record["schemaVersion"] !== undefined && record["schemaVersion"] !== SCHEMA_VERSION) {
      throw new Error(`不支持的执行控制文件版本：${String(record["schemaVersion"])}`);
    }

    if (!isExecutionControlState(record)) {
      throw new Error(`执行控制文件字段无效：${this.filePath}`);
    }

    return {
      paused: record.paused,
      ...(record.pausedAt === undefined ? {} : { pausedAt: record.pausedAt }),
      ...(record.reason === undefined ? {} : { reason: record.reason }),
    };
  }

  /** 原子持久化最新状态（临时文件 + rename）。 */
  save(state: ExecutionControlState): Promise<void> {
    const payload = JSON.stringify(
      {
        schemaVersion: SCHEMA_VERSION,
        paused: state.paused,
        ...(state.pausedAt === undefined ? {} : { pausedAt: state.pausedAt }),
        ...(state.reason === undefined ? {} : { reason: state.reason }),
      },
      null,
      2,
    );

    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmpPath, `${payload}\n`, "utf8");
        await rename(tmpPath, this.filePath);
      } finally {
        await unlink(tmpPath).catch(() => undefined);
      }
    });
  }
}
