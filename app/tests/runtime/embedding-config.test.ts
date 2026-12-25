import { describe, expect, it } from "vitest";
import {
  loadEmbeddingConfig,
  redactMemoryTextForEmbedding,
} from "../../src/runtime/embedding-config.js";

describe("loadEmbeddingConfig", () => {
  it("默认使用 SiliconFlow + bge-m3，而不是悄悄关闭语义检索", () => {
    expect(
      loadEmbeddingConfig({ env: { KOTANA_EMBEDDING_API_KEY: " test-key " } }),
    ).toEqual({
      provider: "siliconflow",
      apiKey: "test-key",
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "BAAI/bge-m3",
    });
  });

  it("显式关闭时返回 undefined", () => {
    expect(
      loadEmbeddingConfig({ env: { KOTANA_EMBEDDING_PROVIDER: "none" } }),
    ).toBeUndefined();
    expect(
      loadEmbeddingConfig({ env: { KOTANA_EMBEDDING_PROVIDER: "off" } }),
    ).toBeUndefined();
  });

  it("读取默认的 KOTANA_ 变量并去除空白", () => {
    const config = loadEmbeddingConfig({
      env: {
        KOTANA_EMBEDDING_PROVIDER: " SiliconFlow ",
        KOTANA_EMBEDDING_API_KEY: " test-key ",
        KOTANA_EMBEDDING_BASE_URL: " https://example.test/v1 ",
        KOTANA_EMBEDDING_MODEL: " custom-model ",
      },
    });

    expect(config).toEqual({
      provider: "siliconflow",
      apiKey: "test-key",
      baseUrl: "https://example.test/v1",
      model: "custom-model",
    });
  });

  it("支持自定义环境变量前缀", () => {
    const config = loadEmbeddingConfig({
      prefix: "MY_MEMORY_",
      env: {
        MY_MEMORY_EMBEDDING_PROVIDER: "siliconflow",
        MY_MEMORY_EMBEDDING_API_KEY: "my-key",
      },
    });

    expect(config).toEqual({
      provider: "siliconflow",
      apiKey: "my-key",
      baseUrl: "https://api.siliconflow.cn/v1",
      model: "BAAI/bge-m3",
    });
  });

  it("启用嵌入但缺少密钥时报错", () => {
    expect(() =>
      loadEmbeddingConfig({
        env: { KOTANA_EMBEDDING_PROVIDER: "siliconflow" },
      }),
    ).toThrow("缺少 KOTANA_EMBEDDING_API_KEY");
  });

  it("不支持的 provider 会报错", () => {
    expect(() =>
      loadEmbeddingConfig({
        env: { KOTANA_EMBEDDING_PROVIDER: "openai" },
      }),
    ).toThrow("不支持的嵌入 Provider：openai");
  });
});

describe("redactMemoryTextForEmbedding", () => {
  it("外发嵌入前剔除密钥、Bearer 令牌与用户目录名，不误伤普通文本", () => {
    const raw =
      "用户用 sk-1234567890abcdef123456 和 Bearer eyJhbGciOiJIUzI1NiJ9.abcdef " +
      "访问 api_key=secretvalue1234，项目在 C:\\Users\\alice\\work 和 /Users/bob/docs 以及 /home/carol/app。";

    const redacted = redactMemoryTextForEmbedding(raw);

    expect(redacted).not.toContain("sk-1234567890abcdef123456");
    expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiJ9.abcdef");
    expect(redacted).not.toContain("secretvalue1234");
    expect(redacted).not.toContain("alice");
    expect(redacted).not.toContain("bob");
    expect(redacted).not.toContain("carol");
    expect(redacted).toContain("sk-***");
    expect(redacted).toContain("Bearer ***");
    expect(redacted).toContain("C:\\Users\\<user>\\work");
    expect(redacted).toContain("/Users/<user>/docs");
    expect(redacted).toContain("/home/<user>/app");
    expect(redacted).toContain("用户用");
  });
});
