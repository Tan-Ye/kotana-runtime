import { describe, expect, it, vi } from "vitest";
import {
  OpenAICompatibleProvider,
} from "../../../src/adapters/providers/openai-compatible-provider.js";
import { DeepSeekProviderError } from "../../../src/adapters/providers/deepseek-provider.js";

const request = { messages: [] } as const;

function createSuccessResponse(): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("OpenAICompatibleProvider", () => {
  it("使用配置里的 baseUrl 拼接 chat/completions", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(createSuccessResponse());
    const provider = new OpenAICompatibleProvider({
      config: {
        provider: "openai",
        model: "Qwen/Qwen2.5-72B-Instruct",
        apiKey: "test-key",
        baseUrl: "https://api.siliconflow.cn/v1",
        timeoutMs: 1_000,
      },
      fetch,
    });

    await expect(provider.complete(request)).resolves.toMatchObject({ content: "ok" });

    const [input] = fetch.mock.calls[0] ?? [];
    expect(String(input)).toBe("https://api.siliconflow.cn/v1/chat/completions");
    expect(provider.name).toBe("openai");
  });

  it("baseUrl 已经指向 chat/completions 时不重复拼接", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(createSuccessResponse());
    const provider = new OpenAICompatibleProvider({
      config: {
        provider: "openai",
        model: "glm-4.6",
        apiKey: "test-key",
        baseUrl: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
        timeoutMs: 1_000,
      },
      fetch,
    });

    await provider.complete(request);

    const [input] = fetch.mock.calls[0] ?? [];
    expect(String(input)).toBe("https://open.bigmodel.cn/api/paas/v4/chat/completions");
  });

  it("缺少 baseUrl 时直接报配置错误", () => {
    expect(
      () =>
        new OpenAICompatibleProvider({
          config: {
            provider: "openai",
            model: "anything",
            apiKey: "test-key",
            timeoutMs: 1_000,
          },
        }),
    ).toThrow(DeepSeekProviderError);

    expect(
      () =>
        new OpenAICompatibleProvider({
          config: {
            provider: "openai",
            model: "anything",
            apiKey: "test-key",
            timeoutMs: 1_000,
          },
        }),
    ).toThrow(/KOTANA_BASE_URL/);
  });
});
