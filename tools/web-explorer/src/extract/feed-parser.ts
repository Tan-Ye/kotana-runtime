import { DOMParser, parseHTML } from "linkedom";
import { WEB_EXPLORER_ERROR_CODES, WebExplorerError } from "../errors.ts";
import type { FeedItem } from "../types.ts";

export interface ParsedFeed {
  readonly feedFormat: "rss" | "atom";
  readonly feedTitle: string;
  readonly siteUrl: string | null;
  readonly items: readonly FeedItem[];
}

interface XmlElementLike {
  readonly tagName: string;
  readonly textContent: string | null;
  readonly children: Iterable<XmlElementLike>;
  getAttribute(name: string): string | null;
}

/** 校验条目数量上限。 */
function validateLimit(limit: number | undefined): number | undefined {
  if (limit === undefined) {
    return undefined;
  }
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit <= 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      "limit 必须是大于 0 的整数",
      { details: { limit } },
    );
  }
  return limit;
}

/** 遍历直接子元素并按小写标签名匹配（规避 CSS 选择器对 dc:creator 等冒号标签的解析问题）。 */
function getDirectChild(parent: XmlElementLike, tagName: string): XmlElementLike | null {
  const target = tagName.toLowerCase();
  for (const child of parent.children) {
    if (child.tagName.toLowerCase() === target) {
      return child;
    }
  }
  return null;
}

function getDirectChildren(parent: XmlElementLike, tagName: string): XmlElementLike[] {
  const target = tagName.toLowerCase();
  const matched: XmlElementLike[] = [];
  for (const child of parent.children) {
    if (child.tagName.toLowerCase() === target) {
      matched.push(child);
    }
  }
  return matched;
}

function getDirectChildText(parent: XmlElementLike, tagNames: readonly string[]): string {
  for (const tagName of tagNames) {
    const child = getDirectChild(parent, tagName);
    if (child) {
      const value = (child.textContent ?? "").trim();
      if (value.length > 0) {
        return value;
      }
    }
  }
  return "";
}

/** 清洗 XML 节点中可能内嵌的 HTML 摘要。 */
function stripHtmlToText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (!trimmed.includes("<") && !trimmed.includes("&")) {
    return trimmed.replace(/\s+/gu, " ").trim();
  }
  const { document } = parseHTML(`<div>${trimmed}</div>`);
  const text = document.querySelector("div")?.textContent ?? trimmed;
  return text.replace(/\s+/gu, " ").trim();
}

/** 将相对链接解析为绝对 http/https URL。 */
function resolveFeedUrl(rawUrl: string, baseUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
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

/** 可解析的日期统一规范化为 ISO 8601 字符串，否则保留原始非空字符串。 */
function normalizeDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return new Date(timestamp).toISOString();
  }
  return trimmed;
}

/** 从 Atom `<link>` 列表优先选取 `rel="alternate"` 或无 `rel` 的链接。 */
function pickAtomLink(parent: XmlElementLike, baseUrl: string): string | null {
  const links = getDirectChildren(parent, "link");
  let fallbackHref: string | null = null;

  for (const link of links) {
    const hrefAttr = link.getAttribute("href")?.trim() || (link.textContent ?? "").trim();
    const resolved = resolveFeedUrl(hrefAttr, baseUrl);
    if (!resolved) {
      continue;
    }
    const rel = (link.getAttribute("rel") ?? "alternate").trim().toLowerCase();
    if (rel === "alternate" || rel === "") {
      return resolved;
    }
    if (rel !== "self" && rel !== "enclosure" && fallbackHref === null) {
      fallbackHref = resolved;
    }
  }
  return fallbackHref;
}

/** 解析 RSS 2.0 / RSS 1.0 订阅源。 */
function parseRssFeed(
  channelEl: XmlElementLike,
  itemElements: readonly XmlElementLike[],
  feedUrl: string,
  limit: number | undefined,
): ParsedFeed {
  const feedTitle = stripHtmlToText(getDirectChildText(channelEl, ["title"]));
  const rawSiteUrl = getDirectChildText(channelEl, ["link"]);
  const siteUrl = resolveFeedUrl(rawSiteUrl, feedUrl);

  const items: FeedItem[] = [];
  for (const item of itemElements) {
    const title = stripHtmlToText(getDirectChildText(item, ["title"]));
    const rawLink = getDirectChildText(item, ["link"]);
    const guidEl = getDirectChild(item, "guid");
    const guidText = (guidEl?.textContent ?? "").trim();
    const isPermaLink = (guidEl?.getAttribute("isPermaLink") ?? "true").trim().toLowerCase() !== "false";

    const url =
      resolveFeedUrl(rawLink, feedUrl) ??
      (isPermaLink ? resolveFeedUrl(guidText, feedUrl) : null) ??
      "";
    const id = guidText || url || title;

    const rawSummary = getDirectChildText(item, ["description", "content:encoded"]);
    const summary = stripHtmlToText(rawSummary);
    const authorText = stripHtmlToText(getDirectChildText(item, ["author", "dc:creator"]));
    const publishedAt = normalizeDate(getDirectChildText(item, ["pubDate", "dc:date"]));

    items.push({
      id,
      title,
      url,
      summary,
      author: authorText.length > 0 ? authorText : null,
      publishedAt,
    });
  }

  return {
    feedFormat: "rss",
    feedTitle,
    siteUrl,
    items: limit !== undefined ? items.slice(0, limit) : items,
  };
}

