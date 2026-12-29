import { describe, expect, it } from "vitest";
import { FakeProvider } from "../src/adapters/providers/fake-provider.js";
import { createRuntime } from "../src/runtime/create-runtime.js";
import { LocalKotanaClient, mergeProviderSettings } from "../src/sdk/local-client.js";
import { KotanaCancellationError } from "../src/sdk/errors.js";

/** SDK/UI 相关测试只描述接口契约；按当前开发约定不在这里主动执行。 */
describe("Kotana SDK", () => {
  it("通过本地 Transport 调用 RuntimeFacade 并返回会话结果", async () => {
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir: ".kotana-sdk-test",
        installDir: ".kotana-sdk-test",
      },
      provider: new FakeProvider({
        responses: [
          {
            content: "SDK 已连接",
            toolCalls: [],
            finishReason: "stop",
          },
        ],
      }),
    });
    const client = new LocalKotanaClient({
      config: runtime.config,
      provider: runtime.provider,
      providerConfig: runtime.providerConfig,
    });

    const result = await client.chat({ content: "你好" });

    expect(result.response.content).toBe("SDK 已连接");
    expect(result.session.messages.at(-1)?.role).toBe("assistant");
  });

  it("Provider 设置合并时保留未修改字段", () => {
    const next = mergeProviderSettings(
      {
        provider: "deepseek",
        model: "old-model",
        apiKey: "secret",
        baseUrl: "https://example.com",
        timeoutMs: 1000,
      },
      { provider: "deepseek", model: "new-model" },
    );

    expect(next).toMatchObject({
      provider: "deepseek",
      model: "new-model",
      apiKey: "secret",
      baseUrl: "https://example.com",
    });
  });

  it("暴露取消错误的稳定类型", () => {
    expect(new KotanaCancellationError().code).toBe("CANCELLED");
  });
});


