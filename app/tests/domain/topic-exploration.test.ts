import { describe, expect, it } from "vitest";
import {
  deriveFallbackExplorationQuery,
  isSafeHttpUrl,
  parseTopicExplorationResponse,
  pickRelevantLinks,
  renderTopicExplorationBriefMarkdown,
  sanitizeExplorationQuery,
} from "../../src/domain/topic-exploration.js";
import {
  createDefaultLifeSettings,
  isLifeSettings,
  mergeLifeSettings,
} from "../../src/domain/life.js";

describe("topic-exploration 纯领域规则", () => {
  it("清洗并截断探索检索词", () => {
    const raw = "  《古代\n\t天文历法》 \"为什么\" <需要> 闰月？  ";
    expect(sanitizeExplorationQuery(raw)).toBe("古代 天文历法 为什么 需要 闰月？");
    const longText = "天文".repeat(80);
    expect(sanitizeExplorationQuery(longText).length).toBeLessThanOrEqual(100);
  });

  it("构造回退检索词时避免重复拼接主题", () => {
    expect(deriveFallbackExplorationQuery("闰月", "为什么古代历法需要闰月")).toBe(
      "为什么古代历法需要闰月",
    );
    expect(deriveFallbackExplorationQuery("古代历法", "朔望月周期有多长")).toBe(
      "古代历法 朔望月周期有多长",
    );
  });

  it("严格校验安全 http/https URL", () => {
    expect(isSafeHttpUrl("https://example.com/article")).toBe(true);
    expect(isSafeHttpUrl("http://example.com/a?b=1")).toBe(true);
    expect(isSafeHttpUrl("https://user:pass@example.com/secret")).toBe(false);
    expect(isSafeHttpUrl("file:///C:/Windows/win.ini")).toBe(false);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
  });

  it("筛选种子外链时过滤噪音/凭据/已读并按相关性排序", () => {
    const readUrls = new Set(["https://example.com/already-read"]);
    const picked = pickRelevantLinks({
      topic: "古代天文历法",
      question: "朔望月与闰月怎么配合",
      readUrls,
      links: [
        { url: "https://example.com/login", text: "登录账号" },
        { url: "https://user:pwd@example.com/calendar", text: "古代天文历法" },
        { url: "https://example.com/already-read", text: "朔望月详解" },
        { url: "https://example.com/privacy", text: "隐私政策" },
        { url: "https://example.com/news", text: "今日天气预报" },
        { url: "https://example.com/lunar", text: "古代天文历法与朔望月闰月解析" },
      ],
      limit: 2,
    });
    expect(picked[0]).toBe("https://example.com/lunar");
    expect(picked).not.toContain("https://example.com/login");
    expect(picked).not.toContain("https://example.com/already-read");
    expect(picked).not.toContain("https://example.com/privacy");
    expect(picked).not.toContain("https://example.com/news");

    // 全部链接与关键词零重合时必须返回空列表，不盲抓无关网页
    const noMatch = pickRelevantLinks({
      topic: "古代天文历法",
      question: "朔望月与闰月怎么配合",
      readUrls,
      links: [
        { url: "https://example.com/news", text: "今日天气预报与穿衣指数" },
        { url: "https://example.com/sports", text: "周末足球联赛赛程汇总" },
      ],
      limit: 2,
    });
    expect(noMatch).toEqual([]);
  });

  it("宽容解析探索简报 JSON 并过滤非允许来源 URL", () => {
    const sources = [
      {
        title: "历法科普",
        url: "https://example.com/cal",
        finalUrl: "https://example.com/cal-final",
      },
    ];
    const parsed = parseTopicExplorationResponse(
      [
        "```json",
        JSON.stringify({
          summary: "朔望月约为 29.53 天，因此阴阳合历需要置闰。",
          keyFindings: ["朔望月约 29.53 天", "十九年七闰是常见方法"],
          sourcesUsed: [
            "https://example.com/cal-final",
            "https://evil.example.org/fake",
            "javascript:alert(1)",
          ],
          answeredGoal: true,
          followUpQuestion: "格里高利历如何调整闰年？",
          followUpTitle: "格里高利历闰年规则",
          uncertainty: "",
        }),
        "```",
      ].join("\n"),
      "古代历法",
      sources,
    );
    expect(parsed.answeredGoal).toBe(true);
    expect(parsed.sourcesUsed).toEqual(["https://example.com/cal-final"]);
    expect(parsed.keyFindings).toHaveLength(2);

    const fallback = parseTopicExplorationResponse("非 JSON 输出内容", "古代历法", sources);
    expect(fallback.answeredGoal).toBe(false);
    expect(fallback.sourcesUsed).toEqual(["https://example.com/cal-final"]);
    expect(fallback.summary).toContain("非 JSON 输出内容");

    const md = renderTopicExplorationBriefMarkdown({
      topic: "古代历法",
      question: "为什么置闰",
      mode: "search",
      query: "古代历法 为什么置闰",
      exploredAt: "2027-01-02T10:00:00.000Z",
      sources,
      brief: parsed,
    });
    expect(md).toContain("# 主题探索简报：古代历法");
    expect(md).toContain("https://example.com/cal-final");
    expect(md).toContain("格里高利历如何调整闰年");
  });

  it("LifeSettings 默认关闭自主主题探索并校验每日上限", () => {
    const defaults = createDefaultLifeSettings();
    expect(defaults.webTopicExploreEnabled).toBe(false);
    expect(defaults.maxTopicExplorationsPerDay).toBe(3);

    const updated = mergeLifeSettings(defaults, {
      webTopicExploreEnabled: true,
      maxTopicExplorationsPerDay: 5,
    });
    expect(isLifeSettings(updated)).toBe(true);
    expect(updated.webTopicExploreEnabled).toBe(true);
    expect(updated.maxTopicExplorationsPerDay).toBe(5);

    expect(() =>
      mergeLifeSettings(defaults, { maxTopicExplorationsPerDay: 11 }),
    ).toThrow();
    expect(() =>
      mergeLifeSettings(defaults, { maxTopicExplorationsPerDay: -1 }),
    ).toThrow();
    expect(() =>
      mergeLifeSettings(defaults, { maxTopicExplorationsPerDay: 2.5 }),
    ).toThrow();
  });
});
