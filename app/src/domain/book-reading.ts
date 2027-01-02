/**
 * 深度文学阅读与个人书架领域模型（纯领域规则与纯函数，零外部 I/O 依赖）。
 */
import type { ReadingProgressEntry } from "./life.js";

/** 文学阅读档案持久化结构版本号。 */
export const BOOK_DOSSIER_SCHEMA_VERSION = 1 as const;

/** 支持的电子书格式。 */
export type BookFormat = "txt" | "md" | "epub";

/** 档案容量上限，避免长篇文学无限膨胀影响上下文预算。 */
export const MAX_BOOK_CHARACTERS = 20;
export const MAX_BOOK_THEMES = 10;
export const MAX_BOOK_OPEN_THREADS = 8;
export const MAX_BOOK_QUOTES = 30;
export const MAX_BOOK_RUNNING_SUMMARY_CHARS = 600;
export const MAX_BOOK_PROMPT_DOSSIER_CHARS = 900;

/** 书籍中出场人物或关键角色印象。 */
export interface BookCharacterNote {
  readonly name: string;
  readonly note: string;
}

/** 从真实已读片段摘录的句子及感受。 */
export interface BookQuoteEntry {
  readonly quote: string;
  readonly chapter?: string;
  readonly reflection: string;
  readonly recordedAt: string;
}

/** 跨章节持久化的「文学记忆档案」（仅基于已实读内容，严禁提前剧透）。 */
export interface BookReadingDossier {
  readonly schemaVersion: 1;
  readonly relativePath: string;
  readonly title: string;
  readonly author?: string;
  readonly format?: BookFormat;
  readonly runningSummary: string;
  readonly characters: readonly BookCharacterNote[];
  readonly themes: readonly string[];
  readonly openThreads: readonly string[];
  readonly favoriteQuotes: readonly BookQuoteEntry[];
  readonly chunksRead: number;
  readonly lastChapter?: string;
  readonly completed: boolean;
  readonly reviewWorkPath?: string;
  readonly updatedAt: string;
}

/** 融合书目文件、阅读进度与文学档案的书架条目视图。 */
export interface BookshelfItemView {
  readonly relativePath: string;
  readonly title: string;
  readonly author?: string;
  readonly format: BookFormat;
  readonly size: number;
  readonly modifiedAt: string;
  readonly charOffset: number;
  readonly totalChars: number;
  readonly progressPercent: number;
  readonly currentChapter: string | null;
  readonly chapterIndex?: number;
  readonly totalChapters?: number;
  readonly chunksRead: number;
  readonly completed: boolean;
  readonly priority: boolean;
  readonly paused: boolean;
  readonly lastReadAt?: string;
  readonly lastNotePath?: string;
  readonly dossierPath?: string;
  readonly quotesPath?: string;
  readonly reviewWorkPath?: string;
  readonly runningSummary?: string;
  readonly charactersCount: number;
  readonly themesCount: number;
  readonly quotesCount: number;
}

/** 单次阅读完成后向档案合并的增量更新。 */
export interface BookDossierUpdateInput {
  readonly title?: string;
  readonly author?: string;
  readonly format?: BookFormat;
  readonly runningSummary?: string;
  readonly characters?: readonly BookCharacterNote[];
  readonly themes?: readonly string[];
  readonly openThreads?: readonly string[];
  readonly quote?: BookQuoteEntry;
  readonly chunksRead: number;
  readonly lastChapter?: string | null;
  readonly completed: boolean;
  readonly reviewWorkPath?: string;
  readonly updatedAt: string;
}

/** 判断值是否为合法 BookFormat。 */
export function isBookFormat(value: unknown): value is BookFormat {
  return value === "txt" || value === "md" || value === "epub";
}

