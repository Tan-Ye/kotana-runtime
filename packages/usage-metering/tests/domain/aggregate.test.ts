import { describe, expect, it } from "vitest";
import { aggregateUsage } from "../../src/domain/aggregate.js";
import {
  DEFAULT_USAGE_PRICING,
  type UsagePricing,
} from "../../src/domain/pricing.js";
import {
  createDispatchUsageRecord,
  createModelCallUsageRecord,
  type UsageRecord,
} from "../../src/domain/usage.js";

const NOW = new Date(2026, 11, 9, 12, 0, 0);
const TODAY = new Date(2026, 11, 9, 10, 0, 0).toISOString();
const THREE_DAYS_AGO = new Date(2026, 11, 6, 10, 0, 0).toISOString();

function ranges() {
  const today = new Date(2026, 11, 9, 0, 0, 0);
  const week = new Date(2026, 11, 3, 0, 0, 0);
  return {
    today: { from: today, to: NOW },
    last7Days: { from: week, to: NOW },
  };
}

function call(
  id: string,
  at: string,
  channel: "cli" | "qq" | "web" | "system",
  model: string,
  tokens?: { input: number; output: number },
): UsageRecord {
  return createModelCallUsageRecord({
    id,
    at,
    provider: "deepseek",
    model,
    channel,
    durationMs: 100,
    ...(tokens === undefined
      ? {}
      : { usage: { inputTokens: tokens.input, outputTokens: tokens.output } }),
  });
}

describe("aggregateUsage", () => {
  it("按渠道、模型与 agent 聚合，并区分今天和近 7 天", () => {
    const records: UsageRecord[] = [
      call("c1", TODAY, "qq", "deepseek-chat", { input: 100, output: 50 }),
      call("c2", TODAY, "cli", "deepseek-chat", { input: 200, output: 100 }),
      call("c3", THREE_DAYS_AGO, "qq", "deepseek-chat", { input: 10, output: 5 }),
      createDispatchUsageRecord({
        id: "d1",
        at: TODAY,
        agentId: "dsh",
        agentName: "dsh",
        durationMs: 3000,
        degraded: false,
        status: "completed",
      }),
      createDispatchUsageRecord({
        id: "d2",
        at: TODAY,
        agentId: "doubao",
        durationMs: 5000,
        degraded: true,
        preferredAgentId: "dsh",
        fallbackReason: "dsh 不可用",
        status: "completed",
      }),
      createDispatchUsageRecord({
        id: "d3",
        at: THREE_DAYS_AGO,
        agentId: "dsh",
        durationMs: 1000,
        degraded: false,
        status: "failed",
      }),
    ];

    const summary = aggregateUsage(
      records,
      DEFAULT_USAGE_PRICING,
      ranges(),
      NOW.toISOString(),
    );

    expect(summary.today.totals.modelCalls).toBe(2);
    expect(summary.today.totals.promptTokens).toBe(300);
    expect(summary.today.totals.completionTokens).toBe(150);
    expect(summary.today.totals.totalTokens).toBe(450);
    expect(summary.today.totals.dispatches).toBe(2);
    expect(summary.today.totals.degradedDispatches).toBe(1);

    expect(summary.last7Days.totals.modelCalls).toBe(3);
    expect(summary.last7Days.totals.dispatches).toBe(3);

    expect(summary.today.byChannel).toEqual([
      {
        channel: "cli",
        calls: 1,
        promptTokens: 200,
        completionTokens: 100,
        totalTokens: 300,
        unknownUsageCalls: 0,
      },
      {
        channel: "qq",
        calls: 1,
        promptTokens: 100,
        completionTokens: 50,
        totalTokens: 150,
        unknownUsageCalls: 0,
      },
    ]);

    expect(summary.last7Days.byAgent).toEqual([
      {
        agentId: "dsh",
        agentName: "dsh",
        dispatches: 2,
        durationMs: 4000,
        degradedDispatches: 0,
        completed: 1,
        failed: 1,
      },
      {
        agentId: "doubao",
        dispatches: 1,
        durationMs: 5000,
        degradedDispatches: 1,
        completed: 1,
        failed: 0,
      },
    ]);
  });

  it("未配置单价时只给次数和 token，并说明原因", () => {
    const summary = aggregateUsage(
      [call("c1", TODAY, "qq", "deepseek-chat", { input: 10, output: 5 })],
      DEFAULT_USAGE_PRICING,
      ranges(),
      NOW.toISOString(),
    );

    expect(summary.pricing.configured).toBe(false);
    expect(summary.today.cost.available).toBe(false);
    expect(summary.today.cost.amount).toBeNull();
    expect(summary.today.cost.reason).toContain("未配置模型单价");
  });

  it("单价齐全且 usage 完整时按每百万 token 计算金额", () => {
    const pricing: UsagePricing = {
      currency: "CNY",
      models: {
        "deepseek-chat": {
          inputPerMillionTokens: 2,
          outputPerMillionTokens: 8,
        },
      },
    };
    const summary = aggregateUsage(
      [call("c1", TODAY, "qq", "deepseek-chat", { input: 1_000_000, output: 500_000 })],
      pricing,
      ranges(),
      NOW.toISOString(),
    );

    expect(summary.today.cost.available).toBe(true);
    expect(summary.today.cost.amount).toBe(6);
    expect(summary.today.byModel[0]?.cost).toBe(6);
  });

  it("有模型未配置单价时不展示金额并列出模型", () => {
    const pricing: UsagePricing = {
      currency: "CNY",
      models: {
        "deepseek-chat": { inputPerMillionTokens: 2, outputPerMillionTokens: 8 },
      },
    };
    const summary = aggregateUsage(
      [
        call("c1", TODAY, "qq", "deepseek-chat", { input: 10, output: 5 }),
        call("c2", TODAY, "qq", "other-model", { input: 10, output: 5 }),
      ],
      pricing,
      ranges(),
      NOW.toISOString(),
    );

    expect(summary.today.cost.amount).toBeNull();
    expect(summary.today.cost.unpricedModels).toEqual(["other-model"]);
  });

  it("缺 usage 时金额不完整，不能给出伪精确数字", () => {
    const pricing: UsagePricing = {
      currency: "CNY",
      models: {
        "deepseek-chat": { inputPerMillionTokens: 2, outputPerMillionTokens: 8 },
      },
    };
    const summary = aggregateUsage(
      [
        call("c1", TODAY, "qq", "deepseek-chat", { input: 10, output: 5 }),
        call("c2", TODAY, "cli", "deepseek-chat"),
      ],
      pricing,
      ranges(),
      NOW.toISOString(),
    );

    expect(summary.today.totals.unknownUsageCalls).toBe(1);
    expect(summary.today.cost.amount).toBeNull();
    expect(summary.today.cost.reason).toContain("没有返回完整 usage");
  });
});
