/**
 * 零第三方依赖电子书解析器（纯 Node 内置 `node:zlib` + `TextDecoder`）。
 *
 * 支持：
 * - `.txt` / `.md` / `.markdown`：自动识别 UTF-8 / UTF-8 BOM / UTF-16LE / UTF-16BE / GB18030 中文编码；
 * - `.epub`：轻量 ZIP Central Directory 读取器（STORE/DEFLATE，防 Zip-Bomb 与路径穿越）+ OPF/Spine/XHTML 提取；
 * - 章节识别与优先章节边界/自然段对齐分块。
 */
import { posix } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { BookFormat } from "../../domain/book-reading.js";
import { LifeDomainError } from "../../domain/life.js";

/** 支持的电子书扩展名。 */
export const SUPPORTED_BOOK_EXTENSIONS = [
  ".epub",
  ".txt",
  ".md",
  ".markdown",
] as const;

/** 单本电子书文件大小上限（30 MB）。 */
export const MAX_BOOK_FILE_BYTES = 30 * 1024 * 1024;

/** EPUB 安全解压上限（防 Zip-Bomb）。 */
const MAX_EPUB_ENTRIES = 2_000;
const MAX_EPUB_ENTRY_UNCOMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_EPUB_TOTAL_TEXT_CHARS = 12 * 1024 * 1024;

/** 章节区间信息。 */
export interface ParsedBookChapter {
  readonly title: string;
  readonly startOffset: number;
  readonly endOffset: number;
}

/** 解析后的统一文学作品结构。 */
export interface ParsedBookDocument {
  readonly format: BookFormat;
  readonly title: string;
  readonly author?: string;
  readonly text: string;
  readonly chapters: readonly ParsedBookChapter[];
}

/** 分块切片结果。 */
export interface SlicedBookChunk {
  readonly text: string;
  readonly startOffset: number;
  readonly nextOffset: number;
  readonly totalChars: number;
  readonly completed: boolean;
  readonly chapterHint: string | null;
  readonly chapterIndex?: number;
  readonly totalChapters?: number;
}

interface ZipCentralEntry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

/** 判断扩展名是否为支持的电子书格式。 */
export function resolveBookFormat(ext: string): BookFormat | null {
  const lower = ext.toLowerCase();
  if (lower === ".epub") return "epub";
  if (lower === ".txt") return "txt";
  if (lower === ".md" || lower === ".markdown") return "md";
  return null;
}

/** 按 BOM → 严格 UTF-8 → GB18030 顺序无乱码解码文本书。 */
export function decodeTextBookBuffer(buffer: Buffer): string {
  let raw: string;
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf
  ) {
    raw = new TextDecoder("utf-8").decode(buffer.subarray(3));
  } else if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    raw = new TextDecoder("utf-16le").decode(buffer.subarray(2));
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    raw = new TextDecoder("utf-16be").decode(buffer.subarray(2));
  } else {
    try {
      raw = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      raw = new TextDecoder("gb18030").decode(buffer);
    }
  }
  return normalizeNewlines(raw);
}

/** 解析 TXT / Markdown 文学文本，提取书名、可选作者与章节表。 */
export function parseTextBook(
  rawText: string,
  fallbackTitle: string,
  format: "txt" | "md",
): ParsedBookDocument {
  const text = normalizeNewlines(rawText);
  const head = text.slice(0, 1200);
  const headingMatch =
    format === "md" ? /^#\s+(.+)$/mu.exec(head) : null;
  const title = headingMatch?.[1]?.trim().slice(0, 80) || fallbackTitle;

  const authorMatch =
    /^(?:作者|原著|著|编著)\s*[：:]\s*([^\r\n]{1,40})$/mu.exec(head);
  const author = authorMatch?.[1]?.trim() || undefined;

  const chapters = detectTextChapters(text, format);
  return {
    format,
    title,
    ...(author ? { author } : {}),
    text,
    chapters,
  };
}

