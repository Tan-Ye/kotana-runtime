import { describe, expect, it } from "vitest";
import {
  DEFAULT_BUDGET_CONFIG,
  createBudgetLedgerRecord,
  estimateConservativeCost,
  evaluateBudgetPolicy,
  evaluateWaterline,
  isBudgetConfig,
  parseBudgetLedgerRecord,
  updateBudgetConfig,
} from "../../src/domain/budget.js";
import {
  createModelCallUsageRecord,
  parseUsageRecord,
} from "../../src/domain/usage.js";

describe("budget domain", () => {
  it("默认配置合法且月度上限为 100 CNY", () => {
    expect(isBudgetConfig(DEFAULT_BUDGET_CONFIG)).toBe(true);
    expect(DEFAULT_BUDGET_CONFIG.monthlyLimit).toBe(100);
    expect(DEFAULT_BUDGET_CONFIG.currency).toBe("CNY");
  });

  it("只修改月度上限时等比缩放分项且总和不超过上限", () => {
    const updated = updateBudgetConfig(DEFAULT_BUDGET_CONFIG, {
      monthlyLimit: 50,
    });
    const sum = Object.values(updated.allocations).reduce((a, b) => a + b, 0);
    expect(updated.monthlyLimit).toBe(50);
    expect(sum).toBeLessThanOrEqual(50);
    expect(updated.allocations.chat).toBeCloseTo(17.5, 2);
  });

  it("拒绝总和超限的分项配比与非法阈值顺序", () => {
    expect(() =>
      updateBudgetConfig(DEFAULT_BUDGET_CONFIG, {
        allocations: { chat: 99 },
      }),
    ).toThrow(/不能超过月度上限/u);

    expect(() =>
      updateBudgetConfig(DEFAULT_BUDGET_CONFIG, {
        thresholds: { warn: 0.85, throttle: 0.8 },
      }),
    ).toThrow(/水位阈值/u);
  });

  it("五段水位阈值边界准确", () => {
    expect(evaluateWaterline(59.99, 100, 59.99)).toBe("normal");
    expect(evaluateWaterline(60, 100, 60)).toBe("warning");
    expect(evaluateWaterline(80, 100, 80)).toBe("throttle");
    expect(evaluateWaterline(90, 100, 90)).toBe("chat_only");
    expect(evaluateWaterline(95, 100, 95)).toBe("exhausted");
    expect(evaluateWaterline(50, 100, 100.01)).toBe("exhausted");
  });

  it("五段水位政策准确拦截与放行", () => {
    expect(
      evaluateBudgetPolicy({
        waterline: "throttle",
        category: "learning",
        cognitionLevel: "L3",
        autonomous: true,
        projectedExceedsLimit: false,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateBudgetPolicy({
        waterline: "throttle",
        category: "chat",
        cognitionLevel: "L3",
        autonomous: false,
        projectedExceedsLimit: false,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateBudgetPolicy({
        waterline: "chat_only",
        category: "autonomous_decision",
        cognitionLevel: "L3",
        autonomous: true,
        projectedExceedsLimit: false,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateBudgetPolicy({
        waterline: "chat_only",
        category: "reflection",
        cognitionLevel: "L4",
        autonomous: false,
        projectedExceedsLimit: false,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateBudgetPolicy({
        waterline: "chat_only",
        category: "chat",
        cognitionLevel: "L3",
        autonomous: false,
        projectedExceedsLimit: false,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateBudgetPolicy({
        waterline: "chat_only",
        category: "memory",
        cognitionLevel: "L2",
        autonomous: false,
        projectedExceedsLimit: false,
      }).allowed,
    ).toBe(true);
    expect(
      evaluateBudgetPolicy({
        waterline: "exhausted",
        category: "chat",
        cognitionLevel: "L3",
        autonomous: false,
        projectedExceedsLimit: false,
      }),
    ).toMatchObject({ allowed: false, code: "BUDGET_EXHAUSTED" });
  });

  it("未配置模型单价时使用兜底单价做保守预留估算", () => {
    const fallback = estimateConservativeCost({
      pricing: { currency: "CNY", models: {} },
      fallbackPricing: { inputPerMillionTokens: 4, outputPerMillionTokens: 16 },
      model: "deepseek-chat",
      estimatedInputTokens: 1000,
      estimatedOutputTokens: 500,
    });
    expect(fallback.usedFallbackPricing).toBe(true);
    expect(fallback.amount).toBeCloseTo(0.012, 6);

    const tiny = estimateConservativeCost({
      pricing: { currency: "CNY", models: {} },
      fallbackPricing: { inputPerMillionTokens: 4, outputPerMillionTokens: 16 },
      model: "deepseek-chat",
      estimatedInputTokens: 1,
      estimatedOutputTokens: 0,
    });
    expect(tiny.amount).toBe(0.0001);
  });

  it("账本记录与用量记录兼容解析（含旧记录缺省认知字段）", () => {
    const ledger = createBudgetLedgerRecord({
      id: "led-1",
      reservationId: "res-1",
      at: "2026-12-29T10:00:00.000Z",
      provider: "deepseek",
      model: "deepseek-chat",
      category: "chat",
      cognitionLevel: "L3",
      autonomous: false,
      channel: "cli",
      purpose: "chat",
      reservedAmount: 0.05,
      settledAmount: 0.02,
      settlementMode: "actual",
      promptTokens: 1000,
      completionTokens: 500,
      totalTokens: 1500,
    });
    expect(parseBudgetLedgerRecord(ledger)).toEqual(ledger);
    expect(parseBudgetLedgerRecord({ ...ledger, month: "2026-13" })).toBeNull();

    const usageWithCognition = createModelCallUsageRecord({
      id: "u-1",
      at: "2026-12-29T10:00:00.000Z",
      provider: "deepseek",
      model: "deepseek-chat",
      channel: "cli",
      durationMs: 120,
      cognitionLevel: "L2",
      budgetCategory: "memory",
    });
    expect(parseUsageRecord(usageWithCognition)).toMatchObject({
      cognitionLevel: "L2",
      budgetCategory: "memory",
    });

    const legacyUsage = {
      schemaVersion: 1,
      kind: "model.call",
      id: "u-old",
      at: "2026-12-01T10:00:00.000Z",
      date: "2026-12-01",
      provider: "deepseek",
      model: "deepseek-chat",
      channel: "cli",
      durationMs: 50,
      usageStatus: "unknown",
    };
    expect(parseUsageRecord(legacyUsage)).toEqual(legacyUsage);
  });
});
