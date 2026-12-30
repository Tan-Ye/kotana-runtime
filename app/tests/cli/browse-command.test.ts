import { describe, expect, it, vi } from "vitest";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import { WebExplorerService } from "../../src/application/web-explorer-service.js";
import {
  createChannelMessageHandler,
  handleMessage,
  type MessageHandlerRuntime,
} from "../../src/cli/message-handler.js";
import {
  createExecutionControlState,
  type ExecutionControlState,
} from "../../src/domain/execution-control.js";
import type { ExecutionControlStore } from "../../src/ports/execution-control-store.js";
import type { WebExplorerPort } from "../../src/ports/web-explorer.js";

class MemoryExecutionControlStore implements ExecutionControlStore {
  private state: ExecutionControlState = createExecutionControlState();

  load(): ExecutionControlState {
    return this.state;
  }

  async save(state: ExecutionControlState): Promise<void> {
    this.state = state;
  }
}

function createMockRuntime(options?: {
  readonly paused?: boolean;
}) {
  const executionControlService = new ExecutionControlService({
    store: new MemoryExecutionControlStore(),
    now: () => "2026-12-30T00:00:00.000Z",
  });
  const port: WebExplorerPort = {
    isSearchConfigured: () => true,
    getSearchProviderName: () => "searxng",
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
    readPage: vi.fn(async (url: string) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      statusCode: 200,
      contentType: "text/html",
      fetchedAt: "2026-12-30T00:00:00.000Z",
      title: "示例页面",
      byline: null,
      publishedAt: null,
      siteName: null,
      language: "zh",
      excerpt: "摘要",
      text: "示例正文内容",
      truncated: false,
      markdown: "示例正文内容",
      links: [],
      fromCache: true,
      durationMs: 2,
    })),
    extractLinks: vi.fn(async (url: string) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      fetchedAt: "2026-12-30T00:00:00.000Z",
      links: [{ href: "https://example.com/a", text: "A", sameOrigin: true }],
      total: 1,
      durationMs: 1,
    })),
    readFeed: vi.fn(async (url: string) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      fetchedAt: "2026-12-30T00:00:00.000Z",
      feedFormat: "rss" as const,
      feedTitle: "示例订阅",
      siteUrl: "https://example.com/",
      items: [
        {
          id: "1",
          title: "第一篇",
          url: "https://example.com/1",
          summary: "摘要",
          author: null,
          publishedAt: "2026-12-30",
        },
      ],
      durationMs: 1,
    })),
    search: vi.fn(async (query: string) => ({
      schemaVersion: 1 as const,
      query,
      provider: "searxng",
      fetchedAt: "2026-12-30T00:00:00.000Z",
      items: [
        {
          rank: 1,
          title: "命中标题",
          url: "https://example.com/hit",
          snippet: "命中摘要",
          source: "searxng",
        },
      ],
      durationMs: 3,
    })),
  };

  const webExplorerService = new WebExplorerService({
    port,
    config: {
      allowProxyFakeIp: false,
      cacheEnabled: true,
      cacheDir: "D:/tmp/cache/web-explorer",
      search: { provider: "searxng", endpoint: "http://127.0.0.1:8080" },
    },
    executionControl: executionControlService,
  });

  if (options?.paused) {
    void executionControlService.pause("测试急停");
  }

  const runtime = {
    executionControlService,
    webExplorerService,
    sessionService: {
      getActive: vi.fn(async () => ({ id: "companion" })),
      get: vi.fn(async () => null),
      create: vi.fn(async (input: { id: string }) => ({ id: input.id })),
    },
    relationshipService: {
      resolveInboundSender: vi.fn(async () => ({
        person: { id: "contact-1", role: "contact", displayName: "访客" },
      })),
      handleInboundTextGuard: vi.fn(async () => ({ intercepted: false })),
      guardOutboundText: vi.fn(async (_id: string, text: string) => ({ text })),
      listProfiles: vi.fn(async () => []),
    },
  } as unknown as MessageHandlerRuntime;

  return { runtime, port, executionControlService };
}

async function runLine(runtime: MessageHandlerRuntime, line: string, origin: "cli" | "qq" = "cli"): Promise<string> {
  let out = "";
  await handleMessage({
    line,
    runtime,
    sessionId: "companion",
    origin,
    write: (chunk) => {
      out += chunk;
    },
  });
  return out;
}

