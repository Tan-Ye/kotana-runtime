import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isWebExplorerError } from "../src/errors.ts";
import { BraveSearchProvider } from "../src/search/brave.ts";
import { SearxngSearchProvider } from "../src/search/searxng.ts";
import { TavilySearchProvider } from "../src/search/tavily.ts";

/** 断言异步函数抛出指定错误码，且可选校验不泄漏密钥。 */
async function assertErrorCode(
  fn: () => Promise<unknown>,
  expectedCode: string,
  forbiddenSecret?: string,
): Promise<void> {
  await assert.rejects(fn, (err: unknown) => {
    assert.ok(isWebExplorerError(err), `期望 WebExplorerError，实际为: ${String(err)}`);
    assert.equal(err.code, expectedCode);
    if (forbiddenSecret) {
      assert.equal(err.message.includes(forbiddenSecret), false, "错误消息不得泄漏 apiKey");
      assert.equal(
        JSON.stringify(err.toJSON()).includes(forbiddenSecret),
        false,
        "序列化错误不得泄漏 apiKey",
      );
      assert.equal(err.url?.includes(forbiddenSecret) ?? false, false, "错误 url 不得泄漏 apiKey");
    }
    return true;
  });
}

describe("SearxngSearchProvider", () => {
  it("构造期应校验显式 endpoint（禁空、禁非 http、禁内嵌凭据）", () => {
    for (const badEndpoint of ["", "ftp://example.com", "https://user:pass@example.com"]) {
      assert.throws(
        () => new SearxngSearchProvider({ endpoint: badEndpoint }),
        (err: unknown) => isWebExplorerError(err) && err.code === "INVALID_CONFIG",
      );
    }
  });

  it("应正确拼接 /search 参数、去重 URL、过滤非 HTTP 并按 1-based rank 返回", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const provider = new SearxngSearchProvider({
      endpoint: "http://127.0.0.1:8080",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenInit = init;
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "Result  1",
                url: "https://example.com/a#intro",
                content: "First snippet",
                engine: "duckduckgo",
                publishedDate: "2026-12-01",
              },
              {
                title: "Duplicate",
                url: "https://example.com/a#footer",
                content: "Should be skipped",
              },
              {
                title: "Invalid Scheme",
                url: "javascript:alert(1)",
                content: "Skip",
              },
              {
                title: "Result 2",
                url: "https://example.org/b",
                snippet: "Second snippet",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    const items = await provider.search("  kotana runtime  ", { limit: 5, language: "zh-CN" });
    const parsedUrl = new URL(seenUrl);
    assert.equal(parsedUrl.origin, "http://127.0.0.1:8080");
    assert.equal(parsedUrl.pathname, "/search");
    assert.equal(parsedUrl.searchParams.get("q"), "kotana runtime");
    assert.equal(parsedUrl.searchParams.get("format"), "json");
    assert.equal(parsedUrl.searchParams.get("language"), "zh-CN");
    assert.equal(seenInit?.redirect, "manual");

    assert.deepEqual(items, [
      {
        rank: 1,
        title: "Result 1",
        url: "https://example.com/a",
        snippet: "First snippet",
        source: "duckduckgo",
        publishedAt: "2026-12-01",
      },
      {
        rank: 2,
        title: "Result 2",
        url: "https://example.org/b",
        snippet: "Second snippet",
        source: "searxng",
      },
    ]);
  });

  it("应正确映射 429 / 500 / 3xx / 非法 JSON / 超时 / 超大响应", async () => {
    const mk = (handler: ConstructorParameters<typeof SearxngSearchProvider>[0]["fetchImpl"], opts?: { timeoutMs?: number; maxBytes?: number }) =>
      new SearxngSearchProvider({ endpoint: "https://searx.example.com/search", fetchImpl: handler, ...opts });

    await assertErrorCode(
      () => mk(async () => new Response("rate limited", { status: 429, headers: { "retry-after": "5" } })).search("q"),
      "RATE_LIMITED",
    );
    await assertErrorCode(
      () => mk(async () => new Response("err", { status: 500 })).search("q"),
      "HTTP_ERROR",
    );
    await assertErrorCode(
      () => mk(async () => new Response(null, { status: 302, headers: { location: "https://other.example.com" } })).search("q"),
      "HTTP_ERROR",
    );
    await assertErrorCode(
      () => mk(async () => new Response("{bad json", { status: 200 })).search("q"),
      "PARSE_ERROR",
    );
    await assertErrorCode(
      () =>
        mk(
          async () => new Promise<Response>((_res, rej) => setTimeout(() => rej(new Error("aborted")), 200)),
          { timeoutMs: 30 },
        ).search("q"),
      "TIMEOUT",
    );
    await assertErrorCode(
      () =>
        mk(
          async () => new Response("x".repeat(200), { status: 200, headers: { "content-type": "application/json" } }),
          { maxBytes: 50 },
        ).search("q"),
      "RESPONSE_TOO_LARGE",
    );
  });
});

describe("BraveSearchProvider", () => {
  const secret = "brave-secret-token-xyz-987";

  it("构造期应拒绝空 apiKey 且不泄漏密钥", () => {
    assert.throws(
      () => new BraveSearchProvider({ apiKey: "   " }),
      (err: unknown) => isWebExplorerError(err) && err.code === "INVALID_CONFIG",
    );
  });

  it("应使用 X-Subscription-Token 头并在结果与错误中严格脱敏 apiKey", async () => {
    let seenUrl = "";
    const captured = { token: null as string | null };
    const provider = new BraveSearchProvider({
      apiKey: secret,
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        captured.token = new Headers(init?.headers).get("x-subscription-token");
        return new Response(
          JSON.stringify({
            web: {
              results: [
                {
                  title: "Brave Result",
                  url: "https://brave.example.com/item",
                  description: "Brave description",
                  page_age: "2026-11-20T00:00:00Z",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    const items = await provider.search("typescript", { limit: 3, language: "en" });
    assert.equal(seenUrl.includes(secret), false);
    assert.equal(captured.token, secret);
    assert.equal(JSON.stringify(items).includes(secret), false);
    assert.deepEqual(items, [
      {
        rank: 1,
        title: "Brave Result",
        url: "https://brave.example.com/item",
        snippet: "Brave description",
        source: "brave",
        publishedAt: "2026-11-20T00:00:00Z",
      },
    ]);

    const failing = new BraveSearchProvider({
      apiKey: secret,
      fetchImpl: async () => {
        throw new Error(`network failure while sending ${secret}`);
      },
    });
    await assertErrorCode(() => failing.search("typescript"), "NETWORK_ERROR", secret);
  });
});

describe("TavilySearchProvider", () => {
  const secret = "tvly-secret-token-abc-123";

  it("构造期应校验 apiKey 与 searchDepth", () => {
    assert.throws(
      () => new TavilySearchProvider({ apiKey: "" }),
      (err: unknown) => isWebExplorerError(err) && err.code === "INVALID_CONFIG",
    );
    assert.throws(
      () =>
        new TavilySearchProvider({
          apiKey: secret,
          searchDepth: "deep" as "basic",
        }),
      (err: unknown) => isWebExplorerError(err) && err.code === "INVALID_CONFIG",
    );
  });

  it("应通过 POST + Bearer 头检索并严格脱敏 apiKey", async () => {
    let seenMethod = "";
    let seenAuth = "";
    let seenBody: Record<string, unknown> = {};

    const provider = new TavilySearchProvider({
      apiKey: secret,
      searchDepth: "advanced",
      fetchImpl: async (_input, init) => {
        seenMethod = init?.method ?? "";
        seenAuth = new Headers(init?.headers).get("authorization") ?? "";
        seenBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "Tavily Hit",
                url: "https://tavily.example.com/post",
                content: "Tavily content snippet",
                published_date: "2026-12-15",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    const items = await provider.search("local first ai", { limit: 4 });
    assert.equal(seenMethod, "POST");
    assert.equal(seenAuth, `Bearer ${secret}`);
    assert.equal(seenBody["query"], "local first ai");
    assert.equal(seenBody["max_results"], 4);
    assert.equal(seenBody["search_depth"], "advanced");
    assert.equal(seenBody["include_answer"], false);
    assert.equal(JSON.stringify(items).includes(secret), false);
    assert.equal(items.length, 1);

    const failing = new TavilySearchProvider({
      apiKey: secret,
      fetchImpl: async () => new Response(`invalid token ${secret}`, { status: 200 }),
    });
    await assertErrorCode(() => failing.search("test"), "PARSE_ERROR", secret);
  });
});
