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
import {
  MAX_BOOK_FILE_BYTES,
  parseBookBuffer,
  resolveBookFormat,
  sliceBookChunk,
  type ParsedBookDocument,
} from "./book-parser.js";

/** FileHomeSpace 构造选项。 */
export interface FileHomeSpaceOptions {
  /** 数据根目录（个人空间位于 `<dataDir>/home/`）。 */
  readonly dataDir: string;
  /** 共享写入队列；未提供时使用独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

/** 支持的最大 Books/ 子目录扫描深度。 */
const MAX_BOOKS_SCAN_DEPTH = 3;

interface CachedBookDocument {
  readonly mtimeMs: number;
  readonly size: number;
  readonly doc: ParsedBookDocument;
}

/** 个人空间文件读写适配器（严格沙盒化，防路径穿越与符号链接逃逸）。 */
export class FileHomeSpace implements HomeSpace {
  private readonly homeRoot: string;
  private readonly writeQueue: FileWriteQueue;
  private readonly parsedBookCache = new Map<string, CachedBookDocument>();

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

  getBooksDirectoryPath(): string {
    return join(this.homeRoot, "Books");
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
      await this.collectDirectoryEntries(
        dirPath,
        dir,
        dir,
        0,
        dir === "Books" ? MAX_BOOKS_SCAN_DEPTH : 0,
        results,
      );
    }

    return results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }

  private async collectDirectoryEntries(
    dirAbs: string,
    dirRel: string,
    rootSubdir: HomeSubdirectory,
    depth: number,
    maxDepth: number,
    out: HomeFileEntry[],
  ): Promise<void> {
    const entries = await readdir(dirAbs, { withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of entries) {
      const rel = `${dirRel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (depth >= maxDepth) continue;
        const subAbs = await this.resolveExistingSafePath(rel).catch(() => null);
        if (subAbs === null) continue;
        await this.collectDirectoryEntries(
          subAbs,
          rel,
          rootSubdir,
          depth + 1,
          maxDepth,
          out,
        );
        continue;
      }
      if (!entry.isFile()) continue;
      const abs = await this.resolveExistingSafePath(rel).catch(() => null);
      if (abs === null) continue;
      const info = await stat(abs).catch(() => null);
      if (info === null) continue;
      out.push({
        relativePath: rel,
        subdir: rootSubdir,
        name: entry.name,
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
      });
    }
  }

  async listBooks(): Promise<readonly HomeBookEntry[]> {
    await this.ensureLayout();
    const booksDir = await this.resolveExistingSafePath("Books");
    const collected: HomeBookEntry[] = [];
    await this.scanBooksDir(booksDir, "Books", 0, collected);
    return collected.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }

  private async scanBooksDir(
    dirAbs: string,
    dirRel: string,
    depth: number,
    out: HomeBookEntry[],
  ): Promise<void> {
    if (depth > MAX_BOOKS_SCAN_DEPTH) return;
    const entries = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const rel = `${dirRel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (depth >= MAX_BOOKS_SCAN_DEPTH) continue;
        const subAbs = await this.resolveExistingSafePath(rel).catch(() => null);
        if (subAbs === null) continue;
        await this.scanBooksDir(subAbs, rel, depth + 1, out);
        continue;
      }
      if (!entry.isFile()) continue;
      const format = resolveBookFormat(extname(entry.name));
      if (format === null) continue;
      const abs = await this.resolveExistingSafePath(rel).catch(() => null);
      if (abs === null) continue;
      const info = await stat(abs).catch(() => null);
      if (info === null) continue;

      let title = stripExtension(entry.name);
      let author: string | undefined;
      const cached = this.parsedBookCache.get(rel);
      if (
        cached &&
        cached.mtimeMs === info.mtimeMs &&
        cached.size === info.size
      ) {
        title = cached.doc.title;
        author = cached.doc.author;
      } else if (format === "epub" && info.size <= MAX_BOOK_FILE_BYTES) {
        try {
          const doc = await this.loadParsedBook(rel, abs, info, format);
          title = doc.title;
          author = doc.author;
        } catch {
          // 损坏的 epub 仍列出条目供用户看见，真正阅读时再报明确错误。
        }
      }

      out.push({
        relativePath: rel,
        title,
        ...(author ? { author } : {}),
        format,
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
      });
    }
  }

  private async loadParsedBook(
    relativePath: string,
    absPath: string,
    info: { readonly mtimeMs: number; readonly size: number },
    format: "txt" | "md" | "epub",
  ): Promise<ParsedBookDocument> {
    const cached = this.parsedBookCache.get(relativePath);
    if (
      cached &&
      cached.mtimeMs === info.mtimeMs &&
      cached.size === info.size
    ) {
      return cached.doc;
    }
    if (info.size > MAX_BOOK_FILE_BYTES) {
      throw new LifeDomainError(
        "INVALID_PATH",
        `电子书超过大小上限（最大 ${Math.round(MAX_BOOK_FILE_BYTES / 1024 / 1024)} MB）：${relativePath}`,
      );
    }
    const rawBuffer = await readFile(absPath);
    const doc = parseBookBuffer(rawBuffer, basename(relativePath), format);
    if (this.parsedBookCache.size >= 8 && !this.parsedBookCache.has(relativePath)) {
      const oldestKey = this.parsedBookCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.parsedBookCache.delete(oldestKey);
      }
    }
    this.parsedBookCache.set(relativePath, {
      mtimeMs: info.mtimeMs,
      size: info.size,
      doc,
    });
    return doc;
  }

