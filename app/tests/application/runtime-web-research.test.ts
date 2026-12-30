import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import { FileRunLogger } from "../../src/adapters/logging/file-run-logger.js";
import { FileSessionStore } from "../../src/adapters/persistence/file-session-store.js";
import { ChatWebResearchService } from "../../src/application/chat-web-research-service.js";
import { LocalPromptAssembler } from "../../src/application/prompt-assembler.js";
import { RuntimeService } from "../../src/application/runtime-service.js";
import {
  createChannelMessageHandler,
  handleMessage,
} from "../../src/cli/message-handler.js";
import type { WebExplorerPort } from "../../src/ports/web-explorer.js";
import { createRuntime } from "../../src/runtime/create-runtime.js";

const NOW = "2026-12-30T12:00:00.000Z";
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kotana-chat-web-"));
  tempDirs.push(dir);
  return dir;
}

function makeFakeWebPort(overrides?: Partial<WebExplorerPort>): WebExplorerPort {
  return {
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
      fetchedAt: NOW,
      title: "示例公告",
      byline: null,
      publishedAt: "2026-12-29",
      siteName: "Example",
      language: "zh",
      excerpt: "公告摘要",
      text: "这是最新的公开公告内容。",
      truncated: false,
      markdown: "这是最新的公开公告内容。",
      links: [],
      fromCache: false,
      durationMs: 10,
    })),
    extractLinks: vi.fn(async (url: string) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      fetchedAt: NOW,
      links: [],
      total: 0,
      durationMs: 1,
    })),
    readFeed: vi.fn(async (url: string) => ({
      schemaVersion: 1 as const,
      requestedUrl: url,
      finalUrl: url,
      fetchedAt: NOW,
      feedFormat: "rss" as const,
      feedTitle: "Feed",
      siteUrl: null,
      items: [],
      durationMs: 1,
    })),
    search: vi.fn(async (query: string) => ({
      schemaVersion: 1 as const,
      query,
      provider: "searxng",
      fetchedAt: NOW,
      items: [
        {
          rank: 1,
          title: "官方发布页",
          url: "https://example.com/release",
          snippet: "发布了新版本",
          source: "searxng",
        },
      ],
      durationMs: 15,
    })),
    ...overrides,
  };
}

