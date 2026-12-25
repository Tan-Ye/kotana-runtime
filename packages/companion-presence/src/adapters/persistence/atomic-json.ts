import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { CompanionPresenceError } from "../../domain/errors.js";
import type { WriteQueue } from "../../ports/write-queue.js";

/** 读取并校验 JSON 文件的参数。 */
export interface ReadJsonFileOptions<T> {
  /** 目标文件绝对路径。 */
  readonly filePath: string;
  /** 共享写入队列；读取前等待挂起写入完成。 */
  readonly writeQueue: WriteQueue;
  /** 用于错误提示的中文标签，例如「人格文件」。 */
  readonly label: string;
  /** 校验解析后的 JSON 结构。 */
  readonly validate: (value: unknown) => value is T;
}

/**
 * 读取并校验本地 JSON 文件。
 *
 * 文件不存在时返回 `null`；JSON 损坏或结构不合法时明确抛错，不静默回退。
 */
export async function readJsonFile<T>(
  options: ReadJsonFileOptions<T>,
): Promise<T | null> {
  await options.writeQueue.drain();

  try {
    const content = await readFile(options.filePath, "utf8");
    let value: unknown;

    try {
      value = JSON.parse(content);
    } catch (error) {
      throw new CompanionPresenceError(
        "STORAGE_CORRUPTED",
        `${options.label}不是有效 JSON：${options.filePath}`,
        { cause: error },
      );
    }

    if (!options.validate(value)) {
      throw new CompanionPresenceError(
        "STORAGE_CORRUPTED",
        `${options.label}格式无效：${options.filePath}`,
      );
    }

    return value;
  } catch (error) {
    if (isFileNotFoundError(error)) {
      return null;
    }

    throw error;
  }
}

/** 原子写入 JSON 文件的参数。 */
export interface WriteJsonFileAtomicOptions {
  /** 目标文件绝对路径。 */
  readonly filePath: string;
  /** 共享写入队列，串行化同一实例内的文件写入。 */
  readonly writeQueue: WriteQueue;
  /** 要序列化的对象。 */
  readonly payload: unknown;
}

/** 先写入同目录临时文件再 `rename` 替换，异常时清理临时文件。 */
export async function writeJsonFileAtomic(
  options: WriteJsonFileAtomicOptions,
): Promise<void> {
  return options.writeQueue.enqueue(async () => {
    await mkdir(dirname(options.filePath), { recursive: true });
    const temporaryPath = `${options.filePath}.${randomUUID()}.tmp`;
    const content = `${JSON.stringify(options.payload, null, 2)}\n`;

    try {
      await writeFile(temporaryPath, content, "utf8");
      await rename(temporaryPath, options.filePath);
    } finally {
      await unlink(temporaryPath).catch(() => undefined);
    }
  });
}

/** 判断是否为文件不存在错误（ENOENT）。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
