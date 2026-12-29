import { randomUUID } from "node:crypto";
import {
  access,
  appendFile,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import {
  HOME_SUBDIRECTORIES,
  LifeDomainError,
  isHomeSubdirectory,
  type HomeSubdirectory,
  type WritableHomeSubdirectory,
} from "../../domain/life.js";
import type {
  BookChunkResult,
  HomeBookEntry,
  HomeFileEntry,
  HomeSpace,
  WriteHomeFileResult,
} from "../../ports/home-space.js";

/** FileHomeSpace 构造选项。 */
export interface FileHomeSpaceOptions {
  /** 数据根目录（个人空间位于 `<dataDir>/home/`）。 */
  readonly dataDir: string;
  /** 共享写入队列；未提供时使用独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

/** 支持分块阅读的文本扩展名。 */
const READABLE_BOOK_EXTENSIONS = new Set([".md", ".txt", ".markdown"]);

/** 个人空间文件读写适配器（严格沙盒化，防路径穿越与符号链接逃逸）。 */
export class FileHomeSpace implements HomeSpace {
  private readonly homeRoot: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileHomeSpaceOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new LifeDomainError(
        "INVALID_PATH",
        "FileHomeSpace 的 dataDir 不能为空",
      );
    }
    this.homeRoot = resolve(dataDir, "home");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  async ensureLayout(): Promise<void> {
    await this.writeQueue.enqueue(async () => {
      await mkdir(this.homeRoot, { recursive: true });
      for (const subdir of HOME_SUBDIRECTORIES) {
        await mkdir(join(this.homeRoot, subdir), { recursive: true });
      }
    });
  }

  async listDirectory(
    subdir?: HomeSubdirectory,
  ): Promise<readonly HomeFileEntry[]> {
    await this.ensureLayout();
    const targetDirs: readonly HomeSubdirectory[] =
      subdir === undefined ? HOME_SUBDIRECTORIES : [subdir];
    const results: HomeFileEntry[] = [];

    for (const dir of targetDirs) {
      const dirPath = await this.resolveExistingSafePath(dir);
      const entries = await readdir(dirPath, { withFileTypes: true }).catch(
        () => [],
      );
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const rel = `${dir}/${entry.name}`;
        const abs = await this.resolveExistingSafePath(rel).catch(() => null);
        if (abs === null) continue;
        const info = await stat(abs).catch(() => null);
        if (info === null) continue;
        results.push({
          relativePath: rel,
          subdir: dir,
          name: entry.name,
          size: info.size,
          modifiedAt: info.mtime.toISOString(),
        });
      }
    }

    return results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }

  async listBooks(): Promise<readonly HomeBookEntry[]> {
    const files = await this.listDirectory("Books");
    return files
      .filter((item) =>
        READABLE_BOOK_EXTENSIONS.has(extname(item.name).toLowerCase()),
      )
      .map((item) => ({
        relativePath: item.relativePath,
        title: stripExtension(item.name),
        size: item.size,
        modifiedAt: item.modifiedAt,
      }));
  }

  async readBookChunk(
    relativePath: string,
    offsetChars: number,
    maxChars: number,
  ): Promise<BookChunkResult> {
    const normalized = normalizeRelativeHomePath(relativePath);
    if (!normalized.startsWith("Books/")) {
      throw new LifeDomainError(
        "INVALID_PATH",
        `只能从 Books/ 目录阅读书籍：${relativePath}`,
      );
    }

    const abs = await this.resolveExistingSafePath(normalized);
    const fullText = await readFile(abs, "utf8");
    const totalChars = fullText.length;
    const safeOffset = Math.max(0, Math.min(totalChars, Math.floor(offsetChars)));
    const safeLimit = Math.max(100, Math.floor(maxChars));

    if (safeOffset >= totalChars) {
      return {
        relativePath: normalized,
        title: extractBookTitle(normalized, fullText),
        text: "",
        startOffset: totalChars,
        nextOffset: totalChars,
        totalChars,
        completed: true,
        chapterHint: findNearestChapterHint(fullText, totalChars),
      };
    }

    const rawEnd = Math.min(totalChars, safeOffset + safeLimit);
    const nextOffset =
      rawEnd >= totalChars
        ? totalChars
        : alignChunkEnd(fullText, safeOffset, rawEnd);
    const chunkText = fullText.slice(safeOffset, nextOffset);

    return {
      relativePath: normalized,
      title: extractBookTitle(normalized, fullText),
      text: chunkText,
      startOffset: safeOffset,
      nextOffset,
      totalChars,
      completed: nextOffset >= totalChars,
      chapterHint: findNearestChapterHint(fullText, nextOffset),
    };
  }

  async readTextFile(relativePath: string, maxChars?: number): Promise<string> {
    const normalized = normalizeRelativeHomePath(relativePath);
    const abs = await this.resolveExistingSafePath(normalized);
    const text = await readFile(abs, "utf8");
    if (maxChars !== undefined && maxChars > 0 && text.length > maxChars) {
      return text.slice(0, maxChars);
    }
    return text;
  }

  async writeNoteFile(input: {
    readonly subdir: WritableHomeSubdirectory;
    readonly fileName: string;
    readonly content: string;
    readonly append?: boolean;
  }): Promise<WriteHomeFileResult> {
    await this.ensureLayout();
    const safeName = sanitizeFileName(input.fileName);
    const targetSubdir = input.subdir;

    return this.writeQueue.enqueue(async () => {
      const parentAbs = await this.resolveExistingSafePath(targetSubdir);
      const buffer = Buffer.from(input.content, "utf8");

      if (input.append === true) {
        const rel = `${targetSubdir}/${safeName}`;
        const abs = await this.resolveTargetSafePath(parentAbs, safeName);
        const existing = await exists(abs);
        const payload =
          existing && !input.content.startsWith("\n")
            ? `\n\n${input.content}`
            : input.content;
        await appendFile(abs, payload, "utf8");
        return {
          relativePath: rel,
          bytesWritten: Buffer.byteLength(payload, "utf8"),
          appended: existing,
        };
      }

      // 非追加模式：同名文件存在时自动递增版本后缀，保留历史作品不覆盖。
      const finalName = await pickVersionedFileName(parentAbs, safeName);
      const rel = `${targetSubdir}/${finalName}`;
      const abs = await this.resolveTargetSafePath(parentAbs, finalName);
      const tempPath = `${abs}.${randomUUID()}.tmp`;
      try {
        await writeFile(tempPath, buffer);
        await rename(tempPath, abs);
      } finally {
        await unlink(tempPath).catch(() => undefined);
      }
      return {
        relativePath: rel,
        bytesWritten: buffer.byteLength,
        appended: false,
      };
    });
  }

  /** 校验已有路径的真实位置仍位于 `<dataDir>/home/` 内（防 symlink/Junction 逃逸）。 */
  private async resolveExistingSafePath(relativePath: string): Promise<string> {
    const normalized = normalizeRelativeHomePath(relativePath);
    const rootReal = await realpath(this.homeRoot);
    const candidate = resolve(rootReal, normalized);
    const targetReal = await realpath(candidate);
    assertWithinRoot(rootReal, targetReal, relativePath);
    return targetReal;
  }

  /** 校验待写入目标位于已核实的父目录之下，且若已存在不得为逃逸链接。 */
  private async resolveTargetSafePath(
    parentAbs: string,
    fileName: string,
  ): Promise<string> {
    const rootReal = await realpath(this.homeRoot);
    const candidate = resolve(parentAbs, fileName);
    assertWithinRoot(rootReal, candidate, `${parentAbs}/${fileName}`);
    if (await exists(candidate)) {
      const targetReal = await realpath(candidate);
      assertWithinRoot(rootReal, targetReal, `${parentAbs}/${fileName}`);
    }
    return candidate;
  }
}

