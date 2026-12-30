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
  getAttribute(name: string): string | null;
  querySelector(selector: string): DomElementLike | null;
  querySelectorAll(selector: string): Iterable<DomElementLike>;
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

const SKIP_LINK_SCHEMES_REGEX = /^(?:javascript|mailto|tel|data|blob|file|vbscript):/iu;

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

function collapseSpaces(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function normalizeMultiNewlines(value: string): string {
  return value
    .replace(/\r\n?/gu, "\n")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n[ \t]+/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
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
function renderInlineMarkdown(node: DomNodeLike, baseUrl: string): string {
  if (node.nodeType === 3) {
    return (node.textContent ?? "").replace(/\s+/gu, " ");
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

  let inner = "";
  for (const child of el.childNodes) {
    inner += renderInlineMarkdown(child, baseUrl);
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
        cells.push(collapseSpaces(renderInlineMarkdown(cellEl, baseUrl)).replace(/\|/gu, "\\|"));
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
  if (tag === "hr") {
    return "---\n\n";
  }
  if (tag === "br") {
    return "\n";
  }
  if (tag === "pre") {
    const codeEl = el.querySelector("code");
    const className = codeEl?.getAttribute("class") ?? "";
    const langMatch = /(?:language|lang)-([a-zA-Z0-9_+-]+)/u.exec(className);
    const lang = langMatch?.[1] ?? "";
    const codeText = (codeEl?.textContent ?? el.textContent ?? "").replace(/\r\n?/gu, "\n").replace(/\n+$/u, "");
    return codeText ? `\`\`\`${lang}\n${codeText}\n\`\`\`\n\n` : "";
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

  return renderChildrenMarkdown(el, baseUrl);
}

function renderChildrenMarkdown(el: DomElementLike, baseUrl: string): string {
  const parts: string[] = [];
  for (const child of el.childNodes) {
    const chunk = renderBlockMarkdown(child, baseUrl);
    if (chunk.length > 0) {
      parts.push(chunk);
    }
  }
  return parts.join("");
}

/** 渲染保留段落/标题/列表换行的干净纯文本。 */
function renderBlockText(node: DomNodeLike): string {
  if (node.nodeType === 3) {
    return (node.textContent ?? "").replace(/\s+/gu, " ");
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
    const codeText = (el.textContent ?? "").replace(/\r\n?/gu, "\n").trimEnd();
    return codeText ? `\n\n${codeText}\n\n` : "";
  }
  if (tag === "li") {
    let inner = "";
    for (const child of el.childNodes) {
      inner += renderBlockText(child);
    }
    const cleaned = inner.replace(/[ \t]+/gu, " ").trim();
    return cleaned ? `\n- ${cleaned}` : "";
  }
  if (tag === "tr") {
    const cells: string[] = [];
    for (const child of el.childNodes) {
      if (child.nodeType === 1) {
        const cellTag = (child as DomElementLike).tagName.toLowerCase();
        if (cellTag === "th" || cellTag === "td") {
          cells.push(collapseSpaces(renderBlockText(child)));
        }
      }
    }
    return cells.length > 0 ? `\n${cells.join(" | ")}` : "";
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
    tag === "blockquote" ||
    tag === "ul" ||
    tag === "ol" ||
    tag === "table"
  ) {
    const cleaned = inner.replace(/[ \t]+\n/gu, "\n").replace(/\n[ \t]+/gu, "\n").trim();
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
    const reader = new Readability(readabilityParsed.document as unknown as Document, {
      // 保留 code 的 language-* 类名以便生成带语言标记的 Markdown 代码围栏。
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

  const title = collapseSpaces(article?.title ?? "") || meta.title;
  const byline = collapseSpaces(article?.byline ?? "") || meta.byline;
  const publishedAt = article?.publishedTime?.trim() || meta.publishedAt;
  const siteName = collapseSpaces(article?.siteName ?? "") || meta.siteName;
  const language = article?.lang?.trim() || meta.language;
  const excerpt = buildExcerpt([article?.excerpt, meta.description], textTrunc.value);

  return {
    title,
    byline: byline || null,
    publishedAt: publishedAt || null,
    siteName: siteName || null,
    language: language || null,
    excerpt,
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
