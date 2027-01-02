/**
 * 好奇心驱动的自主主题探索（`explore_topic`）纯领域模型与安全辅助函数。
 *
 * 本模块零 I/O、零适配器依赖，负责：
 * 1. 清洗与回退构造公网检索词（剥离多余空白、控制字符并限制长度）；
 * 2. 在种子网页外链中筛选与主题/疑问最相关且安全的候选链接；
 * 3. 宽容解析模型返回的结构化探索简报 JSON 并过滤不安全 URL；
 * 4. 渲染可落盘至 `home/Collection/` 的 Markdown 探索简报。
 */

/** 默认每日自主主题探索上限（次）。 */
export const DEFAULT_MAX_TOPIC_EXPLORATIONS_PER_DAY = 3;

/** 每日自主主题探索配置硬上限（次）。 */
export const MAX_TOPIC_EXPLORATIONS_PER_DAY = 10;

/** 单次主题探索最多抓取阅读的网页来源数。 */
export const MAX_EXPLORE_SOURCES_PER_RUN = 2;

/** 单次检索词最大字符数。 */
export const MAX_EXPLORE_QUERY_CHARS = 100;

/** 自主主题探索方式：公网搜索或种子页外链追踪。 */
export type TopicExplorationMode = "search" | "seed_links";

/** 单条已实际阅读的探索来源。 */
export interface TopicExplorationSource {
  readonly title: string;
  readonly url: string;
  readonly finalUrl: string;
  readonly truncated?: boolean;
}

/** 种子页提取的候选链接输入。 */
export interface TopicExplorationCandidateLink {
  readonly url: string;
  readonly text?: string;
}

/** 模型在探索简报中提议长期关注的候选资料源。 */
export interface TopicExplorationRecommendedSource {
  readonly kind: "feed" | "bookmark";
  readonly url: string;
  readonly title: string;
  readonly reason: string;
}

/** 模型提炼后的主题探索简报结构。 */
export interface TopicExplorationBrief {
  readonly summary: string;
  readonly keyFindings: readonly string[];
  readonly sourcesUsed: readonly string[];
  readonly answeredGoal: boolean;
  readonly followUpQuestion: string;
  readonly followUpTitle: string;
  readonly uncertainty: string;
  readonly recommendedSources?: readonly TopicExplorationRecommendedSource[];
}

/** 明显的导航/账号/下载/隐私噪音链接模式。 */
const NOISE_URL_PATTERN =
  /(?:\/(?:login|signin|sign-in|signup|sign-up|register|logout|signout|download|privacy|terms|cookie|policy|about|contact|careers|pricing|subscribe|cart|checkout)\b|[?&](?:action=login|logout=1))/iu;

/** 停用词（用于关键词重合度打分）。 */
const STOP_WORDS = new Set([
  "的",
  "了",
  "和",
  "与",
  "是",
  "在",
  "有",
  "什么",
  "为什么",
  "如何",
  "怎么",
  "关于",
  "一下",
  "一个",
  "这个",
  "那个",
  "以及",
  "是否",
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "what",
  "how",
  "why",
  "about",
]);

/** 清洗并截断探索检索词（去除控制字符、换行与多余空白）。 */
export function sanitizeExplorationQuery(
  raw: string,
  maxChars = MAX_EXPLORE_QUERY_CHARS,
): string {
  const safeLimit =
    Number.isInteger(maxChars) && maxChars > 0 ? maxChars : MAX_EXPLORE_QUERY_CHARS;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")
    .replace(/[《》「」『』“”"'`<>]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length <= safeLimit) {
    return cleaned;
  }
  return cleaned.slice(0, safeLimit).trim();
}

/** 基于主题与疑问构造确定性的回退检索词。 */
export function deriveFallbackExplorationQuery(
  topic: string,
  question: string,
): string {
  const cleanTopic = sanitizeExplorationQuery(topic, 40);
  const cleanQuestion = sanitizeExplorationQuery(question, 70);
  if (cleanTopic && cleanQuestion) {
    const combined =
      cleanQuestion.includes(cleanTopic)
        ? cleanQuestion
        : `${cleanTopic} ${cleanQuestion}`;
    return sanitizeExplorationQuery(combined, MAX_EXPLORE_QUERY_CHARS);
  }
  return sanitizeExplorationQuery(
    cleanTopic || cleanQuestion,
    MAX_EXPLORE_QUERY_CHARS,
  );
}

/** 校验候选 URL 是否为无内嵌凭据的 http/https 绝对地址。 */
export function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  return parsed.username === "" && parsed.password === "";
}