describe("RuntimeService + createRuntime 日常对话主动查资料", () => {
  it("RuntimeService.run 注入围栏后的网页结果且运行日志不泄露查询词/URL", async () => {
    const dataDir = await makeTempDir();
    const provider = new FakeProvider({
      responses: [
        {
          content: "根据 https://example.com/release 的内容，发布了新版本。",
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const runLogger = new FileRunLogger({ dataDir });
    const webResearchObserver = new ChatWebResearchService({
      webExplorerService: {
        search: vi.fn(async (q: string) => ({
          schemaVersion: 1 as const,
          query: q,
          provider: "searxng",
          fetchedAt: NOW,
          items: [
            {
              rank: 1,
              title: "发布页",
              url: "https://example.com/release",
              snippet: "最新说明",
              source: "searxng",
            },
          ],
          durationMs: 5,
        })),
        readPage: vi.fn(async (url: string) => ({
          schemaVersion: 1 as const,
          requestedUrl: url,
          finalUrl: url,
          statusCode: 200,
          contentType: "text/html",
          fetchedAt: NOW,
          title: "发布页",
          byline: null,
          publishedAt: null,
          siteName: null,
          language: "zh",
          excerpt: "摘要",
          text: "新版本修复了稳定性问题。",
          truncated: false,
          markdown: "新版本修复了稳定性问题。",
          links: [],
          fromCache: false,
          durationMs: 5,
        })),
        getStatus: vi.fn(),
      },
      now: () => NOW,
    });

    const runtime = new RuntimeService({
      sessionStore: new FileSessionStore({ dataDir }),
      provider,
      runLogger,
      promptAssembler: new LocalPromptAssembler(),
      webResearchObserver,
      now: () => NOW,
    });

    await runtime.run({ content: "网上查一下 Node.js 最新版本" });

    const sysPrompt = provider.requests[0]?.system ?? "";
    expect(sysPrompt).toContain("<untrusted_web_content>");
    expect(sysPrompt).toContain("https://example.com/release");
    expect(sysPrompt).toContain("新版本修复了稳定性问题。");

    const logs = await runLogger.query({ eventType: "tool.completed" });
    expect(logs).toHaveLength(1);
    const payload = JSON.stringify(logs[0]?.payload);
    expect(payload).toContain("web-explorer");
    expect(payload).not.toContain("Node.js");
    expect(payload).not.toContain("https://example.com/release");
    expect(payload).not.toContain("稳定性问题");
  });

  it("RuntimeService 外部联系人绝不触发 webResearchObserver", async () => {
    const dataDir = await makeTempDir();
    const researchForTurn = vi.fn();
    const provider = new FakeProvider({
      responses: [{ content: "你好", toolCalls: [], finishReason: "stop" }],
    });
    const runtime = new RuntimeService({
      sessionStore: new FileSessionStore({ dataDir }),
      provider,
      promptAssembler: new LocalPromptAssembler(),
      relationshipObserver: {
        isExternalContact: async () => true,
      },
      webResearchObserver: { researchForTurn },
      now: () => NOW,
    });

    await runtime.run({
      content: "帮我搜一下 Node.js 最新版本",
      personId: "contact-1",
    });

    expect(researchForTurn).not.toHaveBeenCalled();
  });

  it("RuntimeService 关系读取异常时，person-chat:* 会话仍按外部联系人硬隔离", async () => {
    const dataDir = await makeTempDir();
    const researchForTurn = vi.fn();
    const sessionStore = new FileSessionStore({ dataDir });
    await sessionStore.create({
      id: "person-chat:p-42",
      kind: "companion",
      status: "active",
      title: "外部联系人会话",
      messages: [],
      createdAt: NOW,
      updatedAt: NOW,
    });
    const provider = new FakeProvider({
      responses: [{ content: "你好", toolCalls: [], finishReason: "stop" }],
    });
    const runtime = new RuntimeService({
      sessionStore,
      provider,
      promptAssembler: new LocalPromptAssembler(),
      relationshipObserver: {
        getPromptContext: async () => {
          throw new Error("relationship store down");
        },
        isExternalContact: async () => {
          throw new Error("relationship store down");
        },
      },
      webResearchObserver: { researchForTurn },
      now: () => NOW,
    });

    await runtime.run({
      sessionId: "person-chat:p-42",
      content: "帮我搜一下 Node.js 最新版本",
      personId: "p-42",
    });

    expect(researchForTurn).not.toHaveBeenCalled();
  });

  it("createRuntime 全链路：local_only 隔离与 selfCapabilityObserver 准确反映搜索配置", async () => {
    const dataDir = await makeTempDir();
    const webPort = makeFakeWebPort({
      isSearchConfigured: () => false,
      getSearchProviderName: () => null,
    });
    const provider = new FakeProvider({
      responses: [
        { content: "已收到。", toolCalls: [], finishReason: "stop" },
        { content: "已读。", toolCalls: [], finishReason: "stop" },
      ],
    });
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider,
      webExplorerPort: webPort,
      now: () => NOW,
    });

    await runtime.memoryService.create({
      id: "mem-local-only-web",
      type: "note",
      content: "内部秘密代号 ObsidianFalcon88",
      createdAt: NOW,
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectType: "owner",
          subjectId: "owner",
          source: "conversation",
          confidence: 1,
          importance: 0.9,
          occurredAt: NOW,
          evidenceIds: ["session:1"],
          privacy: "local_only",
          verification: "confirmed",
        },
      },
    });

    await runtime.runtimeService.run({
      content: "网上查一下 ObsidianFalcon88",
    });

    expect(webPort.search).not.toHaveBeenCalled();
    const firstPrompt = provider.requests[0]?.system ?? "";
    expect(firstPrompt).toContain("只读读取用户提供的网页链接");
    expect(firstPrompt).toContain("联网关键词搜索（当前尚未配置搜索源");
    expect(firstPrompt).toContain("已拦截");
    expect(firstPrompt).not.toContain("ObsidianFalcon88");

    const readPageServiceSpy = vi.spyOn(runtime.webExplorerService, "readPage");
    await runtime.runtimeService.run({
      content: "总结一下 https://example.com/public",
    });
    expect(readPageServiceSpy).toHaveBeenCalledWith(
      "https://example.com/public",
      expect.objectContaining({ initiator: "user" }),
    );
    expect(webPort.readPage).toHaveBeenCalledWith(
      "https://example.com/public",
      expect.objectContaining({ maxChars: 1600 }),
    );
  });

  it("handleMessage 分流：读网页/查资料直进对话流，带软件名 URL 不误走软件扫描，打开网址仍走顺手动作", async () => {
    const dataDir = await makeTempDir();
    const webPort = makeFakeWebPort();
    let chatTurn = 0;
    const provider = {
      name: "fake-routed",
      async complete(request: { readonly metadata?: Readonly<Record<string, unknown>> }) {
        const purpose = String(request.metadata?.["purpose"] ?? "");
        if (purpose === "risk.classify") {
          return {
            content: '{"risk":"low","category":"none","reason":""}',
            toolCalls: [],
            finishReason: "stop" as const,
          };
        }
        if (purpose === "memory.extract") {
          return {
            content: "[]",
            toolCalls: [],
            finishReason: "stop" as const,
          };
        }
        chatTurn += 1;
        return {
          content: chatTurn === 1 ? "网页总结" : "查资料回答",
          toolCalls: [],
          finishReason: "stop" as const,
        };
      },
      async *stream(request: { readonly metadata?: Readonly<Record<string, unknown>> }) {
        const response = await this.complete(request);
        yield { type: "text.delta" as const, text: response.content };
        yield { type: "completed" as const, response };
      },
    };
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider,
      webExplorerPort: webPort,
      now: () => NOW,
    });

    const scanSpy = vi.spyOn(runtime.softwareScanner, "scan");
    const classifySpy = vi.spyOn(runtime.messageIntentClassifier, "classify");
    const dispatchSpy = vi.spyOn(runtime.dispatchService, "run");
    const quickSpy = vi
      .spyOn(runtime.dispatchService, "runQuickAction")
      .mockImplementation(async (text) =>
        text.trim() === "打开 https://example.com"
          ? {
              plan: {
                kind: "direct-action",
                target: "default",
                risk: "low",
                action: {
                  action: "browser.open",
                  target: "default",
                  risk: "low",
                  url: "https://example.com",
                },
              },
              status: "completed",
              host: {
                ok: true,
                action: "browser.open default",
                target: "default",
                program: "默认浏览器",
                durationMs: 2,
              },
            }
          : null,
      );

    const out1: string[] = [];
    const sessionId = await handleMessage({
      line: "帮我查看 https://example.com/qq-release 讲了什么",
      runtime,
      sessionId: undefined,
      origin: "cli",
      write: (chunk) => out1.push(chunk),
    });
    expect(out1.join("")).toContain("网页总结");
    expect(scanSpy).not.toHaveBeenCalled();
    expect(classifySpy).not.toHaveBeenCalled();
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(webPort.readPage).toHaveBeenCalledTimes(1);

    const out2: string[] = [];
    await handleMessage({
      line: "帮我网上查一下 Node.js 最新版本",
      runtime,
      sessionId,
      origin: "cli",
      write: (chunk) => out2.push(chunk),
    });
    expect(out2.join("")).toContain("查资料回答");
    expect(classifySpy).not.toHaveBeenCalled();
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(webPort.search).toHaveBeenCalledTimes(1);

    const out3: string[] = [];
    await handleMessage({
      line: "打开 https://example.com",
      runtime,
      sessionId,
      origin: "cli",
      write: (chunk) => out3.push(chunk),
    });
    expect(quickSpy).toHaveBeenCalledWith("打开 https://example.com");
    expect(out3.join("")).toContain("已完成：默认浏览器");

    // 确认 createChannelMessageHandler 兼容无异常
    const channel = createChannelMessageHandler(runtime, "web");
    expect(typeof channel).toBe("function");
  });
});
