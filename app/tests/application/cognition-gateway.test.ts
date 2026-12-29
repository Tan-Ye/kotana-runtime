import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetService, type RecordModelCallInput } from "usage-metering";
import {
  FileBudgetConfigStore,
  FileBudgetLedgerStore,
} from "usage-metering/adapters";
import { DeepSeekProviderError } from "../../src/adapters/providers/deepseek-provider.js";
import { CognitionGatewayService } from "../../src/application/cognition-gateway-service.js";
import { CognitionGatewayError } from "../../src/domain/cognition.js";
import { createMessage } from "../../src/domain/message.js";
import type {
  Provider,
  ProviderRequest,
  ProviderResponse,
  ProviderStreamEvent,
} from "../../src/ports/provider.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "cognition-gateway-"));
  tempDirs.push(dir);
  return dir;
}

function makeRecorder() {
  const records: RecordModelCallInput[] = [];
  return {
    records,
    recorder: {
      recordModelCall: async (input: RecordModelCallInput) => {
        records.push(input);
        return {} as never;
      },
    },
  };
}

function makeBaseRequest(purpose: string, maxTokens = 200): ProviderRequest {
  return {
    messages: [createMessage({ role: "user", content: "测试请求内容" })],
    maxTokens,
    metadata: { purpose, channel: purpose === "proactive" ? "system" : "cli" },
  };
}

async function createHarness(options: {
  provider: Provider;
  monthlyLimit?: number;
  isPaused?: () => boolean;
  defaultModel?: string;
  configuredRoles?: Partial<Record<"chat" | "lightweight" | "reasoning" | "vision", string>>;
  inputPrice?: number;
  outputPrice?: number;
}) {
  const dataDir = await makeTempDir();
  const budgetService = new BudgetService({
    configStore: new FileBudgetConfigStore({ dataDir }),
    ledgerStore: new FileBudgetLedgerStore({ dataDir }),
    pricingLoader: async () => ({
      currency: "CNY",
      models: {
        "deepseek-chat": {
          inputPerMillionTokens: options.inputPrice ?? 1000,
          outputPerMillionTokens: options.outputPrice ?? 1000,
        },
      },
    }),
    now: () => "2026-12-29T10:00:00.000Z",
  });
  if (options.monthlyLimit !== undefined) {
    await budgetService.updateConfig({ monthlyLimit: options.monthlyLimit });
  }
  const { records, recorder } = makeRecorder();
  const gateway = new CognitionGatewayService({
    provider: options.provider,
    defaultModel: options.defaultModel ?? "deepseek-chat",
    ...(options.configuredRoles === undefined
      ? {}
      : { configuredRoles: options.configuredRoles }),
    budgetService,
    usageRecorder: recorder,
    ...(options.isPaused === undefined ? {} : { isPaused: options.isPaused }),
    now: () => "2026-12-29T10:00:00.000Z",
  });
  return { gateway, budgetService, records };
}