  async saveBookFile(input: {
    readonly fileName: string;
    readonly data: Buffer;
  }): Promise<HomeBookEntry> {
    await this.ensureLayout();
    const safeName = sanitizeFileName(input.fileName);
    const format = resolveBookFormat(extname(safeName));
    if (format === null) {
      throw new LifeDomainError(
        "INVALID_PATH",
        `不支持的电子书格式：${safeName}（仅支持 .epub、.txt、.md）`,
      );
    }
    if (input.data.byteLength === 0) {
      throw new LifeDomainError("INVALID_PATH", "电子书文件内容为空");
    }
    if (input.data.byteLength > MAX_BOOK_FILE_BYTES) {
      throw new LifeDomainError(
        "INVALID_PATH",
        `电子书超过大小上限（最大 ${Math.round(MAX_BOOK_FILE_BYTES / 1024 / 1024)} MB）`,
      );
    }

    // 入库前先做解析校验，避免把损坏或恶意 EPUB 放进书架。
    const parsed = parseBookBuffer(input.data, safeName, format);

    return this.writeQueue.enqueue(async () => {
      const booksDir = await this.resolveExistingSafePath("Books");
      const finalName = await pickVersionedFileName(booksDir, safeName);
      const rel = `Books/${finalName}`;
      const abs = await this.resolveTargetSafePath(booksDir, finalName);
      const tempPath = `${abs}.${randomUUID()}.tmp`;
      try {
        await writeFile(tempPath, input.data);
        await rename(tempPath, abs);
      } finally {
        await unlink(tempPath).catch(() => undefined);
      }
      const info = await stat(abs);
      this.parsedBookCache.set(rel, {
        mtimeMs: info.mtimeMs,
        size: info.size,
        doc: parsed,
      });
      return {
        relativePath: rel,
        title: parsed.title,
        ...(parsed.author ? { author: parsed.author } : {}),
        format,
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
      };
    });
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
    const format = resolveBookFormat(extname(normalized));
    if (format === null) {
      throw new LifeDomainError(
        "INVALID_PATH",
        `不支持的电子书格式：${relativePath}（仅支持 .epub、.txt、.md）`,
      );
    }

    const abs = await this.resolveExistingSafePath(normalized);
    const info = await stat(abs);
    const doc = await this.loadParsedBook(normalized, abs, info, format);
    const sliced = sliceBookChunk(doc, offsetChars, maxChars);

    return {
      relativePath: normalized,
      title: doc.title,
      ...(doc.author ? { author: doc.author } : {}),
      format: doc.format,
      text: sliced.text,
      startOffset: sliced.startOffset,
      nextOffset: sliced.nextOffset,
      totalChars: sliced.totalChars,
      completed: sliced.completed,
      chapterHint: sliced.chapterHint,
      ...(sliced.chapterIndex !== undefined
        ? { chapterIndex: sliced.chapterIndex }
        : {}),
      ...(sliced.totalChapters !== undefined
        ? { totalChapters: sliced.totalChapters }
        : {}),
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
    readonly overwrite?: boolean;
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

      // 默认非追加模式下同名自动递增版本后缀；显式 overwrite=true 时原子覆写同一路径（用于滚动更新文学档案）。
      const finalName =
        input.overwrite === true
          ? safeName
          : await pickVersionedFileName(parentAbs, safeName);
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
