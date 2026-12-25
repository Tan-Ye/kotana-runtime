import { createHash } from "node:crypto";
import { createReadStream, watch as watchCallback } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { WatchDispatchError } from "../../domain/errors.js";
import type {
  WatchDirectoryEntry,
  WatchFileSystem,
} from "../../ports/watch-file-system.js";

/** 单文件哈希默认最大体积：256 MiB，避免超大文件长时间打满磁盘 I/O。 */
const DEFAULT_MAX_FILE_BYTES = 256 * 1024 * 1024;

/** Node 文件系统适配器选项。 */
export interface NodeWatchFileSystemOptions {
  /** 允许计算哈希的最大单文件字节数；默认 256 MiB。 */
  readonly maxFileBytes?: number;
}

/**
 * Node 文件系统适配器。
 *
 * `fs.watch` 只作为快速信号；真正的判定在服务层重新列出目录并比较
 * 元数据，因此即使平台事件合并或丢失，也能在下次扫描时发现新文件。
 */
export class NodeWatchFileSystem implements WatchFileSystem {
  private readonly maxFileBytes: number;

  constructor(options: NodeWatchFileSystemOptions = {}) {
    const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    if (!Number.isFinite(maxFileBytes) || maxFileBytes <= 0) {
      throw new WatchDispatchError(
        "INVALID_CONFIG",
        "maxFileBytes 必须是正数",
      );
    }
    this.maxFileBytes = maxFileBytes;
  }

  /** 列出目录里的普通文件；单文件读取/占用错误只跳过该文件，不拖垮整条目录。 */
  async listFiles(directory: string): Promise<readonly WatchDirectoryEntry[]> {
    const items = await readdir(directory, { withFileTypes: true });
    const entries: WatchDirectoryEntry[] = [];

    for (const item of items) {
      if (!item.isFile()) {
        continue;
      }

      try {
        const entry = await this.stat(join(directory, item.name));
        if (entry !== null) {
          entries.push(entry);
        }
      } catch {
        // 单个文件被占用（如 EBUSY/EACCES）时跳过本次扫描，不阻塞同目录其他文件。
      }
    }

    return entries;
  }

  /** 读取单个普通文件元数据（不跟随符号链接）；不存在时返回 null。 */
  async stat(filePath: string): Promise<WatchDirectoryEntry | null> {
    try {
      const info = await lstat(filePath);

      if (!info.isFile() || info.isSymbolicLink()) {
        return null;
      }

      return {
        name: basename(filePath),
        path: filePath,
        size: info.size,
        mtimeMs: info.mtimeMs,
        modifiedAt: info.mtime.toISOString(),
      };
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return null;
      }

      throw error;
    }
  }

  /** 用 SHA-256 计算文件内容指纹；拒绝符号链接与超过体积上限的文件。 */
  async fingerprint(filePath: string): Promise<string> {
    const info = await lstat(filePath);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new WatchDispatchError(
        "UNSAFE_PATH",
        `拒绝读取非常规文件或符号链接：${filePath}`,
      );
    }
    if (info.size > this.maxFileBytes) {
      throw new WatchDispatchError(
        "FILE_TOO_LARGE",
        `文件体积超过上限（${info.size} > ${this.maxFileBytes} 字节）：${filePath}`,
      );
    }

    const hash = createHash("sha256");

    await new Promise<void>((resolvePromise, rejectPromise) => {
      const stream = createReadStream(filePath);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("end", () => resolvePromise());
      stream.on("error", (error) => rejectPromise(error));
    });

    return hash.digest("hex");
  }

  /** 监听目录；返回停止函数。 */
  async watch(
    directory: string,
    listener: () => void,
    onError?: (error: unknown) => void,
  ): Promise<() => void> {
    const watcher = watchCallback(
      directory,
      { persistent: false },
      () => listener(),
    );
    watcher.on("error", (error) => onError?.(error));
    return () => {
      watcher.close();
    };
  }
}

/** 判断是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