/** 解析 Atom 1.0 订阅源。 */
function parseAtomFeed(
  feedEl: XmlElementLike,
  feedUrl: string,
  limit: number | undefined,
): ParsedFeed {
  const feedTitle = stripHtmlToText(getDirectChildText(feedEl, ["title"]));
  const siteUrl = pickAtomLink(feedEl, feedUrl);

  const items: FeedItem[] = [];
  for (const entry of getDirectChildren(feedEl, "entry")) {
    const title = stripHtmlToText(getDirectChildText(entry, ["title"]));
    const url = pickAtomLink(entry, feedUrl) ?? "";
    const id = getDirectChildText(entry, ["id"]) || url || title;

    const rawSummary = getDirectChildText(entry, ["summary", "content"]);
    const summary = stripHtmlToText(rawSummary);

    const authorEl = getDirectChild(entry, "author");
    const authorName = authorEl
      ? stripHtmlToText(getDirectChildText(authorEl, ["name"]) || (authorEl.textContent ?? ""))
      : "";

    const publishedAt = normalizeDate(getDirectChildText(entry, ["published", "updated"]));

    items.push({
      id,
      title,
      url,
      summary,
      author: authorName.length > 0 ? authorName : null,
      publishedAt,
    });
  }

  return {
    feedFormat: "atom",
    feedTitle,
    siteUrl,
    items: limit !== undefined ? items.slice(0, limit) : items,
  };
}

/**
 * 解析 RSS 2.0 / RSS 1.0 或 Atom 1.0 XML 文本。
 */
export function parseFeedXml(
  xml: string,
  feedUrl: string,
  options?: { readonly limit?: number },
): ParsedFeed {
  const limit = validateLimit(options?.limit);
  if (typeof xml !== "string" || xml.trim().length === 0) {
    throw new WebExplorerError(WEB_EXPLORER_ERROR_CODES.PARSE_ERROR, "订阅源内容为空", {
      url: feedUrl,
    });
  }

  let doc: { readonly documentElement: XmlElementLike | null };
  try {
    doc = new DOMParser().parseFromString(xml, "text/xml") as unknown as {
      readonly documentElement: XmlElementLike | null;
    };
  } catch (error) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.PARSE_ERROR,
      `订阅源 XML 解析失败: ${error instanceof Error ? error.message : String(error)}`,
      { url: feedUrl, cause: error },
    );
  }

  const root = doc.documentElement;
  if (!root) {
    throw new WebExplorerError(WEB_EXPLORER_ERROR_CODES.PARSE_ERROR, "订阅源缺少 XML 根节点", {
      url: feedUrl,
    });
  }

  const rootTag = root.tagName.toLowerCase();
  if (rootTag === "rss") {
    const channel = getDirectChild(root, "channel");
    if (!channel) {
      throw new WebExplorerError(WEB_EXPLORER_ERROR_CODES.PARSE_ERROR, "RSS 文档缺少 <channel> 节点", {
        url: feedUrl,
      });
    }
    return parseRssFeed(channel, getDirectChildren(channel, "item"), feedUrl, limit);
  }

  if (rootTag === "rdf:rdf") {
    const channel = getDirectChild(root, "channel");
    if (!channel) {
      throw new WebExplorerError(WEB_EXPLORER_ERROR_CODES.PARSE_ERROR, "RSS 1.0 文档缺少 <channel> 节点", {
        url: feedUrl,
      });
    }
    const items = getDirectChildren(root, "item");
    return parseRssFeed(channel, items, feedUrl, limit);
  }

  if (rootTag === "feed") {
    return parseAtomFeed(root, feedUrl, limit);
  }

  throw new WebExplorerError(
    WEB_EXPLORER_ERROR_CODES.PARSE_ERROR,
    `无法识别的订阅源根标签: <${root.tagName}>（仅支持 RSS 2.0 / RSS 1.0 / Atom）`,
    { url: feedUrl, details: { rootTag } },
  );
}
