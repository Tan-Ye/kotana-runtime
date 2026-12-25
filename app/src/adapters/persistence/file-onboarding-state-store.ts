import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import {
  isOnboardingStateDocument,
  type OnboardingStateDocument,
} from "../../domain/onboarding.js";
import type { OnboardingStateStore } from "../../ports/onboarding-state-store.js";

/** 引导状态文件路径；与其它运行数据一起放在数据目录根下。 */
const ONBOARDING_FILE_NAME = "onboarding.json";

/** 文件适配器选项。 */
export interface FileOnboardingStateStoreOptions {
  /** Kotana 数据根目录。 */
  readonly dataDir: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

/**
 * 用本地 JSON 保存首次使用引导状态。
 *
 * 文件损坏时显式报错，不静默吞掉；文件不存在时返回 null，
 * 由上层把它当作「从未开始引导」。
 */
export class FileOnboardingStateStore implements OnboardingStateStore {
  private readonly filePath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileOnboardingStateStoreOptions) {
    this.filePath = resolve(options.dataDir, ONBOARDING_FILE_NAME);
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 读取引导状态；文件不存在时返回 null。 */
  async read(): Promise<OnboardingStateDocument | null> {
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
      throw new Error(`首次引导状态不是有效 JSON：${this.filePath}`, {
        cause: error,
      });
    }

    if (!isOnboardingStateDocument(parsed)) {
      throw new Error(`首次引导状态格式无效：${this.filePath}`);
    }

    return parsed;
  }

  /** 原子写入引导状态。 */
  write(state: OnboardingStateDocument): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      const directory = dirname(this.filePath);
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      const content = `${JSON.stringify(state, null, 2)}\n`;

      await mkdir(directory, { recursive: true });

      try {
        await writeFile(temporaryPath, content, "utf8");
        await rename(temporaryPath, this.filePath);
      } finally {
        await unlink(temporaryPath).catch(() => undefined);
      }
    });
  }
}

/** 判断未知错误是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
