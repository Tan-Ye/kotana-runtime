import { describe, expect, it } from "vitest";
import {
  MAX_SOURCE_RECOMMENDATIONS,
  createSourceRecommendation,
  decideSourceRecommendation,
  extractCandidateSourcesFromExploration,
  isSourceRecommendation,
  mergeSourceRecommendations,
  normalizeRecommendationUrl,
} from "../../src/domain/source-recommendation.js";
import {
  parseTopicExplorationResponse,
  renderTopicExplorationBriefMarkdown,
} from "../../src/domain/topic-exploration.js";

describe("source-recommendation 纯领域规则", () => {
  const nowIso = "2027-01-02T12:00:00.000Z";

  it("严格校验并规范化安全 URL", () => {
    expect(normalizeRecommendationUrl("https://example.org/docs")).toBe(
      "https://example.org/docs",
    );
    expect(() =>
      normalizeRecommendationUrl("https://user:pwd@example.org/docs"),
    ).toThrow();
    expect(() => normalizeRecommendationUrl("file:///etc/passwd")).toThrow();

    const item = createSourceRecommendation({
      kind: "bookmark",
      url: "https://example.org/article",
      title: "历法演进",
      reason: "结构清晰且有可靠出处",
      topic: "古代历法",
      sourceActivityId: "life-1",
      nowIso,
    });
    expect(isSourceRecommendation(item)).toBe(true);
    expect(item.status).toBe("pending");
    expect(item.evidenceIds).toContain("life:activity:life-1");
  });

  it("强接地提取：丢弃模型编造的第三方 URL、已订阅 URL 与已忽略 URL", () => {
    const sources = [
      {
        title: "朔望月科普",
        url: "https://example.org/lunar",
        finalUrl: "https://example.org/lunar-final",
      },
      {
        title: "已忽略资料",
        url: "https://example.org/dismissed",
        finalUrl: "https://example.org/dismissed",
      },
    ];
    const dismissed = decideSourceRecommendation(
      createSourceRecommendation({
        kind: "bookmark",
        url: "https://example.org/dismissed",
        title: "已忽略",
        reason: "旧记录",
        topic: "旧主题",
        sourceActivityId: "life-old",
        nowIso,
      }),
      { decision: "dismiss", nowIso },
    );

    const created = extractCandidateSourcesFromExploration({
      sources,
      recommended: [
        {
          kind: "feed",
          url: "https://hallucinated.example.net/rss",
          title: "编造来源",
          reason: "不在本次抓取来源中",
        },
        {
          kind: "bookmark",
          url: "https://example.org/dismissed",
          title: "重复推荐已忽略",
          reason: "不应再出现",
        },
        {
          kind: "bookmark",
          url: "https://example.org/lunar-final",
          title: "朔望月科普",
          reason: "权威且清晰",
        },
      ],
      activityId: "life-2",
      topic: "古代历法",
      nowIso,
      existingSettingsUrls: [],
      existingRecommendations: [dismissed],
    });

    expect(created).toHaveLength(1);
    expect(created[0]?.url).toBe("https://example.org/lunar-final");
    expect(created[0]?.status).toBe("pending");

    // 已在 settings 中配置的 URL 同样跳过
    const skipExisting = extractCandidateSourcesFromExploration({
      sources,
      recommended: [
        {
          kind: "bookmark",
          url: "https://example.org/lunar-final",
          title: "已在书签",
          reason: "重复",
        },
      ],
      activityId: "life-3",
      topic: "古代历法",
      nowIso,
      existingSettingsUrls: ["https://example.org/lunar-final"],
      existingRecommendations: [],
    });
    expect(skipExisting).toEqual([]);
  });

  it("重复裁决已处理记录会被拒绝，且合并总量超限时优先淘汰已处理项", () => {
    const entry = createSourceRecommendation({
      kind: "bookmark",
      url: "https://example.org/keep",
      title: "保留项",
      reason: "值得留存",
      topic: "主题",
      sourceActivityId: "life-1",
      nowIso,
    });
    const approved = decideSourceRecommendation(entry, {
      decision: "approve",
      kind: "feed",
      note: "转为订阅",
      nowIso,
    });
    expect(approved.status).toBe("approved");
    expect(approved.kind).toBe("feed");
    expect(approved.decisionNote).toBe("转为订阅");
    expect(() =>
      decideSourceRecommendation(approved, { decision: "dismiss", nowIso }),
    ).toThrow("已经处理过");

    const oldResolved = Array.from({ length: MAX_SOURCE_RECOMMENDATIONS }, (_, i) =>
      decideSourceRecommendation(
        createSourceRecommendation({
          kind: "bookmark",
          url: `https://example.org/old-${i}`,
          title: `旧记录 ${i}`,
          reason: "测试淘汰",
          topic: "测试",
          sourceActivityId: `life-old-${i}`,
          nowIso: new Date(Date.parse(nowIso) - (100 - i) * 60_000).toISOString(),
        }),
        {
          decision: "dismiss",
          nowIso: new Date(Date.parse(nowIso) - (100 - i) * 60_000).toISOString(),
        },
      ),
    );
    const pendingItem = createSourceRecommendation({
      kind: "bookmark",
      url: "https://example.org/pending-new",
      title: "新待确认",
      reason: "应优先保留",
      topic: "新主题",
      sourceActivityId: "life-new",
      nowIso,
    });
    const merged = mergeSourceRecommendations(oldResolved, [pendingItem]);
    expect(merged).toHaveLength(MAX_SOURCE_RECOMMENDATIONS);
    expect(merged.some((item) => item.url === pendingItem.url)).toBe(true);
    expect(merged.some((item) => item.url === "https://example.org/old-0")).toBe(false);
  });

  it("parseTopicExplorationResponse 仅保留实际抓取来源中的 recommendedSources 并渲染进 Markdown", () => {
    const sources = [
      {
        title: "历法科普",
        url: "https://example.org/cal",
        finalUrl: "https://example.org/cal",
      },
    ];
    const parsed = parseTopicExplorationResponse(
      JSON.stringify({
        summary: "简报总结",
        keyFindings: ["要点"],
        sourcesUsed: ["https://example.org/cal"],
        answeredGoal: true,
        recommendedSources: [
          {
            kind: "feed",
            url: "https://fake.example.net/rss",
            title: "假地址",
            reason: "应过滤",
          },
          {
            kind: "bookmark",
            url: "https://example.org/cal",
            title: "历法科普",
            reason: "适合长期参考",
          },
        ],
      }),
      "古代历法",
      sources,
    );
    expect(parsed.recommendedSources).toHaveLength(1);
    expect(parsed.recommendedSources?.[0]?.url).toBe("https://example.org/cal");

    const md = renderTopicExplorationBriefMarkdown({
      topic: "古代历法",
      question: "为什么置闰",
      mode: "search",
      query: "古代历法",
      exploredAt: nowIso,
      sources,
      brief: parsed,
    });
    expect(md).toContain("## 推荐长期关注的来源（待确认）");
    expect(md).toContain("https://example.org/cal");

    // 剥离 bidi/控制符并转义 Markdown 链接方括号
    const tricky = createSourceRecommendation({
      kind: "bookmark",
      url: "https://example.org/cal",
      title: "历法\u202e[假链接]\u0007说明",
      reason: "理由\u202e含控制符\n换行",
      topic: "历法",
      sourceActivityId: "life-bidi",
      nowIso,
    });
    expect(tricky.title).not.toMatch(/[\u202e\u0007]/u);
    expect(tricky.reason).not.toMatch(/[\u202e\n]/u);

    const parsedTricky = parseTopicExplorationResponse(
      JSON.stringify({
        summary: "测试",
        keyFindings: [],
        sourcesUsed: ["https://example.org/cal"],
        answeredGoal: false,
        recommendedSources: [
          {
            kind: "bookmark",
            url: "https://example.org/cal",
            title: "标题[注入](https://evil.test)",
            reason: "理由\u202e正常",
          },
        ],
      }),
      "古代历法",
      [
        {
          title: "来源[注入]",
          url: "https://example.org/cal",
          finalUrl: "https://example.org/cal",
        },
      ],
    );
    const mdTricky = renderTopicExplorationBriefMarkdown({
      topic: "古代历法",
      question: "为什么",
      mode: "search",
      exploredAt: nowIso,
      sources: [
        {
          title: "来源[注入]",
          url: "https://example.org/cal",
          finalUrl: "https://example.org/cal",
        },
      ],
      brief: parsedTricky,
    });
    expect(mdTricky).toContain("来源\\[注入\\]");
    expect(mdTricky).toContain("标题\\[注入\\]");
    expect(mdTricky).not.toContain("\u202e");
  });
});
