import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { WEB_EXPLORER_ERROR_CODES, WebExplorerError } from "../errors.ts";
import type { ExtractedLink } from "../types.ts";
import { extractLinksFromDocument } from "./link-extractor.ts";
import type { DocumentLike } from "./link-extractor.ts";

export const DEFAULT_MAX_TEXT_CHARS = 16_000;
const EXCERPT_MAX_CHARS = 240;

export interface ParsedPageContent {
  readonly title: string;
  readonly byline: string | null;
  readonly publishedAt: string | null;
  readonly siteName: string | null;
  readonly language: string | null;
  readonly excerpt: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly markdown: string;
  readonly links: readonly ExtractedLink[];
}

interface DomNodeLike {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly textContent: string | null;
  readonly childNodes: Iterable<DomNodeLike>;
}

interface DomElementLike extends DomNodeLike {
  readonly tagName: string;
  readonly parentElement?: DomElementLike | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): DomElementLike | null;
  querySelectorAll(selector: string): Iterable<DomElementLike>;
  setAttribute(name: string, value: string): void;
  remove(): void;
}

interface FallbackMetadata {
  readonly title: string;
  readonly byline: string | null;
  readonly publishedAt: string | null;
  readonly siteName: string | null;
  readonly language: string | null;
  readonly description: string;
}

const IGNORED_TAGS = new Set<string>([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  "object",
  "embed",
]);

const BLOCK_TAGS = new Set<string>([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "ul",
]);

const TABLE_STRUCTURAL_TAGS = new Set<string>([
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
]);

const INVISIBLE_CHARS_REGEX = /[\u200b-\u200d\ufeff]/gu;
const ANCHOR_SYMBOL_ONLY_REGEX = /^[#¶§🔗]*$/u;
const CLASS_LANG_REGEX = /(?:^|\s)(?:language|lang)-([a-zA-Z0-9_+-]+)/u;
const PLAIN_LANG_ATTR_REGEX = /^[a-zA-Z0-9_+-]+$/u;
const SKIP_LINK_SCHEMES_REGEX = /^(?:javascript|mailto|tel|data|blob|file|vbscript):/iu;
const TITLE_SEPARATORS = [" | ", " - ", " — ", " · "] as const;

/** 校验正文字符上限参数。 */
function resolveMaxChars(maxChars: number | undefined): number {
  const value = maxChars ?? DEFAULT_MAX_TEXT_CHARS;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      "maxChars 必须是大于 0 的整数",
      { details: { maxChars } },
    );
  }
  return value;
}

/**
 * 按不破坏 UTF-16 代理对的方式安全截断字符串。
 */
export function truncateCodePointSafe(
  text: string,
  maxChars: number,
): { readonly value: string; readonly truncated: boolean } {
  if (text.length <= maxChars) {
    return { value: text, truncated: false };
  }
  let end = maxChars;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    // 高代理项落在边界时回退 1 位，避免产生孤立代理字符。
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return { value: text.slice(0, end).trimEnd(), truncated: true };
}

/** 去除常见零宽不可见字符（不应用于 <pre> 代码文本）。 */
function stripInvisibleChars(value: string): string {
  return value.replace(INVISIBLE_CHARS_REGEX, "");
}

function collapseSpaces(value: string): string {
  return stripInvisibleChars(value).replace(/\s+/gu, " ").trim();
}