/** 规范化相对路径，拦截绝对路径、盘符、NUL 与 `..` 穿越。 */
export function normalizeRelativeHomePath(raw: string): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new LifeDomainError("INVALID_PATH", "个人空间路径不能为空");
  }
  if (raw.includes("\0")) {
    throw new LifeDomainError("PATH_ESCAPE", "个人空间路径不能包含空字符");
  }
  if (isAbsolute(raw) || /^[a-zA-Z]:/u.test(raw) || raw.startsWith("\\")) {
    throw new LifeDomainError("PATH_ESCAPE", `不允许使用绝对路径：${raw}`);
  }

  const posix = raw.replaceAll("\\", "/").replace(/^\/+/u, "");
  const parts = posix.split("/");
  const clean: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      throw new LifeDomainError("PATH_ESCAPE", `禁止越界路径：${raw}`);
    }
    clean.push(part);
  }
  if (clean.length === 0) {
    throw new LifeDomainError("INVALID_PATH", `路径无效：${raw}`);
  }
  if (!isHomeSubdirectory(clean[0])) {
    throw new LifeDomainError(
      "INVALID_PATH",
      `未知的个人空间子目录：${clean[0]}`,
    );
  }
  return clean.join("/");
}

function assertWithinRoot(
  rootReal: string,
  target: string,
  original: string,
): void {
  const rel = relative(rootReal, target);
  if (
    rel.startsWith("..") ||
    isAbsolute(rel) ||
    (process.platform === "win32" &&
      !target.toLowerCase().startsWith(rootReal.toLowerCase() + sep) &&
      target.toLowerCase() !== rootReal.toLowerCase())
  ) {
    throw new LifeDomainError("PATH_ESCAPE", `个人空间路径越界：${original}`);
  }
}

