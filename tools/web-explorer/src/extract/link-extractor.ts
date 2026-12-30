import { parseHTML } from "linkedom";
import type { ExtractedLink } from "../types.ts";

/** 链接提取所需的最小元素接口，兼容 linkedom 与标准 DOM。 */
export interface LinkElementLike {
  getAttribute(name: string): string | null;
  textContent: string | null;
  querySelector(selector: string): { getAttribute(name: string): string | null } | null;
}

/** 链接提取所需的最小文档接口。 */
export interface DocumentLike {
  querySelector(selector: string): { getAttribute(name: string): string | null } | null;
  querySelectorAll(selector: string): Iterable<LinkElementLike>;
}

const SKIP_SCHEMES_REGEX = /^(?:javascript|mailto|tel|data|blob|file|vbscript):/iu;

/** 折叠多余空白字符并去除首尾空格。 */
function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

/** 解析有效基准 URL（优先使用文档内合法的 http/https `<base href>`）。 */
function resolveEffectiveBaseUrl(document: DocumentLike, baseUrl: string): {
  readonly effectiveBase: string;
  readonly pageOrigin: string;
} {
  let pageOrigin = "";
  try {
    pageOrigin = new URL(baseUrl).origin;
  } catch {
    return { effectiveBase: baseUrl, pageOrigin: "" };
  }

  const baseEl = document.querySelector("base[href]");
  const rawBaseHref = baseEl?.getAttribute("href")?.trim();
  if (rawBaseHref) {
    try {
      const resolvedBase = new URL(rawBaseHref, baseUrl);
      if (resolvedBase.protocol === "http:" || resolvedBase.protocol === "https:") {
        return { effectiveBase: resolvedBase.toString(), pageOrigin };
      }
    } catch {
      // 忽略无效 <base href>，回退至页面自身 URL。
    }
  }
  return { effectiveBase: baseUrl, pageOrigin };
}

/** 提取链接可读文本，依次回退至 aria-label、title 与嵌套图片 alt。 */
function extractLinkText(el: LinkElementLike): string {
  const direct = collapseWhitespace(el.textContent ?? "");
  if (direct.length > 0) {
    return direct;
  }
  const ariaLabel = collapseWhitespace(el.getAttribute("aria-label") ?? "");
  if (ariaLabel.length > 0) {
    return ariaLabel;
  }
  const titleAttr = collapseWhitespace(el.getAttribute("title") ?? "");
  if (titleAttr.length > 0) {
    return titleAttr;
  }
  const img = el.querySelector("img[alt]");
  const imgAlt = collapseWhitespace(img?.getAttribute("alt") ?? "");
  return imgAlt;
}

/**
 * 从已解析的 DOM 文档中提取规范化、去重后的 http/https 链接。
 */
export function extractLinksFromDocument(
  document: DocumentLike,
  baseUrl: string,
  options?: { readonly sameOriginOnly?: boolean },
): ExtractedLink[] {
  const sameOriginOnly = options?.sameOriginOnly === true;
  const { effectiveBase, pageOrigin } = resolveEffectiveBaseUrl(document, baseUrl);

  const result: ExtractedLink[] = [];
  const indexByHref = new Map<string, number>();

  for (const anchor of document.querySelectorAll("a[href]")) {
    const rawHref = anchor.getAttribute("href")?.trim() ?? "";
    if (rawHref.length === 0 || rawHref.startsWith("#") || SKIP_SCHEMES_REGEX.test(rawHref)) {
      continue;
    }

    let resolved: URL;
    try {
      resolved = new URL(rawHref, effectiveBase);
    } catch {
      continue;
    }

    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      continue;
    }

    // 移除 hash 片段以便规范化去重。
    resolved.hash = "";
    const href = resolved.toString();
    const sameOrigin = pageOrigin.length > 0 && resolved.origin === pageOrigin;
    if (sameOriginOnly && !sameOrigin) {
      continue;
    }

    const text = extractLinkText(anchor);
    const existingIndex = indexByHref.get(href);
    if (existingIndex !== undefined) {
      const existing = result[existingIndex];
      if (existing && existing.text.length === 0 && text.length > 0) {
        result[existingIndex] = { href: existing.href, text, sameOrigin: existing.sameOrigin };
      }
      continue;
    }

    indexByHref.set(href, result.length);
    result.push({ href, text, sameOrigin });
  }

  return result;
}

/**
 * 直接从 HTML 字符串中提取规范化去重链接。
 */
export function extractLinksFromHtml(
  html: string,
  baseUrl: string,
  options?: { readonly sameOriginOnly?: boolean },
): ExtractedLink[] {
  const { document } = parseHTML(html);
  return extractLinksFromDocument(document as unknown as DocumentLike, baseUrl, options);
}
