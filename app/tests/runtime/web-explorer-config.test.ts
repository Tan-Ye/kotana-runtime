import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  WebExplorerConfigValidationError,
  loadWebExplorerConfig,
  validateWebExplorerConfig,
} from "../../src/runtime/web-explorer-config.js";

describe("web-explorer 配置解析", () => {
  it("默认关闭 allowProxyFakeIp、启用缓存并落回 defaultCacheDir", () => {
    const defaultCacheDir = path.resolve("tmp-data", "cache", "web-explorer");
    const cfg = loadWebExplorerConfig({ env: {}, defaultCacheDir });

    expect(cfg.allowProxyFakeIp).toBe(false);
    expect(cfg.cacheEnabled).toBe(true);
    expect(cfg.cacheDir).toBe(defaultCacheDir);
    expect(cfg.search).toBeUndefined();
    expect(cfg.searchConfigError).toBeUndefined();
    expect(Object.isFrozen(cfg)).toBe(true);
  });

  it("遵循 显式选项 > 环境变量 > config.json > 默认值 优先级", () => {
    const defaultCacheDir = path.resolve("default-cache");
    const envCacheDir = path.resolve("env-cache");
    const cfg = loadWebExplorerConfig({
      defaultCacheDir,
      file: {
        allowProxyFakeIp: false,
        cacheEnabled: true,
        timeoutMs: 5_000,
        maxTextChars: 8_000,
        allowedDomains: ["file.example"],
        search: {
          provider: "searxng",
          endpoint: "http://127.0.0.1:8080",
        },
      },
      env: {
        KOTANA_WEB_EXPLORER_ALLOW_PROXY_FAKE_IP: "true",
        KOTANA_WEB_EXPLORER_CACHE_DIR: envCacheDir,
        KOTANA_WEB_EXPLORER_TIMEOUT_MS: "12000",
        KOTANA_WEB_EXPLORER_ALLOWED_DOMAINS: "env.example, env.example, docs.rs",
        KOTANA_WEB_EXPLORER_SEARCH_PROVIDER: "tavily",
        KOTANA_WEB_EXPLORER_SEARCH_API_KEY: "tvly-secret",
        KOTANA_WEB_EXPLORER_SEARCH_DEPTH: "advanced",
      },
      timeoutMs: 9_000,
    });

    expect(cfg.allowProxyFakeIp).toBe(true);
    expect(cfg.cacheDir).toBe(envCacheDir);
    expect(cfg.timeoutMs).toBe(9_000);
    expect(cfg.maxTextChars).toBe(8_000);
    expect(cfg.allowedDomains).toEqual(["env.example", "docs.rs"]);
    expect(Object.isFrozen(cfg.allowedDomains)).toBe(true);
    expect(cfg.search).toEqual({
      provider: "tavily",
      apiKey: "tvly-secret",
      searchDepth: "advanced",
    });
    expect(cfg.search?.endpoint).toBeUndefined();
    expect(Object.isFrozen(cfg.search)).toBe(true);
  });

  it("同源搜索源正确继承 endpoint；纯分隔符域名环境变量不覆盖 config.json", () => {
    const cfg = loadWebExplorerConfig({
      file: {
        allowedDomains: ["file.example"],
        search: {
          provider: "tavily",
          endpoint: "https://tavily-proxy.example/search",
          searchDepth: "basic",
        },
      },
      env: {
        KOTANA_WEB_EXPLORER_ALLOWED_DOMAINS: " , , ",
        KOTANA_WEB_EXPLORER_SEARCH_PROVIDER: "tavily",
        KOTANA_WEB_EXPLORER_SEARCH_API_KEY: "tvly-same-provider",
      },
    });

    expect(cfg.allowedDomains).toEqual(["file.example"]);
    expect(cfg.search).toEqual({
      provider: "tavily",
      endpoint: "https://tavily-proxy.example/search",
      apiKey: "tvly-same-provider",
      searchDepth: "basic",
    });
  });

  it("cacheEnabled 为 false 时不产出 cacheDir", () => {
    const cfg = loadWebExplorerConfig({
      env: { KOTANA_WEB_EXPLORER_CACHE_ENABLED: "0" },
      defaultCacheDir: path.resolve("unused-cache"),
    });

    expect(cfg.cacheEnabled).toBe(false);
    expect(cfg.cacheDir).toBeUndefined();
  });

  it("搜索源缺少 apiKey 或 endpoint 时记录 searchConfigError 而不阻断加载", () => {
    const missingSearxng = loadWebExplorerConfig({
      env: { KOTANA_WEB_EXPLORER_SEARCH_PROVIDER: "searxng" },
    });
    expect(missingSearxng.search).toBeUndefined();
    expect(missingSearxng.searchConfigError).toContain("searxng 缺少 endpoint");

    const missingBrave = loadWebExplorerConfig({
      env: { KOTANA_WEB_EXPLORER_SEARCH_PROVIDER: "brave" },
    });
    expect(missingBrave.search).toBeUndefined();
    expect(missingBrave.searchConfigError).toContain(
      "KOTANA_WEB_EXPLORER_SEARCH_API_KEY",
    );

    const disabled = loadWebExplorerConfig({
      file: { search: { provider: "brave" } },
      env: { KOTANA_WEB_EXPLORER_SEARCH_PROVIDER: "none" },
    });
    expect(disabled.search).toBeUndefined();
    expect(disabled.searchConfigError).toBeUndefined();
  });

  it("非法配置抛出 WebExplorerConfigValidationError", () => {
    expect(() =>
      loadWebExplorerConfig({
        env: { KOTANA_WEB_EXPLORER_ALLOW_PROXY_FAKE_IP: "maybe" },
      }),
    ).toThrow(WebExplorerConfigValidationError);

    expect(() =>
      loadWebExplorerConfig({
        env: { KOTANA_WEB_EXPLORER_SEARCH_PROVIDER: "google" },
      }),
    ).toThrow("不支持的搜索源");

    expect(() =>
      loadWebExplorerConfig({
        env: { KOTANA_WEB_EXPLORER_SEARCH_ENDPOINT: "file:///etc/passwd" },
      }),
    ).toThrow("只支持 http 或 https");

    expect(() =>
      loadWebExplorerConfig({
        env: {
          KOTANA_WEB_EXPLORER_SEARCH_PROVIDER: "searxng",
          KOTANA_WEB_EXPLORER_SEARCH_ENDPOINT: "http://alice:pw@127.0.0.1:8080",
        },
      }),
    ).toThrow("禁止包含 URL 用户名或密码凭据");

    expect(() =>
      validateWebExplorerConfig({
        allowProxyFakeIp: false,
        cacheEnabled: true,
        cacheDir: "relative/cache",
      }),
    ).toThrow("必须是绝对路径");
  });
});
