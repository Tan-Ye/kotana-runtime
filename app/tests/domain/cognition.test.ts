import { describe, expect, it } from "vitest";
import { createMessage } from "../../src/domain/message.js";
import {
  CognitionGatewayError,
  estimateRequestInputTokens,
  estimateRequestOutputTokens,
  resolveCognitionProfile,
} from "../../src/domain/cognition.js";

describe("cognition domain", () => {
  it("按 metadata.purpose 准确映射六类既有调用与扩展用途", () => {
    expect(resolveCognitionProfile({ purpose: "chat", channel: "cli" })).toMatchObject({
      level: "L3",
      role: "chat",
      category: "chat",
      autonomous: false,
      priority: "realtime",
    });
    expect(resolveCognitionProfile({ purpose: "chat.stream", channel: "web" })).toMatchObject({
      level: "L3",
      role: "chat",
      category: "chat",
      autonomous: false,
    });
    expect(resolveCognitionProfile({ purpose: "intent.classify" })).toMatchObject({
      level: "L2",
      role: "lightweight",
      category: "chat",
      autonomous: false,
    });
    expect(resolveCognitionProfile({ purpose: "risk.classify" })).toMatchObject({
      level: "L2",
      role: "lightweight",
      category: "chat",
      autonomous: false,
    });
    expect(resolveCognitionProfile({ purpose: "conversation.summary" })).toMatchObject({
      level: "L2",
      role: "lightweight",
      category: "memory",
      autonomous: false,
    });
    expect(resolveCognitionProfile({ purpose: "memory.extract" })).toMatchObject({
      level: "L2",
      role: "lightweight",
      category: "memory",
      autonomous: false,
    });
    expect(resolveCognitionProfile({ purpose: "proactive", channel: "system" })).toMatchObject({
      level: "L3",
      role: "chat",
      category: "autonomous_decision",
      autonomous: true,
      priority: "background",
    });
    expect(resolveCognitionProfile({ purpose: "reflection.daily" })).toMatchObject({
      level: "L4",
      role: "reasoning",
      category: "reflection",
      autonomous: true,
    });
    expect(resolveCognitionProfile({ purpose: "learning.book" })).toMatchObject({
      level: "L3",
      role: "chat",
      category: "learning",
      autonomous: true,
    });
    expect(resolveCognitionProfile({ purpose: "vision.ocr", channel: "system" })).toMatchObject({
      level: "L3",
      role: "vision",
      category: "multimodal",
      autonomous: true,
    });
  });

  it("显式 metadata.cognition 优先于 purpose 映射", () => {
    const profile = resolveCognitionProfile({
      purpose: "chat",
      cognition: {
        level: "L4",
        role: "reasoning",
        category: "reflection",
        autonomous: true,
        priority: "background",
      },
    });
    expect(profile.level).toBe("L4");
    expect(profile.role).toBe("reasoning");
    expect(profile.category).toBe("reflection");
    expect(profile.autonomous).toBe(true);
  });

  it("保守估算覆盖 system、messages、tools 与 maxTokens", () => {
    const request = {
      system: "你是测试助手",
      messages: [createMessage({ role: "user", content: "你好世界".repeat(10) })],
      tools: [{ name: "echo", inputSchema: { type: "object" } }],
    };
    expect(estimateRequestInputTokens(request)).toBeGreaterThan(80);
    expect(estimateRequestOutputTokens(request, "L2")).toBe(512);
    expect(estimateRequestOutputTokens(request, "L3")).toBe(1500);
    expect(estimateRequestOutputTokens(request, "L4")).toBe(4096);
    expect(estimateRequestOutputTokens({ ...request, maxTokens: 200 }, "L4")).toBe(200);
  });

  it("CognitionGatewayError 保留结构化错误码与水位信息", () => {
    const err = new CognitionGatewayError("BUDGET_EXHAUSTED", "已超预算", {
      waterline: "exhausted",
      level: "L3",
      category: "chat",
    });
    expect(err.code).toBe("BUDGET_EXHAUSTED");
    expect(err.waterline).toBe("exhausted");
    expect(err.level).toBe("L3");
    expect(err.category).toBe("chat");
  });
});
