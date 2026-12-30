import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { WebExplorerAdapter } from "../../../src/adapters/web/web-explorer-adapter.js";
import {
  WEB_EXPLORER_PORT_ERROR_CODES,
  isWebExplorerPortError,
} from "../../../src/ports/web-explorer.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const REAL_WEB_EXPLORER_LIB = path.join(
  REPO_ROOT,
  "tools",
  "web-explorer",
  "src",
  "index.ts",
);

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true }),
    ),
  );
});

const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }];
const FAKE_IP_DNS = async () => [{ address: "198.18.0.10", family: 4 }];

describe("WebExplorerAdapter（真实加载 tools/web-explorer）", () => {
  it("完成 inspectUrl、readPage（含缓存往返）、extractLinks 与 readFeed", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "kotana-web-adapter-"));
    temporaryDirectories.push(dataDir);
    const cacheDir = path.join(dataDir, "cache", "web-explorer");

    let fetchCalls = 0;
    const html = `<!doctype html>
      <html lang="zh">
        <head><title>Kotana 测试页</title></head>
        <body>
          <article>
            <h1>Kotana 测试文章</h1>
            <p>这是一段足够长的测试正文内容，用于验证独立工具通过适配器在 Vitest 和 Node 24 下正常加载与提取。</p>
            <a href="/guide">指南</a>
            <a href="https://other.example/docs">外部文档</a>
          </article>
        </body>
      </html>`;
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
        <channel>
          <title>示例订阅</title>
          <link>https://example.com/</link>
          <item>
            <guid>item-1</guid>
            <title>第一篇文章</title>
            <link>https://example.com/post-1</link>
            <description>摘要内容</description>
          </item>
        </channel>
      </rss>`;

    const adapter = new WebExplorerAdapter({
      libPath: REAL_WEB_EXPLORER_LIB,
      config: {
        allowProxyFakeIp: false,
        cacheEnabled: true,
        cacheDir,
        minDomainIntervalMs: 0,
      },
      dnsLookup: PUBLIC_DNS,
      fetchImpl: async (input) => {
        fetchCalls += 1;
        const url = String(input);
        if (url.endsWith("/feed.xml")) {
          return new Response(rss, {
            status: 200,
            headers: { "content-type": "application/rss+xml; charset=utf-8" },
          });
        }
        return new Response(html, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });

    const inspected = await adapter.inspectUrl("https://example.com/article");
    expect(inspected.allowed).toBe(true);
    expect(inspected.resolvedAddresses).toEqual(["93.184.216.34"]);

    const firstRead = await adapter.readPage("https://example.com/article");
    expect(firstRead.schemaVersion).toBe(1);
    expect(firstRead.fromCache).toBe(false);
    expect(firstRead.title).toContain("Kotana 测试");
    expect(firstRead.text).toContain("测试正文内容");

    const secondRead = await adapter.readPage("https://example.com/article");
    expect(secondRead.fromCache).toBe(true);
    expect(fetchCalls).toBe(1);

    const links = await adapter.extractLinks("https://example.com/article", {
      sameOriginOnly: true,
    });
    expect(links.links).toEqual([
      { href: "https://example.com/guide", text: "指南", sameOrigin: true },
    ]);

    const feed = await adapter.readFeed("https://example.com/feed.xml", {
      limit: 1,
    });
    expect(feed.feedFormat).toBe("rss");
    expect(feed.feedTitle).toBe("示例订阅");
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]?.title).toBe("第一篇文章");
  });

  it("透传 allowProxyFakeIp：默认拦截 198.18.0.0/15，显式开启后放行域名解析结果", async () => {
    const blockedAdapter = new WebExplorerAdapter({
      libPath: REAL_WEB_EXPLORER_LIB,
      config: { allowProxyFakeIp: false, cacheEnabled: false },
      dnsLookup: FAKE_IP_DNS,
    });
    await expect(
      blockedAdapter.inspectUrl("https://example.com/"),
    ).rejects.toMatchObject({
      code: WEB_EXPLORER_PORT_ERROR_CODES.SSRF_BLOCKED,
    });

    const allowedAdapter = new WebExplorerAdapter({
      libPath: REAL_WEB_EXPLORER_LIB,
      config: { allowProxyFakeIp: true, cacheEnabled: false },
      dnsLookup: FAKE_IP_DNS,
    });
    const inspected = await allowedAdapter.inspectUrl("https://example.com/");
    expect(inspected.allowed).toBe(true);
    expect(inspected.resolvedAddresses).toEqual(["198.18.0.10"]);
  });

  it("支持 SearXNG / Brave / Tavily 搜索，并在错误时脱敏 apiKey", async () => {
    const searxngAdapter = new WebExplorerAdapter({
      libPath: REAL_WEB_EXPLORER_LIB,
      config: {
        allowProxyFakeIp: false,
        cacheEnabled: false,
        search: {
          provider: "searxng",
          endpoint: "http://127.0.0.1:8080",
        },
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                title: "Node.js",
                url: "https://nodejs.org/",
                content: "JavaScript runtime",
                engine: "bing",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    const searxngResult = await searxngAdapter.search("nodejs", { limit: 3 });
    expect(searxngResult.provider).toBe("searxng");
    expect(searxngResult.items[0]?.url).toBe("https://nodejs.org/");

    const secret = "brave-super-secret-token";
    const braveAdapter = new WebExplorerAdapter({
      libPath: REAL_WEB_EXPLORER_LIB,
      config: {
        allowProxyFakeIp: false,
        cacheEnabled: false,
        search: {
          provider: "brave",
          apiKey: secret,
        },
      },
      fetchImpl: async () => {
        throw new Error(`upstream rejected token=${secret}`);
      },
    });

    let capturedError: unknown;
    try {
      await braveAdapter.search("kotana");
    } catch (error) {
      capturedError = error;
    }

    expect(isWebExplorerPortError(capturedError)).toBe(true);
    expect((capturedError as Error).message).not.toContain(secret);
    expect((capturedError as Error).message).toContain("[REDACTED]");
    expect((capturedError as Error).cause).toBeUndefined();
    expect(inspect(capturedError, { depth: 5 })).not.toContain(secret);

    const tavilyAdapter = new WebExplorerAdapter({
      libPath: REAL_WEB_EXPLORER_LIB,
      config: {
        allowProxyFakeIp: false,
        cacheEnabled: false,
        search: {
          provider: "tavily",
          apiKey: "tvly-secret-token",
          searchDepth: "basic",
        },
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                title: "Tavily Hit",
                url: "https://example.org/hit",
                content: "Snippet",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    const tavilyResult = await tavilyAdapter.search("kotana");
    expect(tavilyResult.provider).toBe("tavily");
    expect(tavilyResult.items).toHaveLength(1);
  });

  it("工具缺失时抛出 TOOL_NOT_FOUND，且补齐后同一实例可重试成功", async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), "kotana-web-missing-"));
    temporaryDirectories.push(tempDir);
    const missingLib = path.join(tempDir, "missing-index.ts");

    const adapter = new WebExplorerAdapter({
      libPath: missingLib,
      config: { allowProxyFakeIp: false, cacheEnabled: false },
    });

    await expect(
      adapter.inspectUrl("https://example.com/"),
    ).rejects.toMatchObject({
      code: WEB_EXPLORER_PORT_ERROR_CODES.TOOL_NOT_FOUND,
    });

    await writeFile(
      missingLib,
      `export class WebExplorer {
        async inspectUrl(url) {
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
        }
      }\n`,
      "utf8",
    );

    const retried = await adapter.inspectUrl("https://example.com/");
    expect(retried.allowed).toBe(true);
  });

  it("直接构造缺 apiKey 的搜索配置时归位为未配置", async () => {
    const adapter = new WebExplorerAdapter({
      libPath: REAL_WEB_EXPLORER_LIB,
      config: {
        allowProxyFakeIp: false,
        cacheEnabled: false,
        search: {
          provider: "brave",
        },
      },
    });

    expect(adapter.isSearchConfigured()).toBe(false);
    expect(adapter.getSearchProviderName()).toBeNull();
    await expect(adapter.search("kotana")).rejects.toMatchObject({
      code: WEB_EXPLORER_PORT_ERROR_CODES.SEARCH_NOT_CONFIGURED,
    });
  });
});
