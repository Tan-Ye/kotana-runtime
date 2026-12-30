import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryService, MemoryWriter } from "persistent-memory";
import { FileMemoryStore, FileWriteQueue } from "persistent-memory/adapters";
import { BudgetService, UsageService } from "usage-metering";
import {
  FileBudgetConfigStore,
  FileBudgetLedgerStore,
  FilePricingStore,
  FileUsageStore,
} from "usage-metering/adapters";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileExecutionControlStore } from "../../src/adapters/persistence/file-execution-control-store.js";
import { FileHomeSpace } from "../../src/adapters/persistence/file-home-space.js";
import { FileLifeStore } from "../../src/adapters/persistence/file-life-store.js";
import { CognitionGatewayService } from "../../src/application/cognition-gateway-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import { ExperienceService } from "../../src/application/experience-service.js";
import { LifeEngineService } from "../../src/application/life-engine-service.js";
import { WebExplorerService } from "../../src/application/web-explorer-service.js";
import { readExperienceMetadata } from "../../src/domain/experience.js";
import { createInitialLifeState } from "../../src/domain/life.js";
import type { WebExplorerPort } from "../../src/ports/web-explorer.js";
import type { Provider, ProviderResponse } from "../../src/ports/provider.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function createWebExploreRig() {
  const dataDir = await mkdtemp(join(tmpdir(), "kotana-life-web-"));
  tempDirs.push(dataDir);

  let currentMs = Date.parse("2026-12-30T14:00:00+08:00");
  const now = () => new Date(currentMs).toISOString();
  const advanceMs = (ms: number) => {
    currentMs += ms;
  };

  const writeQueue = new FileWriteQueue();
  const memoryStore = new FileMemoryStore({ dataDir, writeQueue });
  const memoryService = new MemoryService({ memoryStore, now });
  const memoryWriter = new MemoryWriter({ memoryService, now });
  const experienceService = new ExperienceService({
    memoryService,
    memoryWriter,
    now,
  });

  const usageService = new UsageService({
    store: new FileUsageStore({ dataDir, writeQueue }),
    pricingStore: new FilePricingStore({ dataDir, writeQueue }),
  });
  const budgetService = new BudgetService({
    configStore: new FileBudgetConfigStore({ dataDir, writeQueue }),
    ledgerStore: new FileBudgetLedgerStore({ dataDir, writeQueue }),
    pricingLoader: () => usageService.getPricing(),
    now,
  });
  const executionControl = new ExecutionControlService({
    store: new FileExecutionControlStore({ dataDir, writeQueue }),
    now,
  });

  const provider: Provider = {
    name: "fake",
    async complete(): Promise<ProviderResponse> {
      return {
        content: JSON.stringify({
          summary: "读完了这篇来自订阅源的真实文章。",
          takeaway: "证据链能防止把未读内容误当成亲身经历。",
          question: "如何在订阅更新增多时控制阅读节奏？",
          goalTitle: "控制订阅阅读节奏",
        }),
        toolCalls: [],
        finishReason: "stop",
      };
    },
  };

  const cognitionGateway = new CognitionGatewayService({
    provider,
    budgetService,
    usageRecorder: usageService,
    isPaused: () => executionControl.isPaused(),
    now,
  });

  const port: WebExplorerPort = {
    isSearchConfigured: () => false,
    getSearchProviderName: () => null,
    inspectUrl: vi.fn(async (url: string) => ({
      schemaVersion: 1 as const,
      inputUrl: url,
      normalizedUrl: url,
      protocol: "https:" as const,
      hostname: "example.com",
      port: "",
      resolvedAddresses: ["93.184.216.34"],
      allowed: true as const,
    })),
    readFeed: vi.fn(async (url: string) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      fetchedAt: now(),
      feedFormat: "rss" as const,
      feedTitle: "示例技术周刊",
      siteUrl: "https://example.com/",
      items: [
        {
          id: "post-1",
          title: "关于本地优先架构",
          url: "https://example.com/posts/local-first",
          summary: "摘要",
          author: "作者",
          publishedAt: now(),
        },
      ],
      durationMs: 2,
    })),
    readPage: vi.fn(async (url: string) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      statusCode: 200,
      contentType: "text/html",
      fetchedAt: now(),
      title: "关于本地优先架构",
      byline: "作者",
      publishedAt: now(),
      siteName: "Example",
      language: "zh",
      excerpt: "摘要",
      text: "本地优先架构要求数据事实来源位于用户设备，并保留完整可验证的证据链。",
      truncated: false,
      markdown: "本地优先架构要求数据事实来源位于用户设备。",
      links: [],
      fromCache: false,
      durationMs: 3,
    })),
    extractLinks: vi.fn(async (url: string) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      fetchedAt: now(),
      links: [],
      total: 0,
      durationMs: 1,
    })),
    search: vi.fn(async () => {
      throw new Error("not used");
    }),
  };

  const webExplorerService = new WebExplorerService({
    port,
    config: { allowProxyFakeIp: false, cacheEnabled: false },
    executionControl,
    cognitionGateway,
  });

  const lifeStore = new FileLifeStore({ dataDir, writeQueue });
  const homeSpace = new FileHomeSpace({ dataDir });
  const delivered: string[] = [];

  const engine = new LifeEngineService({
    lifeStore,
    homeSpace,
    cognitionGateway,
    experienceService,
    memoryService,
    individualReader: {
      getSnapshot: async () =>
        ({
          state: {
            identity: { individualId: "ind-web-test" },
            personality: {
              current: {
                openness: 0.85,
                curiosity: 0.9,
                creativity: 0.5,
                conscientiousness: 0.4,
                extraversion: 0.4,
                empathy: 0.5,
                warmth: 0.5,
                reflectiveness: 0.5,
                humor: 0.4,
                assertiveness: 0.4,
                independence: 0.6,
                confidence: 0.5,
                emotionalStability: 0.7,
                caution: 0.4,
              },
            },
          },
        }) as never,
    },
    executionControl,
    proactiveDelivery: {
      deliver: async (text: string) => {
        delivered.push(text);
        return { delivered: true, channel: "system", attempts: [] } as never;
      },
    },
    webExplorerService,
    now,
  });

  // 预置高求知与新鲜感状态，让 read_web 在探索分带中自然胜出。
  const seed = createInitialLifeState(now());
  await lifeStore.saveState({
    ...seed,
    energy: 0.92,
    needs: {
      ...seed.needs,
      curiosity: 0.96,
      novelty: 0.96,
      order: 0.1,
      creation: 0.1,
      expression: 0.1,
      rest: 0.05,
    },
  });

  return {
    dataDir,
    engine,
    lifeStore,
    homeSpace,
    memoryService,
    budgetService,
    executionControl,
    port,
    delivered,
    advanceMs,
    now,
  };
}

