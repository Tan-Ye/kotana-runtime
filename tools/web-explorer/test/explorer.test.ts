import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import * as entryExports from "../src/index.ts";
import {
  BraveSearchProvider,
  SCHEMA_VERSION,
  WEB_EXPLORER_ERROR_CODES,
  WebExplorer,
  WebExplorerError,
} from "../src/index.ts";
import type { DnsLookupFn, FetchFn } from "../src/index.ts";

const publicDns: DnsLookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function assertErrorCode(fn: () => Promise<unknown>, expectedCode: string): Promise<void> {
  await assert.rejects(fn, (err: unknown) => {
    assert.ok(err instanceof WebExplorerError, `期望 WebExplorerError，实际为: ${String(err)}`);
    assert.equal(err.code, expectedCode);
    return true;
  });
}

describe("index.ts 零副作用库入口契约", () => {
  it("应仅导出类与稳定常量，不包含游离业务函数或单例", () => {
    const keys = Object.keys(entryExports).sort();
    assert.deepEqual(keys, [
      "BraveSearchProvider",
      "SCHEMA_VERSION",
      "SearxngSearchProvider",
      "TavilySearchProvider",
      "WEB_EXPLORER_ERROR_CODES",
      "WebExplorer",
      "WebExplorerError",
    ]);
    assert.equal(entryExports.SCHEMA_VERSION, 1);
    assert.equal(typeof entryExports.WEB_EXPLORER_ERROR_CODES, "object");
  });
});

