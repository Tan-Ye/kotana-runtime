import { describe, expect, it } from "vitest";
import {
  createDispatchUsageRecord,
  createModelCallUsageRecord,
  localDateKey,
  parseUsageRecord,
} from "../../src/domain/usage.js";

const AT = "2026-12-09T02:03:04.000Z";

describe("usage domain", () => {
  it("Provider 返回完整 usage 时记录 known 并补总 token", () => {
    const record = createModelCallUsageRecord({
      id: "call-1",
      at: AT,
      provider: "deepseek",
      model: "deepseek-chat",
      channel: "qq",
      sessionId: "session-1",
      purpose: "chat",
      durationMs: 123,
      usage: { inputTokens: 1200, outputTokens: 300 },
    });

    expect(record.usageStatus).toBe("known");
    expect(record.promptTokens).toBe(1200);
    expect(record.completionTokens).toBe(300);
    expect(record.totalTokens).toBe(1500);
    expect(record.date).toBe(localDateKey(AT));
  });

  it("Provider 不返回 usage 时明确记 unknown，不编造 token", () => {
    const record = createModelCallUsageRecord({
      id: "call-2",
      at: AT,
      provider: "fake",
      model: "fake",
      channel: "cli",
      durationMs: 12,
    });

    expect(record.usageStatus).toBe("unknown");
    expect(record).not.toHaveProperty("promptTokens");
    expect(record).not.toHaveProperty("completionTokens");
    expect(record).not.toHaveProperty("totalTokens");
  });

  it("只返回部分 usage 时记 partial 且不补总 token", () => {
    const record = createModelCallUsageRecord({
      id: "call-3",
      at: AT,
      provider: "deepseek",
      model: "deepseek-chat",
      durationMs: 12,
      usage: { inputTokens: 10 },
    });

    expect(record.usageStatus).toBe("partial");
    expect(record.promptTokens).toBe(10);
    expect(record).not.toHaveProperty("completionTokens");
    expect(record).not.toHaveProperty("totalTokens");
  });

  it("派活记录保留目标 agent、耗时与降级事实", () => {
    const record = createDispatchUsageRecord({
      id: "dispatch-1",
      at: AT,
      agentId: "doubao",
      agentName: "豆包",
      durationMs: 4200,
      degraded: true,
      preferredAgentId: "dsh",
      fallbackReason: "dsh 不可用",
      status: "completed",
    });

    expect(record).toMatchObject({
      kind: "dispatch",
      agentId: "doubao",
      durationMs: 4200,
      degraded: true,
      preferredAgentId: "dsh",
    });
  });

  it("解析时拒绝结构错误的记录", () => {
    expect(parseUsageRecord({ schemaVersion: 1, kind: "model.call" })).toBeNull();
    expect(
      parseUsageRecord({
        schemaVersion: 2,
        kind: "dispatch",
        id: "x",
        at: AT,
        date: "2026-12-09",
        agentId: "dsh",
        durationMs: 1,
        degraded: false,
        status: "completed",
      }),
    ).toBeNull();
  });
});