/** 从二进制缓冲解析 `.epub` 电子书（纯 Node 内置 ZIP/DEFLATE + OPF/Spine/XHTML）。 */
export function parseEpubBuffer(
  buffer: Buffer,
  fallbackTitle: string,
): ParsedBookDocument {
  if (buffer.length > MAX_BOOK_FILE_BYTES) {
    throw new LifeDomainError(
      "INVALID_PATH",
      `EPUB 文件超过大小上限（最大 ${Math.round(MAX_BOOK_FILE_BYTES / 1024 / 1024)} MB）`,
    );
  }

  const entries = readZipCentralDirectory(buffer);
  const entryMap = new Map<string, ZipCentralEntry>();
  for (const entry of entries) {
    entryMap.set(entry.name, entry);
  }

  const containerEntry =
    entryMap.get("META-INF/container.xml") ??
    entries.find((e) => e.name.toLowerCase() === "meta-inf/container.xml");
  if (!containerEntry) {
    throw new LifeDomainError(
      "STORAGE_CORRUPTED",
      "EPUB 缺少 META-INF/container.xml",
    );
  }
  const containerXml = decodeXmlBuffer(readZipEntry(buffer, containerEntry));
  const rootfileMatch =
    /<rootfile[^>]*\bfull-path\s*=\s*["']([^"']+)["']/iu.exec(containerXml);
  if (!rootfileMatch?.[1]) {
    throw new LifeDomainError(
      "STORAGE_CORRUPTED",
      "EPUB container.xml 中未找到 rootfile full-path",
    );
  }

  const opfPath = normalizeZipMemberPath(rootfileMatch[1]);
  const opfEntry = entryMap.get(opfPath);
  if (!opfEntry) {
    throw new LifeDomainError(
      "STORAGE_CORRUPTED",
      `EPUB 缺少 OPF 包清单文件：${opfPath}`,
    );
  }

  const opfXml = decodeXmlBuffer(readZipEntry(buffer, opfEntry));
  const opfDir = posix.dirname(opfPath);

  const titleMatch = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/iu.exec(opfXml);
  const creatorMatch = /<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/iu.exec(opfXml);
  const title =
    (titleMatch?.[1] ? decodeEntities(stripTags(titleMatch[1])).trim() : "") ||
    fallbackTitle;
  const author = creatorMatch?.[1]
    ? decodeEntities(stripTags(creatorMatch[1])).trim().slice(0, 60) || undefined
    : undefined;

  // 解析 manifest：id -> href
  const manifest = new Map<string, string>();
  const manifestItemPattern = /<item\b([^>]*?)\/?>/giu;
  for (const match of opfXml.matchAll(manifestItemPattern)) {
    const attrs = match[1] ?? "";
    const id = readXmlAttr(attrs, "id");
    const href = readXmlAttr(attrs, "href");
    if (!id || !href) continue;
    const decodedHref = safeDecodeUriComponent(href.split("#")[0] ?? href);
    const resolved = normalizeZipMemberPath(
      opfDir === "." ? decodedHref : posix.join(opfDir, decodedHref),
    );
    manifest.set(id, resolved);
  }

  // 解析 spine 顺序
  const spineIds: string[] = [];
  const spineItemPattern = /<itemref\b([^>]*?)\/?>/giu;
  for (const match of opfXml.matchAll(spineItemPattern)) {
    const attrs = match[1] ?? "";
    const idref = readXmlAttr(attrs, "idref");
    if (idref) spineIds.push(idref);
  }

  if (spineIds.length === 0) {
    throw new LifeDomainError(
      "STORAGE_CORRUPTED",
      "EPUB OPF spine 为空，无法提取正文顺序",
    );
  }

  const parts: string[] = [];
  const chapters: ParsedBookChapter[] = [];
  let cursor = 0;

  for (const idref of spineIds) {
    const memberPath = manifest.get(idref);
    if (!memberPath) continue;
    const memberEntry = entryMap.get(memberPath);
    if (!memberEntry) continue;
    const lower = memberPath.toLowerCase();
    if (
      !lower.endsWith(".xhtml") &&
      !lower.endsWith(".html") &&
      !lower.endsWith(".htm") &&
      !lower.endsWith(".xml")
    ) {
      continue;
    }

    const html = decodeXmlBuffer(readZipEntry(buffer, memberEntry));
    const extracted = extractXhtmlChapter(html);
    if (!extracted.text) continue;

    if (parts.length > 0) {
      parts.push("\n\n");
      cursor += 2;
    }

    const startOffset = cursor;
    parts.push(extracted.text);
    cursor += extracted.text.length;
    if (cursor > MAX_EPUB_TOTAL_TEXT_CHARS) {
      throw new LifeDomainError(
        "INVALID_PATH",
        "EPUB 提取后的纯文本超过安全上限（12M 字符）",
      );
    }

    const fallbackChapTitle = `第 ${chapters.length + 1} 节`;
    chapters.push({
      title: (extracted.heading || fallbackChapTitle).slice(0, 60),
      startOffset,
      endOffset: cursor,
    });
  }

  const fullText = parts.join("");
  if (!fullText.trim()) {
    throw new LifeDomainError(
      "STORAGE_CORRUPTED",
      "EPUB 中未提取到可读文本内容",
    );
  }

  return {
    format: "epub",
    title: title.slice(0, 80),
    ...(author ? { author } : {}),
    text: fullText,
    chapters,
  };
}

