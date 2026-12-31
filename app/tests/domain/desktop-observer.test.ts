import { describe, expect, it } from "vitest";
import {
  DEFAULT_VISION_MAX_TOKENS,
  buildDesktopVisionPrompt,
  createDefaultDesktopObserverSettings,
  mergeDesktopObserverSettings,
  parseDesktopVisionAnalysis,
} from "../../src/domain/desktop-observer.js";

describe("desktop-observer domain", () => {
  it("默认设置安全保守：关闭视觉外发与自动轮询，visionMaxTokens=4096", () => {
    const defaults = createDefaultDesktopObserverSettings(
      "2026-12-31T09:00:00.000Z",
    );
    expect(defaults.visionOutboundEnabled).toBe(false);
    expect(defaults.pollingEnabled).toBe(false);
    expect(defaults.ocrPreScreenEnabled).toBe(true);
    expect(defaults.ocrLanguage).toBe("zh-Hans-CN");
    expect(defaults.ocrScaleFactor).toBe(2);
    expect(defaults.visionMaxTokens).toBe(DEFAULT_VISION_MAX_TOKENS);
    expect(defaults.visionMaxTokens).toBe(4096);
  });

  it("mergeDesktopObserverSettings 严格校验边界并拒绝非法参数", () => {
    const base = createDefaultDesktopObserverSettings(
      "2026-12-31T09:00:00.000Z",
    );
    const updated = mergeDesktopObserverSettings(
      base,
      {
        visionOutboundEnabled: true,
        visionMaxTokens: 6144,
        pollIntervalMs: 15_000,
      },
      "2026-12-31T09:01:00.000Z",
    );
    expect(updated.visionOutboundEnabled).toBe(true);
    expect(updated.visionMaxTokens).toBe(6144);
    expect(updated.pollIntervalMs).toBe(15_000);

    expect(() =>
      mergeDesktopObserverSettings(
        base,
        { visionMaxTokens: 1024 },
        "2026-12-31T09:02:00.000Z",
      ),
    ).toThrow(/visionMaxTokens/);
    expect(() =>
      mergeDesktopObserverSettings(
        base,
        { ocrScaleFactor: 5 },
        "2026-12-31T09:02:00.000Z",
      ),
    ).toThrow(/ocrScaleFactor/);
    expect(() =>
      mergeDesktopObserverSettings(
        base,
        { pollIntervalMs: 500 },
        "2026-12-31T09:02:00.000Z",
      ),
    ).toThrow(/pollIntervalMs/);
    expect(() =>
      mergeDesktopObserverSettings(
        base,
        { diffMinChangedPixelRatio: 1.5 },
        "2026-12-31T09:02:00.000Z",
      ),
    ).toThrow(/diffMinChangedPixelRatio/);
  });

  it("buildDesktopVisionPrompt 与 parseDesktopVisionAnalysis 支持 fenced JSON、裸 JSON 与非 JSON 诚实降级", () => {
    const prompt = buildDesktopVisionPrompt("chat_transcript", "测试小号", "关注最新三条");
    expect(prompt).toContain("测试小号");
    expect(prompt).toContain("关注最新三条");
    expect(prompt).toContain("left|right|system|unknown");

    const fenced = [
      "```json",
      JSON.stringify({
        activePeer: "Alice",
        summary: "Alice 询问晚饭",
        confidence: "high",
        messages: [
          { sender: "Alice", side: "left", text: "晚上吃什么？", timeHint: "18:01" },
          { sender: "自己", side: "right", text: "随便", timeHint: "18:02" },
        ],
      }),
      "```",
    ].join("\n");
    const parsedFenced = parseDesktopVisionAnalysis(fenced, "chat_transcript");
    expect(parsedFenced.parsed).toBe(true);
    expect(parsedFenced.activePeer).toBe("Alice");
    expect(parsedFenced.messages).toHaveLength(2);
    expect(parsedFenced.messages[0]?.side).toBe("left");
    expect(parsedFenced.messages[1]?.side).toBe("right");

    const bare = JSON.stringify({
      windowTitle: "记事本",
      summary: "一段草稿",
      keyItems: ["待办 A", "待办 B"],
      confidence: "medium",
    });
    const parsedBare = parseDesktopVisionAnalysis(bare, "general_screen");
    expect(parsedBare.parsed).toBe(true);
    expect(parsedBare.windowTitle).toBe("记事本");
    expect(parsedBare.keyItems).toEqual(["待办 A", "待办 B"]);

    const plain = parseDesktopVisionAnalysis("无法解析为 JSON 的纯文本", "chat_transcript");
    expect(plain.parsed).toBe(false);
    expect(plain.messages).toEqual([]);
    expect(plain.summary).toContain("无法解析为 JSON");
  });
});
