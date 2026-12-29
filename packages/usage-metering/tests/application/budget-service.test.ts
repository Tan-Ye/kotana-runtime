import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FileBudgetConfigStore,
  FileBudgetLedgerStore,
} from "../../src/adapters/persistence/file-budget-store.js";
import { BudgetService } from "../../src/application/budget-service.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "budget-service-"));
  tempDirs.push(dir);
  return dir;
}

describe("BudgetService", () => {
  it("支持请求前预留、真实 usage 结算退还差额及重启恢复", async () => {
    const dataDir = await makeTempDir();
    const now = () => "2026-12-29T10:00:00.000Z";
    const service = new BudgetService({
      configStore: new FileBudgetConfigStore({ dataDir }),
      ledgerStore: new FileBudgetLedgerStore({ dataDir }),
      pricingLoader: async () => ({
        currency: "CNY",
        models: {
          "deepseek-chat": {
            inputPerMillionTokens: 2,
            outputPerMillionTokens: 8,
          },
        },
      }),
      now,
    });

    const reserve = await service.reserve({
      provider: "deepseek",
      model: "deepseek-chat",
      category: "chat",
      cognitionLevel: "L3",
      autonomous: false,
      channel: "cli",
      purpose: "chat",
      estimatedInputTokens: 100_000,
      estimatedOutputTokens: 100_000,
    });
    expect(reserve.ok).toBe(true);
    if (!reserve.ok) return;
    expect(reserve.reservation.reservedAmount).toBe(1);

    const mid = await service.getStatus();
    expect(mid.reservedAmount).toBe(1);
    expect(mid.settledAmount).toBe(0);

    const settled = await service.settle(reserve.reservation.id, {
      kind: "actual",
      usage: { inputTokens: 10_000, outputTokens: 10_000 },
    });
    expect(settled?.settlementMode).toBe("actual");
    expect(settled?.settledAmount).toBeCloseTo(0.1, 6);

    // 幂等重复结算不会二次扣款。
    const dup = await service.settle(reserve.reservation.id, {
      kind: "conservative",
      error: "dup",
    });
    expect(dup).toBeNull();

    // 模拟重启：新建实例从 ledger-2026-12.jsonl 精确恢复。
    const reloaded = new BudgetService({
      configStore: new FileBudgetConfigStore({ dataDir }),
      ledgerStore: new FileBudgetLedgerStore({ dataDir }),
      now,
    });
    const afterRestart = await reloaded.getStatus();
    expect(afterRestart.settledAmount).toBeCloseTo(0.1, 6);
    expect(afterRestart.reservedAmount).toBe(0);
    expect(afterRestart.byCategory.find((item) => item.category === "chat")?.spent).toBeCloseTo(0.1, 6);
  });

  it("并发预留原子防超支：总上限 1 元时超出预留立即拒绝", async () => {
    const dataDir = await makeTempDir();
    const service = new BudgetService({
      configStore: new FileBudgetConfigStore({ dataDir }),
      ledgerStore: new FileBudgetLedgerStore({ dataDir }),
      pricingLoader: async () => ({
        currency: "CNY",
        models: {
          "deepseek-chat": {
            inputPerMillionTokens: 100,
            outputPerMillionTokens: 100,
          },
        },
      }),
      now: () => "2026-12-29T10:00:00.000Z",
    });
    await service.updateConfig({ monthlyLimit: 1 });

    // 每次预留估算 0.3 元；总上限 1 元，最多放行 3 笔（0.9 元）。
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        service.reserve({
          provider: "deepseek",
          model: "deepseek-chat",
          category: "chat",
          cognitionLevel: "L3",
          autonomous: false,
          estimatedInputTokens: 2000,
          estimatedOutputTokens: 1000,
        }),
      ),
    );
    const allowed = results.filter((item) => item.ok);
    const rejected = results.filter((item) => !item.ok);
    expect(allowed).toHaveLength(3);
    expect(rejected).toHaveLength(2);
    expect(rejected[0]).toMatchObject({ ok: false, code: "BUDGET_EXHAUSTED" });

    const status = await service.getStatus();
    expect(status.effectiveSpent).toBeCloseTo(0.9, 6);
    expect(status.activeReservations).toBe(3);
  });

  it("失败或缺少 usage 时按保守金额结算；released 全额释放", async () => {
    const dataDir = await makeTempDir();
    const service = new BudgetService({
      configStore: new FileBudgetConfigStore({ dataDir }),
      ledgerStore: new FileBudgetLedgerStore({ dataDir }),
      now: () => "2026-12-29T10:00:00.000Z",
    });

    const r1 = await service.reserve({
      provider: "deepseek",
      model: "deepseek-chat",
      category: "chat",
      cognitionLevel: "L3",
      autonomous: false,
      estimatedInputTokens: 100_000,
      estimatedOutputTokens: 0,
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    const s1 = await service.settle(r1.reservation.id, {
      kind: "conservative",
      error: "network timeout",
    });
    expect(s1?.settlementMode).toBe("conservative");
    expect(s1?.settledAmount).toBe(r1.reservation.reservedAmount);

    const r2 = await service.reserve({
      provider: "deepseek",
      model: "deepseek-chat",
      category: "chat",
      cognitionLevel: "L3",
      autonomous: false,
      estimatedInputTokens: 50_000,
      estimatedOutputTokens: 0,
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    const s2 = await service.settle(r2.reservation.id, { kind: "actual" });
    expect(s2?.settlementMode).toBe("conservative");
    expect(s2?.settledAmount).toBe(r2.reservation.reservedAmount);

    const r3 = await service.reserve({
      provider: "deepseek",
      model: "deepseek-chat",
      category: "chat",
      cognitionLevel: "L3",
      autonomous: false,
      estimatedInputTokens: 50_000,
      estimatedOutputTokens: 0,
    });
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    const s3 = await service.settle(r3.reservation.id, { kind: "released" });
    expect(s3).toBeNull();

    const status = await service.getStatus();
    expect(status.conservativeSettlementCount).toBe(2);
    expect(status.settledAmount).toBeCloseTo(
      r1.reservation.reservedAmount + r2.reservation.reservedAmount,
      6,
    );
  });

  it("跨自然月自动切换并重置月度消耗与水位告警", async () => {
    const dataDir = await makeTempDir();
    let currentTime = "2026-12-31T15:00:00.000Z";
    const events: string[] = [];
    const service = new BudgetService({
      configStore: new FileBudgetConfigStore({ dataDir }),
      ledgerStore: new FileBudgetLedgerStore({ dataDir }),
      now: () => currentTime,
      onWaterlineChange: (event) => events.push(`${event.month}:${event.current}`),
    });
    await service.updateConfig({ monthlyLimit: 1 });

    const dec = await service.reserve({
      provider: "deepseek",
      model: "deepseek-chat",
      category: "chat",
      cognitionLevel: "L3",
      autonomous: false,
      estimatedInputTokens: 100_000,
      estimatedOutputTokens: 20_000,
    });
    expect(dec.ok).toBe(true);
    if (!dec.ok) return;
    await service.settle(dec.reservation.id, {
      kind: "conservative",
      error: "no usage",
    });
    expect(events.some((item) => item.startsWith("2026-12:"))).toBe(true);

    currentTime = "2027-01-02T02:00:00.000Z";
    const janStatus = await service.getStatus();
    expect(janStatus.month).toBe("2027-01");
    expect(janStatus.settledAmount).toBe(0);
    expect(janStatus.waterline).toBe("normal");
  });

  it("账本文件损坏时明确抛错不静默吞错", async () => {
    const dataDir = await makeTempDir();
    await mkdir(join(dataDir, "budget"), { recursive: true });
    await writeFile(
      join(dataDir, "budget", "ledger-2026-12.jsonl"),
      "{not-json\n",
      "utf8",
    );

    const service = new BudgetService({
      configStore: new FileBudgetConfigStore({ dataDir }),
      ledgerStore: new FileBudgetLedgerStore({ dataDir }),
      now: () => "2026-12-29T10:00:00.000Z",
    });

    await expect(service.getStatus()).rejects.toThrow(/预算账本不是有效 JSON/u);
  });
});
