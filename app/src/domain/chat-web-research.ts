/**
 * 日常对话主动查资料的纯领域模型、意图规划与安全防护函数。
 *
 * 本模块零 I/O、零适配器依赖，负责：
 * 1. 从用户输入中安全提取 HTTP/HTTPS 链接并拒绝内嵌凭据 URL；
 * 2. 检测出站查询/URL 是否包含敏感凭据、本机用户路径或与 `local_only` 记忆重叠；
 * 3. 对抓取到的不可信外部网页文本执行双向控制符清洗、围栏转义与截断；
 * 4. 以确定性规则判断当前对话是否需要触发只读读页或联网检索，避免误拦截本机查询与派活任务。
 */

/** 对话查资料模式。 */
export type ChatWebResearchMode = "read_page" | "search";

/** 对话查资料执行结果状态。 */
export type ChatWebResearchStatus =
  | "fetched"
  | "skipped"
  | "blocked"
  | "degraded"
  | "empty";

/** 对话查资料规划结果。 */
export type ChatWebResearchPlan =
  | { readonly kind: "none" }
  | {
      readonly kind: "blocked_sensitive";
      readonly mode: ChatWebResearchMode;
      readonly reason: string;
    }
  | {
      readonly kind: "read_urls";
      readonly urls: readonly string[];
      readonly reason: string;
    }
  | {
      readonly kind: "search";
      readonly query: string;
      readonly reason: string;
      readonly readTopResult: boolean;
    };

/** 供系统提示与上层展示的单条网页资料。 */
export interface ChatWebSourceItem {
  readonly kind: "page" | "search_result";
  readonly title: string;
  readonly url: string;
  readonly excerpt: string;
  readonly publishedAt?: string;
  readonly siteName?: string;
  readonly truncated?: boolean;
}

/** 供 PromptAssembler 渲染的本轮查资料上下文。 */
export interface ChatWebResearchPromptContext {
  readonly status: ChatWebResearchStatus;
  readonly mode?: ChatWebResearchMode;
  readonly query?: string;
  readonly targetUrls?: readonly string[];
  readonly notice?: string;
  readonly sources: readonly ChatWebSourceItem[];
  readonly fetchedAt: string;
}

/** 单轮对话最多主动读取的网页链接数。 */
export const MAX_CHAT_READ_URLS = 2;

/** 单轮对话联网检索查询词最大字符数。 */
export const MAX_CHAT_SEARCH_QUERY_CHARS = 160;

/** 不可信网页内容的围栏开始标签。 */
export const UNTRUSTED_WEB_FENCE_OPEN = "<untrusted_web_content>";

/** 不可信网页内容的围栏结束标签。 */
export const UNTRUSTED_WEB_FENCE_CLOSE = "</untrusted_web_content>";