describe("WebExplorer", () => {
  it("构造期应校验全部非法参数且不产生磁盘或网络副作用", () => {
    const relCache = "./must-not-exist-web-explorer";
    assert.throws(
      () => new WebExplorer({ cacheDir: relCache }),
      (err: unknown) => err instanceof WebExplorerError && err.code === "INVALID_CONFIG",
    );
    assert.equal(existsSync(relCache), false);

    assert.throws(
      () => new WebExplorer({ cacheTtlMs: -1 }),
      (err: unknown) => err instanceof WebExplorerError && err.code === "INVALID_CONFIG",
    );
    assert.throws(
      () => new WebExplorer({ maxTextChars: 0 }),
      (err: unknown) => err instanceof WebExplorerError && err.code === "INVALID_CONFIG",
    );
    assert.throws(
      () =>
        new WebExplorer({
          searchProvider: { name: "", search: async () => [] },
        }),
      (err: unknown) => err instanceof WebExplorerError && err.code === "INVALID_CONFIG",
    );
  });

  it("inspectUrl 应返回 schemaVersion: 1 并拦截 SSRF 且不发起 fetch", async () => {
    let fetchCount = 0;
    const explorer = new WebExplorer({
      dnsLookup: publicDns,
      fetchImpl: async () => {
        fetchCount += 1;
        return new Response("ok");
      },
    });

    const ok = await explorer.inspectUrl("https://example.com/docs");
    assert.equal(ok.schemaVersion, SCHEMA_VERSION);
    assert.equal(ok.allowed, true);
    await assertErrorCode(() => explorer.inspectUrl("http://127.0.0.1/"), "SSRF_BLOCKED");
    assert.equal(fetchCount, 0);
  });

  it("readPage 应完成提取、磁盘缓存命中、skipCache、门禁拦截不缓存及域名策略前置校验", async () => {
    const cacheDir = await makeTempDir("web-explorer-page-cache-");
    let clock = Date.parse("2026-12-30T10:00:00.000Z");
    let fetchCount = 0;

    const html = `<!doctype html><html><head><title>测试文章</title></head><body><article><h1>测试文章</h1><p>这是一篇用于端到端离线验证的正文内容，包含 <a href="/next">下一页链接</a>。</p><p>第二段补充长度确保稳定提取为结构化文章。</p></article></body></html>`;
    const fetchImpl: FetchFn = async (input) => {
      fetchCount += 1;
      const url = String(input);
      if (url.endsWith("/gate")) {
        return new Response(
          '<html><title>Just a moment...</title><body><div class="cf-turnstile"></div></body></html>',
          { status: 403, headers: { "content-type": "text/html" } },
        );
      }
      if (url.endsWith("/429")) {
        return new Response("rate limited", {
          status: 429,
          headers: { "content-type": "text/plain" },
        });
      }
      if (url.endsWith("/404")) {
        return new Response("not found", {
          status: 404,
          headers: { "content-type": "text/plain" },
        });
      }
      if (url.endsWith("/data.json")) {
        return new Response('{"ok":true}', {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    };

    const explorer = new WebExplorer({
      cacheDir,
      cacheTtlMs: 60_000,
      minDomainIntervalMs: 0,
      dnsLookup: publicDns,
      fetchImpl,
      now: () => clock,
    });

    const first = await explorer.readPage("https://example.com/post#top");
    assert.equal(first.schemaVersion, SCHEMA_VERSION);
    assert.equal(first.fromCache, false);
    assert.equal(first.title, "测试文章");
    assert.ok(first.text.includes("端到端离线验证"));
    assert.ok(first.links.some((l) => l.href === "https://example.com/next" && l.sameOrigin));
    assert.equal(fetchCount, 1);

    clock += 100;
    const cached = await explorer.readPage("https://example.com/post#bottom");
    assert.equal(cached.fromCache, true);
    assert.equal(fetchCount, 1);

    const skipped = await explorer.readPage("https://example.com/post", { skipCache: true });
    assert.equal(skipped.fromCache, false);
    assert.equal(fetchCount, 2);

    const jsonPage = await explorer.readPage("https://example.com/data.json");
    assert.ok(jsonPage.markdown.startsWith("```json"));

    const countBeforeErrors = fetchCount;
    await assertErrorCode(() => explorer.readPage("https://example.com/gate"), "BLOCKED_BY_GATE");
    await assertErrorCode(() => explorer.readPage("https://example.com/429"), "RATE_LIMITED");
    await assertErrorCode(() => explorer.readPage("https://example.com/404"), "HTTP_ERROR");
    assert.equal(fetchCount, countBeforeErrors + 3);

    // 门禁与错误响应不得写入缓存。
    const cacheFiles = await readdir(cacheDir);
    assert.equal(cacheFiles.length, 2);

    // 即使缓存中存在页面，新增 blockedDomains 的实例仍必须在读缓存前拦截。
    const blockedExplorer = new WebExplorer({
      cacheDir,
      blockedDomains: ["example.com"],
      dnsLookup: publicDns,
      fetchImpl,
    });
    await assertErrorCode(() => blockedExplorer.readPage("https://example.com/post"), "SSRF_BLOCKED");
  });

  it("extractLinks 与 readFeed 应端到端工作并先校验参数", async () => {
    let fetchCount = 0;
    const explorer = new WebExplorer({
      minDomainIntervalMs: 0,
      dnsLookup: publicDns,
      fetchImpl: async (input) => {
        fetchCount += 1;
        const url = String(input);
        if (url.endsWith("/feed.xml")) {
          return new Response(
            '<rss version="2.0"><channel><title>Feed</title><link>https://example.com/</link><item><title>Item 1</title><link>/1</link></item><item><title>Item 2</title><link>/2</link></item></channel></rss>',
            { status: 200, headers: { "content-type": "application/rss+xml" } },
          );
        }
        return new Response(
          '<html><body><a href="/a">A</a><a href="https://other.org/b">B</a></body></html>',
          { status: 200, headers: { "content-type": "text/html" } },
        );
      },
    });

    const links = await explorer.extractLinks("https://example.com/links", { sameOriginOnly: true });
    assert.equal(links.schemaVersion, SCHEMA_VERSION);
    assert.equal(links.total, 1);
    assert.equal(links.links[0]?.href, "https://example.com/a");

    await assertErrorCode(() => explorer.readFeed("https://example.com/feed.xml", { limit: 0 }), "INVALID_CONFIG");
    assert.equal(fetchCount, 1);

    const feed = await explorer.readFeed("https://example.com/feed.xml", { limit: 1 });
    assert.equal(feed.schemaVersion, SCHEMA_VERSION);
    assert.equal(feed.feedFormat, "rss");
    assert.equal(feed.items.length, 1);
    assert.equal(feed.items[0]?.url, "https://example.com/1");
  });

  it("search 未配置抛 SEARCH_NOT_CONFIGURED，配置后正常返回且绝不把 apiKey 写入缓存目录", async () => {
    const cacheDir = await makeTempDir("web-explorer-search-no-cache-");
    const unconfigured = new WebExplorer({ dnsLookup: publicDns });
    await assertErrorCode(() => unconfigured.search("hello"), "SEARCH_NOT_CONFIGURED");

    const secret = "brave-super-secret-do-not-cache";
    const explorer = new WebExplorer({
      cacheDir,
      dnsLookup: publicDns,
      searchProvider: new BraveSearchProvider({
        apiKey: secret,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              web: {
                results: [
                  { title: "Doc", url: "https://example.com/doc", description: "Safe doc" },
                ],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      }),
    });

    await assertErrorCode(() => explorer.search("   "), "INVALID_CONFIG");

    const res = await explorer.search("web explorer", { limit: 3 });
    assert.equal(res.schemaVersion, SCHEMA_VERSION);
    assert.equal(res.provider, "brave");
    assert.equal(res.items.length, 1);
    assert.equal(JSON.stringify(res).includes(secret), false);

    // 搜索请求不得创建或写入缓存目录，更不得落盘 apiKey。
    if (existsSync(cacheDir)) {
      const files = await readdir(cacheDir);
      for (const file of files) {
        const content = await readFile(path.join(cacheDir, file), "utf8");
        assert.equal(content.includes(secret), false);
      }
      assert.equal(files.length, 0);
    }
  });

  it("缓存命中重定向结果时必须按当前策略重验 finalUrl 防止绕过 blockedDomains", async () => {
    const cacheDir = await makeTempDir("web-explorer-cache-redirect-");
    const fetchImpl: FetchFn = async (input) => {
      const url = String(input);
      if (url === "https://start.example/go") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://target.example/page" },
        });
      }
      return new Response(
        "<!doctype html><html><head><title>Redirected</title></head><body><article><p>Redirected content for policy check.</p></article></body></html>",
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
      );
    };

    const permissive = new WebExplorer({
      cacheDir,
      minDomainIntervalMs: 0,
      dnsLookup: publicDns,
      fetchImpl,
    });
    const first = await permissive.readPage("https://start.example/go");
    assert.equal(first.finalUrl, "https://target.example/page");
    assert.equal(first.fromCache, false);

    const restricted = new WebExplorer({
      cacheDir,
      blockedDomains: ["target.example"],
      minDomainIntervalMs: 0,
      dnsLookup: publicDns,
      fetchImpl,
    });
    await assertErrorCode(() => restricted.readPage("https://start.example/go"), "SSRF_BLOCKED");
  });

  it("无重定向的 readPage / extractLinks / readFeed 单次请求仅执行 1 次 DNS 查询", async () => {
    let dnsCalls = 0;
    const countingDns: DnsLookupFn = async () => {
      dnsCalls += 1;
      return [{ address: "93.184.216.34", family: 4 }];
    };
    const fetchImpl: FetchFn = async (input) => {
      const url = String(input);
      if (url.endsWith("/feed.xml")) {
        return new Response(
          '<rss version="2.0"><channel><title>F</title><link>https://example.com/</link></channel></rss>',
          { status: 200, headers: { "content-type": "application/rss+xml" } },
        );
      }
      return new Response('<html><body><a href="/a">A</a><p>Body</p></body></html>', {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    };

    const explorer = new WebExplorer({
      minDomainIntervalMs: 0,
      dnsLookup: countingDns,
      fetchImpl,
    });

    await explorer.readPage("https://example.com/page");
    assert.equal(dnsCalls, 1);

    await explorer.extractLinks("https://example.com/links");
    assert.equal(dnsCalls, 2);

    await explorer.readFeed("https://example.com/feed.xml");
    assert.equal(dnsCalls, 3);
  });
});
