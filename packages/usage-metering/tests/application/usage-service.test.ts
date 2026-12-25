import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilePricingStore } from "../../src/adapters/persistence/file-pricing-store.js";
import { FileUsageStore } from "../../src/adapters/persistence/file-usage-store.js";
import { UsageService } from "../../src/application/usage-service.js";
import { createModelCallUsageRecord } from "../../src/domain/usage.js";

async function makeDataDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "usage-service-"));
}

async function makeService(dataDir: string, retentionDays = 30) {
  const store = new FileUsageStore({ dataDir });
  return {
    store,
    service: new UsageService({
      store,
      pricingStore: new FilePricingStore({ dataDir }),
      retentionDays,
      now: () => "2026-12-09T10:00:00.000Z",
    }),
  };
}

describe("UsageService", () => {
  it("记录模型调用与派活并聚合", async () => {
    const dataDir = await makeDataDir();
    const { service } = await makeService(dataDir);

    await service.recordModelCall({
      provider: "deepseek",
      model: "deepseek-chat",
      channel: "qq",
      sessionId: "session-1",
      purpose: "chat",
      durationMs: 120,
      usage: { inputTokens: 100, outputTokens: 50 },
      at: "2026-12-09T02:00:00.000Z",
    });
    await service.recordDispatch({
      id: "dispatch-1",
      agentId: "dsh",
      agentName: "dsh",
      durationMs: 3000,
      degraded: false,
      status: "completed",
      at: "2026-12-09T02:01:00.000Z",
    });

    const summary = await service.summary({
      now: new Date(2026, 11, 9, 12),
    });

    expect(summary.today.totals.modelCalls).toBe(1);
    expect(summary.today.totals.promptTokens).toBe(100);
    expect(summary.today.totals.dispatches).toBe(1);
    expect(summary.today.byChannel[0]).toMatchObject({
      channel: "qq",
      calls: 1,
    });
    expect(summary.today.byAgent[0]).toMatchObject({
      agentId: "dsh",
      dispatches: 1,
    });
  });

  it("未配置单价时聚合结果不包含金额", async () => {
    const dataDir = await makeDataDir();
    const { service } = await makeService(dataDir);

    await service.recordModelCall({
      provider: "deepseek",
      model: "deepseek-chat",
      channel: "cli",
      durationMs: 10,
      usage: { inputTokens: 10, outputTokens: 5 },
      at: "2026-12-09T02:00:00.000Z",
    });

    const summary = await service.summary({
      now: new Date(2026, 11, 9, 12),
    });

    expect(summary.pricing.configured).toBe(false);
    expect(summary.today.cost.amount).toBeNull();
  });

  it("保存单价后按真实 token 计算金额", async () => {
    const dataDir = await makeDataDir();
    const { service } = await makeService(dataDir);

    await service.updatePricing({
      currency: "cny",
      models: {
        "deepseek-chat": {
          inputPerMillionTokens: 2,
          outputPerMillionTokens: 8,
        },
      },
    });

    await service.recordModelCall({
      provider: "deepseek",
      model: "deepseek-chat",
      channel: "cli",
      durationMs: 10,
      usage: { inputTokens: 1_000_000, outputTokens: 500_000 },
      at: "2026-12-09T02:00:00.000Z",
    });

    const pricing = await service.getPricing();
    expect(pricing.currency).toBe("CNY");

    const summary = await service.summary({
      now: new Date(2026, 11, 9, 12),
    });
    expect(summary.today.cost.amount).toBe(6);
  });

  it("记录时触发保留期清理", async () => {
    const dataDir = await makeDataDir();
    const { service, store } = await makeService(dataDir, 3);

    await store.append(
      createModelCallUsageRecord({
        id: "old",
        at: "2026-12-01T08:00:00.000Z",
        provider: "deepseek",
        model: "deepseek-chat",
        channel: "cli",
        durationMs: 1,
      }),
    );

    await service.recordModelCall({
      provider: "deepseek",
      model: "deepseek-chat",
      channel: "cli",
      durationMs: 1,
      at: "2026-12-09T08:00:00.000Z",
    });

    await expect(store.availableDates()).resolves.toEqual(["2026-12-09"]);
  });

  it("导出近 7 天的原始 JSONL", async () => {
    const dataDir = await makeDataDir();
    const { service } = await makeService(dataDir);

    await service.recordModelCall({
      provider: "fake",
      model: "fake",
      channel: "web",
      durationMs: 5,
      at: "2026-12-09T02:00:00.000Z",
    });

    const result = await service.export({
      days: 7,
      now: new Date(2026, 11, 9, 12),
    });
    const lines = result.content.trim().split("\n");

    expect(result.recordCount).toBe(1);
    expect(result.fileName).toBe("kotana-usage-2026-12-09.jsonl");
    expect(JSON.parse(lines[0]!)).toMatchObject({
      kind: "model.call",
      usageStatus: "unknown",
    });

    const files = await readdir(join(dataDir, "usage"));
    expect(files).toContain("usage-2026-12-09.jsonl");
    const raw = await readFile(
      join(dataDir, "usage", "usage-2026-12-09.jsonl"),
      "utf8",
    );
    expect(raw).toContain('"usageStatus":"unknown"');
  });
});