/** 校验 BookReadingDossier 结构完整性。 */
export function isBookReadingDossier(
  value: unknown,
): value is BookReadingDossier {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== BOOK_DOSSIER_SCHEMA_VERSION) return false;
  if (typeof value.relativePath !== "string" || !value.relativePath) return false;
  if (typeof value.title !== "string") return false;
  if (value.author !== undefined && typeof value.author !== "string") return false;
  if (value.format !== undefined && !isBookFormat(value.format)) return false;
  if (typeof value.runningSummary !== "string") return false;
  if (!Array.isArray(value.characters) || !value.characters.every(isCharacterNote)) {
    return false;
  }
  if (
    !Array.isArray(value.themes) ||
    !value.themes.every((item) => typeof item === "string")
  ) {
    return false;
  }
  if (
    !Array.isArray(value.openThreads) ||
    !value.openThreads.every((item) => typeof item === "string")
  ) {
    return false;
  }
  if (
    !Array.isArray(value.favoriteQuotes) ||
    !value.favoriteQuotes.every(isQuoteEntry)
  ) {
    return false;
  }
  if (typeof value.chunksRead !== "number" || !Number.isFinite(value.chunksRead)) {
    return false;
  }
  if (value.lastChapter !== undefined && typeof value.lastChapter !== "string") {
    return false;
  }
  if (typeof value.completed !== "boolean") return false;
  if (
    value.reviewWorkPath !== undefined &&
    typeof value.reviewWorkPath !== "string"
  ) {
    return false;
  }
  return typeof value.updatedAt === "string";
}

/** 创建空文学记忆档案。 */
export function createEmptyBookDossier(input: {
  readonly relativePath: string;
  readonly title: string;
  readonly author?: string;
  readonly format?: BookFormat;
  readonly updatedAt: string;
}): BookReadingDossier {
  return {
    schemaVersion: BOOK_DOSSIER_SCHEMA_VERSION,
    relativePath: input.relativePath,
    title: input.title,
    ...(input.author ? { author: input.author } : {}),
    ...(input.format ? { format: input.format } : {}),
    runningSummary: "",
    characters: [],
    themes: [],
    openThreads: [],
    favoriteQuotes: [],
    chunksRead: 0,
    completed: false,
    updatedAt: input.updatedAt,
  };
}

/** 将本节阅读提取的新情报合并进文学记忆档案（去重 + 裁剪上限）。 */
export function mergeBookDossier(
  existing: BookReadingDossier | undefined,
  relativePath: string,
  fallbackTitle: string,
  update: BookDossierUpdateInput,
): BookReadingDossier {
  const base =
    existing ??
    createEmptyBookDossier({
      relativePath,
      title: update.title || fallbackTitle,
      ...(update.author ? { author: update.author } : {}),
      ...(update.format ? { format: update.format } : {}),
      updatedAt: update.updatedAt,
    });

  const nextTitle = (update.title ?? base.title).trim() || fallbackTitle;
  const nextAuthor = (update.author ?? base.author)?.trim();
  const nextFormat = update.format ?? base.format;

  const rawSummary = update.runningSummary?.trim();
  const nextSummary = rawSummary
    ? clipText(rawSummary, MAX_BOOK_RUNNING_SUMMARY_CHARS)
    : base.runningSummary;

  const nextCharacters = mergeCharacters(base.characters, update.characters ?? []);
  const nextThemes = mergeStringList(base.themes, update.themes ?? [], MAX_BOOK_THEMES, 40);
  const nextThreads = mergeStringList(
    base.openThreads,
    update.openThreads ?? [],
    MAX_BOOK_OPEN_THREADS,
    120,
  );
  const nextQuotes = update.quote
    ? mergeQuotes(base.favoriteQuotes, update.quote)
    : base.favoriteQuotes;

  const lastChapter =
    update.lastChapter === null
      ? undefined
      : (update.lastChapter ?? base.lastChapter)?.trim() || undefined;
  const reviewWorkPath = update.reviewWorkPath ?? base.reviewWorkPath;

  return {
    schemaVersion: BOOK_DOSSIER_SCHEMA_VERSION,
    relativePath,
    title: nextTitle,
    ...(nextAuthor ? { author: nextAuthor } : {}),
    ...(nextFormat ? { format: nextFormat } : {}),
    runningSummary: nextSummary,
    characters: nextCharacters,
    themes: nextThemes,
    openThreads: nextThreads,
    favoriteQuotes: nextQuotes,
    chunksRead: Math.max(base.chunksRead, update.chunksRead),
    ...(lastChapter ? { lastChapter } : {}),
    completed: base.completed || update.completed,
    ...(reviewWorkPath ? { reviewWorkPath } : {}),
    updatedAt: update.updatedAt,
  };
}

/** 计算整数阅读百分比（0..100）。 */
export function computeReadingPercent(
  charOffset: number,
  totalChars: number,
  completed: boolean,
): number {
  if (completed) return 100;
  if (!Number.isFinite(totalChars) || totalChars <= 0) return 0;
  const safeOffset = Math.max(0, Math.min(totalChars, charOffset));
  return Math.min(99, Math.max(0, Math.round((safeOffset / totalChars) * 100)));
}