/** 统一按扩展名解析电子书缓冲。 */
export function parseBookBuffer(
  buffer: Buffer,
  fileName: string,
  format: BookFormat,
): ParsedBookDocument {
  const dot = fileName.lastIndexOf(".");
  const fallbackTitle = dot > 0 ? fileName.slice(0, dot) : fileName;
  if (format === "epub") {
    return parseEpubBuffer(buffer, fallbackTitle);
  }
  const text = decodeTextBookBuffer(buffer);
  return parseTextBook(text, fallbackTitle, format);
}

/** 章节感知 + 自然段对齐分块切片。 */
export function sliceBookChunk(
  doc: ParsedBookDocument,
  offsetChars: number,
  maxChars: number,
): SlicedBookChunk {
  const totalChars = doc.text.length;
  const safeOffset = Math.max(0, Math.min(totalChars, Math.floor(offsetChars)));
  const safeLimit = Math.max(100, Math.floor(maxChars));
  const totalChapters = doc.chapters.length > 0 ? doc.chapters.length : undefined;

  if (safeOffset >= totalChars) {
    const lastIdx = doc.chapters.length > 0 ? doc.chapters.length - 1 : -1;
    return {
      text: "",
      startOffset: totalChars,
      nextOffset: totalChars,
      totalChars,
      completed: true,
      chapterHint: lastIdx >= 0 ? doc.chapters[lastIdx]!.title : null,
      ...(totalChapters !== undefined
        ? { chapterIndex: totalChapters, totalChapters }
        : {}),
    };
  }

  const activeChapterIdx = findChapterIndexAtOffset(doc.chapters, safeOffset);
  const activeChapter =
    activeChapterIdx >= 0 ? doc.chapters[activeChapterIdx] : undefined;

  let nextOffset: number;
  if (
    activeChapter !== undefined &&
    activeChapter.endOffset > safeOffset &&
    activeChapter.endOffset - safeOffset <= Math.floor(safeLimit * 1.25)
  ) {
    // 若当前章节剩余不多，直接完整读完本章，避免在末尾留下几十字的碎尾巴。
    nextOffset = Math.min(totalChars, activeChapter.endOffset);
  } else {
    const rawEnd = Math.min(totalChars, safeOffset + safeLimit);
    nextOffset =
      rawEnd >= totalChars
        ? totalChars
        : alignChunkEnd(doc.text, safeOffset, rawEnd);
  }

  const chunkText = doc.text.slice(safeOffset, nextOffset);
  const endChapterIdx = findChapterIndexAtOffset(
    doc.chapters,
    Math.max(safeOffset, nextOffset - 1),
  );
  const hintChapter =
    endChapterIdx >= 0 ? doc.chapters[endChapterIdx] : activeChapter;

  return {
    text: chunkText,
    startOffset: safeOffset,
    nextOffset,
    totalChars,
    completed: nextOffset >= totalChars,
    chapterHint: hintChapter?.title ?? null,
    ...(hintChapter !== undefined && totalChapters !== undefined
      ? {
          chapterIndex: (endChapterIdx >= 0 ? endChapterIdx : activeChapterIdx) + 1,
          totalChapters,
        }
      : {}),
  };
}