function sanitizeFileName(raw: string): string {
  const base = basename(raw.replaceAll("\\", "/")).trim();
  const cleaned = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "-")
    .replace(/\.+$/u, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new LifeDomainError("INVALID_PATH", `非法文件名：${raw}`);
  }
  return cleaned;
}

async function pickVersionedFileName(
  parentAbs: string,
  fileName: string,
): Promise<string> {
  if (!(await exists(join(parentAbs, fileName)))) {
    return fileName;
  }
  const ext = extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  for (let version = 2; version <= 999; version += 1) {
    const candidate = `${stem}-${version}${ext}`;
    if (!(await exists(join(parentAbs, candidate)))) {
      return candidate;
    }
  }
  return `${stem}-${randomUUID().slice(0, 8)}${ext}`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function stripExtension(fileName: string): string {
  const ext = extname(fileName);
  return ext ? fileName.slice(0, -ext.length) : fileName;
}

function extractBookTitle(relativePath: string, text: string): string {
  const headingMatch = /^#\s+(.+)$/mu.exec(text.slice(0, 500));
  if (headingMatch?.[1]?.trim()) {
    return headingMatch[1].trim().slice(0, 80);
  }
  return stripExtension(basename(relativePath));
}

function alignChunkEnd(
  text: string,
  startOffset: number,
  rawEnd: number,
): number {
  const minAccept = startOffset + Math.floor((rawEnd - startOffset) * 0.55);
  const window = text.slice(minAccept, rawEnd);
  const paragraphBreak = window.lastIndexOf("\n\n");
  if (paragraphBreak >= 0) {
    return minAccept + paragraphBreak + 2;
  }
  const lineBreak = window.lastIndexOf("\n");
  if (lineBreak >= 0) {
    return minAccept + lineBreak + 1;
  }
  const sentenceMatch = Math.max(
    window.lastIndexOf("。"),
    window.lastIndexOf("！"),
    window.lastIndexOf("？"),
    window.lastIndexOf(". "),
  );
  if (sentenceMatch >= 0) {
    return minAccept + sentenceMatch + 1;
  }
  return rawEnd;
}

function findNearestChapterHint(text: string, offset: number): string | null {
  const head = text.slice(0, offset);
  const matches = [...head.matchAll(/^(#{1,3}\s+.+|第[一二三四五六七八九十百千0-9]+[章节回].*)$/gmu)];
  if (matches.length === 0) return null;
  return matches[matches.length - 1]![1]!.trim().slice(0, 60);
}
