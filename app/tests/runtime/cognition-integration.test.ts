import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntime } from "../../src/runtime/create-runtime.js";
import { createWebConsoleService } from "../../src/runtime/web-console-service.js";
import { DeepSeekProviderError } from "../../src/adapters/providers/deepseek-provider.js";
import type { Provider, ProviderResponse } from "../../src/ports/provider.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "cognition-runtime-"));
  tempDirs.push(dir);
  return dir;
}

describe("Stage 3 runtime integration", () => {
  it("createRuntime 保持同步，并经由认知网关串联预算、暂停与控制面", async () => {
    const dataDir = await makeTempDir();
    const complete = vi.fn(
      async (): Promise<ProviderResponse> => ({
        content: "你好，我是本地运行中的测试回复。",
        toolCalls: [],
        finishReason: "stop",
        usage: { inputTokens: 120, outputTokens: 30 },
      }),
    );
    const fakeProvider: Provider = { name: "deepseek", complete };

    const runtime = createRuntime({
      config: {
        dataDir,
        installDir: dataDir,
        environment: "development",
        mode: "headless",
      },
      providerConfig: {
        provider: "deepseek",
        model: "deepseek-chat",
        timeoutMs: 5000,
      },
      provider: fakeProvider,
    });

    // 确认 createRuntime 返回同步对象而非 Promise。
    expect(runtime).not.toBeInstanceOf(Promise);
    expect(runtime.cognitionGateway).toBeDefined();
    expect(runtime.budgetService).toBeDefined();

    const web = createWebConsoleService(runtime);
    const initialStatus = (await web.handle("budget.status", null)) as {
      budget: { monthlyLimit: number; currency: string; waterline: string };
      routing: { defaultModel: string };
    };
    expect(initialStatus.budget.monthlyLimit).toBe(100);
    expect(initialStatus.budget.currency).toBe("CNY");
    expect(initialStatus.budget.waterline).toBe("normal");
    expect(initialStatus.routing.defaultModel).toBe("deepseek-chat");

    await web.handle("budget.config.update", { monthlyLimit: 80 });
    await web.handle("cognition.routing.update", {
      roles: { reasoning: "deepseek-reasoner" },
    });

    const updatedStatus = (await web.handle("budget.status", null)) as {
      budget: { monthlyLimit: number };
      routing: { roles: { role: string; configuredModel: string | null }[] };
    };
    expect(updatedStatus.budget.monthlyLimit).toBe(80);
    expect(
      updatedStatus.routing.roles.find((r) => r.role === "reasoning")?.configuredModel,
    ).toBe("deepseek-reasoner");

    // 暂停态联动：proactive 自主调用被拦截为 0 次。
    await web.handle("control.pause", { reason: "验证暂停联动" });
    await expect(runtime.proactiveService.triggerNow()).rejects.toThrow(/暂停/u);
    expect(complete).toHaveBeenCalledTimes(0);

    // 恢复后可继续正常对话与记忆结算。
    await web.handle("control.resume", null);
    await runtime.runtimeService.run({
      content: "你好",
      origin: "cli",
    });
    expect(complete).toHaveBeenCalled();

    const afterChat = (await web.handle("budget.status", null)) as {
      budget: { settledAmount: number; totalSettlementCount: number };
      counters: { L3: number };
    };
    expect(afterChat.budget.totalSettlementCount).toBeGreaterThanOrEqual(1);
    expect(afterChat.budget.settledAmount).toBeGreaterThan(0);
    expect(afterChat.counters.L3).toBeGreaterThanOrEqual(1);
  });

  it("断网与超时异常不致 Runtime 崩溃，本地 L0/L1 与状态读取仍正常", async () => {
    const dataDir = await makeTempDir();
    const brokenProvider: Provider = {
      name: "deepseek",
      complete: async () => {
        throw new DeepSeekProviderError("network", "DeepSeek 网络请求失败：fetch failed");
      },
    };
    const runtime = createRuntime({
      config: {
        dataDir,
        installDir: dataDir,
        environment: "development",
        mode: "headless",
      },
      providerConfig: {
        provider: "deepseek",
        model: "deepseek-chat",
        timeoutMs: 1000,
      },
      provider: brokenProvider,
    });

    await expect(
      runtime.runtimeService.run({ content: "离线测试", origin: "cli" }),
    ).rejects.toThrow(/网络请求失败/u);

    expect(runtime.cognitionGateway.runLocal("L0", () => "alive")).toBe("alive");
    const status = await runtime.cognitionGateway.getStatus();
    expect(status.lastNetworkError?.message).toContain("fetch failed");
    expect(status.budget.conservativeSettlementCount).toBeGreaterThanOrEqual(1);
  });
});
