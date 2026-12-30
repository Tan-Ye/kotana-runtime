import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isWebExplorerError } from "../src/errors.ts";
import { SafeHttpClient, isReadableContentType } from "../src/http/safe-fetch.ts";
import { DomainRateLimiter } from "../src/security/rate-limiter.ts";
import { UrlGuard } from "../src/security/url-guard.ts";
import type { DnsLookupFn, FetchFn } from "../src/types.ts";

const publicDns: DnsLookupFn = async () => [{ address: "93.184.216.34", family: 4 }];

/** 断言异步函数抛出指定错误码的 WebExplorerError。 */
async function assertErrorCode(fn: () => Promise<unknown>, expectedCode: string): Promise<void> {
  await assert.rejects(fn, (err: unknown) => {
    assert.ok(isWebExplorerError(err), `期望 WebExplorerError，实际为: ${String(err)}`);
    assert.equal(err.code, expectedCode);
    return true;
  });
}

function createClient(options: {
  fetchImpl: FetchFn;
  dnsLookup?: DnsLookupFn;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  minIntervalMs?: number;
  userAgent?: string;
}): SafeHttpClient {
  return new SafeHttpClient({
    urlGuard: new UrlGuard({ dnsLookup: options.dnsLookup ?? publicDns }),
    rateLimiter: new DomainRateLimiter({ minIntervalMs: options.minIntervalMs ?? 0 }),
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
    maxBytes: options.maxBytes,
    maxRedirects: options.maxRedirects,
    userAgent: options.userAgent,
  });
}

describe("isReadableContentType", () => {
  it("应放行文本/XML/RSS/Atom/JSON/Markdown 并拒绝二进制类型", () => {
    assert.equal(isReadableContentType("text/html; charset=utf-8"), true);
    assert.equal(isReadableContentType("text/plain"), true);
    assert.equal(isReadableContentType("text/markdown"), true);
    assert.equal(isReadableContentType("application/xml"), true);
    assert.equal(isReadableContentType("application/rss+xml; charset=utf-8"), true);
    assert.equal(isReadableContentType("application/atom+xml"), true);
    assert.equal(isReadableContentType("application/xhtml+xml"), true);
    assert.equal(isReadableContentType("application/json"), true);
    assert.equal(isReadableContentType("application/feed+json"), true);
    assert.equal(isReadableContentType("application/vnd.custom+xml"), true);

    assert.equal(isReadableContentType(""), false);
    assert.equal(isReadableContentType("image/png"), false);
    assert.equal(isReadableContentType("application/pdf"), false);
    assert.equal(isReadableContentType("application/octet-stream"), false);
    assert.equal(isReadableContentType("video/mp4"), false);
  });
});

