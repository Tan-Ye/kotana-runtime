import { describe, expect, it } from "vitest";
import {
  computeReadingPercent,
  createEmptyBookDossier,
  formatBookDossierForPrompt,
  isBookReadingDossier,
  mergeBookDossier,
  renderBookDossierMarkdown,
  renderBookQuoteMarkdown,
  renderBookReviewFallbackMarkdown,
} from "../../src/domain/book-reading.js";
import type { ReadingProgressEntry } from "../../src/domain/life.js";

describe("book-reading 领域模型", () => {
  it("计算阅读百分比与边界值", () => {
    expect(computeReadingPercent(0, 0, false)).toBe(0);
    expect(computeReadingPercent(500, 1000, false)).toBe(50);
    expect(computeReadingPercent(999, 1000, false)).toBe(99);
    expect(computeReadingPercent(1000, 1000, true)).toBe(100);
  });

  it("mergeBookDossier 支持人物合并、主题去重、摘录去重与结构校验", () => {
    const empty = createEmptyBookDossier({
      relativePath: "Books/prince.epub",
      title: "小王子",
      author: "圣埃克苏佩里",
      format: "epub",
      updatedAt: "2027-01-02T01:00:00.000Z",
    });

    const first = mergeBookDossier(empty, "Books/prince.epub", "小王子", {
      runningSummary: "飞行员在沙漠迫降，遇见了来自 B612 星球的小王子。",
      characters: [{ name: "小王子", note: "关心他的玫瑰" }],
      themes: ["童心", "责任"],
      openThreads: ["玫瑰为何总是骄傲"],
      quote: {
        quote: "真正重要的东西用眼睛是看不见的。",
        chapter: "第二十一章",
        reflection: "很温柔的提醒。",
        recordedAt: "2027-01-02T01:00:00.000Z",
      },
      chunksRead: 1,
      lastChapter: "第一章",
      completed: false,
      updatedAt: "2027-01-02T01:00:00.000Z",
    });

    const second = mergeBookDossier(first, "Books/prince.epub", "小王子", {
      runningSummary: "小王子游历不同星球，后来遇见狐狸。",
      characters: [
        { name: "小王子", note: "开始理解驯养" },
        { name: "狐狸", note: "教会他何谓建立联系" },
      ],
      themes: ["责任", "羁绊"],
      openThreads: ["玫瑰为何总是骄傲", "小王子会回去吗"],
      quote: {
        quote: "真正重要的东西用眼睛是看不见的。",
        chapter: "第二十一章",
        reflection: "重复摘录应去重。",
        recordedAt: "2027-01-02T02:00:00.000Z",
      },
      chunksRead: 2,
      lastChapter: "第二十一章",
      completed: false,
      updatedAt: "2027-01-02T02:00:00.000Z",
    });

    expect(isBookReadingDossier(second)).toBe(true);
    expect(second.characters).toHaveLength(2);
    expect(second.characters[0]?.note).toContain("关心他的玫瑰");
    expect(second.characters[0]?.note).toContain("开始理解驯养");
    expect(second.themes).toEqual(["童心", "责任", "羁绊"]);
    expect(second.openThreads).toEqual(["玫瑰为何总是骄傲", "小王子会回去吗"]);
    expect(second.favoriteQuotes).toHaveLength(1);
    expect(second.chunksRead).toBe(2);

    const promptText = formatBookDossierForPrompt(second);
    expect(promptText).toContain("小王子");
    expect(promptText).toContain("狐狸");
    expect(promptText).toContain("羁绊");

    const progress: ReadingProgressEntry = {
      relativePath: "Books/prince.epub",
      title: "小王子",
      author: "圣埃克苏佩里",
      format: "epub",
      charOffset: 600,
      totalChars: 1200,
      completed: false,
      chunksRead: 2,
      lastReadAt: "2027-01-02T02:00:00.000Z",
      lastExcerptHash: "abc123",
    };

    expect(renderBookDossierMarkdown(second, progress)).toContain("文学阅读档案：《小王子》");
    expect(
      renderBookQuoteMarkdown(second.favoriteQuotes[0]!, "小王子", true),
    ).toContain("# 《小王子》原文摘录");
    expect(renderBookReviewFallbackMarkdown(second, progress)).toContain("读完记录：《小王子》");
  });
});
