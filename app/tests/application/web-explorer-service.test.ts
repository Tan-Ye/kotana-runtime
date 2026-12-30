import { UsageService, type UsageStore } from "usage-metering";
import { BudgetService } from "usage-metering";
import { describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import { CognitionGatewayService } from "../../src/application/cognition-gateway-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import { WebExplorerService } from "../../src/application/web-explorer-service.js";
import { CognitionGatewayError } from "../../src/domain/cognition.js";
import {
  ExecutionPausedError,
  createExecutionControlState,
  type ExecutionControlState,
} from "../../src/domain/execution-control.js";
import type { ExecutionControlStore } from "../../src/ports/execution-control-store.js";
import {
  WEB_EXPLORER_PORT_ERROR_CODES,
  WebExplorerPortError,
  type WebExplorerConfig,
  type WebExplorerPort,
  type WebExplorerSearchProviderKind,
} from "../../src/ports/web-explorer.js";

class MemoryExecutionControlStore implements ExecutionControlStore {
  private state: ExecutionControlState = createExecutionControlState();

  load(): ExecutionControlState {
    return this.state;
  }

  async save(state: ExecutionControlState): Promise<void> {
    this.state = state;
  }
}

function createFakePort(options?: {
  readonly searchProvider?: WebExplorerSearchProviderKind | null;
  readonly readPage?: WebExplorerPort["readPage"];
}): {
  readonly port: WebExplorerPort;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const searchProvider = options?.searchProvider ?? null;
  const port: WebExplorerPort = {
    isSearchConfigured: () => searchProvider !== null,
    getSearchProviderName: () => searchProvider,
    inspectUrl: async (url) => {
      calls.push(`inspect:${url}`);
      return {
        schemaVersion: 1,
        inputUrl: url,
        normalizedUrl: url,
        protocol: "https:",
        hostname: "example.com",
        port: "",
        resolvedAddresses: ["93.184.216.34"],
        allowed: true,
      };
    },
    readPage:
      options?.readPage ??
      (async (url) => {
        calls.push(`read:${url}`);
        return {
          schemaVersion: 1,
          requestedUrl: url,
          finalUrl: url,
          statusCode: 200,
          contentType: "text/html",
          fetchedAt: "2026-12-30T00:00:00.000Z",
          title: "Example",
          byline: null,
          publishedAt: null,
          siteName: null,
          language: "zh",
          excerpt: "Excerpt",
          text: "Body",
          truncated: false,
          markdown: "Body",
          links: [],
          fromCache: false,
          durationMs: 1,
        };
      }),
    extractLinks: async (url) => {
      calls.push(`links:${url}`);
      return {
        schemaVersion: 1,
        requestedUrl: url,
        finalUrl: url,
        fetchedAt: "2026-12-30T00:00:00.000Z",
        links: [],
        total: 0,
        durationMs: 1,
      };
    },
    readFeed: async (url) => {
      calls.push(`feed:${url}`);
      return {
        schemaVersion: 1,
        requestedUrl: url,
        finalUrl: url,
        fetchedAt: "2026-12-30T00:00:00.000Z",
        feedFormat: "rss",
        feedTitle: "Feed",
        siteUrl: null,
        items: [],
        durationMs: 1,
      };
    },
    search: async (query) => {
      calls.push(`search:${query}`);
      return {
        schemaVersion: 1,
        query,
        provider: searchProvider ?? "unknown",
        fetchedAt: "2026-12-30T00:00:00.000Z",
        items: [],
        durationMs: 1,
      };
    },
  };
  return { port, calls };
}

async function createGatewayWithSpentRatio(ratio: number): Promise<CognitionGatewayService> {
  const budgetService = new BudgetService({
    now: () => "2026-12-30T00:00:00.000Z",
  });
  await budgetService.updateConfig({
    monthlyLimit: 100,
    fallbackPricing: {
      inputPerMillionTokens: 100_000,
      outputPerMillionTokens: 100_000,
    },
  });
  if (ratio > 0) {
    const targetAmount = 100 * ratio;
    const reserved = await budgetService.reserve({
      provider: "fake",
      model: "fake-model",
      category: "chat",
      cognitionLevel: "L3",
      autonomous: false,
      channel: "cli",
      purpose: "seed",
      estimatedInputTokens: Math.round((targetAmount / 100_000) * 1_000_000),
      estimatedOutputTokens: 0,
    });
    if (!reserved.ok) {
      throw new Error(`seed budget failed: ${reserved.reason}`);
    }
    await budgetService.settle(reserved.reservation.id, {
      kind: "actual",
      usage: {
        inputTokens: Math.round((targetAmount / 100_000) * 1_000_000),
        outputTokens: 0,
      },
    });
  }

  const memoryUsageStore: UsageStore = {
    append: async () => undefined,
    list: async () => [],
    availableDates: async () => [],
    cleanup: async () => 0,
  };
  const usageRecorder = new UsageService({ store: memoryUsageStore });
  return new CognitionGatewayService({
    provider: new FakeProvider(),
    budgetService,
    usageRecorder,
    now: () => "2026-12-30T00:00:00.000Z",
  });
}

describe("WebExplorerService（急停与预算门禁）", () => {
  it("急停状态下拦截全部 5 类操作，底层端口调用次数为 0", async () => {
    const executionControl = new ExecutionControlService({
      store: new MemoryExecutionControlStore(),
      now: () => "2026-12-30T00:00:00.000Z",
    });
    await executionControl.pause("测试急停");
    const { port, calls } = createFakePort({ searchProvider: "searxng" });
    const config: WebExplorerConfig = {
      allowProxyFakeIp: false,
      cacheEnabled: false,
      search: { provider: "searxng", endpoint: "http://127.0.0.1:8080" },
    };
    const service = new WebExplorerService({
      port,
      config,
      executionControl,
    });

    const precheck = await service.evaluateAccess("read");
    expect(precheck).toMatchObject({ allowed: false, code: "EXECUTION_PAUSED" });

    await expect(service.inspectUrl("https://example.com")).rejects.toBeInstanceOf(
      ExecutionPausedError,
    );
    await expect(service.readPage("https://example.com")).rejects.toBeInstanceOf(
      ExecutionPausedError,
    );
    await expect(service.extractLinks("https://example.com")).rejects.toBeInstanceOf(
      ExecutionPausedError,
    );
    await expect(service.readFeed("https://example.com/feed.xml")).rejects.toBeInstanceOf(
      ExecutionPausedError,
    );
    await expect(service.search("kotana")).rejects.toBeInstanceOf(
      ExecutionPausedError,
    );

    expect(calls).toHaveLength(0);
    const status = await service.getStatus();
    expect(status.paused).toBe(true);
    expect(status.counters.blockedByPause).toBe(5);
  });

  it("在途请求会被急停立即通过 AbortSignal 中止", async () => {
    const executionControl = new ExecutionControlService({
      store: new MemoryExecutionControlStore(),
      now: () => "2026-12-30T00:00:00.000Z",
    });
    let aborted = false;
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });

    const { port } = createFakePort({
      readPage: async (_url, options) => {
        startedResolve();
        await new Promise<void>((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            },
            { once: true },
          );
        });
        throw new Error("unreachable");
      },
    });

    const service = new WebExplorerService({
      port,
      config: { allowProxyFakeIp: false, cacheEnabled: false },
      executionControl,
    });

    const running = service.readPage("https://example.com/slow");
    await started;
    await executionControl.pause("紧急中止");
    await expect(running).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof WebExplorerPortError &&
        err.code === WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
    );
    expect(aborted).toBe(true);
  });

  it("evaluateAccess 异步等待期间触发急停时由二次校验拦截，底层调用次数为 0", async () => {
    const executionControl = new ExecutionControlService({
      store: new MemoryExecutionControlStore(),
      now: () => "2026-12-30T00:00:00.000Z",
    });
    const { port, calls } = createFakePort();
    const service = new WebExplorerService({
      port,
      config: { allowProxyFakeIp: false, cacheEnabled: false },
      executionControl,
      cognitionGateway: {
        evaluateAccess: async () => {
          // 模拟在异步预算预检窗口内触发了急停。
          await executionControl.pause("等待期间急停");
          return { allowed: true, waterline: "normal" };
        },
        runLocal: (_level, task) => task(),
        getStatus: async () => {
          throw new Error("unused");
        },
      },
    });

    await expect(
      service.readPage("https://example.com", { initiator: "autonomous" }),
    ).rejects.toBeInstanceOf(ExecutionPausedError);
    expect(calls).toHaveLength(0);
    const status = await service.getStatus();
    expect(status.counters.read).toBe(0);
    expect(status.counters.blockedByPause).toBe(1);
  });

  it("传入已中止的 signal 时直接抛 CANCELLED 且不计入操作次数", async () => {
    const { port, calls } = createFakePort();
    const service = new WebExplorerService({
      port,
      config: { allowProxyFakeIp: false, cacheEnabled: false },
    });
    const controller = new AbortController();
    controller.abort();

    await expect(
      service.readPage("https://example.com", { signal: controller.signal }),
    ).rejects.toMatchObject({
      code: WEB_EXPLORER_PORT_ERROR_CODES.CANCELLED,
    });
    expect(calls).toHaveLength(0);
    expect((await service.getStatus()).counters.read).toBe(0);
  });

  it("仅注入处于 paused 的 cognitionGateway 时 getStatus().paused 为 true", async () => {
    const budgetStatus = await new BudgetService({
      now: () => "2026-12-30T00:00:00.000Z",
    }).getStatus();
    const { port } = createFakePort();
    const service = new WebExplorerService({
      port,
      config: { allowProxyFakeIp: false, cacheEnabled: false },
      cognitionGateway: {
        evaluateAccess: async () => ({
          allowed: false,
          code: "AUTONOMOUS_PAUSED",
          waterline: budgetStatus.waterline,
        }),
        runLocal: (_level, task) => task(),
        getStatus: async () => ({
          paused: true,
          budget: budgetStatus,
          routing: {
            defaultProvider: "fake",
            defaultModel: null,
            roles: [],
          },
          counters: { L0: 0, L1: 0, L2: 0, L3: 0, L4: 0 },
          blockedByBudgetCount: 0,
          blockedByPauseCount: 1,
          lastNetworkError: null,
        }),
      },
    });

    expect((await service.getStatus()).paused).toBe(true);
  });

  it("80%~90% 水位（throttle）阻断自主探索，放行用户读取与搜索", async () => {
    const gateway = await createGatewayWithSpentRatio(0.85);
    const { port, calls } = createFakePort({ searchProvider: "brave" });
    const service = new WebExplorerService({
      port,
      config: {
        allowProxyFakeIp: false,
        cacheEnabled: false,
        search: { provider: "brave", apiKey: "secret-brave-key" },
      },
      cognitionGateway: gateway,
    });

    await expect(
      service.readPage("https://example.com", { initiator: "autonomous" }),
    ).rejects.toBeInstanceOf(CognitionGatewayError);
    await expect(
      service.readFeed("https://example.com/feed.xml", {
        initiator: "autonomous",
      }),
    ).rejects.toMatchObject({ code: "BUDGET_THROTTLED" });
    await expect(
      service.search("kotana", { initiator: "autonomous" }),
    ).rejects.toMatchObject({ code: "BUDGET_THROTTLED" });

    // 用户发起的读取与付费搜索仍放行。
    await service.readPage("https://example.com", { initiator: "user" });
    await service.search("kotana", { initiator: "user" });
    expect(calls).toEqual(["read:https://example.com", "search:kotana"]);

    const status = await service.getStatus();
    expect(status.waterline).toBe("throttle");
    expect(status.counters.blockedByBudget).toBe(3);
    expect(JSON.stringify(status)).not.toContain("secret-brave-key");
  });

  it("≥95% 水位（exhausted）阻断用户付费搜索，但放行只读网页与自托管 searxng", async () => {
    const gateway = await createGatewayWithSpentRatio(0.96);

    const bravePort = createFakePort({ searchProvider: "brave" });
    const braveService = new WebExplorerService({
      port: bravePort.port,
      config: {
        allowProxyFakeIp: false,
        cacheEnabled: false,
        search: { provider: "brave", apiKey: "secret-key" },
      },
      cognitionGateway: gateway,
    });
    await expect(
      braveService.search("kotana", { initiator: "user" }),
    ).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });
    await braveService.readPage("https://example.com", { initiator: "user" });
    expect(bravePort.calls).toEqual(["read:https://example.com"]);

    const searxngPort = createFakePort({ searchProvider: "searxng" });
    const searxngService = new WebExplorerService({
      port: searxngPort.port,
      config: {
        allowProxyFakeIp: false,
        cacheEnabled: false,
        search: { provider: "searxng", endpoint: "http://127.0.0.1:8080" },
      },
      cognitionGateway: gateway,
    });
    await searxngService.search("kotana", { initiator: "user" });
    expect(searxngPort.calls).toEqual(["search:kotana"]);
  });

  it("未配置搜索源时预检与调用返回 SEARCH_NOT_CONFIGURED", async () => {
    const { port } = createFakePort({ searchProvider: null });
    const service = new WebExplorerService({
      port,
      config: {
        allowProxyFakeIp: false,
        cacheEnabled: false,
        searchConfigError: "缺少搜索凭据",
      },
    });

    expect(await service.evaluateAccess("search")).toEqual({
      allowed: false,
      code: "SEARCH_NOT_CONFIGURED",
      reason: "缺少搜索凭据",
    });
    await expect(service.search("kotana")).rejects.toMatchObject({
      code: WEB_EXPLORER_PORT_ERROR_CODES.SEARCH_NOT_CONFIGURED,
      message: "缺少搜索凭据",
    });
  });

  it("updateConfig 串行热替换端口与配置、保留累计计数并硬拒绝密钥字段", async () => {
    const initial = createFakePort({ searchProvider: null });
    const next = createFakePort({ searchProvider: "searxng" });
    const order: string[] = [];

    const service = new WebExplorerService({
      port: initial.port,
      config: { allowProxyFakeIp: false, cacheEnabled: true },
      applyConfigUpdate: async (patch) => {
        order.push(`start:${String(patch.allowProxyFakeIp)}`);
        await Promise.resolve();
        order.push(`end:${String(patch.allowProxyFakeIp)}`);
        const allow = patch.allowProxyFakeIp ?? false;
        const cfg: WebExplorerConfig = {
          allowProxyFakeIp: allow,
          cacheEnabled: true,
          search: { provider: "searxng", endpoint: "http://127.0.0.1:8080" },
        };
        return {
          config: cfg,
          port: next.port,
          snapshot: {
            persisted: {
              allowProxyFakeIp: allow,
              cacheEnabled: true,
              searchProvider: "searxng",
              searchEndpoint: "http://127.0.0.1:8080",
              searchDepth: null,
            },
            effective: {
              allowProxyFakeIp: allow,
              cacheEnabled: true,
              cacheDir: null,
              searchConfigured: true,
              searchProvider: "searxng",
              searchEndpoint: "http://127.0.0.1:8080",
              searchDepth: null,
              searchApiKeyConfigured: false,
              searchConfigError: null,
            },
            envOverrides: [],
          },
        };
      },
    });

    await service.inspectUrl("https://example.com/");
    await expect(
      service.updateConfig({ apiKey: "forbidden" } as never),
    ).rejects.toMatchObject({
      code: WEB_EXPLORER_PORT_ERROR_CODES.INVALID_CONFIG,
    });

    await Promise.all([
      service.updateConfig({ allowProxyFakeIp: true }),
      service.updateConfig({ allowProxyFakeIp: false }),
    ]);
    expect(order).toEqual(["start:true", "end:true", "start:false", "end:false"]);

    const status = await service.getStatus();
    expect(status.allowProxyFakeIp).toBe(false);
    expect(status.searchConfigured).toBe(true);
    expect(status.searchProvider).toBe("searxng");
    // 累计计数热更新后不重置。
    expect(status.counters.inspect).toBe(1);
  });
});