/** 匹配 HTTP / HTTPS URL 的宽松正则（遇到空白、ASCII 分隔符或中文标点/括号即止）。 */
const RAW_HTTP_URL_PATTERN =
  /https?:\/\/[^\s<>"{}|\\^`，。；：！？、（）【】《》“”‘’「」『』]+/giu;

/** 剥离 URL 尾随的中英文标点（括号单独做配对校验）。 */
const TRAILING_URL_PUNCTUATION = /[.,;:!?，。；：！？、'"”’】》」』]+$/u;

/** 用户显式拒绝联网。 */
const REFUSE_WEB_PATTERN =
  /(?:不要联网|别联网|不用联网|不联网|不用搜索|别搜索|别搜|不要搜|不要查网上|别查网上|离线回答)/u;

/** 纯浏览器打开/启动短指令前缀。 */
const BROWSER_OPEN_PREFIX =
  /^(?:请|帮我|麻烦|给我|帮忙)?\s*(?:打开|启动|访问|浏览|open|launch)\s*[:：]?\s*/iu;

/** 浏览器别名。 */
const BROWSER_ALIAS_PATTERN =
  /google\s*chrome|谷歌浏览器|谷歌|chrome|microsoft\s*edge|微软\s*edge|微软浏览器|edge/giu;

/** 仅保存或记住链接、不要求阅读的表达。 */
const SAVE_LINK_ONLY_PATTERN =
  /(?:记住|记下|保存|收藏|存一下|备忘|记录).{0,16}(?:链接|网址|地址|网站|博客|主页|url)/iu;

/** 明确要求阅读/总结/翻译/分析/询问网页内容的表达。 */
const READ_URL_INTENT_PATTERN =
  /(?:读|看|总结|概括|翻译|分析|解释|讲了|说了|写了|介绍|里面|内容|提取|摘要|评价|整理|是什么|怎么样|[?？])/u;

/** 有副作用、本地交付物或代码仓库操作，应交给派活流程而非对话只读查资料。 */
const SIDE_EFFECT_TASK_PATTERN =
  /(?:写代码|编写代码|修复|重构|编译|部署|安装|卸载|删除|修改文件|写入文件|保存到|导出到|生成报告|写成文档|运行命令|执行命令|终端|仓库|git|分支|提交代码|pr\b|commit\b)/iu;

/** 直接查资料分流时额外排除的本地写文件/代码/交付物词。 */
const DIRECT_RESEARCH_EXCLUDE_PATTERN =
  /(?:保存到|写入文件|生成报告|写成文档|修改代码|修复|重构|提交|导出到|写进文件|新建文件|创建文件)/u;

/** 礼貌前缀（用于判定本机/个人查询与提取搜索词）。 */
const POLITE_PREFIX_PATTERN =
  /^(?:(?:请|麻烦|能不能|可不可以|可以|帮我|给我|帮忙|我想|先)\s*)+/u;

/** 本机状态、个人数据、本地开发查询与日常闲聊（绝不误发公网搜索）。 */
const LOCAL_OR_PERSONAL_PATTERN =
  /(?:本机|本地|电脑上|文件|目录|项目|代码|日志|报错|异常|配置|端口|进程|磁盘|内存|环境变量|脚本|测试|用例|package\.json|tsconfig|readme|记忆|日记|笔记|情绪|心境|精力|预算|费用|用量|工单|会话|软件|已安装|装没装|有没有装|在干嘛|干了什么|做了什么|忙什么|桌宠|人际|联系人|吃什么|喝什么|穿什么|去哪玩|好累|困了|睡不着|几点了|星期几|几号)/iu;

/** 以自身/用户视角起头的个人回忆与状态提问。 */
const PERSONAL_SUBJECT_PREFIX =
  /^(?:你|我|咱们|我们|自己)(?:今天|昨天|最近|这几天|刚才|现在|平时|喜欢|看了|读了|写了|做了|干了|的|有|在|去)/u;

/** 显式联网检索触发词。 */
const EXPLICIT_SEARCH_TRIGGER_PATTERN =
  /(?:网上查一下|网上查查|网上查|网上搜一下|网上搜|联网查一下|联网查|联网搜一下|联网搜|搜索一下|搜索下|搜一下|搜一搜|搜下|查一下|查一查|查查|查下|查资料|帮查|检索一下|检索)/u;

/** 实时或外部事实信号词（移除孤立的通用时间词以免日常闲聊误触发）。 */
const REALTIME_SIGNAL_PATTERN =
  /(?:最新|实时|新闻|热点|热搜|快讯|行情|股价|汇率|天气|比分|赛果|发布日期|什么时候发布|出了吗|发布了吗|更新了什么|新特性|多少钱|价格多少|公告|财报|榜单|排名)/u;

/** 疑问或求知词（需与实时外部信号配合使用）。 */
const QUESTION_SIGNAL_PATTERN =
  /(?:[?？]|什么|多少|哪|怎么|如何|几|吗|呢|是不是|有没有|告诉|介绍|看看|了解|说说)/u;

/** 常见凭据与密钥外发拦截模式。 */
const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/u,
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{16,}/u,
  /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{20,}/u,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/iu,
  /(?<![A-Za-z0-9])(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd)\s*[:=]\s*[^\s&'"]{4,}/iu,
  /-----BEGIN\s+(?:[A-Z0-9\s]+)?PRIVATE\s+KEY-----/u,
  /[A-Za-z]:\\Users\\[^\s"'<>|]+/iu,
  /[A-Za-z]:\/Users\/[^\s"'<>|]+/iu,
  /(?:^|[\s"'`(])\/(?:Users|home)\/[^\s"'<>|)]+/u,
];

/** Unicode 双向覆盖符及 C0/C1 控制字符（保留 \n、\r、\t）。 */
const CONTROL_AND_BIDI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/gu;

/** 防止网页正文伪造围栏结束或开启标签的匹配模式。 */
const UNTRUSTED_FENCE_TAG_PATTERN =
  /<\s*\/?\s*untrusted_web_content\b[^>]*>/giu;

/** 抽取 HTTP/HTTPS URL 的结果。 */
export interface ExtractedHttpUrls {
  readonly urls: readonly string[];
  readonly hasCredentialedUrl: boolean;
}

/**
 * 从文本中提取安全的 HTTP/HTTPS 链接。
 *
 * - 自动剥离尾随中英文标点；
 * - 任一链接含内嵌 `username` 或 `password` 时，标记 `hasCredentialedUrl = true` 且绝不放入 `urls`；
 * - 去重后截断至 `MAX_CHAT_READ_URLS`。
 */
export function extractHttpUrls(text: string): ExtractedHttpUrls {
  const urls: string[] = [];
  const seen = new Set<string>();
  let hasCredentialedUrl = false;

  for (const match of text.matchAll(RAW_HTTP_URL_PATTERN)) {
    const cleaned = cleanRawUrlCandidate(match[0]);
    if (!cleaned) continue;

    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      continue;
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      continue;
    }

    if (parsed.username !== "" || parsed.password !== "") {
      hasCredentialedUrl = true;
      continue;
    }

    const normalized = parsed.toString();
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    if (urls.length < MAX_CHAT_READ_URLS) {
      urls.push(normalized);
    }
  }

  return { urls, hasCredentialedUrl };
}

/** 检查待外发文本是否包含常见密钥、凭据或本机用户目录路径。 */
export function containsSensitiveOutboundText(text: string): boolean {
  if (!text) return false;
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * 将待外发文本与安全 URL 解码后的文本合并，供 `local_only` 重叠检查使用。
 *
 * 防止中文/非 ASCII 私密词在 `new URL().toString()` 百分号编码后绕过匹配。
 */
export function expandOutboundForOverlapCheck(
  values: readonly string[],
): string {
  const parts: string[] = [];
  for (const raw of values) {
    if (!raw) continue;
    parts.push(raw);
    try {
      const decoded = decodeURIComponent(raw);
      if (decoded !== raw) {
        parts.push(decoded);
      }
    } catch {
      // 非法百分号序列保留原串即可。
    }
  }
  return parts.join("\n");
}

/**
 * 检查待外发查询或链接是否与任意 `local_only` 记忆存在显著重叠。
 *
 * 规范化空白与小写后：
 * - 若包含完整 `local_only` 记忆文本（长度 ≥ 6）则命中；
 * - 或包含按标点/空白切分后的任一有效片段（长度 ≥ 6，或长度 ≥ 8 的字母数字标识符）则命中。
 */
export function hasLocalOnlyMemoryOverlap(
  outboundText: string,
  localOnlyContents: readonly string[],
): boolean {
  const normalizedOutbound = normalizeForOverlap(outboundText);
  if (!normalizedOutbound || localOnlyContents.length === 0) {
    return false;
  }

  for (const rawContent of localOnlyContents) {
    const normalizedMemory = normalizeForOverlap(rawContent);
    if (!normalizedMemory) continue;

    if (
      normalizedMemory.length >= 6 &&
      normalizedOutbound.includes(normalizedMemory)
    ) {
      return true;
    }

    const segments = rawContent.split(
      /[\s,.;:!?()[\]{}"'`，。；：！？、（）【】《》“”‘’|/\\]+/u,
    );
    for (const rawSegment of segments) {
      const seg = normalizeForOverlap(rawSegment);
      if (!seg) continue;

      if (seg.length >= 6 && normalizedOutbound.includes(seg)) {
        return true;
      }

      if (
        seg.length >= 8 &&
        /^[a-z0-9_-]+$/u.test(seg) &&
        normalizedOutbound.includes(seg)
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * 清洗不可信外部网页文本，防止提示注入逃逸围栏与排版劫持。
 *
 * - 剥离控制字符与 Unicode 双向覆盖符；
 * - 将任意 `</?untrusted_web_content...>` 替换为 `[untrusted_web_content_tag]`；
 * - 压缩连续空行并按 `maxChars` 截断。
 */
export function sanitizeUntrustedWebText(
  text: string,
  maxChars: number,
): string {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 0;
  if (limit === 0 || !text) {
    return "";
  }

  const normalized = text
    .replace(/\r\n?/gu, "\n")
    .replace(CONTROL_AND_BIDI_PATTERN, "")
    .replace(UNTRUSTED_FENCE_TAG_PATTERN, "[untrusted_web_content_tag]")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();

  if (normalized.length <= limit) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(1, limit - 1))}…`;
}

/**
 * 根据用户本轮输入规划是否需要主动读网页或联网查资料。
 */
export function planChatWebResearch(text: string): ChatWebResearchPlan {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("/")) {
    return { kind: "none" };
  }

  if (REFUSE_WEB_PATTERN.test(trimmed)) {
    return { kind: "none" };
  }

  const extracted = extractHttpUrls(trimmed);
  if (extracted.hasCredentialedUrl) {
    return {
      kind: "blocked_sensitive",
      mode: "read_page",
      reason: "检测到链接中包含账号或凭据信息，已停止联网读取。",
    };
  }

  if (extracted.urls.length > 0) {
    if (isPureBrowserOpenCommand(trimmed)) {
      return { kind: "none" };
    }

    const residual = stripHttpUrls(trimmed);
    const isPureUrl = residual === "";
    const hasReadIntent = READ_URL_INTENT_PATTERN.test(residual);

    if (
      !isPureUrl &&
      SAVE_LINK_ONLY_PATTERN.test(residual) &&
      !hasReadIntent
    ) {
      return { kind: "none" };
    }

    if (isPureUrl || hasReadIntent) {
      if (extracted.urls.some((url) => containsSensitiveOutboundText(url))) {
        return {
          kind: "blocked_sensitive",
          mode: "read_page",
          reason: "检测到链接中包含敏感凭据或本机路径，已停止联网读取。",
        };
      }
      return {
        kind: "read_urls",
        urls: extracted.urls,
        reason: isPureUrl ? "用户提供了网页链接" : "用户希望解读或总结网页链接",
      };
    }

    return { kind: "none" };
  }

  if (SIDE_EFFECT_TASK_PATTERN.test(trimmed)) {
    return { kind: "none" };
  }

  const withoutPolite = trimmed.replace(POLITE_PREFIX_PATTERN, "").trim();
  if (
    LOCAL_OR_PERSONAL_PATTERN.test(withoutPolite) ||
    PERSONAL_SUBJECT_PREFIX.test(withoutPolite)
  ) {
    return { kind: "none" };
  }

  const hasExplicitSearch = EXPLICIT_SEARCH_TRIGGER_PATTERN.test(trimmed);
  const hasRealtimeQuestion =
    REALTIME_SIGNAL_PATTERN.test(trimmed) &&
    QUESTION_SIGNAL_PATTERN.test(trimmed);

  if (!hasExplicitSearch && !hasRealtimeQuestion) {
    return { kind: "none" };
  }

  const query = extractSearchQuery(trimmed);
  if (query.length < 2) {
    return { kind: "none" };
  }

  if (
    containsSensitiveOutboundText(trimmed) ||
    containsSensitiveOutboundText(query)
  ) {
    return {
      kind: "blocked_sensitive",
      mode: "search",
      reason: "检测到查询内容可能包含敏感凭据或本机路径，已停止联网检索。",
    };
  }

  return {
    kind: "search",
    query,
    reason: hasExplicitSearch ? "用户明确要求联网检索" : "问题涉及实时或最新外部信息",
    readTopResult: true,
  };
}

/**
 * 判断输入是否应直接由对话层的只读联网查资料能力承接（不误派活给外部执行者）。
 */
export function isDirectChatWebResearchIntent(text: string): boolean {
  if (DIRECT_RESEARCH_EXCLUDE_PATTERN.test(text)) {
    return false;
  }
  return planChatWebResearch(text).kind !== "none";
}

function cleanRawUrlCandidate(raw: string): string {
  let candidate = raw.trim().replace(TRAILING_URL_PUNCTUATION, "");
  // 若原文有不配对的右括号，逐个剥离；成对括号（如 Wikipedia 链接）保留。
  while (candidate.endsWith(")") || candidate.endsWith("）")) {
    const closeChar = candidate.slice(-1);
    const openChar = closeChar === ")" ? "(" : "（";
    const opens = candidate.split(openChar).length - 1;
    const closes = candidate.split(closeChar).length - 1;
    if (closes <= opens) break;
    candidate = candidate.slice(0, -1).replace(TRAILING_URL_PUNCTUATION, "");
  }
  return candidate;
}

function stripHttpUrls(text: string): string {
  return text
    .replace(RAW_HTTP_URL_PATTERN, " ")
    .replace(/[\s，。；：！？、,.!?;:()（）【】《》"'“”‘’]+/gu, " ")
    .trim();
}

function isPureBrowserOpenCommand(text: string): boolean {
  const match = BROWSER_OPEN_PREFIX.exec(text);
  if (!match) return false;
  const rest = text
    .slice(match[0].length)
    .replace(RAW_HTTP_URL_PATTERN, " ")
    .replace(BROWSER_ALIAS_PATTERN, " ")
    .replace(/在|用|里|中/gu, " ")
    .replace(/[\s，。；：！？、,.!?;:()（）【】《》"'“”‘’]+/gu, "");
  return rest === "";
}

function extractSearchQuery(text: string): string {
  let query = text
    .replace(POLITE_PREFIX_PATTERN, "")
    .replace(
      /(?:网上查一下|网上查查|网上查|网上搜一下|网上搜|联网查一下|联网查|联网搜一下|联网搜|搜索一下|搜索下|搜一下|搜一搜|搜下|查一下|查一查|查查|查下|查资料|帮查|检索一下|检索)/gu,
      " ",
    )
    .replace(/(?:请告诉我|告诉我|帮我看看|帮我看下|请问|你知道)/gu, " ")
    .replace(/^[，。；：！？、,.!?;:\s]+|[，。；：！？、,.!?;:\s]+$/gu, "")
    .replace(/\s+/gu, " ")
    .trim();

  // 如果剥离后仍包含「关于/一下」，仅做轻度收尾清理，保留实体与时间词。
  query = query
    .replace(/^(?:关于|有关)\s*/u, "")
    .replace(/\s*(?:吗|呢|啊|吧)$/u, "")
    .trim();

  if (query.length > MAX_CHAT_SEARCH_QUERY_CHARS) {
    query = query.slice(0, MAX_CHAT_SEARCH_QUERY_CHARS).trim();
  }
  return query;
}

function normalizeForOverlap(value: string): string {
  return value.toLowerCase().replace(/\s+/gu, " ").trim();
}
