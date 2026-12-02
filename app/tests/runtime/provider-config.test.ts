import { describe, expect, it } from "vitest";
import {
  loadProviderConfig,
  ProviderConfigValidationError,
  validateProviderConfig,
} from "../../src/runtime/provider-config.js";

describe("Provider 配置", () => {
  it("按显式选项优先级解析并复制配置", () => {
    const source = {
      provider: "deepseek",
      model: "  deepseek-chat  ",
      apiKey: "  test-secret  ",
      baseUrl: "https://example.test/",
      timeoutMs: 12_000,
    };

    const config = validateProviderConfig(source);

    expect(config).toEqual({
      provider: "deepseek",
      model: "deepseek-chat",
      apiKey: "test-secret",
      baseUrl: "https://example.test/",
      timeoutMs: 12_000,
      maxRetries: 2,
      retryDelayMs: 250,
      rateLimitMaxRequests: 0,
      rateLimitWindowMs: 60_000,
    });
    expect(config).not.toBe(source);
  });

  it("从环境变量解析重试配置，API Key 只放入内存对象", () => {
    expect(
      loadProviderConfig({
        env: {
          KOTANA_PROVIDER: "deepseek",
          KOTANA_MODEL: "deepseek-chat",
          KOTANA_API_KEY: "env-secret",
          KOTANA_BASE_URL: "https://api.example.test",
          KOTANA_PROVIDER_TIMEOUT_MS: "15000",
          KOTANA_PROVIDER_MAX_RETRIES: "3",
          KOTANA_PROVIDER_RETRY_DELAY_MS: "400",
          KOTANA_PROVIDER_RATE_LIMIT_MAX_REQUESTS: "5",
          KOTANA_PROVIDER_RATE_LIMIT_WINDOW_MS: "1000",
        },
      }),
    ).toEqual({
      provider: "deepseek",
      model: "deepseek-chat",
      apiKey: "env-secret",
      baseUrl: "https://api.example.test",
      timeoutMs: 15_000,
      maxRetries: 3,
      retryDelayMs: 400,
      rateLimitMaxRequests: 5,
      rateLimitWindowMs: 1_000,
    });
  });

  it("设置文件优先级最低，环境变量覆盖文件值，密钥不从文件读取", () => {
    const config = loadProviderConfig({
      env: { KOTANA_MODEL: "env-model" },
      file: {
        provider: "deepseek",
        model: "file-model",
        baseUrl: "https://file.example.test",
      },
    });

    expect(config.provider).toBe("deepseek");
    expect(config.model).toBe("env-model");
    expect(config.baseUrl).toBe("https://file.example.test");
    expect(config.apiKey).toBeUndefined();
  });

  it.each([
    [
      "provider",
      { provider: "", timeoutMs: 1 },
      "不能为空",
    ],
    [
      "timeoutMs",
      { provider: "fake", timeoutMs: 0 },
      "正整数",
    ],
    [
      "baseUrl",
      { provider: "fake", baseUrl: "not-a-url", timeoutMs: 1 },
      "有效的绝对 URL",
    ],
    [
      "apiKey",
      { provider: "fake", apiKey: "   ", timeoutMs: 1 },
      "不能为空",
    ],
    [
      "maxRetries",
      { provider: "fake", maxRetries: -1, timeoutMs: 1 },
      "非负整数",
    ],
  ])(
    "拒绝无效的 %s 配置",
    (_field, value, message) => {
      expect(() => validateProviderConfig(value)).toThrow(
        new RegExp(message as string),
      );
      expect(() => validateProviderConfig(value)).toThrow(
        ProviderConfigValidationError,
      );
    },
  );
});