describe("CognitionGatewayService", () => {
  it("L0/L1 本地计算不受暂停与预算耗尽影响，误走云端直接拒绝", async () => {
    const provider: Provider = {
      name: "fake",
      complete: vi.fn(),
    };
    const { gateway, budgetService } = await createHarness({
      provider,
      monthlyLimit: 0.01,
      isPaused: () => true,
    });
    // 耗尽预算
    const r = await budgetService.reserve({
      provider: "fake",
      model: "deepseek-chat",
      category: "chat",
      cognitionLevel: "L3",
      autonomous: false,
      estimatedInputTokens: 10,
      estimatedOutputTokens: 0,
    });
    if (r.ok) {
      await budgetService.settle(r.reservation.id, { kind: "conservative" });
    }

    const l0 = gateway.runLocal("L0", () => 42);
    const l1 = gateway.runLocal("L1", () => true);
    expect(l0).toBe(42);
    expect(l1).toBe(true);

    await expect(
      gateway.complete({
        messages: [createMessage({ role: "user", content: "local" })],
        metadata: {
          cognition: {
            level: "L0",
            role: "lightweight",
            category: "reserve",
            autonomous: false,
            priority: "normal",
          },
        },
      }),
    ).rejects.toMatchObject({ code: "COGNITION_LOCAL_ONLY" });
    expect(provider.complete).not.toHaveBeenCalled();
  });

  it("全局暂停态联动：暂停后新增自主 API 调用 = 0", async () => {
    let paused = true;
    const complete = vi.fn(
      async (): Promise<ProviderResponse> => ({
        content: "ok",
        toolCalls: [],
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 },
      }),
    );
    const { gateway } = await createHarness({
      provider: { name: "deepseek", complete },
      isPaused: () => paused,
    });

    await expect(gateway.complete(makeBaseRequest("proactive"))).rejects.toMatchObject({
      code: "AUTONOMOUS_PAUSED",
    });
    expect(complete).toHaveBeenCalledTimes(0);

    paused = false;
    await gateway.complete(makeBaseRequest("proactive"));
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("五段水位：80% 收紧探索/多模态/L4自主，90% 仅保实时对话与必要记录，95% 硬停", async () => {
    const complete = vi.fn(
      async (): Promise<ProviderResponse> => ({
        content: "ok",
        toolCalls: [],
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    );
    const { gateway, budgetService } = await createHarness({
      provider: { name: "deepseek", complete },
      monthlyLimit: 10,
      inputPrice: 1,
      outputPrice: 1,
    });

    const burnTo = async (target: number) => {
      const current = (await budgetService.getStatus()).settledAmount;
      const diff = target - current;
      if (diff <= 0) return;
      const res = await budgetService.reserve({
        provider: "deepseek",
        model: "deepseek-chat",
        category: "reserve",
        cognitionLevel: "L2",
        autonomous: false,
        estimatedInputTokens: Math.round(diff * 1_000_000),
        estimatedOutputTokens: 0,
      });
      if (!res.ok) throw new Error("预留燃烧失败");
      await budgetService.settle(res.reservation.id, { kind: "conservative" });
    };

    // 82% -> throttle
    await burnTo(8.2);
    await expect(gateway.complete(makeBaseRequest("learning.book"))).rejects.toMatchObject({
      code: "BUDGET_THROTTLED",
    });
    await expect(gateway.complete(makeBaseRequest("vision.ocr"))).rejects.toMatchObject({
      code: "BUDGET_THROTTLED",
    });
    await expect(gateway.complete(makeBaseRequest("reflection.daily"))).rejects.toMatchObject({
      code: "BUDGET_THROTTLED",
    });
    await gateway.complete(makeBaseRequest("chat"));
    expect(complete).toHaveBeenCalledTimes(1);

    // 92% -> chat_only
    await burnTo(9.2);
    await expect(gateway.complete(makeBaseRequest("proactive"))).rejects.toMatchObject({
      code: "BUDGET_THROTTLED",
    });
    await gateway.complete(makeBaseRequest("chat"));
    await gateway.complete(makeBaseRequest("memory.extract"));
    expect(complete).toHaveBeenCalledTimes(3);

    // 96% -> exhausted
    await burnTo(9.6);
    await expect(gateway.complete(makeBaseRequest("chat"))).rejects.toMatchObject({
      code: "BUDGET_EXHAUSTED",
    });
    expect(complete).toHaveBeenCalledTimes(3);
  });

  it("流式调用提前关闭迭代器时仍保守结算，不泄漏在途预留", async () => {
    const provider: Provider = {
      name: "deepseek",
      complete: vi.fn(),
      async *stream(): AsyncIterable<ProviderStreamEvent> {
        yield { type: "text.delta", text: "part-1" };
        yield { type: "text.delta", text: "part-2" };
      },
    };
    const { gateway, budgetService, records } = await createHarness({
      provider,
      monthlyLimit: 100,
    });

    const iter = gateway.stream!(makeBaseRequest("chat.stream"))[
      Symbol.asyncIterator
    ]();
    const first = await iter.next();
    expect(first.value).toEqual({ type: "text.delta", text: "part-1" });
    await iter.return?.(undefined);

    const status = await budgetService.getStatus();
    expect(status.activeReservations).toBe(0);
    expect(status.conservativeSettlementCount).toBe(1);
    expect(records).toHaveLength(1);
    expect(records[0]?.cognitionLevel).toBe("L3");
  });

  it("角色模型路由透传对应 request.model，缺 API Key 释放预留，断网记录诊断", async () => {
    const seenModels: string[] = [];
    let mode: "ok" | "config-error" | "network-error" = "ok";
    const provider: Provider = {
      name: "deepseek",
      complete: vi.fn(async (req: ProviderRequest): Promise<ProviderResponse> => {
        seenModels.push(req.model ?? "");
        if (mode === "config-error") {
          throw new DeepSeekProviderError("configuration", "缺少 apiKey");
        }
        if (mode === "network-error") {
          throw new DeepSeekProviderError("network", "DeepSeek 网络请求失败：fetch failed");
        }
        return {
          content: "ok",
          toolCalls: [],
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 20 },
        };
      }),
    };
    const { gateway, budgetService } = await createHarness({
      provider,
      defaultModel: "deepseek-chat",
      configuredRoles: {
        lightweight: "deepseek-lite",
        reasoning: "deepseek-reasoner",
        vision: "deepseek-vl",
      },
    });

    await gateway.complete(makeBaseRequest("chat"));
    await gateway.complete(makeBaseRequest("intent.classify"));
    await gateway.complete(makeBaseRequest("reflection.daily"));
    await gateway.complete(makeBaseRequest("vision.describe"));
    expect(seenModels).toEqual([
      "deepseek-chat",
      "deepseek-lite",
      "deepseek-reasoner",
      "deepseek-vl",
    ]);

    const beforeConfigFail = (await budgetService.getStatus()).settledAmount;
    mode = "config-error";
    await expect(gateway.complete(makeBaseRequest("chat"))).rejects.toBeInstanceOf(
      DeepSeekProviderError,
    );
    expect((await budgetService.getStatus()).settledAmount).toBe(beforeConfigFail);

    mode = "network-error";
    await expect(gateway.complete(makeBaseRequest("chat"))).rejects.toBeInstanceOf(
      DeepSeekProviderError,
    );
    const status = await gateway.getStatus();
    expect(status.lastNetworkError?.message).toContain("fetch failed");
    // 前 3 次角色模型未配单价按保守结算 + 本次断网保守结算 = 4；
    // 缺 API Key 配置失败已释放不计入保守结算。
    expect(status.budget.conservativeSettlementCount).toBe(4);
  });

  it("并发请求防超支：超限并发直接抛出 BUDGET_EXHAUSTED 且绝不伪造回复", async () => {
    let called = 0;
    const provider: Provider = {
      name: "deepseek",
      complete: async () => {
        called += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          content: "real",
          toolCalls: [],
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 },
        };
      },
    };
    const { gateway } = await createHarness({
      provider,
      monthlyLimit: 0.7,
      inputPrice: 1000,
      outputPrice: 1000,
    });

    // 每次保守估算大约 (70 + 200) / 1e6 * 1000 ≈ 0.27 元 -> 最多放行 2 次
    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, () => gateway.complete(makeBaseRequest("chat", 200))),
    );
    const fulfilled = settled.filter((item) => item.status === "fulfilled");
    const rejected = settled.filter((item) => item.status === "rejected");
    expect(fulfilled.length).toBeLessThanOrEqual(2);
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(called).toBe(fulfilled.length);
    for (const item of rejected) {
      expect(item.reason).toBeInstanceOf(CognitionGatewayError);
    }
  });
});