/** 从 TXT/Markdown 文本中识别自然章节边界。 */
function detectTextChapters(
  text: string,
  format: "txt" | "md",
): readonly ParsedBookChapter[] {
  const chapterPattern =
    format === "md"
      ? /^(#{1,3}\s+.+|第[一二三四五六七八九十百千万零〇两0-9]+[章节回卷部篇幕集][^\r\n]{0,40}|(?:Chapter|Part)\s+[0-9IVXivx]+[^\r\n]{0,40}|(?:序言|序章|引子|楔子|尾声|后记|番外)(?:[\s：:][^\r\n]{0,30})?)$/gmu
      : /^(第[一二三四五六七八九十百千万零〇两0-9]+[章节回卷部篇幕集][^\r\n]{0,40}|(?:Chapter|Part)\s+[0-9IVXivx]+[^\r\n]{0,40}|(?:序言|序章|引子|楔子|尾声|后记|番外)(?:[\s：:][^\r\n]{0,30})?)$/gmu;

  const rawHeaders: { readonly title: string; readonly startOffset: number }[] = [];
  for (const match of text.matchAll(chapterPattern)) {
    const startOffset = match.index ?? 0;
    const rawLine = match[1]?.trim() ?? "";
    const cleaned = rawLine.replace(/^#{1,3}\s+/u, "").trim();
    if (!cleaned || cleaned.length > 60) continue;
    rawHeaders.push({ title: cleaned, startOffset });
  }

  if (rawHeaders.length === 0) {
    return [];
  }

  const chapters: ParsedBookChapter[] = [];
  if (rawHeaders[0]!.startOffset > 200) {
    chapters.push({
      title: "开篇",
      startOffset: 0,
      endOffset: rawHeaders[0]!.startOffset,
    });
  }
  for (let i = 0; i < rawHeaders.length; i += 1) {
    const cur = rawHeaders[i]!;
    const endOffset = i + 1 < rawHeaders.length ? rawHeaders[i + 1]!.startOffset : text.length;
    chapters.push({
      title: cur.title,
      startOffset: cur.startOffset,
      endOffset,
    });
  }
  return chapters;
}

function findChapterIndexAtOffset(
  chapters: readonly ParsedBookChapter[],
  offset: number,
): number {
  for (let i = 0; i < chapters.length; i += 1) {
    const chapter = chapters[i]!;
    if (offset >= chapter.startOffset && offset < chapter.endOffset) {
      return i;
    }
  }
  return -1;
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

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/gu, "\n").replace(/\r/gu, "\n");
}

function readZipCentralDirectory(buffer: Buffer): readonly ZipCentralEntry[] {
  const eocdOffset = findEndOfCentralDirectory(buffer);
  if (eocdOffset < 0) {
    throw new LifeDomainError(
      "STORAGE_CORRUPTED",
      "不是有效的 ZIP/EPUB 文件（未找到中央目录结束标记）",
    );
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_EPUB_ENTRIES) {
    throw new LifeDomainError(
      "INVALID_PATH",
      `EPUB 内部条目数超过上限（最多 ${MAX_EPUB_ENTRIES} 个）`,
    );
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new LifeDomainError("STORAGE_CORRUPTED", "EPUB 中央目录偏移越界");
  }

  const entries: ZipCentralEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > buffer.length) {
      throw new LifeDomainError("STORAGE_CORRUPTED", "EPUB 中央目录记录截断");
    }
    const sig = buffer.readUInt32LE(pos);
    if (sig !== 0x02014b50) {
      throw new LifeDomainError("STORAGE_CORRUPTED", "EPUB 中央目录签名无效");
    }
    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);
    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > buffer.length) {
      throw new LifeDomainError("STORAGE_CORRUPTED", "EPUB 条目名越界");
    }
    const rawName = buffer.subarray(nameStart, nameEnd).toString("utf8");
    const safeName = normalizeZipMemberPath(rawName);

    if (uncompressedSize > MAX_EPUB_ENTRY_UNCOMPRESSED_BYTES) {
      throw new LifeDomainError(
        "INVALID_PATH",
        `EPUB 单条目解压大小超过上限（${safeName}）`,
      );
    }

    entries.push({
      name: safeName,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos = nameEnd + extraLen + commentLen;
  }

  return entries;
}

function findEndOfCentralDirectory(buffer: Buffer): number {
  const minPos = Math.max(0, buffer.length - 65_557);
  for (let pos = buffer.length - 22; pos >= minPos; pos -= 1) {
    if (buffer.readUInt32LE(pos) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buffer.length) {
        return pos;
      }
    }
  }
  return -1;
}