describe("CLI /browse（别名 /explore）命令", () => {
  it("支持 status 与别名 /explore status，且不暴露任何密钥", async () => {
    const { runtime } = createMockRuntime();
    const outDefault = await runLine(runtime, "/browse");
    const outStatus = await runLine(runtime, "/browse status");
    const outAlias = await runLine(runtime, "/explore status");

    expect(outDefault).toContain("网页阅读状态：正常");
    expect(outDefault).toContain("搜索源：已配置（searxng）");
    expect(outStatus).toEqual(outDefault);
    expect(outAlias).toEqual(outDefault);
  });

  it("支持 inspect / read / links / feed / search 并正确透传选项", async () => {
    const { runtime, port } = createMockRuntime();

    const inspectOut = await runLine(runtime, "/browse inspect https://example.com/");
    expect(inspectOut).toContain("检查通过：https://example.com/");
    expect(inspectOut).toContain("93.184.216.34");

    const readOut = await runLine(
      runtime,
      "/browse read https://example.com/post --max-chars 500 --skip-cache",
    );
    expect(readOut).toContain("标题：示例页面");
    expect(readOut).toContain("缓存命中");
    expect(readOut).toContain("示例正文内容");
    expect(port.readPage).toHaveBeenCalledWith(
      "https://example.com/post",
      expect.objectContaining({ maxChars: 500, skipCache: true }),
    );

    const linksOut = await runLine(
      runtime,
      "/browse links https://example.com/post --same-origin",
    );
    expect(linksOut).toContain("共提取 1 条链接（仅同源）");
    expect(port.extractLinks).toHaveBeenCalledWith(
      "https://example.com/post",
      expect.objectContaining({ sameOriginOnly: true }),
    );

    const feedOut = await runLine(
      runtime,
      "/browse feed https://example.com/rss.xml --limit 5",
    );
    expect(feedOut).toContain("订阅源：示例订阅（RSS）");
    expect(port.readFeed).toHaveBeenCalledWith(
      "https://example.com/rss.xml",
      expect.objectContaining({ limit: 5 }),
    );

    const searchOut = await runLine(
      runtime,
      "/browse search hello world --limit 3 --lang zh",
    );
    expect(searchOut).toContain("搜索源：searxng | 关键词：hello world | 命中 1 条");
    expect(port.search).toHaveBeenCalledWith(
      "hello world",
      expect.objectContaining({ limit: 3, language: "zh" }),
    );
  });

  it("缺参、非法正整数和未知子命令返回可读用法错误", async () => {
    const { runtime, port } = createMockRuntime();

    expect(await runLine(runtime, "/browse inspect")).toContain("用法：/browse inspect");
    expect(await runLine(runtime, "/browse read https://example.com --max-chars 0")).toContain("正整数");
    expect(await runLine(runtime, "/browse feed https://example.com/rss --limit abc")).toContain("正整数");
    expect(await runLine(runtime, "/browse search --limit 3")).toContain("用法：/browse search");
    expect(await runLine(runtime, "/browse unknown")).toContain("用法：/browse [status|inspect|read|links|feed|search]");
    expect(port.readPage).not.toHaveBeenCalled();
  });

  it("急停状态下拦截 /browse read，底层 port 调用次数为 0", async () => {
    const { runtime, port, executionControlService } = createMockRuntime();
    await executionControlService.pause("测试急停");

    const out = await runLine(runtime, "/browse read https://example.com/");
    expect(out).toContain("已急停");
    expect(port.readPage).not.toHaveBeenCalled();
  });

  it("保持现有 /web 命令在 QQ 中被 CLI_ONLY_COMMANDS 拦截，与 /browse 零冲突", async () => {
    const { runtime, port } = createMockRuntime();
    const out = await runLine(runtime, "/web status", "qq");
    expect(out).toContain("主界面请在 Kotana CLI 里");
    expect(port.readPage).not.toHaveBeenCalled();
  });

  it("外部联系人 QQ 发送 /browse read 被硬拦截，底层调用次数为 0", async () => {
    const { runtime, port } = createMockRuntime();
    const channelHandler = createChannelMessageHandler(runtime, "qq");

    const reply = await channelHandler("/browse read https://example.com/", {
      sender: {
        channel: "qq",
        externalId: "stranger-openid",
        scope: "c2c",
      },
    });
    expect(reply).toContain("不支持执行系统命令");
    expect(port.readPage).not.toHaveBeenCalled();
  });
});