describe("LifeEngine 自主网页与 RSS 订阅探索", () => {
  it("完成 RSS 首条未读抓取→笔记落盘→已读登记→疑问目标→证据链→轻分享，且二次触发防重复抓读", async () => {
    const rig = await createWebExploreRig();
    await rig.engine.start();
    await rig.engine.updateSettings({
      webExploreEnabled: true,
      webFeedUrls: ["https://example.com/rss.xml"],
    });

    const first = await rig.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(first.activity?.kind).toBe("read_web");
    expect(first.activity?.status).toBe("completed");
    expect(first.activity?.outputFiles).toHaveLength(1);
    expect(first.shared).toBe(true);
    expect(rig.delivered[0]).toContain("关于本地优先架构");

    // 验证笔记已落盘且包含来源 URL 与订阅源信息。
    const notePath = join(rig.dataDir, "home", first.activity!.outputFiles[0]!);
    const noteContent = await readFile(notePath, "utf8");
    expect(noteContent).toContain("https://example.com/posts/local-first");
    expect(noteContent).toContain("示例技术周刊");

    // 验证 ExperienceService 写入了完整证据链。
    const memories = await rig.memoryService.list({ status: "active" });
    const webMemory = memories.find((m) => m.tags?.includes("web"));
    expect(webMemory).toBeDefined();
    const meta = readExperienceMetadata(webMemory!);
    expect(meta.subjectType).toBe("self");
    expect(meta.source).toBe("reading");
    expect(meta.verification).toBe("confirmed");
    expect(meta.evidenceIds).toContain("web:url:https://example.com/posts/local-first");
    expect(meta.evidenceIds).toContain("web:feed:https://example.com/rss.xml");
    expect(
      meta.evidenceIds.some((id) => id.startsWith("home:Notes/web-")),
    ).toBe(true);

    // 验证产生了延伸疑问目标。
    const goals = await rig.engine.listGoals();
    expect(goals.some((g) => g.title === "控制订阅阅读节奏")).toBe(true);

    // 推进超过 30 分钟冷却期，RSS 无新条目时应跳过且不重复调用 readPage。
    rig.advanceMs(35 * 60_000);
    const second = await rig.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(second.activity?.kind).toBe("read_web");
    expect(second.activity?.status).toBe("skipped");
    expect(second.activity?.reason).toContain("没有新的未读条目");
    expect(rig.port.readPage).toHaveBeenCalledTimes(1);
    await rig.engine.stop();
  });

  it("支持待读网页（webBookmarkUrls）阅读闭环", async () => {
    const rig = await createWebExploreRig();
    await rig.engine.start();
    await rig.engine.updateSettings({
      webExploreEnabled: true,
      webBookmarkUrls: ["https://example.com/posts/bookmark-1"],
    });

    const tick = await rig.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(tick.activity?.kind).toBe("read_web");
    expect(tick.activity?.status).toBe("completed");
    expect(rig.port.readFeed).not.toHaveBeenCalled();
    expect(rig.port.readPage).toHaveBeenCalledWith(
      "https://example.com/posts/bookmark-1",
      expect.anything(),
    );
    await rig.engine.stop();
  });

  it("默认关闭、80%+ 预算水位与急停状态下绝不发起网页抓取", async () => {
    // 1. 默认关闭
    const rigOff = await createWebExploreRig();
    await rigOff.engine.start();
    const offTick = await rigOff.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(offTick.activity?.kind).not.toBe("read_web");
    expect(rigOff.port.readFeed).not.toHaveBeenCalled();
    expect(rigOff.port.readPage).not.toHaveBeenCalled();
    await rigOff.engine.stop();

    // 2. 预算水位 85%（throttle）
    const rigBudget = await createWebExploreRig();
    await rigBudget.budgetService.updateConfig({
      monthlyLimit: 100,
      fallbackPricing: {
        inputPerMillionTokens: 100_000,
        outputPerMillionTokens: 100_000,
      },
    });
    const reserved = await rigBudget.budgetService.reserve({
      provider: "fake",
      model: "fake",
      category: "chat",
      cognitionLevel: "L3",
      autonomous: false,
      channel: "cli",
      purpose: "seed",
      estimatedInputTokens: 850,
      estimatedOutputTokens: 0,
    });
    if (!reserved.ok) throw new Error(reserved.reason);
    await rigBudget.budgetService.settle(reserved.reservation.id, {
      kind: "actual",
      usage: { inputTokens: 850, outputTokens: 0 },
    });
    await rigBudget.engine.start();
    await rigBudget.engine.updateSettings({
      webExploreEnabled: true,
      webFeedUrls: ["https://example.com/rss.xml"],
    });
    const budgetTick = await rigBudget.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(budgetTick.decision?.excluded.some((e) => e.kind === "read_web")).toBe(
      true,
    );
    expect(rigBudget.port.readFeed).not.toHaveBeenCalled();
    expect(rigBudget.port.readPage).not.toHaveBeenCalled();
    await rigBudget.engine.stop();

    // 3. 急停状态
    const rigPaused = await createWebExploreRig();
    await rigPaused.engine.start();
    await rigPaused.engine.updateSettings({
      webExploreEnabled: true,
      webFeedUrls: ["https://example.com/rss.xml"],
    });
    await rigPaused.executionControl.pause("测试急停");
    const pausedTick = await rigPaused.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(pausedTick.skippedReason).toContain("暂停");
    expect(rigPaused.port.readFeed).not.toHaveBeenCalled();
    expect(rigPaused.port.readPage).not.toHaveBeenCalled();
    await rigPaused.engine.stop();
  });

  it("多订阅源轮转：首源无更新跳过后冷却，过冷却自动轮转到下一个订阅源", async () => {
    const rig = await createWebExploreRig();
    const emptyFeed = "https://example.com/empty.xml";
    const freshFeed = "https://example.com/fresh.xml";
    vi.mocked(rig.port.readFeed).mockImplementation(async (url: string) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      fetchedAt: rig.now(),
      feedFormat: "rss" as const,
      feedTitle: url === emptyFeed ? "空订阅源" : "新订阅源",
      siteUrl: "https://example.com/",
      items:
        url === emptyFeed
          ? []
          : [
              {
                id: "fresh-1",
                title: "新鲜文章",
                url: "https://example.com/posts/fresh-1",
                summary: "摘要",
                author: "作者",
                publishedAt: rig.now(),
              },
            ],
      durationMs: 2,
    }));

    await rig.engine.start();
    await rig.engine.updateSettings({
      webExploreEnabled: true,
      webFeedUrls: [emptyFeed, freshFeed],
    });

    // 第 1 轮命中 emptyFeed → skipped
    const first = await rig.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(first.activity?.kind).toBe("read_web");
    expect(first.activity?.status).toBe("skipped");
    expect(rig.port.readFeed).toHaveBeenCalledTimes(1);

    // 5 分钟内处于冷却期，不重复请求外网
    rig.advanceMs(5 * 60_000);
    const duringCooldown = await rig.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(
      duringCooldown.decision?.excluded.some(
        (e) => e.kind === "read_web" && e.reason.includes("冷却期"),
      ),
    ).toBe(true);
    expect(rig.port.readFeed).toHaveBeenCalledTimes(1);

    // 推进过 30 分钟冷却期后自动轮转到 freshFeed 并完成阅读
    rig.advanceMs(30 * 60_000);
    const second = await rig.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(second.activity?.kind).toBe("read_web");
    expect(second.activity?.status).toBe("completed");
    expect(rig.port.readFeed).toHaveBeenNthCalledWith(
      2,
      freshFeed,
      expect.anything(),
    );
    await rig.engine.stop();
  });

  it("多待读网页失败轮转：首项失败后冷却，过冷却自动轮转到下一个网页", async () => {
    const rig = await createWebExploreRig();
    const badPage = "https://example.com/404";
    const goodPage = "https://example.com/good";
    vi.mocked(rig.port.readPage).mockImplementation(async (url: string) => {
      if (url === badPage) {
        throw new Error("HTTP 404");
      }
      return {
        schemaVersion: 1 as const,
        requestedUrl: url,
        finalUrl: url,
        statusCode: 200,
        contentType: "text/html",
        fetchedAt: rig.now(),
        title: "可读网页",
        byline: null,
        publishedAt: null,
        siteName: "Example",
        language: "zh",
        excerpt: "摘要",
        text: "这是一篇可以正常阅读的网页正文内容。",
        truncated: false,
        markdown: "这是一篇可以正常阅读的网页正文内容。",
        links: [],
        fromCache: false,
        durationMs: 2,
      };
    });

    await rig.engine.start();
    await rig.engine.updateSettings({
      webExploreEnabled: true,
      webBookmarkUrls: [badPage, goodPage],
    });

    const first = await rig.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(first.activity?.kind).toBe("read_web");
    expect(first.activity?.status).toBe("failed");
    expect(rig.port.readPage).toHaveBeenCalledTimes(1);

    // 冷却期内零外网请求
    rig.advanceMs(5 * 60_000);
    await rig.engine.tick({ allowActivity: true, explorationSeed: 0.95 });
    expect(rig.port.readPage).toHaveBeenCalledTimes(1);

    // 过冷却期自动轮转到 goodPage
    rig.advanceMs(30 * 60_000);
    const second = await rig.engine.tick({
      allowActivity: true,
      explorationSeed: 0.95,
    });
    expect(second.activity?.kind).toBe("read_web");
    expect(second.activity?.status).toBe("completed");
    expect(rig.port.readPage).toHaveBeenNthCalledWith(
      2,
      goodPage,
      expect.anything(),
    );
    await rig.engine.stop();
  });
});
