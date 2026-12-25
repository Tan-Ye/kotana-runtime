/**
 * 诊断包文件适配器。
 *
 * 只允许访问数据目录内的相对路径；`..`、绝对路径、盘符与符号链接一律拒绝，
 * 避免诊断导出越界读取或写入用户文件。
 */
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { RuntimeDoctorError } from "../domain/errors.js";
import type {
  DiagnosticsIo,
  DiagnosticsReadResult,
} from "../ports/diagnostics.js";

/** 数据目录内的文件访问。 */
export class FileDiagnosticsIo implements DiagnosticsIo {
  private readonly dataDir: string;

  constructor(dataDir: string) {
    const raw = typeof dataDir === "string" ? dataDir.trim() : "";
    if (!raw || raw.includes("\0") || !isAbsolute(raw)) {
      throw new RuntimeDoctorError(
        "INVALID_CONFIG",
        `FileDiagnosticsIo 的 dataDir 必须是非空绝对路径：${String(dataDir)}`,
      );
    }
    this.dataDir = resolve(raw);
  }

  /** 读取相对路径；不存在、非普通文件或符号链接时返回空内容。 */
  async read(relativePath: string): Promise<DiagnosticsReadResult> {
    const absolute = this.resolve(relativePath);

    try {
      await this.assertNoSymlinkEscape(absolute, relativePath);
      const info = await lstat(absolute);
      if (!info.isFile() || info.isSymbolicLink()) {
        return { content: null, mtimeMs: 0 };
      }
      return {
        content: await readFile(absolute),
        mtimeMs: info.mtimeMs,
      };
    } catch (error) {
      if (isNotFound(error)) {
        return { content: null, mtimeMs: 0 };
      }
      if (error instanceof RuntimeDoctorError) {
        throw error;
      }
      // 权限等不可读问题不阻断导出：按空内容处理。
      return { content: null, mtimeMs: 0 };
    }
  }

  /** 列出子目录中的文件名；目录不存在时返回空数组。 */
  async list(relativeDir: string): Promise<readonly string[]> {
    const absolute = this.resolve(relativeDir);
    try {
      await this.assertNoSymlinkEscape(absolute, relativeDir);
      return await readdir(absolute);
    } catch (error) {
      if (isNotFound(error)) {
        return [];
      }
      throw error;
    }
  }

  /** 原子写入相对路径；自动创建父目录，拒绝符号链接越界。 */
  async write(relativePath: string, content: Uint8Array): Promise<void> {
    const absolute = this.resolve(relativePath);
    await this.assertNoSymlinkEscape(absolute, relativePath);
    await mkdir(dirname(absolute), { recursive: true });
    const temporary = `${absolute}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, content);
      await rename(temporary, absolute);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  /** 解析为绝对路径；拒绝逃逸出数据目录。 */
  resolve(relativePath: string): string {
    if (
      relativePath.trim() === "" ||
      relativePath.includes("\0") ||
      isAbsolute(relativePath) ||
      /^[A-Za-z]:/u.test(relativePath) ||
      relativePath.split(/[\\/]/u).includes("..")
    ) {
      throw new RuntimeDoctorError(
        "UNSAFE_PATH",
        `诊断包路径不安全：${relativePath}`,
      );
    }

    const absolute = resolve(join(this.dataDir, relativePath));
    const prefix = this.dataDir.endsWith(sep)
      ? this.dataDir
      : `${this.dataDir}${sep}`;

    if (absolute !== this.dataDir && !absolute.startsWith(prefix)) {
      throw new RuntimeDoctorError(
        "UNSAFE_PATH",
        `诊断包路径逃出数据目录：${relativePath}`,
      );
    }

    return absolute;
  }

  /** 逐级校验已存在目录与目标不含符号链接/Junction，并用 realpath 确认不越界。 */
  private async assertNoSymlinkEscape(
    absolute: string,
    relativePath: string,
  ): Promise<void> {
    const rel = relative(this.dataDir, absolute);
    const segments = rel.split(sep).filter(Boolean);
    let current = this.dataDir;
    let deepestExisting = this.dataDir;

    for (const segment of segments) {
      current = join(current, segment);
      try {
        const info = await lstat(current);
        if (info.isSymbolicLink()) {
          throw new RuntimeDoctorError(
            "UNSAFE_PATH",
            `诊断包拒绝访问符号链接路径：${relativePath}`,
          );
        }
        deepestExisting = current;
      } catch (error) {
        if (isNotFound(error)) {
          break;
        }
        throw error;
      }
    }

    try {
      const realBase = await realpath(this.dataDir);
      const realDeepest = await realpath(deepestExisting);
      const realRel = relative(realBase, realDeepest);
      if (realRel.startsWith("..") || isAbsolute(realRel)) {
        throw new RuntimeDoctorError(
          "UNSAFE_PATH",
          `诊断包路径逃出数据目录：${relativePath}`,
        );
      }
    } catch (error) {
      if (!isNotFound(error)) {
        throw error;
      }
    }
  }
}

/** 是否文件不存在。 */
function isNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