/**
 * 从种子网页外链中挑选最相关且安全的候选链接。
 *
 * 规则：
 * - 仅允许无内嵌凭据的 http/https URL；
 * - 跳过已读 URL 与重复 URL；
 * - 过滤登录/注册/退出/下载/隐私条款等明显噪音链接；
 * - 按主题与疑问关键词重合度降序排序。
 */
export function pickRelevantLinks(input: {
  readonly links: readonly TopicExplorationCandidateLink[];
  readonly topic: string;
  readonly question: string;
  readonly readUrls: ReadonlySet<string>;
  readonly limit?: number;
}): readonly string[] {
  const maxCount =
    input.limit !== undefined && Number.isInteger(input.limit) && input.limit >= 0
      ? input.limit
      : MAX_EXPLORE_SOURCES_PER_RUN;
  if (maxCount === 0) return [];

  const keywords = extractKeywords(`${input.topic} ${input.question}`);
  const seen = new Set<string>();
  const ranked: Array<{ readonly url: string; readonly score: number; readonly index: number }> = [];

  for (let i = 0; i < input.links.length; i += 1) {
    const link = input.links[i]!;
    if (!isSafeHttpUrl(link.url)) continue;
    const normalized = link.url.trim();
    if (seen.has(normalized) || input.readUrls.has(normalized)) continue;
    seen.add(normalized);

    if (NOISE_URL_PATTERN.test(normalized)) continue;
    const anchorText = (link.text ?? "").trim();
    if (/(?:登录|注册|退出登录|隐私政策|用户协议|联系我们|关于我们|下载客户端)/u.test(anchorText)) {
      continue;
    }

    const haystack = `${anchorText} ${safeDecodeForScore(normalized)}`.toLowerCase();
    let keywordScore = 0;
    for (const kw of keywords) {
      if (haystack.includes(kw)) {
        keywordScore += kw.length >= 3 ? 2 : 1;
      }
    }
    if (keywords.length > 0 && keywordScore === 0) {
      continue;
    }
    let score = keywordScore;
    if (anchorText.length >= 6 && anchorText.length <= 80) {
      score += 0.5;
    }
    ranked.push({ url: normalized, score, index: i });
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  return ranked.slice(0, maxCount).map((item) => item.url);
}

/** 宽容解析模型返回的结构化探索简报 JSON，并过滤任何非本次真实来源或非安全 URL。 */
export function parseTopicExplorationResponse(
  raw: string,
  topic: string,
  allowedSources: readonly TopicExplorationSource[],
): TopicExplorationBrief {
  const allowedUrlSet = new Set<string>();
  const normalizedAllowedUrlSet = new Set<string>();
  for (const src of allowedSources) {
    if (isSafeHttpUrl(src.finalUrl)) {
      allowedUrlSet.add(src.finalUrl);
      normalizedAllowedUrlSet.add(new URL(src.finalUrl.trim()).toString());
    }
    if (isSafeHttpUrl(src.url)) {
      allowedUrlSet.add(src.url);
      normalizedAllowedUrlSet.add(new URL(src.url.trim()).toString());
    }
  }
  const fallbackUrls = allowedSources
    .map((src) => src.finalUrl || src.url)
    .filter((url) => isSafeHttpUrl(url));

  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/iu, "")
    .replace(/\s*```$/u, "");

  let parsed: Record<string, unknown> | null = null;
  try {
    const candidate = JSON.parse(cleaned) as unknown;
    if (typeof candidate === "object" && candidate !== null && !Array.isArray(candidate)) {
      parsed = candidate as Record<string, unknown>;
    }
  } catch {
    const match = /\{[\s\S]*\}/u.exec(cleaned);
    if (match) {
      try {
        const candidate = JSON.parse(match[0]) as unknown;
        if (
          typeof candidate === "object" &&
          candidate !== null &&
          !Array.isArray(candidate)
        ) {
          parsed = candidate as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }
    }
  }

  if (parsed === null) {
    const fallbackSummary =
      cleaned.slice(0, 260).trim() ||
      `已完成关于「${topic}」的只读资料查阅，共阅读 ${allowedSources.length} 个网页来源。`;
    return {
      summary: fallbackSummary,
      keyFindings: [],
      sourcesUsed: fallbackUrls,
      answeredGoal: false,
      followUpQuestion: "",
      followUpTitle: "",
      uncertainty: "模型未返回结构化 JSON，已保留原始摘要供复核。",
    };
  }

  const summary =
    typeof parsed["summary"] === "string" && parsed["summary"].trim()
      ? parsed["summary"].trim().slice(0, 800)
      : `已完成关于「${topic}」的只读资料查阅，共阅读 ${allowedSources.length} 个网页来源。`;

  const keyFindings = Array.isArray(parsed["keyFindings"])
    ? parsed["keyFindings"]
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim().slice(0, 240))
        .slice(0, 6)
    : [];

  const rawSources = Array.isArray(parsed["sourcesUsed"])
    ? parsed["sourcesUsed"]
        .filter((item): item is string => isSafeHttpUrl(item))
        .map((item) => item.trim())
        .filter((url) => allowedUrlSet.size === 0 || allowedUrlSet.has(url))
    : [];
  const sourcesUsed = rawSources.length > 0 ? [...new Set(rawSources)] : fallbackUrls;

  const answeredGoal = parsed["answeredGoal"] === true;
  const followUpQuestion =
    typeof parsed["followUpQuestion"] === "string"
      ? parsed["followUpQuestion"].trim().slice(0, 260)
      : "";
  const followUpTitle =
    typeof parsed["followUpTitle"] === "string"
      ? parsed["followUpTitle"].trim().slice(0, 60)
      : "";
  const uncertainty =
    typeof parsed["uncertainty"] === "string"
      ? parsed["uncertainty"].trim().slice(0, 300)
      : "";

  const recommendedSources: TopicExplorationRecommendedSource[] = [];
  if (Array.isArray(parsed["recommendedSources"])) {
    const seenRec = new Set<string>();
    for (const rawItem of parsed["recommendedSources"]) {
      if (recommendedSources.length >= MAX_EXPLORE_SOURCES_PER_RUN) break;
      if (typeof rawItem !== "object" || rawItem === null || Array.isArray(rawItem)) {
        continue;
      }
      const item = rawItem as Record<string, unknown>;
      if (!isSafeHttpUrl(item["url"])) continue;
      const normalizedUrl = new URL(item["url"].trim()).toString();
      if (
        normalizedAllowedUrlSet.size > 0 &&
        !normalizedAllowedUrlSet.has(normalizedUrl)
      ) {
        continue;
      }
      if (seenRec.has(normalizedUrl)) continue;
      seenRec.add(normalizedUrl);
      const kind: "feed" | "bookmark" =
        item["kind"] === "feed" ? "feed" : "bookmark";
      const recTitle =
        typeof item["title"] === "string"
          ? stripControlAndBidi(item["title"]).slice(0, 100)
          : "";
      const recReason =
        typeof item["reason"] === "string"
          ? stripControlAndBidi(item["reason"]).slice(0, 220)
          : "";
      recommendedSources.push({
        kind,
        url: normalizedUrl,
        title: recTitle || normalizedUrl,
        reason: recReason || `探索「${topic}」时实际查阅过的参考资料`,
      });
    }
  }

  return {
    summary,
    keyFindings,
    sourcesUsed,
    answeredGoal,
    followUpQuestion,
    followUpTitle,
    uncertainty,
    ...(recommendedSources.length > 0 ? { recommendedSources } : {}),
  };
}

/** 渲染落盘至 `home/Collection/` 的主题探索简报 Markdown。 */
export function renderTopicExplorationBriefMarkdown(input: {
  readonly topic: string;
  readonly question: string;
  readonly mode: TopicExplorationMode;
  readonly query?: string;
  readonly exploredAt: string;
  readonly sources: readonly TopicExplorationSource[];
  readonly brief: TopicExplorationBrief;
}): string {
  const modeLabel =
    input.mode === "search" ? "公网检索 + 正文精读" : "种子网页外链追踪";
  const lines: string[] = [
    `# 主题探索简报：${input.topic}`,
    "",
    `- 探索时间：${input.exploredAt}`,
    `- 探索方式：${modeLabel}`,
    ...(input.query ? [`- 检索词：${input.query}`] : []),
    ...(input.question ? [`- 缘起疑问：${input.question}`] : []),
    `- 目标判定：${input.brief.answeredGoal ? "已基本解答" : "仍需继续求证"}`,
    "",
    "## 核心总结",
    input.brief.summary,
  ];

  if (input.brief.keyFindings.length > 0) {
    lines.push("", "## 关键发现");
    for (const item of input.brief.keyFindings) {
      lines.push(`- ${item}`);
    }
  }

  lines.push("", "## 实际查阅来源");
  for (const src of input.sources) {
    const title = escapeMarkdownLinkLabel(src.title.trim() || src.finalUrl);
    const note = src.truncated ? "（正文已截断）" : "";
    lines.push(`- [${title}](${src.finalUrl})${note}`);
  }

  if (input.brief.uncertainty) {
    lines.push("", "## 不确定处与局限", input.brief.uncertainty);
  }

  if (input.brief.followUpQuestion) {
    lines.push(
      "",
      "## 延伸疑问",
      input.brief.followUpTitle
        ? `**${input.brief.followUpTitle}**：${input.brief.followUpQuestion}`
        : input.brief.followUpQuestion,
    );
  }

  if (
    input.brief.recommendedSources &&
    input.brief.recommendedSources.length > 0
  ) {
    lines.push("", "## 推荐长期关注的来源（待确认）");
    for (const rec of input.brief.recommendedSources) {
      const kindLabel = rec.kind === "feed" ? "订阅源" : "待读网页";
      lines.push(
        `- [${kindLabel}] [${escapeMarkdownLinkLabel(rec.title)}](${rec.url}) — ${rec.reason}`,
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}

function stripControlAndBidi(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function escapeMarkdownLinkLabel(label: string): string {
  return stripControlAndBidi(label)
    .replace(/\[/gu, "\\[")
    .replace(/\]/gu, "\\]");
}

function extractKeywords(text: string): readonly string[] {
  const lowered = text.toLowerCase();
  const tokens: string[] = [];
  const latinMatches = lowered.match(/[a-z0-9][a-z0-9_-]{1,}/gu) ?? [];
  for (const token of latinMatches) {
    if (!STOP_WORDS.has(token)) {
      tokens.push(token);
    }
  }
  const cjkRuns = lowered.match(/[\p{Script=Han}]{2,}/gu) ?? [];
  for (const run of cjkRuns) {
    if (run.length <= 4 && !STOP_WORDS.has(run)) {
      tokens.push(run);
    } else {
      for (let i = 0; i <= run.length - 2; i += 1) {
        const bi = run.slice(i, i + 2);
        if (!STOP_WORDS.has(bi)) {
          tokens.push(bi);
        }
      }
    }
  }
  return [...new Set(tokens)].slice(0, 24);
}

function safeDecodeForScore(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}