function readZipEntry(buffer: Buffer, entry: ZipCentralEntry): Buffer {
  const offset = entry.localHeaderOffset;
  if (offset + 30 > buffer.length) {
    throw new LifeDomainError(
      "STORAGE_CORRUPTED",
      `EPUB 本地文件头越界：${entry.name}`,
    );
  }
  const sig = buffer.readUInt32LE(offset);
  if (sig !== 0x04034b50) {
    throw new LifeDomainError(
      "STORAGE_CORRUPTED",
      `EPUB 本地文件头签名无效：${entry.name}`,
    );
  }
  const nameLen = buffer.readUInt16LE(offset + 26);
  const extraLen = buffer.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) {
    throw new LifeDomainError(
      "STORAGE_CORRUPTED",
      `EPUB 条目数据截断：${entry.name}`,
    );
  }
  const compressed = buffer.subarray(dataStart, dataEnd);

  if (entry.method === 0) {
    if (compressed.length > MAX_EPUB_ENTRY_UNCOMPRESSED_BYTES) {
      throw new LifeDomainError(
        "INVALID_PATH",
        `EPUB 条目超过安全大小上限：${entry.name}`,
      );
    }
    return compressed;
  }
  if (entry.method === 8) {
    const inflated = inflateRawSync(compressed, {
      maxOutputLength: MAX_EPUB_ENTRY_UNCOMPRESSED_BYTES,
    });
    return inflated;
  }
  throw new LifeDomainError(
    "STORAGE_CORRUPTED",
    `EPUB 使用了不支持的压缩方式（method=${entry.method}）：${entry.name}`,
  );
}

function normalizeZipMemberPath(raw: string): string {
  const normalized = raw.replaceAll("\\", "/").replace(/^\/+/u, "");
  if (normalized.includes("\0")) {
    throw new LifeDomainError("PATH_ESCAPE", `EPUB 含非法空字符路径：${raw}`);
  }
  if (/^[a-zA-Z]:/u.test(normalized)) {
    throw new LifeDomainError("PATH_ESCAPE", `EPUB 含非法绝对路径：${raw}`);
  }
  const parts = normalized.split("/");
  const clean: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      throw new LifeDomainError("PATH_ESCAPE", `EPUB 含非法越界路径：${raw}`);
    }
    clean.push(part);
  }
  return clean.join("/");
}

function decodeXmlBuffer(buffer: Buffer): string {
  return decodeTextBookBuffer(buffer);
}

function extractXhtmlChapter(rawHtml: string): {
  readonly heading: string | null;
  readonly text: string;
} {
  let body = rawHtml;
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/iu.exec(rawHtml);
  if (bodyMatch?.[1] !== undefined) {
    body = bodyMatch[1];
  }

  // 移除非正文节点
  body = body
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/giu, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, "")
    .replace(/<!--[\s\S]*?-->/gu, "");

  const headingMatch = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/iu.exec(body);
  const heading = headingMatch?.[1]
    ? decodeEntities(stripTags(headingMatch[1])).replace(/\s+/gu, " ").trim() || null
    : null;

  // 将块级标签转化为段落分隔
  const withBreaks = body
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<\/(?:p|div|h[1-6]|li|blockquote|section|article|tr)>/giu, "\n\n")
    .replace(/<(?:p|div|h[1-6]|li|blockquote|section|article)\b[^>]*>/giu, "\n");

  const stripped = decodeEntities(stripTags(withBreaks));
  const cleanedLines = stripped
    .split(/\n/u)
    .map((line) => line.replace(/[ \t\f\v]+/gu, " ").trim())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();

  return { heading, text: cleanedLines };
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/gu, "");
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/gu, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#([0-9]+);/gu, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&nbsp;/giu, " ")
    .replace(/&quot;/giu, '"')
    .replace(/&apos;/giu, "'")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&mdash;/giu, "—")
    .replace(/&ndash;/giu, "–")
    .replace(/&hellip;/giu, "…")
    .replace(/&ldquo;/giu, "“")
    .replace(/&rdquo;/giu, "”")
    .replace(/&lsquo;/giu, "‘")
    .replace(/&rsquo;/giu, "’")
    .replace(/&amp;/giu, "&");
}

function readXmlAttr(attrs: string, attrName: string): string | undefined {
  const pattern = new RegExp(`\\b${attrName}\\s*=\\s*["']([^"']+)["']`, "iu");
  const match = pattern.exec(attrs);
  return match?.[1]?.trim();
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