describe("DomainRateLimiter", () => {
  it("同一主机并发请求应按 minIntervalMs 排队，不同主机相互独立", async () => {
    let clock = 1000;
    const sleeps: number[] = [];
    const limiter = new DomainRateLimiter({
      minIntervalMs: 500,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    const waits = await Promise.all([
      limiter.acquire("example.com"),
      limiter.acquire("EXAMPLE.COM"),
      limiter.acquire("other.org"),
    ]);

    assert.deepEqual(waits, [0, 500, 0]);
    assert.deepEqual(sleeps, [500]);

    clock += 600;
    assert.equal(await limiter.acquire("example.com"), 400);
  });

  it("非法间隔应立即抛 INVALID_CONFIG", () => {
    assert.throws(() => new DomainRateLimiter({ minIntervalMs: -1 }), (err: unknown) => {
      return isWebExplorerError(err) && err.code === "INVALID_CONFIG";
    });
    assert.throws(() => new DomainRateLimiter({ minIntervalMs: Number.NaN }), (err: unknown) => {
      return isWebExplorerError(err) && err.code === "INVALID_CONFIG";
    });
  });
});

describe("SafeHttpClient", () => {
  it("构造参数非法时应立即抛 INVALID_CONFIG", () => {
    const urlGuard = new UrlGuard({ dnsLookup: publicDns });
    const rateLimiter = new DomainRateLimiter({ minIntervalMs: 0 });
    assert.throws(() => new SafeHttpClient({ urlGuard, rateLimiter, timeoutMs: 0 }), (err: unknown) => {
      return isWebExplorerError(err) && err.code === "INVALID_CONFIG";
    });
    assert.throws(() => new SafeHttpClient({ urlGuard, rateLimiter, maxBytes: -10 }), (err: unknown) => {
      return isWebExplorerError(err) && err.code === "INVALID_CONFIG";
    });
    assert.throws(() => new SafeHttpClient({ urlGuard, rateLimiter, maxRedirects: 1.5 }), (err: unknown) => {
      return isWebExplorerError(err) && err.code === "INVALID_CONFIG";
    });
    assert.throws(() => new SafeHttpClient({ urlGuard, rateLimiter, userAgent: "   " }), (err: unknown) => {
      return isWebExplorerError(err) && err.code === "INVALID_CONFIG";
    });
  });

  it("应使用 GET、manual 重定向、指定头并按 charset 解码响应", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    // "你好" 的 GBK 字节序列。
    const gbkBytes = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]);

    const client = createClient({
      userAgent: "custom-agent/1.0",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenInit = init;
        return new Response(gbkBytes, {
          status: 200,
          headers: { "content-type": "text/plain; charset=gbk" },
        });
      },
    });

    const result = await client.fetchText("https://example.com/page#section");
    assert.equal(seenUrl, "https://example.com/page");
    assert.equal(seenInit?.method, "GET");
    assert.equal(seenInit?.redirect, "manual");
    const headers = new Headers(seenInit?.headers);
    assert.equal(headers.get("user-agent"), "custom-agent/1.0");
    assert.ok((headers.get("accept") ?? "").includes("text/html"));
    assert.equal(result.body, "你好");
    assert.equal(result.statusCode, 200);
    assert.equal(result.byteLength, 4);
  });

  it("应手动跟随安全多跳重定向并记录 redirectChain 与 finalUrl", async () => {
    const client = createClient({
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === "https://example.com/start") {
          return new Response(null, { status: 301, headers: { location: "/mid" } });
        }
        if (url === "https://example.com/mid") {
          return new Response(null, { status: 302, headers: { location: "https://example.com/final" } });
        }
        return new Response("<p>done</p>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    });

    const res = await client.fetchText("https://example.com/start");
    assert.equal(res.finalUrl, "https://example.com/final");
    assert.deepEqual(res.redirectChain, ["https://example.com/start", "https://example.com/mid"]);
    assert.equal(res.body, "<p>done</p>");
  });

  it("重定向到私网或云元数据 IP 时必须拦截且绝不对目标发起 fetch", async () => {
    const calledUrls: string[] = [];
    const client = createClient({
      fetchImpl: async (input) => {
        const url = String(input);
        calledUrls.push(url);
        if (url === "https://example.com/to-meta") {
          return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/" } });
        }
        return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } });
      },
    });

    await assertErrorCode(() => client.fetchText("https://example.com/to-meta"), "SSRF_BLOCKED");
    await assertErrorCode(() => client.fetchText("https://example.com/to-loopback"), "SSRF_BLOCKED");
    assert.deepEqual(calledUrls, ["https://example.com/to-meta", "https://example.com/to-loopback"]);
  });

  it("超出 maxRedirects 应抛 TOO_MANY_REDIRECTS", async () => {
    let hop = 0;
    const client = createClient({
      maxRedirects: 2,
      fetchImpl: async () => {
        hop += 1;
        return new Response(null, { status: 302, headers: { location: `https://example.com/hop-${hop}` } });
      },
    });
    await assertErrorCode(() => client.fetchText("https://example.com/start"), "TOO_MANY_REDIRECTS");
  });

  it("Content-Length 超限与流式超限均应取消流并抛 RESPONSE_TOO_LARGE", async () => {
    let cancelledHeaderBody = false;
    const headerStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(16));
      },
      cancel() {
        cancelledHeaderBody = true;
      },
    });
    const client1 = createClient({
      maxBytes: 100,
      fetchImpl: async () =>
        new Response(headerStream, {
          status: 200,
          headers: { "content-type": "text/plain", "content-length": "500" },
        }),
    });
    await assertErrorCode(() => client1.fetchText("https://example.com/big-header"), "RESPONSE_TOO_LARGE");
    assert.equal(cancelledHeaderBody, true);

    let cancelledStreamBody = false;
    let chunksPulled = 0;
    const chunkedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        controller.enqueue(new Uint8Array(60));
      },
      cancel() {
        cancelledStreamBody = true;
      },
    });
    const client2 = createClient({
      maxBytes: 100,
      fetchImpl: async () =>
        new Response(chunkedStream, {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    });
    await assertErrorCode(() => client2.fetchText("https://example.com/big-stream"), "RESPONSE_TOO_LARGE");
    assert.equal(cancelledStreamBody, true);
    assert.ok(chunksPulled <= 3, `超限后应立即停止拉流，实际拉取次数: ${chunksPulled}`);
  });

  it("不支持的 Content-Type 应抛 UNSUPPORTED_CONTENT_TYPE", async () => {
    const client = createClient({
      fetchImpl: async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "application/pdf" },
        }),
    });
    await assertErrorCode(() => client.fetchText("https://example.com/file.pdf"), "UNSUPPORTED_CONTENT_TYPE");
  });

  it("超时应抛 TIMEOUT，429 抛 RATE_LIMITED，404/500 抛 HTTP_ERROR，allowHttpErrors 返回可读错误页", async () => {
    const timeoutClient = createClient({
      timeoutMs: 40,
      fetchImpl: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    });
    await assertErrorCode(() => timeoutClient.fetchText("https://example.com/slow"), "TIMEOUT");

    const statusClient = createClient({
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith("/429")) {
          return new Response("slow down", {
            status: 429,
            headers: { "content-type": "text/plain", "retry-after": "10" },
          });
        }
        if (url.endsWith("/404")) {
          return new Response("missing", { status: 404, headers: { "content-type": "text/plain" } });
        }
        return new Response("<html><title>Challenge</title></html>", {
          status: 403,
          headers: { "content-type": "text/html" },
        });
      },
    });

    await assertErrorCode(() => statusClient.fetchText("https://example.com/429"), "RATE_LIMITED");
    await assertErrorCode(() => statusClient.fetchText("https://example.com/404"), "HTTP_ERROR");
    const errorPage = await statusClient.fetchText("https://example.com/403", { allowHttpErrors: true });
    assert.equal(errorPage.statusCode, 403);
    assert.ok(errorPage.body.includes("Challenge"));
  });
});
