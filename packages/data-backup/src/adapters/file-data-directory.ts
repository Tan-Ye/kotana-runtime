import { randomUUID } from "node:crypto";
import {
  appendFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  BackupError,
  assertRelativeArchivePath,
  comparePathCodeUnits,
} from "../domain/archive.js";
import type {
  DataDirectory,
  DataFileEntry,
} from "../ports/data-directory.js";

/** 文件系统数据目录适配器；所有路径都限制在构造时给定的绝对数据目录内。 */
export class FileDataDirectory implements DataDirectory {
  private readonly baseDir: string;

  constructor(options: { readonly dataDir: string }) {
    const raw = typeof options?.dataDir === "string" ? options.dataDir.trim() : "";
    if (!raw || raw.includes("\0") || !path.isAbsolute(raw)) {
      throw new BackupError(
        "invalid-path",
        `FileDataDirectory 的 dataDir 必须是非空绝对路径：${String(options?.dataDir)}`,
      );
    }

    this.baseDir = path.resolve(raw);
  }

  /** 递归列出根路径下的普通文件；跳过符号链接与临时文件。 */
  async listFiles(
    roots: readonly string[],
  ): Promise<readonly DataFileEntry[]> {
    const files: DataFileEntry[] = [];

    for (const root of roots) {
      const absolute = await this.resolveSafeNoSymlink(root, false);
      await collect(absolute, this.baseDir, files);
    }

    return files.sort((left, right) =>
      comparePathCodeUnits(left.path, right.path),
    );
  }

  /** 判断文件或目录是否存在（不跟随符号链接，仅吞 ENOENT）。 */
  async exists(relativePath: string): Promise<boolean> {
    const absolute = await this.resolveSafeNoSymlink(relativePath, true);
    try {
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) {
        throw new BackupError(
          "invalid-path",
          `拒绝访问符号链接路径：${relativePath}`,
        );
      }
      return true;
    } catch (error) {
      if (isNodeError(error, "ENOENT")) {
        return false;
      }
      throw error;
    }
  }

  /** 读取文件原始字节；拒绝符号链接与越界路径。 */
  async readFile(relativePath: string): Promise<Buffer> {
    const absolute = await this.resolveSafeNoSymlink(relativePath, true);
    return readFile(absolute);
  }

  /** 原子覆盖写入文件（同目录临时文件 + rename）；拒绝符号链接与越界路径。 */
  async writeFile(relativePath: string, content: Buffer): Promise<void> {
    const absolute = await this.resolveSafeNoSymlink(relativePath, true);
    await mkdir(path.dirname(absolute), { recursive: true });
    const temporary = `${absolute}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, content);
      await rename(temporary, absolute);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  /** 追加写入文件；拒绝符号链接与越界路径。 */
  async appendFile(relativePath: string, content: Buffer): Promise<void> {
    const absolute = await this.resolveSafeNoSymlink(relativePath, true);
    await mkdir(path.dirname(absolute), { recursive: true });
    await appendFile(absolute, content);
  }

  /** 删除文件或整个目录；拒绝符号链接，不存在时不做任何事。 */
  async clear(relativePath: string): Promise<void> {
    const absolute = await this.resolveSafeNoSymlink(relativePath, true);
    await rm(absolute, { recursive: true, force: true });
  }

  /**
   * 词法校验 + 逐级 `lstat` 拒绝符号链接/Junction + `realpath` 兜底校验。
   *
   * `rejectTargetSymlink` 为 false 时，仅拒绝祖先目录为符号链接，目标本身若为符号链接
   * 由 `listFiles` 的 `collect` 跳过。
   */
  private async resolveSafeNoSymlink(
    relativePath: string,
    rejectTargetSymlink: boolean,
  ): Promise<string> {
    assertRelativeArchivePath(relativePath);

    const absolute = path.resolve(this.baseDir, relativePath);
    const relative = path.relative(this.baseDir, absolute);

    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new BackupError(
        "invalid-path",
        `拒绝访问数据目录之外的路径：${relativePath}`,
      );
    }

    const segments = relative.split(path.sep).filter(Boolean);
    let current = this.baseDir;
    let deepestExisting = this.baseDir;

    for (let index = 0; index < segments.length; index += 1) {
      current = path.join(current, segments[index]!);
      const isLast = index === segments.length - 1;

      try {
        const info = await lstat(current);
        if (info.isSymbolicLink()) {
          if (!isLast || rejectTargetSymlink) {
            throw new BackupError(
              "invalid-path",
              `拒绝访问符号链接或越界路径：${relativePath}`,
            );
          }
          return absolute;
        }
        deepestExisting = current;
      } catch (error) {
        if (isNodeError(error, "ENOENT") || isNodeError(error, "ENOTDIR")) {
          break;
        }
        throw error;
      }
    }

    try {
      const realBase = await realpath(this.baseDir);
      const realDeepest = await realpath(deepestExisting);
      const realRel = path.relative(realBase, realDeepest);
      if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
        throw new BackupError(
          "invalid-path",
          `拒绝访问数据目录之外的路径：${relativePath}`,
        );
      }
    } catch (error) {
      if (!isNodeError(error, "ENOENT")) {
        throw error;
      }
    }

    return absolute;
  }
}

/** 递归收集普通文件；符号链接与临时文件不参与备份，权限等真实 I/O 错误显式上抛。 */
async function collect(
  absolute: string,
  baseDir: string,
  files: DataFileEntry[],
): Promise<void> {
  let info;

  try {
    info = await lstat(absolute);
  } catch (error) {
    if (isNodeError(error, "ENOENT") || isNodeError(error, "ENOTDIR")) {
      return;
    }
    throw error;
  }

  if (info.isSymbolicLink()) {
    return;
  }

  if (info.isDirectory()) {
    const children = await readdir(absolute);

    for (const child of children) {
      await collect(path.join(absolute, child), baseDir, files);
    }

    return;
  }

  if (!info.isFile() || absolute.endsWith(".tmp")) {
    return;
  }

  files.push({
    path: path.relative(baseDir, absolute).split(path.sep).join("/"),
    size: info.size,
  });
}

/** 判断是否为指定错误码的 Node 系统错误。 */
function isNodeError(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}