/** 生成用于稳定文件名的安全 slug。 */
export function slugifyBookTitle(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return cleaned.slice(0, 32) || "book";
}

/** 将文学记忆档案渲染为供人类查阅的 Markdown 文档（`Notes/book-dossier-<slug>.md`）。 */
export function renderBookDossierMarkdown(
  dossier: BookReadingDossier,
  progress: ReadingProgressEntry,
): string {
  const percent = computeReadingPercent(
    progress.charOffset,
    progress.totalChars,
    progress.completed,
  );
  const lines: string[] = [
    `# 文学阅读档案：《${dossier.title}》`,
    "",
    ...(dossier.author ? [`- 作者：${dossier.author}`] : []),
    `- 原书路径：${dossier.relativePath}`,
    `- 格式：${(dossier.format ?? progress.format ?? "txt").toUpperCase()}`,
    `- 阅读进度：${percent}%（${progress.charOffset} / ${progress.totalChars} 字，已读 ${dossier.chunksRead} 节${progress.completed ? "，已读完" : ""}）`,
    ...(dossier.lastChapter ? [`- 最近章节：${dossier.lastChapter}`] : []),
    ...(dossier.reviewWorkPath ? [`- 整书书评：${dossier.reviewWorkPath}`] : []),
    `- 更新时间：${dossier.updatedAt}`,
    "",
    "## 前情提要（仅截至已读部分）",
    dossier.runningSummary || "刚刚开始阅读，尚未形成完整前情提要。",
    "",
  ];

  if (dossier.characters.length > 0) {
    lines.push("## 已出场人物与印象");
    for (const character of dossier.characters) {
      lines.push(`- **${character.name}**：${character.note}`);
    }
    lines.push("");
  }

  if (dossier.themes.length > 0) {
    lines.push("## 主题与意象");
    for (const theme of dossier.themes) {
      lines.push(`- ${theme}`);
    }
    lines.push("");
  }

  if (dossier.openThreads.length > 0) {
    lines.push("## 尚未揭晓的线索 / 疑问");
    for (const thread of dossier.openThreads) {
      lines.push(`- ${thread}`);
    }
    lines.push("");
  }

  if (dossier.favoriteQuotes.length > 0) {
    lines.push("## 精选摘录");
    for (const item of dossier.favoriteQuotes.slice(-10)) {
      const chap = item.chapter ? `（${item.chapter}）` : "";
      lines.push(`> ${item.quote}`);
      lines.push(`> — ${chap}${item.reflection ? ` 批注：${item.reflection}` : ""}`);
      lines.push("");
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

/** 将单条摘录渲染为追加到 `Collection/quotes-<slug>.md` 的 Markdown 块。 */
export function renderBookQuoteMarkdown(
  entry: BookQuoteEntry,
  title: string,
  isFirstEntry: boolean,
): string {
  const header = isFirstEntry ? [`# 《${title}》原文摘录`, ""] : [];
  const metaParts = [entry.recordedAt.slice(0, 10)];
  if (entry.chapter) metaParts.push(entry.chapter);
  const lines = [
    ...header,
    `> ${entry.quote}`,
    "",
    `- 出处：${metaParts.join(" · ")}`,
    ...(entry.reflection ? [`- 随感：${entry.reflection}`] : []),
  ];
  return lines.join("\n");
}

/** 当预算或门禁不允许调用模型写书评时，基于真实已读档案生成纯本地整书回顾。 */
export function renderBookReviewFallbackMarkdown(
  dossier: BookReadingDossier,
  progress: ReadingProgressEntry,
): string {
  const lines: string[] = [
    `# 读完记录：《${dossier.title}》`,
    "",
    ...(dossier.author ? [`- 作者：${dossier.author}`] : []),
    `- 原书路径：${dossier.relativePath}`,
    `- 完成时间：${dossier.updatedAt}`,
    `- 总计阅读：${progress.totalChars} 字，共 ${dossier.chunksRead} 节`,
    "- 说明：当前未调用模型撰写长评，以下内容完全汇总自本地已读档案与摘录。",
    "",
    "## 全书前情回顾",
    dossier.runningSummary || "已完成全部文本阅读，但尚无文字摘要。",
    "",
  ];
  if (dossier.characters.length > 0) {
    lines.push("## 记住的人物");
    for (const character of dossier.characters) {
      lines.push(`- **${character.name}**：${character.note}`);
    }
    lines.push("");
  }
  if (dossier.themes.length > 0) {
    lines.push("## 留下的主题印象");
    lines.push(dossier.themes.map((t) => `- ${t}`).join("\n"));
    lines.push("");
  }
  if (dossier.favoriteQuotes.length > 0) {
    lines.push("## 最打动我的句子");
    for (const item of dossier.favoriteQuotes.slice(-5)) {
      lines.push(`> ${item.quote}`);
      if (item.reflection) lines.push(`> 批注：${item.reflection}`);
      lines.push("");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** 格式化为注入下一次阅读提示词的紧凑「前情记忆档案」（严限长度）。 */
export function formatBookDossierForPrompt(
  dossier: BookReadingDossier,
): string {
  const lines: string[] = [];
  if (dossier.runningSummary) {
    lines.push(`前情提要：${dossier.runningSummary}`);
  }
  if (dossier.characters.length > 0) {
    const chars = dossier.characters
      .slice(0, 12)
      .map((item) => `${item.name}（${item.note}）`)
      .join("；");
    lines.push(`已出场人物：${chars}`);
  }
  if (dossier.themes.length > 0) {
    lines.push(`已察觉主题：${dossier.themes.slice(0, 8).join("、")}`);
  }
  if (dossier.openThreads.length > 0) {
    lines.push(`待解伏笔/疑问：${dossier.openThreads.slice(-5).join("；")}`);
  }
  return clipText(lines.join("\n"), MAX_BOOK_PROMPT_DOSSIER_CHARS);
}

function mergeCharacters(
  existing: readonly BookCharacterNote[],
  incoming: readonly BookCharacterNote[],
): readonly BookCharacterNote[] {
  const map = new Map<string, BookCharacterNote>();
  const order: string[] = [];

  for (const item of existing) {
    const name = item.name.trim();
    if (!name) continue;
    const key = normalizeKey(name);
    if (!map.has(key)) order.push(key);
    map.set(key, { name: clipText(name, 24), note: clipText(item.note.trim(), 80) });
  }

  for (const item of incoming) {
    const name = item.name.trim();
    const note = item.note.trim();
    if (!name || !note) continue;
    const key = normalizeKey(name);
    if (!map.has(key)) order.push(key);
    const prev = map.get(key);
    const mergedNote =
      prev && prev.note && !note.includes(prev.note) && note.length < 40
        ? clipText(`${prev.note}；${note}`, 80)
        : clipText(note, 80);
    map.set(key, { name: clipText(prev?.name ?? name, 24), note: mergedNote });
  }

  const keptKeys = order.slice(-MAX_BOOK_CHARACTERS);
  return keptKeys.map((key) => map.get(key)!);
}

function mergeStringList(
  existing: readonly string[],
  incoming: readonly string[],
  limit: number,
  maxItemChars: number,
): readonly string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...existing, ...incoming]) {
    const cleaned = raw.trim();
    if (!cleaned) continue;
    const key = normalizeKey(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clipText(cleaned, maxItemChars));
  }
  return result.slice(-limit);
}

function mergeQuotes(
  existing: readonly BookQuoteEntry[],
  incoming: BookQuoteEntry,
): readonly BookQuoteEntry[] {
  const cleanedQuote = clipText(incoming.quote.trim(), 240);
  if (!cleanedQuote) return existing;
  const key = normalizeKey(cleanedQuote);
  if (existing.some((item) => normalizeKey(item.quote) === key)) {
    return existing;
  }
  const normalized: BookQuoteEntry = {
    quote: cleanedQuote,
    ...(incoming.chapter?.trim() ? { chapter: clipText(incoming.chapter.trim(), 60) } : {}),
    reflection: clipText(incoming.reflection.trim(), 160),
    recordedAt: incoming.recordedAt,
  };
  return [...existing, normalized].slice(-MAX_BOOK_QUOTES);
}

function normalizeKey(text: string): string {
  return text.replace(/\s+/gu, "").toLowerCase();
}

function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCharacterNote(value: unknown): value is BookCharacterNote {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    typeof value.note === "string"
  );
}

function isQuoteEntry(value: unknown): value is BookQuoteEntry {
  return (
    isRecord(value) &&
    typeof value.quote === "string" &&
    (value.chapter === undefined || typeof value.chapter === "string") &&
    typeof value.reflection === "string" &&
    typeof value.recordedAt === "string"
  );
}
