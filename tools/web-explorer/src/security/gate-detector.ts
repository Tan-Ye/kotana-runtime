import { WEB_EXPLORER_ERROR_CODES, WebExplorerError } from "../errors.ts";
import type { GateDetectionResult, GateKind } from "../types.ts";

export interface GateDetectionInput {
  readonly statusCode: number;
  readonly headers: Headers;
  readonly body: string;
  readonly finalUrl: string;
  readonly requestedUrl?: string;
  readonly contentType?: string;
}

const LOGIN_PATH_REGEX =
  /(?:^|\/)(?:login|signin|sign-in|log-in|auth\/login|account\/login|passport\/login|sso\/login)(?:\/|$)/iu;

const CLOUDFLARE_BODY_MARKERS: readonly { readonly id: string; readonly regex: RegExp }[] = [
  { id: "cf_challenge_platform", regex: /\/cdn-cgi\/challenge-platform\b/iu },
  { id: "cf_turnstile_widget", regex: /\bclass\s*=\s*["'][^"']*\bcf-turnstile\b/iu },
  { id: "cf_turnstile_script", regex: /challenges\.cloudflare\.com\/turnstile\b/iu },
  { id: "cf_challenge_running", regex: /\bid\s*=\s*["']cf-challenge-running["']/iu },
  { id: "cf_chl_opt", regex: /window\._cf_chl_opt\b/iu },
];

const CLOUDFLARE_TITLE_REGEX =
  /^(?:just a moment\.{0,3}|attention required!\s*\|\s*cloudflare|checking your browser)/iu;

const CAPTCHA_WIDGET_MARKERS: readonly { readonly id: string; readonly regex: RegExp }[] = [
  { id: "g_recaptcha", regex: /\bclass\s*=\s*["'][^"']*\bg-recaptcha\b/iu },
  { id: "recaptcha_script", regex: /recaptcha\/api\.js\b/iu },
  { id: "h_captcha", regex: /\bclass\s*=\s*["'][^"']*\bh-captcha\b/iu },
  { id: "hcaptcha_script", regex: /hcaptcha\.com\/1\/api\.js\b/iu },
  { id: "px_captcha", regex: /\bid\s*=\s*["']px-captcha["']/iu },
  { id: "altcha_widget", regex: /<altcha-widget\b/iu },
  { id: "cloudflare_challenges_host", regex: /challenges\.cloudflare\.com\b/iu },
  { id: "arkoselabs", regex: /client-api\.arkoselabs\.com\b/iu },
  { id: "geetest", regex: /\bgt_holder\b|\bgeetest_captcha\b/iu },
];

const CAPTCHA_TITLE_REGEX =
  /(?:verify you are human|are you a robot|human verification|security check|人机验证|安全验证|请完成验证)/iu;

const LOGIN_COPY_REGEX =
  /(?:sign in to continue|log in to continue|log in to view|sign in to view|please sign in|please log in|请登录后查看|登录后阅读全文|登录后继续)/iu;

const PASSWORD_INPUT_REGEX = /<input\b[^>]*\btype\s*=\s*["']?password["']?[^>]*>/iu;

const PAYWALL_DOM_MARKER_REGEX =
  /\b(?:class|id)\s*=\s*["'][^"']*(?:paywall|piano-offer|tp-modal)[^"']*["']/iu;

const PAYWALL_COPY_REGEX =
  /(?:subscribe to read|subscribe to continue|for subscribers only|unlock this article|already a subscriber|开通会员阅读全文|付费阅读全文|订阅后阅读全文|会员专享)/iu;

const RATE_LIMIT_COPY_REGEX =
  /(?:too many requests|rate limit exceeded|请求过于频繁|访问频率过高)/iu;

const JSON_LD_SCRIPT_REGEX =
  /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/giu;

/** 判断 URL 路径是否属于常见登录入口。 */
function isLoginPath(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  try {
    const pathname = new URL(rawUrl).pathname.toLowerCase();
    return LOGIN_PATH_REGEX.test(pathname);
  } catch {
    return false;
  }
}

/** 粗略提取 `<title>` 文本，避免为门禁检测启动完整 DOM 解析。 */
function extractHtmlTitle(html: string): string {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html);
  if (!match?.[1]) {
    return "";
  }
  return match[1]
    .replace(/<[^>]+>/gu, " ")
    .replace(/&amp;/giu, "&")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/&quot;/giu, '"')
    .replace(/&#39;/giu, "'")
    .replace(/\s+/gu, " ")
    .trim();
}

/** 移除 script/style/注释与标签后提取可见文本，用于反误判长度估算。 */
function extractVisibleText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/giu, " ")
    .replace(/<[^>]+>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** 递归检测 JSON-LD 对象中是否声明 isAccessibleForFree === false。 */
function hasJsonLdNotFree(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some((item) => hasJsonLdNotFree(item));
  }
  if (typeof node !== "object" || node === null) {
    return false;
  }
  const record = node as Record<string, unknown>;
  const flag = record["isAccessibleForFree"];
  if (flag === false) {
    return true;
  }
  if (typeof flag === "string" && flag.trim().toLowerCase() === "false") {
    return true;
  }
  const graph = record["@graph"];
  if (graph !== undefined && hasJsonLdNotFree(graph)) {
    return true;
  }
  return false;
}

/** 检查 HTML 的 JSON-LD 脚本块中是否存在付费墙标记（忽略正文中的代码示例）。 */
function detectJsonLdPaywall(html: string): boolean {
  JSON_LD_SCRIPT_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = JSON_LD_SCRIPT_REGEX.exec(html)) !== null) {
    const raw = match[1]?.trim();
    if (!raw) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (hasJsonLdNotFree(parsed)) {
        return true;
      }
    } catch {
      // 忽略非法 JSON-LD，继续检查其他脚本块。
    }
  }
  return false;
}

/**
 * 识别常见反爬、人机验证、登录墙、付费墙与频控门禁。
 * 严禁尝试绕过任何门禁；命中后由上层诚实返回 BLOCKED_BY_GATE / RATE_LIMITED。
 * 为避免误判长篇技术文章，正常 HTTP 200 且正文较长的页面不会仅因讨论关键词而拦截。
 */
export function detectAccessGate(input: GateDetectionInput): GateDetectionResult {
  const { statusCode, headers, body, finalUrl, requestedUrl } = input;
  const contentType = (input.contentType ?? headers.get("content-type") ?? "").toLowerCase();
  const isHtml = contentType.includes("html") || contentType.includes("xhtml") || /<html\b|<!doctype\s+html/iu.test(body.slice(0, 512));

  const title = isHtml ? extractHtmlTitle(body) : "";
  const visibleText = isHtml ? extractVisibleText(body) : body.replace(/\s+/gu, " ").trim();
  const visibleLength = visibleText.length;
  const isErrorStatus = statusCode >= 400;

  // 1. 频控限制（429 优先判定）。
  if (statusCode === 429) {
    return {
      blocked: true,
      kind: "rate_limit",
      reason: "目标站点返回 HTTP 429 频控限制",
      signals: ["http_429"],
    };
  }

  // 2. Cloudflare / 反爬挑战。
  const cfMitigated = headers.get("cf-mitigated") ?? "";
  if (cfMitigated.toLowerCase().includes("challenge")) {
    return {
      blocked: true,
      kind: "cloudflare_challenge",
      reason: "目标站点返回 Cloudflare 人机验证挑战响应头",
      signals: ["header_cf_mitigated_challenge"],
    };
  }

  if (isHtml) {
    const cfSignals: string[] = [];
    for (const marker of CLOUDFLARE_BODY_MARKERS) {
      if (marker.regex.test(body)) {
        cfSignals.push(marker.id);
      }
    }
    const hasCfTitle = CLOUDFLARE_TITLE_REGEX.test(title);
    if (hasCfTitle) {
      cfSignals.push("cf_challenge_title");
    }

    if (
      (cfSignals.length > 0 && (isErrorStatus || visibleLength < 1500)) ||
      (hasCfTitle && (isErrorStatus || visibleLength < 1500))
    ) {
      return {
        blocked: true,
        kind: "cloudflare_challenge",
        reason: "检测到 Cloudflare / Turnstile 人机验证页面，拒绝绕过",
        signals: cfSignals,
      };
    }

    // 3. 通用 CAPTCHA 挑战。
    const captchaSignals: string[] = [];
    for (const marker of CAPTCHA_WIDGET_MARKERS) {
      if (marker.regex.test(body)) {
        captchaSignals.push(marker.id);
      }
    }
    const hasCaptchaTitle = CAPTCHA_TITLE_REGEX.test(title);
    if (hasCaptchaTitle) {
      captchaSignals.push("captcha_title");
    }

    // 仅在包含真实挑战组件或挑战标题，且属于错误页/短页时判定，防止长文误报。
    const hasConcreteCaptchaWidget = captchaSignals.some((s) => s !== "captcha_title");
    if (
      (hasConcreteCaptchaWidget && (isErrorStatus || visibleLength < 1500)) ||
      (hasCaptchaTitle && (isErrorStatus || visibleLength < 1500))
    ) {
      return {
        blocked: true,
        kind: "captcha",
        reason: "检测到 CAPTCHA 人机验证门禁，拒绝绕过",
        signals: captchaSignals,
      };
    }
  }

  // 4. 登录墙。
  if (statusCode === 401) {
    return {
      blocked: true,
      kind: "login_wall",
      reason: "目标页面返回 HTTP 401，需要登录认证",
      signals: ["http_401"],
    };
  }

  if (requestedUrl !== undefined && !isLoginPath(requestedUrl) && isLoginPath(finalUrl)) {
    return {
      blocked: true,
      kind: "login_wall",
      reason: "请求被重定向至登录页面，检测到登录墙",
      signals: ["redirect_to_login"],
    };
  }

  if (
    isHtml &&
    PASSWORD_INPUT_REGEX.test(body) &&
    LOGIN_COPY_REGEX.test(visibleText) &&
    (statusCode === 403 || visibleLength < 1200)
  ) {
    return {
      blocked: true,
      kind: "login_wall",
      reason: "检测到登录表单与登录限制提示",
      signals: ["password_input", "login_wall_copy"],
    };
  }

  // 5. 付费墙。
  if (statusCode === 402) {
    return {
      blocked: true,
      kind: "paywall",
      reason: "目标页面返回 HTTP 402，需要付费订阅",
      signals: ["http_402"],
    };
  }

  if (isHtml) {
    const hasJsonLdPaywall = detectJsonLdPaywall(body);
    const hasDomPaywall = PAYWALL_DOM_MARKER_REGEX.test(body);
    const hasPaywallCopy = PAYWALL_COPY_REGEX.test(visibleText);

    if (hasJsonLdPaywall && (isErrorStatus || visibleLength < 1500 || hasPaywallCopy)) {
      return {
        blocked: true,
        kind: "paywall",
        reason: "检测到 JSON-LD 付费墙声明（isAccessibleForFree: false）",
        signals: hasPaywallCopy
          ? ["json_ld_not_free", "paywall_copy"]
          : ["json_ld_not_free"],
      };
    }

    if (hasDomPaywall && hasPaywallCopy && (statusCode === 403 || visibleLength < 1500)) {
      return {
        blocked: true,
        kind: "paywall",
        reason: "检测到付费墙容器与订阅限制提示",
        signals: ["paywall_dom_marker", "paywall_copy"],
      };
    }
  }

  // 6. 非 200 状态码下的显式频控文案。
  if (statusCode !== 200 && isErrorStatus && RATE_LIMIT_COPY_REGEX.test(visibleText)) {
    return {
      blocked: true,
      kind: "rate_limit",
      reason: "目标站点返回频控限制提示",
      signals: ["rate_limit_copy"],
    };
  }

  return {
    blocked: false,
    signals: [],
  };
}

/**
 * 若响应命中门禁则抛出结构化错误：HTTP 429 抛 RATE_LIMITED，其余门禁抛 BLOCKED_BY_GATE。
 */
export function assertNotBlockedByGate(input: GateDetectionInput): void {
  const result = detectAccessGate(input);
  if (!result.blocked) {
    return;
  }
  const kind: GateKind | undefined = result.kind;
  const retryAfter = input.headers.get("retry-after");
  const details: Record<string, unknown> = {
    kind,
    signals: result.signals,
  };
  if (retryAfter) {
    details["retryAfter"] = retryAfter;
  }

  if (kind === "rate_limit" && input.statusCode === 429) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.RATE_LIMITED,
      result.reason ?? "目标站点触发 429 频控限制",
      {
        statusCode: 429,
        url: input.finalUrl,
        details,
      },
    );
  }

  throw new WebExplorerError(
    WEB_EXPLORER_ERROR_CODES.BLOCKED_BY_GATE,
    result.reason ?? "目标页面被访问门禁拦截",
    {
      statusCode: input.statusCode,
      url: input.finalUrl,
      details,
    },
  );
}
