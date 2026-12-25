import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_USAGE_PRICING,
  UsageService,
  calculateCost,
  createModelCallUsageRecord,
  findModelPrice,
  parseUsageRecord,
  updateUsagePricing,
  type ModelCallUsageRecord,
} from "../src/index.js";
import { FilePricingStore, FileUsageStore } from "../src/adapters.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "usage-metering-sec-"));
  tempDirs.push(dir);
  return dir;
}

describe("usage-metering 安全、边界与单价测试", () => {
  it("FileUsageStore 与 FilePricingStore 构造拒绝空路径或相对路径", () => {
    expect(() => new FileUsageStore({ dataDir: "" })).toThrow("非空绝对路径");
    expect(() => new FileUsageStore({ dataDir: "./rel" })).toThrow("非空绝对路径");
    expect(() => new FilePricingStore({ dataDir: "rel" })).toThrow("非空绝对路径");
  });

  it("FileUsageStore.append 拒绝非法日期键以防路径遍历", async () => {
    const dir = await makeTempDir();
    const store = new FileUsageStore({ dataDir: dir });
    const badRecord = {
      ...createModelCallUsageRecord({
        id: "r1",
        at: new Date(2026, 11, 8, 12, 0, 0).toISOString(),
        provider: "deepseek",
        model: "deepseek-chat",
        durationMs: 10,
      }),
      date: "../../evil",
    } as ModelCallUsageRecord;

    await expect(store.append(badRecord)).rejects.toThrow("日期键非法");
  });

  it("FileUsageStore.list 按精确时间范围 [from, to] 过滤，不泄露同日范围外记录", async () => {
    const dir = await makeTempDir();
    const store = new FileUsageStore({ dataDir: dir });
    const t1 = new Date(2026, 11, 8, 9, 0, 0);
    const t2 = new Date(2026, 11, 8, 12, 0, 0);
    const t3 = new Date(2026, 11, 8, 15, 0, 0);

    for (const [id, time] of [
      ["early", t1],
      ["mid", t2],
      ["late", t3],
    ] as const) {
      await store.append(
        createModelCallUsageRecord({
          id,
          at: time.toISOString(),
          provider: "deepseek",
          model: "deepseek-chat",
          durationMs: 5,
        }),
      );
    }

    const listed = await store.list({
      from: new Date(2026, 11, 8, 10, 0, 0),
      to: new Date(2026, 11, 8, 13, 0, 0),
    });
    expect(listed.map((r) => r.id)).toEqual(["mid"]);
  });

  it("findModelPrice 防范原型链属性污染，仅传 totalTokens 时标记为 partial", () => {
    expect(findModelPrice(DEFAULT_USAGE_PRICING, "toString")).toBeUndefined();
    expect(findModelPrice(DEFAULT_USAGE_PRICING, "constructor")).toBeUndefined();
    expect(
      calculateCost(DEFAULT_USAGE_PRICING, "toString", 1000, 1000),
    ).toBeUndefined();

    expect(() =>
      updateUsagePricing(DEFAULT_USAGE_PRICING, {
        models: { constructor: { inputPerMillionTokens: 1, outputPerMillionTokens: 1 } },
      }),
    ).toThrow("非法模型名");

    const record = createModelCallUsageRecord({
      id: "total-only",
      at: new Date(2026, 11, 8, 12, 0, 0).toISOString(),
      provider: "openai",
      model: "gpt-4o",
      durationMs: 100,
      usage: { totalTokens: 500 },
    });
    expect(record.usageStatus).toBe("partial");
    expect(record.totalTokens).toBe(500);

    // 损坏的可选字符串字段不再静默丢弃，而是返回 null 触发 CORRUPT。
    expect(parseUsageRecord({ ...record, sessionId: 12345 })).toBeNull();
  });

  it("maybeCleanup 使用系统时钟基准，不受未来 input.at 污染误删正常文件", async () => {
    const dir = await makeTempDir();
    const store = new FileUsageStore({ dataDir: dir });
    const today = new Date(2026, 11, 8, 12, 0, 0);
    const service = new UsageService({
      store,
      retentionDays: 3,
      now: () => today.toISOString(),
    });

    await service.recordModelCall({
      provider: "deepseek",
      model: "deepseek-chat",
      durationMs: 10,
      at: today.toISOString(),
    });
    // 即使调用方传入未来 1 年的 at，也不应把今天的日文件删掉。
    await service.recordModelCall({
      provider: "deepseek",
      model: "deepseek-chat",
      durationMs: 10,
      at: new Date(2027, 11, 8, 12, 0, 0).toISOString(),
    });

    const dates = await store.availableDates();
    expect(dates).toContain("2026-12-08");
  });

  it("FilePricingStore 归一化模型键并拒绝损坏文件", async () => {
    const dir = await makeTempDir();
    const pricingStore = new FilePricingStore({ dataDir: dir });
    expect(await pricingStore.load()).toEqual(DEFAULT_USAGE_PRICING);

    await writeFile(
      join(dir, "usage-pricing.json"),
      JSON.stringify({
        schemaVersion: 1,
        type: "usage-pricing",
        currency: "usd",
        models: {
          "DeepSeek-Chat": { inputPerMillionTokens: 2, outputPerMillionTokens: 8 },
        },
      }),
      "utf8",
    );
    const loaded = await pricingStore.load();
    expect(loaded.currency).toBe("USD");
    expect(findModelPrice(loaded, "deepseek-chat")).toEqual({
      inputPerMillionTokens: 2,
      outputPerMillionTokens: 8,
    });

    await writeFile(join(dir, "usage-pricing.json"), "{bad", "utf8");
    await expect(pricingStore.load()).rejects.toThrow("不是有效 JSON");
  });
});