/** 规范化多行换行并清理行尾空白，同时保留代码缩进与嵌套列表缩进。 */
function normalizeMultiNewlines(value: string): string {
  return value
    .replace(/\r\n?/gu, "\n")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/** 清理 <pre> 代码块首尾纯空行与换行，完整保留每行缩进。 */
function cleanPreCodeText(raw: string): string {
  return raw
    .replace(/\r\n?/gu, "\n")
    .replace(/^(?:[ \t]*\n)+/u, "")
    .replace(/\n+$/u, "");
}

/** 计算不与代码正文冲突的 Markdown 围栏（至少 3 个反引号）。 */
function buildCodeFence(codeText: string): string {
  let maxRun = 0;
  for (const match of codeText.matchAll(/`+/gu)) {
    if (match[0].length > maxRun) {
      maxRun = match[0].length;
    }
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

/** 从 class 属性提取 language-* / lang-* 语言标识。 */
function extractLanguageFromClass(value: string | null): string {
  if (!value) {
    return "";
  }
  const match = CLASS_LANG_REGEX.exec(value);
  return match?.[1] ?? "";
}

/** 从 language / data-lang 等属性提取合法语言标识。 */
function extractLanguageFromAttr(value: string | null): string {
  const trimmed = value?.trim() ?? "";
  return PLAIN_LANG_ATTR_REGEX.test(trimmed) ? trimmed : "";
}

/** 按优先级检测代码块语言标记（code -> pre -> pre.parentElement）。 */
function detectCodeLanguage(codeEl: DomElementLike | null, preEl: DomElementLike): string {
  if (codeEl) {
    const fromCodeClass = extractLanguageFromClass(codeEl.getAttribute("class"));
    if (fromCodeClass) return fromCodeClass;
    const fromCodeLang = extractLanguageFromAttr(codeEl.getAttribute("language"));
    if (fromCodeLang) return fromCodeLang;
    const fromCodeDataLang = extractLanguageFromAttr(codeEl.getAttribute("data-lang"));
    if (fromCodeDataLang) return fromCodeDataLang;
  }
  const fromPreClass = extractLanguageFromClass(preEl.getAttribute("class"));
  if (fromPreClass) return fromPreClass;
  const fromPreDataLang = extractLanguageFromAttr(preEl.getAttribute("data-lang"));
  if (fromPreDataLang) return fromPreDataLang;
  const parent = preEl.parentElement ?? null;
  if (parent) {
    const fromParentClass = extractLanguageFromClass(parent.getAttribute("class"));
    if (fromParentClass) return fromParentClass;
  }
  return "";
}

/** 清理正文预处理中的非正文 UI 控件、代码块工具栏/语言角标及标题自链锚点。 */
function stripNonContentUiNodes(root: DomElementLike): void {
  // 在移除语言角标和进入 Readability 前，将外层容器的 language-* 透传到 <pre data-lang>。
  for (const pre of [...root.querySelectorAll("pre")]) {
    for (const toolbar of [...pre.querySelectorAll(".code-toolbar")]) {
      toolbar.remove();
    }
    const existingLang = detectCodeLanguage(null, pre);
    if (existingLang && !extractLanguageFromAttr(pre.getAttribute("data-lang"))) {
      pre.setAttribute("data-lang", existingLang);
    }
  }

  for (const div of [...root.querySelectorAll("div")]) {
    if (!extractLanguageFromClass(div.getAttribute("class"))) {
      continue;
    }
    const hasDirectPre = [...div.childNodes].some(
      (child) =>
        child.nodeType === 1 && (child as DomElementLike).tagName.toLowerCase() === "pre",
    );
    if (!hasDirectPre) {
      continue;
    }
    for (const child of [...div.childNodes]) {
      if (child.nodeType !== 1) {
        continue;
      }
      const childEl = child as DomElementLike;
      if (childEl.tagName.toLowerCase() !== "span") {
        continue;
      }
      const classes = (childEl.getAttribute("class") ?? "").split(/\s+/u);
      if (classes.includes("lang")) {
        childEl.remove();
      }
    }
  }

  for (const button of [...root.querySelectorAll("button")]) {
    button.remove();
  }

  for (const heading of [...root.querySelectorAll("h1, h2, h3, h4, h5, h6, dt")]) {
    for (const anchor of [...heading.querySelectorAll("a")]) {
      const href = (anchor.getAttribute("href") ?? "").trim();
      const className = (anchor.getAttribute("class") ?? "").toLowerCase();
      const isAnchorLink =
        href.startsWith("#") ||
        className.includes("header-anchor") ||
        className.includes("headerlink") ||
        className.includes("mark");
      if (!isAnchorLink) {
        continue;
      }
      const cleanedText = collapseSpaces(anchor.textContent ?? "");
      if (ANCHOR_SYMBOL_ONLY_REGEX.test(cleanedText)) {
        anchor.remove();
      }
    }
  }
}

function hasBlockChild(el: DomElementLike): boolean {
  for (const child of el.childNodes) {
    if (child.nodeType === 1 && BLOCK_TAGS.has((child as DomElementLike).tagName.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function resolveHttpHref(rawHref: string | null, baseUrl: string): string | null {
  const trimmed = rawHref?.trim() ?? "";
  if (trimmed.length === 0 || trimmed.startsWith("#") || SKIP_LINK_SCHEMES_REGEX.test(trimmed)) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

/** 从 DOM 中递归提取轻量 Markdown 与保留块级换行的纯文本。 */
function renderInlineMarkdown(
  node: DomNodeLike,
  baseUrl: string,
  stopAtTableStructure = false,
): string {
  if (node.nodeType === 3) {
    return stripInvisibleChars(node.textContent ?? "").replace(/\s+/gu, " ");
  }
  if (node.nodeType !== 1) {
    return "";
  }
  const el = node as DomElementLike;
  const tag = el.tagName.toLowerCase();
  if (IGNORED_TAGS.has(tag)) {
    return "";
  }
  if (stopAtTableStructure && TABLE_STRUCTURAL_TAGS.has(tag)) {
    return "";
  }
  if (tag === "br") {
    return "\n";
  }

  let inner = "";
  for (const child of el.childNodes) {
    inner += renderInlineMarkdown(child, baseUrl, stopAtTableStructure);
  }

  switch (tag) {
    case "strong":
    case "b": {
      const trimmed = inner.trim();
      return trimmed ? `**${trimmed}**` : "";
    }
    case "em":
    case "i": {
      const trimmed = inner.trim();
      return trimmed ? `*${trimmed}*` : "";
    }
    case "code": {
      const raw = (el.textContent ?? "").replace(/\n+/gu, " ");
      if (!raw) {
        return "";
      }
      const fence = raw.includes("`") ? "``" : "`";
      return `${fence}${raw}${fence}`;
    }
    case "a": {
      const href = resolveHttpHref(el.getAttribute("href"), baseUrl);
      const label = collapseSpaces(inner);
      if (!href) {
        return inner;
      }
      return label ? `[${label}](${href})` : href;
    }
    default:
      return inner;
  }
}

function renderListMarkdown(el: DomElementLike, baseUrl: string, ordered: boolean, depth: number): string {
  const indent = "  ".repeat(depth);
  const lines: string[] = [];
  let index = 1;

  for (const child of el.childNodes) {
    if (child.nodeType !== 1) {
      continue;
    }
    const childEl = child as DomElementLike;
    if (childEl.tagName.toLowerCase() !== "li") {
      continue;
    }

    const textParts: string[] = [];
    const nestedParts: string[] = [];
    for (const liChild of childEl.childNodes) {
      if (liChild.nodeType === 1) {
        const subTag = (liChild as DomElementLike).tagName.toLowerCase();
        if (subTag === "ul" || subTag === "ol") {
          nestedParts.push(renderListMarkdown(liChild as DomElementLike, baseUrl, subTag === "ol", depth + 1));
          continue;
        }
      }
      textParts.push(renderInlineMarkdown(liChild, baseUrl));
    }

    const marker = ordered ? `${index}.` : "-";
    index += 1;
    const itemText = collapseSpaces(textParts.join(""));
    if (itemText.length > 0) {
      lines.push(`${indent}${marker} ${itemText}`);
    }
    for (const nested of nestedParts) {
      if (nested.length > 0) {
        lines.push(nested);
      }
    }
  }

  return lines.join("\n");
}

function renderTableCellMarkdown(cellEl: DomElementLike, baseUrl: string): string {
  let inner = "";
  for (const child of cellEl.childNodes) {
    inner += renderInlineMarkdown(child, baseUrl, true);
  }
  return collapseSpaces(inner).replace(/\|/gu, "\\|");
}

function renderTableMarkdown(el: DomElementLike, baseUrl: string): string {
  const rows: string[][] = [];
  for (const tr of el.querySelectorAll("tr")) {
    const cells: string[] = [];
    for (const child of tr.childNodes) {
      if (child.nodeType !== 1) {
        continue;
      }
      const cellEl = child as DomElementLike;
      const cellTag = cellEl.tagName.toLowerCase();
      if (cellTag === "th" || cellTag === "td") {
        cells.push(renderTableCellMarkdown(cellEl, baseUrl));
      }
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  if (rows.length === 0) {
    return "";
  }
  const firstRow = rows[0] ?? [];
  const headerLine = `| ${firstRow.join(" | ")} |`;
  const sepLine = `| ${firstRow.map(() => "---").join(" | ")} |`;
  const bodyLines = rows.slice(1).map((r) => `| ${r.join(" | ")} |`);
  return [headerLine, sepLine, ...bodyLines].join("\n");
}

function renderBlockMarkdown(node: DomNodeLike, baseUrl: string): string {
  if (node.nodeType === 3) {
    return collapseSpaces(node.textContent ?? "");
  }
  if (node.nodeType !== 1) {
    return "";
  }
  const el = node as DomElementLike;
  const tag = el.tagName.toLowerCase();
  if (IGNORED_TAGS.has(tag)) {
    return "";
  }

  if (/^h[1-6]$/u.test(tag)) {
    const level = Number(tag.slice(1));
    const heading = collapseSpaces(renderInlineMarkdown(el, baseUrl));
    return heading ? `${"#".repeat(level)} ${heading}\n\n` : "";
  }
  if (tag === "p") {
    const paragraph = renderInlineMarkdown(el, baseUrl).replace(/[ \t]+/gu, " ").trim();
    return paragraph ? `${paragraph}\n\n` : "";
  }
  if (tag === "summary" || tag === "dt" || tag === "figcaption") {
    if (!hasBlockChild(el)) {
      const inline = renderInlineMarkdown(el, baseUrl).replace(/[ \t]+/gu, " ").trim();
      return inline ? `${inline}\n\n` : "";
    }
    const inner = renderChildrenMarkdown(el, baseUrl);
    return inner ? `${inner.replace(/\n+$/u, "")}\n\n` : "";
  }
  if (tag === "hr") {
    return "---\n\n";
  }
  if (tag === "br") {
    return "\n";
  }
  if (tag === "pre") {
    const codeEls = [...el.querySelectorAll("code")];
    if (codeEls.length > 0) {
      const blocks: string[] = [];
      for (const codeEl of codeEls) {
        const codeText = cleanPreCodeText(codeEl.textContent ?? "");
        if (!codeText) {
          continue;
        }
        const lang = detectCodeLanguage(codeEl, el);
        const fence = buildCodeFence(codeText);
        blocks.push(`${fence}${lang}\n${codeText}\n${fence}`);
      }
      return blocks.length > 0 ? `${blocks.join("\n\n")}\n\n` : "";
    }
    const codeText = cleanPreCodeText(el.textContent ?? "");
    if (!codeText) {
      return "";
    }
    const lang = detectCodeLanguage(null, el);
    const fence = buildCodeFence(codeText);
    return `${fence}${lang}\n${codeText}\n${fence}\n\n`;
  }
  if (tag === "ul" || tag === "ol") {
    const listMd = renderListMarkdown(el, baseUrl, tag === "ol", 0);
    return listMd ? `${listMd}\n\n` : "";
  }
  if (tag === "blockquote") {
    const inner = normalizeMultiNewlines(renderChildrenMarkdown(el, baseUrl));
    if (!inner) {
      return "";
    }
    const quoted = inner
      .split("\n")
      .map((line) => (line.length > 0 ? `> ${line}` : ">"))
      .join("\n");
    return `${quoted}\n\n`;
  }
  if (tag === "table") {
    const tableMd = renderTableMarkdown(el, baseUrl);
    return tableMd ? `${tableMd}\n\n` : "";
  }

  const childrenMd = renderChildrenMarkdown(el, baseUrl);
  if (!childrenMd) {
    return "";
  }
  if (BLOCK_TAGS.has(tag)) {
    return `${childrenMd.replace(/\n+$/u, "")}\n\n`;
  }
  return childrenMd;
}

function renderChildrenMarkdown(el: DomElementLike, baseUrl: string): string {
  const parts: string[] = [];
  let inlineBuffer = "";

  const flushInline = () => {
    const cleaned = inlineBuffer
      .replace(/[ \t]+\n/gu, "\n")
      .replace(/\n[ \t]+/gu, "\n")
      .replace(/[ \t]{2,}/gu, " ")
      .trim();
    if (cleaned.length > 0) {
      parts.push(`${cleaned}\n\n`);
    }
    inlineBuffer = "";
  };

  for (const child of el.childNodes) {
    if (child.nodeType === 1 && BLOCK_TAGS.has((child as DomElementLike).tagName.toLowerCase())) {
      flushInline();
      const chunk = renderBlockMarkdown(child, baseUrl);
      if (chunk.length > 0) {
        parts.push(chunk);
      }
      continue;
    }
    inlineBuffer += renderInlineMarkdown(child, baseUrl);
  }
  flushInline();
  return parts.join("");
}

/** 渲染纯文本行内内容（可选遇到表格结构标签立即跳过，防表头吞并）。 */
function renderInlineText(node: DomNodeLike, stopAtTableStructure = false): string {
  if (node.nodeType === 3) {
    return stripInvisibleChars(node.textContent ?? "").replace(/\s+/gu, " ");
  }
  if (node.nodeType !== 1) {
    return "";
  }
  const el = node as DomElementLike;
  const tag = el.tagName.toLowerCase();
  if (IGNORED_TAGS.has(tag)) {
    return "";
  }
  if (stopAtTableStructure && TABLE_STRUCTURAL_TAGS.has(tag)) {
    return "";
  }
  if (tag === "br") {
    return "\n";
  }
  let inner = "";
  for (const child of el.childNodes) {
    inner += renderInlineText(child, stopAtTableStructure);
  }
  return inner;
}

/** 渲染保留有序编号与嵌套缩进的纯文本列表。 */
function renderListText(el: DomElementLike, ordered: boolean, depth: number): string {
  const indent = "  ".repeat(depth);
  const lines: string[] = [];
  let index = 1;

  for (const child of el.childNodes) {
    if (child.nodeType !== 1) {
      continue;
    }
    const childEl = child as DomElementLike;
    if (childEl.tagName.toLowerCase() !== "li") {
      continue;
    }

    const textParts: string[] = [];
    const nestedParts: string[] = [];
    for (const liChild of childEl.childNodes) {
      if (liChild.nodeType === 1) {
        const subTag = (liChild as DomElementLike).tagName.toLowerCase();
        if (subTag === "ul" || subTag === "ol") {
          nestedParts.push(renderListText(liChild as DomElementLike, subTag === "ol", depth + 1));
          continue;
        }
      }
      textParts.push(renderBlockText(liChild));
    }

    const marker = ordered ? `${index}.` : "-";
    index += 1;
    const itemText = collapseSpaces(textParts.join(""));
    if (itemText.length > 0) {
      lines.push(`${indent}${marker} ${itemText}`);
    }
    for (const nested of nestedParts) {
      if (nested.length > 0) {
        lines.push(nested);
      }
    }
  }

  return lines.join("\n");
}

/** 提取单个 <tr> 中直接 <th>/<td> 单元格的纯文本行。 */
function renderTableRowText(tr: DomElementLike): string | null {
  const cells: string[] = [];
  for (const child of tr.childNodes) {
    if (child.nodeType !== 1) {
      continue;
    }
    const cellEl = child as DomElementLike;
    const cellTag = cellEl.tagName.toLowerCase();
    if (cellTag === "th" || cellTag === "td") {
      let cellText = "";
      for (const grandChild of cellEl.childNodes) {
        cellText += renderInlineText(grandChild, true);
      }
      cells.push(collapseSpaces(cellText));
    }
  }
  return cells.length > 0 ? cells.join(" | ") : null;
}

/** 渲染保留段落/标题/列表编号与缩进/代码缩进的干净纯文本。 */
function renderBlockText(node: DomNodeLike): string {
  if (node.nodeType === 3) {
    return stripInvisibleChars(node.textContent ?? "").replace(/\s+/gu, " ");
  }
  if (node.nodeType !== 1) {
    return "";
  }
  const el = node as DomElementLike;
  const tag = el.tagName.toLowerCase();
  if (IGNORED_TAGS.has(tag)) {
    return "";
  }
  if (tag === "br") {
    return "\n";
  }
  if (tag === "pre") {
    const codeEls = [...el.querySelectorAll("code")];
    if (codeEls.length > 0) {
      const blocks: string[] = [];
      for (const codeEl of codeEls) {
        const codeText = cleanPreCodeText(codeEl.textContent ?? "");
        if (codeText) {
          blocks.push(codeText);
        }
      }
      return blocks.length > 0 ? `\n\n${blocks.join("\n\n")}\n\n` : "";
    }
    const codeText = cleanPreCodeText(el.textContent ?? "");
    return codeText ? `\n\n${codeText}\n\n` : "";
  }
  if (tag === "ul" || tag === "ol") {
    const listText = renderListText(el, tag === "ol", 0);
    return listText ? `\n\n${listText}\n\n` : "";
  }
  if (tag === "li") {
    let inner = "";
    for (const child of el.childNodes) {
      inner += renderBlockText(child);
    }
    const cleaned = collapseSpaces(inner);
    return cleaned ? `\n- ${cleaned}` : "";
  }
  if (tag === "table") {
    const rows: string[] = [];
    for (const tr of el.querySelectorAll("tr")) {
      const rowText = renderTableRowText(tr);
      if (rowText !== null) {
        rows.push(rowText);
      }
    }
    return rows.length > 0 ? `\n\n${rows.join("\n")}\n\n` : "";
  }
  if (tag === "tr") {
    const rowText = renderTableRowText(el);
    return rowText !== null ? `\n${rowText}` : "";
  }

  let inner = "";
  for (const child of el.childNodes) {
    inner += renderBlockText(child);
  }
  if (
    /^h[1-6]$/u.test(tag) ||
    tag === "p" ||
    tag === "div" ||
    tag === "section" ||
    tag === "article" ||
    tag === "main" ||
    tag === "blockquote" ||
    tag === "summary" ||
    tag === "dl" ||
    tag === "dt" ||
    tag === "dd" ||
    tag === "details" ||
    tag === "figcaption" ||
    tag === "figure"
  ) {
    const cleaned = inner.replace(/[ \t]+\n/gu, "\n").trim();
    return cleaned ? `\n\n${cleaned}\n\n` : "";
  }
  return inner;
}

/** 读取 meta 标签 content 值。 */
function getMetaContent(doc: DomElementLike, selector: string): string | null {
  const el = doc.querySelector(selector);
  const content = el?.getAttribute("content");
  if (!content) {
    return null;
  }
  const cleaned = collapseSpaces(content);
  return cleaned.length > 0 ? cleaned : null;
}

/** 从 JSON-LD 中提取文章级元数据字段。 */
function extractJsonLdMetadata(doc: DomElementLike): {
  headline?: string;
  author?: string;
  publishedAt?: string;
  publisher?: string;
  description?: string;
} {
  const out: {
    headline?: string;
    author?: string;
    publishedAt?: string;
    publisher?: string;
    description?: string;
  } = {};

  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item);
      }
      return;
    }
    if (typeof node !== "object" || node === null) {
      return;
    }
    const record = node as Record<string, unknown>;
    if (record["@graph"] !== undefined) {
      visit(record["@graph"]);
    }
    if (!out.headline && typeof record["headline"] === "string") {
      out.headline = collapseSpaces(record["headline"]);
    }
    if (!out.description && typeof record["description"] === "string") {
      out.description = collapseSpaces(record["description"]);
    }
    if (!out.publishedAt && typeof record["datePublished"] === "string") {
      out.publishedAt = record["datePublished"].trim();
    }
    if (!out.author && record["author"] !== undefined) {
      const authorVal = record["author"];
      if (typeof authorVal === "string") {
        out.author = collapseSpaces(authorVal);
      } else if (Array.isArray(authorVal)) {
        const names = authorVal
          .map((item) => {
            if (typeof item === "string") return collapseSpaces(item);
            if (typeof item === "object" && item !== null && typeof (item as Record<string, unknown>)["name"] === "string") {
              return collapseSpaces((item as Record<string, unknown>)["name"] as string);
            }
            return "";
          })
          .filter((name) => name.length > 0);
        if (names.length > 0) {
          out.author = names.join(", ");
        }
      } else if (typeof authorVal === "object" && authorVal !== null) {
        const name = (authorVal as Record<string, unknown>)["name"];
        if (typeof name === "string") {
          out.author = collapseSpaces(name);
        }
      }
    }
    if (!out.publisher && record["publisher"] !== undefined) {
      const pub = record["publisher"];
      if (typeof pub === "string") {
        out.publisher = collapseSpaces(pub);
      } else if (typeof pub === "object" && pub !== null) {
        const name = (pub as Record<string, unknown>)["name"];
        if (typeof name === "string") {
          out.publisher = collapseSpaces(name);
        }
      }
    }
  };

  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    const raw = script.textContent?.trim();
    if (!raw) {
      continue;
    }
    try {
      visit(JSON.parse(raw));
    } catch {
      // 忽略无效 JSON-LD。
    }
  }
  return out;
}

/** 从未修改的原始文档提取兜底元数据。 */
function extractFallbackMetadata(doc: DomElementLike): FallbackMetadata {
  const jsonLd = extractJsonLdMetadata(doc);
  const titleEl = doc.querySelector("title");
  const h1El = doc.querySelector("h1");
  const title =
    getMetaContent(doc, 'meta[property="og:title"]') ??
    getMetaContent(doc, 'meta[name="twitter:title"]') ??
    jsonLd.headline ??
    collapseSpaces(titleEl?.textContent ?? "") ??
    collapseSpaces(h1El?.textContent ?? "");

  const finalTitle = title.length > 0 ? title : collapseSpaces(h1El?.textContent ?? "");

  const byline =
    getMetaContent(doc, 'meta[name="author"]') ??
    getMetaContent(doc, 'meta[property="article:author"]') ??
    jsonLd.author ??
    null;

  const timeEl = doc.querySelector("time[datetime]");
  const publishedAt =
    getMetaContent(doc, 'meta[property="article:published_time"]') ??
    getMetaContent(doc, 'meta[name="pubdate"]') ??
    getMetaContent(doc, 'meta[name="publish-date"]') ??
    jsonLd.publishedAt ??
    (timeEl?.getAttribute("datetime")?.trim() || null);

  const siteName =
    getMetaContent(doc, 'meta[property="og:site_name"]') ??
    jsonLd.publisher ??
    null;

  const htmlEl = doc.querySelector("html");
  const langAttr = htmlEl?.getAttribute("lang")?.trim();
  const language = langAttr && langAttr.length > 0 ? langAttr : null;

  const description =
    getMetaContent(doc, 'meta[property="og:description"]') ??
    getMetaContent(doc, 'meta[name="description"]') ??
    jsonLd.description ??
    "";

  return {
    title: finalTitle,
    byline,
    publishedAt,
    siteName,
    language,
    description,
  };
}

/** Readability 失败或正文为空时的容器兜底清洗与提取。 */
function extractFallbackContent(html: string, finalUrl: string): {
  readonly markdown: string;
  readonly text: string;
} {
  const { document } = parseHTML(html);
  const docEl = document as unknown as DomElementLike;
  const preferredRoot = docEl.querySelector("main") ?? docEl.querySelector("article");
  const root = preferredRoot ?? docEl.querySelector("body") ?? docEl;

  const removeSelectors = preferredRoot
    ? ["script", "style", "noscript", "template", "svg", "iframe"]
    : ["script", "style", "noscript", "template", "svg", "iframe", "nav", "footer", "aside", "header"];

  for (const selector of removeSelectors) {
    for (const node of [...root.querySelectorAll(selector)]) {
      node.remove();
    }
  }
  stripNonContentUiNodes(root);

  return {
    markdown: normalizeMultiNewlines(renderBlockMarkdown(root, finalUrl)),
    text: normalizeMultiNewlines(renderBlockText(root)),
  };
}

/** 生成简洁摘要（优先现有摘要，否则截取正文前 240 字符）。 */
function buildExcerpt(candidates: readonly (string | null | undefined)[], fallbackText: string): string {
  for (const candidate of candidates) {
    const cleaned = collapseSpaces(candidate ?? "");
    if (cleaned.length > 0) {
      return truncateCodePointSafe(cleaned, EXCERPT_MAX_CHARS).value;
    }
  }
  return truncateCodePointSafe(collapseSpaces(fallbackText), EXCERPT_MAX_CHARS).value;
}

/**
 * 从 HTML 文档中抽取结构化元信息、干净正文、轻量 Markdown 与规范化链接。
 */
export function extractHtmlPage(
  html: string,
  finalUrl: string,
  options?: { readonly maxChars?: number },
): ParsedPageContent {
  const maxChars = resolveMaxChars(options?.maxChars);

  // 必须先在未修改的 DOM 上抽取链接与兜底元数据（Readability 会原地变更 DOM）。
  const sourceParsed = parseHTML(html);
  const sourceDoc = sourceParsed.document as unknown as DocumentLike & DomElementLike;
  const links = extractLinksFromDocument(sourceDoc, finalUrl);
  const meta = extractFallbackMetadata(sourceDoc);

  let article: ReturnType<Readability<string>["parse"]> = null;
  try {
    const readabilityParsed = parseHTML(html);
    const readabilityDoc = readabilityParsed.document as unknown as DomElementLike;
    // 在极简页面上 Readability 偶尔保留无链接的 <nav>，提前剥离导航与非正文噪声节点（保留 JSON-LD 供元数据识别）。
    for (const selector of ["nav", "style", "noscript", "template", "svg", "iframe"]) {
      for (const node of [...readabilityDoc.querySelectorAll(selector)]) {
        node.remove();
      }
    }
    stripNonContentUiNodes(readabilityDoc);
    const reader = new Readability(readabilityParsed.document as unknown as Document, {
      // 保留 code 的 language-* 类名及 data-lang 属性以便生成带语言标记的 Markdown 代码围栏。
      keepClasses: true,
    });
    article = reader.parse();
  } catch {
    article = null;
  }

  let rawMarkdown = "";
  let rawText = "";
  if (article?.content) {
    const articleParsed = parseHTML(`<div id="__web_explorer_root">${article.content}</div>`);
    const rootEl = articleParsed.document.querySelector("#__web_explorer_root") as unknown as DomElementLike | null;
    if (rootEl) {
      rawMarkdown = normalizeMultiNewlines(renderChildrenMarkdown(rootEl, finalUrl));
      rawText = normalizeMultiNewlines(renderBlockText(rootEl));
    }
  }

  if (rawText.length === 0) {
    const fallback = extractFallbackContent(html, finalUrl);
    rawMarkdown = fallback.markdown;
    rawText = fallback.text;
  }

  const textTrunc = truncateCodePointSafe(rawText, maxChars);
  const mdTrunc = truncateCodePointSafe(rawMarkdown, maxChars);

  const rawDocTitle = collapseSpaces((sourceDoc as DomElementLike).querySelector("title")?.textContent ?? "");
  const byline = collapseSpaces(article?.byline ?? "") || meta.byline;
  const publishedAt = article?.publishedTime?.trim() || meta.publishedAt;
  const siteName = collapseSpaces(article?.siteName ?? "") || meta.siteName;
  let title = collapseSpaces(article?.title ?? "") || meta.title;
  if (title && rawDocTitle.length > title.length) {
    const isSuffixedSiteTitle = TITLE_SEPARATORS.some((sep) => {
      const suffix = `${sep}${title}`;
      return rawDocTitle.endsWith(suffix) && rawDocTitle.slice(0, -suffix.length).trim().length > 0;
    });
    const matchesSiteNameOnly = siteName !== null && title === siteName;
    if (isSuffixedSiteTitle || matchesSiteNameOnly) {
      title = rawDocTitle;
    }
  }
  const language = article?.lang?.trim() || meta.language;
  const excerpt = buildExcerpt([article?.excerpt, meta.description], textTrunc.value);

  return {
    title: stripInvisibleChars(title),
    byline: byline ? stripInvisibleChars(byline) : null,
    publishedAt: publishedAt || null,
    siteName: siteName ? stripInvisibleChars(siteName) : null,
    language: language || null,
    excerpt: stripInvisibleChars(excerpt),
    text: textTrunc.value,
    truncated: textTrunc.truncated || mdTrunc.truncated,
    markdown: mdTrunc.value,
    links,
  };
}

/**
 * 解析纯文本、Markdown 或 JSON 响应为与网页一致的结构化页面内容。
 */
export function extractPlainTextPage(
  body: string,
  contentType: string,
  options?: { readonly maxChars?: number },
): ParsedPageContent {
  const maxChars = resolveMaxChars(options?.maxChars);
  const lowerType = contentType.toLowerCase();

  let normalized = body.replace(/\r\n?/gu, "\n").trim();
  let markdown = normalized;

  if (lowerType.includes("json")) {
    try {
      const parsed: unknown = JSON.parse(body);
      normalized = JSON.stringify(parsed, null, 2);
      markdown = `\`\`\`json\n${normalized}\n\`\`\``;
    } catch {
      markdown = `\`\`\`json\n${normalized}\n\`\`\``;
    }
  } else if (!lowerType.includes("markdown")) {
    markdown = normalized;
  }

  const textTrunc = truncateCodePointSafe(normalized, maxChars);
  const mdTrunc = truncateCodePointSafe(markdown, maxChars);

  return {
    title: "",
    byline: null,
    publishedAt: null,
    siteName: null,
    language: null,
    excerpt: buildExcerpt([], textTrunc.value),
    text: textTrunc.value,
    truncated: textTrunc.truncated || mdTrunc.truncated,
    markdown: mdTrunc.value,
    links: [],
  };
}
