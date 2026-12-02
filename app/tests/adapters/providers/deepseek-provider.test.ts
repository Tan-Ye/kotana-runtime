import { describe, expect, it, vi } from "vitest";
import {
  DeepSeekProvider,
  DeepSeekProviderError,
} from "../../../src/adapters/providers/deepseek-provider.js";
import { RequestRateLimiter } from "../../../src/adapters/providers/request-rate-limiter.js";

const request = { messages: [] } as const;

function createResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createSuccessResponse(): Response {
  return createResponse(200, {
    choices: [
      {
        message: { content: "ok" },
        finish_reason: "stop",
      },
    ],
  });
}

describe("DeepSeekProvider 重试", () => {
  it("对网络错误和 5xx 按指数退避重试", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new Error("temporary network error"))
      .mockResolvedValueOnce(createResponse(503, { error: { message: "busy" } }))
      .mockResolvedValueOnce(createSuccessResponse());
    const sleeps: number[] = [];
    const provider = new DeepSeekProvider({
      config: {
        provider: "deepseek",
        model: "deepseek-chat",
        apiKey: "test-key",
        timeoutMs: 1_000,
        maxRetries: 2,
        retryDelayMs: 10,
      },
      fetch,
      sleep: async (delayMs) => {
        sleeps.push(delayMs);
      },
    });

    await expect(provider.complete(request)).resolves.toMatchObject({
      content: "ok",
      finishReason: "stop",
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([10, 20]);
  });

  it("不重试认证错误", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(createResponse(401, { error: { message: "unauthorized" } }));
    const provider = new DeepSeekProvider({
      config: {
        provider: "deepseek",
        model: "deepseek-chat",
        apiKey: "test-key",
        timeoutMs: 1_000,
        maxRetries: 3,
        retryDelayMs: 1,
      },
      fetch,
      sleep: vi.fn(async () => undefined),
    });

    await expect(provider.complete(request)).rejects.toMatchObject({
      kind: "http",
      statusCode: 401,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("达到重试上限后抛出最后一次错误", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(createResponse(429, { error: { message: "rate limited" } }));
    const provider = new DeepSeekProvider({
      config: {
        provider: "deepseek",
        model: "deepseek-chat",
        apiKey: "test-key",
        timeoutMs: 1_000,
        maxRetries: 1,
        retryDelayMs: 5,
      },
      fetch,
      sleep: vi.fn(async () => undefined),
    });

    await expect(provider.complete(request)).rejects.toBeInstanceOf(
      DeepSeekProviderError,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("缺少 apiKey 时仍可构造，调用模型时才报配置错误", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const provider = new DeepSeekProvider({
      config: {
        provider: "deepseek",
        model: "deepseek-chat",
        timeoutMs: 1_000,
        maxRetries: 0,
        retryDelayMs: 0,
      },
      fetch,
    });

    await expect(provider.complete(request)).rejects.toMatchObject({
      kind: "configuration",
      message: expect.stringContaining("缺少 apiKey"),
    });

    const iterator = provider.stream(request)[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toMatchObject({
      kind: "configuration",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("在并发请求之间应用 Provider 限流", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () => createSuccessResponse());
    const sleeps: number[] = [];
    const limiter = new RequestRateLimiter({
      maxRequests: 1,
      windowMs: 1_000,
      now: () => 0,
      sleep: async (delayMs) => {
        sleeps.push(delayMs);
      },
    });
    const provider = new DeepSeekProvider({
      config: {
        provider: "deepseek",
        model: "deepseek-chat",
        apiKey: "test-key",
        timeoutMs: 1_000,
        maxRetries: 0,
        retryDelayMs: 0,
      },
      fetch,
      rateLimiter: limiter,
    });

    await Promise.all([provider.complete(request), provider.complete(request)]);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([1_000]);
  });

});
