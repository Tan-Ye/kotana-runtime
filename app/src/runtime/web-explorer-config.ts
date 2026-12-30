import path from "node:path";
import type {
  UpdateWebExplorerConfigInput,
  WebExplorerConfig,
  WebExplorerConfigSnapshot,
  WebExplorerEnvOverrideKey,
  WebExplorerSearchConfig,
  WebExplorerSearchDepth,
  WebExplorerSearchProviderKind,
} from "../ports/web-explorer.js";
import type {
  WebExplorerSearchSettings,
  WebExplorerSettings,
} from "./settings.js";

/** 解析 web-explorer 配置时的输入选项。 */
export interface LoadWebExplorerConfigOptions {
  /** 显式覆盖配置，优先级高于环境变量与 config.json。 */
  readonly allowProxyFakeIp?: boolean;
  readonly cacheEnabled?: boolean;
  readonly cacheDir?: string;
  readonly cacheTtlMs?: number;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly maxTextChars?: number;
  readonly minDomainIntervalMs?: number;
  readonly allowedDomains?: readonly string[];
  readonly blockedDomains?: readonly string[];
  readonly userAgent?: string;
  readonly search?: {
    readonly provider?: WebExplorerSearchProviderKind | "none" | "off";
    readonly endpoint?: string;
    readonly apiKey?: string;
    readonly searchDepth?: WebExplorerSearchDepth;
  };
  /** 环境变量来源；未传时读取 process.env。 */
  readonly env?: NodeJS.ProcessEnv;
  /** 来自 `<dataDir>/config.json` 的非敏感设置。 */
  readonly file?: WebExplorerSettings;
  /** 默认缓存目录（通常由 resolveToolPaths 推导为 `<dataDir>/cache/web-explorer`）。 */
  readonly defaultCacheDir?: string;
  /** 解析相对路径的基准目录。 */
  readonly cwd?: string;
}

/** web-explorer 配置校验错误。 */
export class WebExplorerConfigValidationError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = "WebExplorerConfigValidationError";
    this.field = field;
  }
}

const DISABLED_SEARCH_PROVIDERS = new Set(["none", "off"]);

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseOptionalEnvBoolean(
  raw: string | undefined,
  field: string,
): boolean | undefined {
  const normalized = nonEmpty(raw)?.toLowerCase();
  if (normalized === undefined) {
    return undefined;
  }
  if (
    normalized === "1" ||
    normalized === "true" ||
    normalized === "yes" ||
    normalized === "on"
  ) {
    return true;
  }
  if (
    normalized === "0" ||
    normalized === "false" ||
    normalized === "no" ||
    normalized === "off"
  ) {
    return false;
  }
  throw new WebExplorerConfigValidationError(
    field,
    `${field} 必须是布尔值（true/false/1/0/yes/no/on/off），收到：${normalized}`,
  );
}

function parseOptionalPositiveInt(
  value: number | string | undefined,
  field: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed =
    typeof value === "number"
      ? value
      : nonEmpty(value) === undefined
        ? undefined
        : Number(value.trim());
  if (parsed === undefined) {
    return undefined;
  }
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new WebExplorerConfigValidationError(
      field,
      `${field} 必须是正整数`,
    );
  }
  return parsed;
}

function parseOptionalNonNegativeInt(
  value: number | string | undefined,
  field: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed =
    typeof value === "number"
      ? value
      : nonEmpty(value) === undefined
        ? undefined
        : Number(value.trim());
  if (parsed === undefined) {
    return undefined;
  }
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new WebExplorerConfigValidationError(
      field,
      `${field} 必须是非负整数`,
    );
  }
  return parsed;
}

function parseDomainList(raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const items = trimmed
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0) {
    return undefined;
  }
  return normalizeDomainArray(items, "domains");
}

function normalizeDomainArray(
  items: readonly string[] | undefined,
  field: string,
): readonly string[] | undefined {
  if (items === undefined) {
    return undefined;
  }
  if (!Array.isArray(items)) {
    throw new WebExplorerConfigValidationError(
      field,
      `${field} 必须是字符串数组`,
    );
  }
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item !== "string" || !item.trim()) {
      throw new WebExplorerConfigValidationError(
        field,
        `${field} 的每一项必须是非空字符串`,
      );
    }
    const normalized = item.trim();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      deduped.push(normalized);
    }
  }
  return Object.freeze(deduped);
}

function validateHttpUrl(value: string, field: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new WebExplorerConfigValidationError(
      field,
      `${field} 必须是有效的绝对 URL`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WebExplorerConfigValidationError(
      field,
      `${field} 只支持 http 或 https 协议`,
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new WebExplorerConfigValidationError(
      field,
      `${field} 禁止包含 URL 用户名或密码凭据`,
    );
  }
  return value;
}

function validateSearchProviderKind(
  raw: string,
  field: string,
): WebExplorerSearchProviderKind {
  if (raw === "searxng" || raw === "brave" || raw === "tavily") {
    return raw;
  }
  throw new WebExplorerConfigValidationError(
    field,
    `不支持的搜索源 ${raw}（可选值：searxng | brave | tavily | none | off）`,
  );
}

function validateSearchDepth(
  raw: string,
  field: string,
): WebExplorerSearchDepth {
  if (raw === "basic" || raw === "advanced") {
    return raw;
  }
  throw new WebExplorerConfigValidationError(
    field,
    `${field} 必须是 "basic" 或 "advanced"`,
  );
}

/**
 * 校验并深度冻结 WebExplorerConfig。
 *
 * 注意：搜索源缺少必填的 `endpoint` 或 `apiKey` 时不会抛出启动错误，
 * 而是保留在 `searchConfigError` 中，避免未配置搜索凭据阻塞 Runtime 启动。
 */
export function validateWebExplorerConfig(
  value: WebExplorerConfig,
): WebExplorerConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new WebExplorerConfigValidationError(
      "webExplorerConfig",
      "web-explorer 配置必须是对象",
    );
  }

  if (typeof value.allowProxyFakeIp !== "boolean") {
    throw new WebExplorerConfigValidationError(
      "allowProxyFakeIp",
      "allowProxyFakeIp 必须是布尔值",
    );
  }

  if (typeof value.cacheEnabled !== "boolean") {
    throw new WebExplorerConfigValidationError(
      "cacheEnabled",
      "cacheEnabled 必须是布尔值",
    );
  }

  const cacheDir =
    value.cacheEnabled && value.cacheDir !== undefined
      ? validateAbsoluteCacheDir(value.cacheDir)
      : undefined;

  const cacheTtlMs = parseOptionalPositiveInt(value.cacheTtlMs, "cacheTtlMs");
  const timeoutMs = parseOptionalPositiveInt(value.timeoutMs, "timeoutMs");
  const maxBytes = parseOptionalPositiveInt(value.maxBytes, "maxBytes");
  const maxRedirects = parseOptionalNonNegativeInt(
    value.maxRedirects,
    "maxRedirects",
  );
  const maxTextChars = parseOptionalPositiveInt(
    value.maxTextChars,
    "maxTextChars",
  );
  const minDomainIntervalMs = parseOptionalNonNegativeInt(
    value.minDomainIntervalMs,
    "minDomainIntervalMs",
  );
  const allowedDomains = normalizeDomainArray(
    value.allowedDomains,
    "allowedDomains",
  );
  const blockedDomains = normalizeDomainArray(
    value.blockedDomains,
    "blockedDomains",
  );
  const userAgent =
    value.userAgent === undefined
      ? undefined
      : nonEmpty(value.userAgent) ??
        (() => {
          throw new WebExplorerConfigValidationError(
            "userAgent",
            "userAgent 不能为空",
          );
        })();

  let search: WebExplorerSearchConfig | undefined;
  let searchConfigError = nonEmpty(value.searchConfigError);

  if (value.search !== undefined) {
    const provider = validateSearchProviderKind(
      String(value.search.provider).trim().toLowerCase(),
      "search.provider",
    );
    const endpoint =
      value.search.endpoint !== undefined
        ? validateHttpUrl(value.search.endpoint.trim(), "search.endpoint")
        : undefined;
    const apiKey = nonEmpty(value.search.apiKey);
    const searchDepth =
      value.search.searchDepth !== undefined
        ? validateSearchDepth(value.search.searchDepth, "search.searchDepth")
        : undefined;

    if (provider === "searxng" && endpoint === undefined) {
      searchConfigError =
        "搜索源 searxng 缺少 endpoint，请配置 KOTANA_WEB_EXPLORER_SEARCH_ENDPOINT 或 config.json 的 webExplorer.search.endpoint。";
    } else if (
      (provider === "brave" || provider === "tavily") &&
      apiKey === undefined
    ) {
      searchConfigError = `搜索源 ${provider} 缺少 KOTANA_WEB_EXPLORER_SEARCH_API_KEY，请通过环境变量注入密钥。`;
    } else {
      search = Object.freeze({
        provider,
        ...(endpoint === undefined ? {} : { endpoint }),
        // API Key 仅保留在内存冻结对象中，不写入任何配置文件或日志。
        ...(apiKey === undefined ? {} : { apiKey }),
        ...(provider === "tavily" && searchDepth !== undefined
          ? { searchDepth }
          : {}),
      });
      searchConfigError = undefined;
    }
  }

  return Object.freeze({
    allowProxyFakeIp: value.allowProxyFakeIp,
    cacheEnabled: value.cacheEnabled,
    ...(cacheDir === undefined ? {} : { cacheDir }),
    ...(cacheTtlMs === undefined ? {} : { cacheTtlMs }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(maxBytes === undefined ? {} : { maxBytes }),
    ...(maxRedirects === undefined ? {} : { maxRedirects }),
    ...(maxTextChars === undefined ? {} : { maxTextChars }),
    ...(minDomainIntervalMs === undefined ? {} : { minDomainIntervalMs }),
    ...(allowedDomains === undefined ? {} : { allowedDomains }),
    ...(blockedDomains === undefined ? {} : { blockedDomains }),
    ...(userAgent === undefined ? {} : { userAgent }),
    ...(search === undefined ? {} : { search }),
    ...(searchConfigError === undefined ? {} : { searchConfigError }),
  });
}

function validateAbsoluteCacheDir(cacheDir: string): string {
  const trimmed = nonEmpty(cacheDir);
  if (trimmed === undefined) {
    throw new WebExplorerConfigValidationError(
      "cacheDir",
      "cacheDir 不能为空",
    );
  }
  if (!path.isAbsolute(trimmed)) {
    throw new WebExplorerConfigValidationError(
      "cacheDir",
      `cacheDir 必须是绝对路径：${trimmed}`,
    );
  }
  return path.resolve(trimmed);
}

/**
 * 从显式选项、环境变量与 `<dataDir>/config.json` 合并解析 web-explorer 配置。
 *
 * 优先级：显式选项 > 环境变量 > config.json > 默认值。
 */
export function loadWebExplorerConfig(
  options: LoadWebExplorerConfigOptions = {},
): WebExplorerConfig {
  const env = options.env ?? process.env;
  const file = options.file;
  const cwd = options.cwd ?? process.cwd();

  const allowProxyFakeIp =
    options.allowProxyFakeIp ??
    parseOptionalEnvBoolean(
      env.KOTANA_WEB_EXPLORER_ALLOW_PROXY_FAKE_IP,
      "KOTANA_WEB_EXPLORER_ALLOW_PROXY_FAKE_IP",
    ) ??
    file?.allowProxyFakeIp ??
    false;

  const cacheEnabled =
    options.cacheEnabled ??
    parseOptionalEnvBoolean(
      env.KOTANA_WEB_EXPLORER_CACHE_ENABLED,
      "KOTANA_WEB_EXPLORER_CACHE_ENABLED",
    ) ??
    file?.cacheEnabled ??
    true;

  const rawCacheDir =
    nonEmpty(options.cacheDir) ??
    nonEmpty(env.KOTANA_WEB_EXPLORER_CACHE_DIR) ??
    nonEmpty(options.defaultCacheDir);
  const cacheDir =
    cacheEnabled && rawCacheDir !== undefined
      ? path.resolve(cwd, rawCacheDir)
      : undefined;

  const cacheTtlMs =
    parseOptionalPositiveInt(options.cacheTtlMs, "cacheTtlMs") ??
    parseOptionalPositiveInt(
      env.KOTANA_WEB_EXPLORER_CACHE_TTL_MS,
      "KOTANA_WEB_EXPLORER_CACHE_TTL_MS",
    ) ??
    parseOptionalPositiveInt(file?.cacheTtlMs, "webExplorer.cacheTtlMs");

  const timeoutMs =
    parseOptionalPositiveInt(options.timeoutMs, "timeoutMs") ??
    parseOptionalPositiveInt(
      env.KOTANA_WEB_EXPLORER_TIMEOUT_MS,
      "KOTANA_WEB_EXPLORER_TIMEOUT_MS",
    ) ??
    parseOptionalPositiveInt(file?.timeoutMs, "webExplorer.timeoutMs");

  const maxBytes =
    parseOptionalPositiveInt(options.maxBytes, "maxBytes") ??
    parseOptionalPositiveInt(
      env.KOTANA_WEB_EXPLORER_MAX_BYTES,
      "KOTANA_WEB_EXPLORER_MAX_BYTES",
    ) ??
    parseOptionalPositiveInt(file?.maxBytes, "webExplorer.maxBytes");

  const maxRedirects =
    parseOptionalNonNegativeInt(options.maxRedirects, "maxRedirects") ??
    parseOptionalNonNegativeInt(
      env.KOTANA_WEB_EXPLORER_MAX_REDIRECTS,
      "KOTANA_WEB_EXPLORER_MAX_REDIRECTS",
    ) ??
    parseOptionalNonNegativeInt(file?.maxRedirects, "webExplorer.maxRedirects");

  const maxTextChars =
    parseOptionalPositiveInt(options.maxTextChars, "maxTextChars") ??
    parseOptionalPositiveInt(
      env.KOTANA_WEB_EXPLORER_MAX_TEXT_CHARS,
      "KOTANA_WEB_EXPLORER_MAX_TEXT_CHARS",
    ) ??
    parseOptionalPositiveInt(file?.maxTextChars, "webExplorer.maxTextChars");

  const minDomainIntervalMs =
    parseOptionalNonNegativeInt(
      options.minDomainIntervalMs,
      "minDomainIntervalMs",
    ) ??
    parseOptionalNonNegativeInt(
      env.KOTANA_WEB_EXPLORER_MIN_DOMAIN_INTERVAL_MS,
      "KOTANA_WEB_EXPLORER_MIN_DOMAIN_INTERVAL_MS",
    ) ??
    parseOptionalNonNegativeInt(
      file?.minDomainIntervalMs,
      "webExplorer.minDomainIntervalMs",
    );

  const allowedDomains =
    options.allowedDomains ??
    parseDomainList(env.KOTANA_WEB_EXPLORER_ALLOWED_DOMAINS) ??
    file?.allowedDomains;

  const blockedDomains =
    options.blockedDomains ??
    parseDomainList(env.KOTANA_WEB_EXPLORER_BLOCKED_DOMAINS) ??
    file?.blockedDomains;

  const userAgent =
    nonEmpty(options.userAgent) ??
    nonEmpty(env.KOTANA_WEB_EXPLORER_USER_AGENT) ??
    nonEmpty(file?.userAgent);

  // 搜索源合并与校验（凭据仅从显式选项或环境变量读取，绝不来自 config.json）。
  // 切换 provider 时严禁从不同 provider 的低优先级来源继承 endpoint / searchDepth，
  // 防止新商业搜索源的 API Key 被误发往旧搜索源地址。
  const explicitProvider = nonEmpty(options.search?.provider)?.toLowerCase();
  const envProvider = nonEmpty(
    env.KOTANA_WEB_EXPLORER_SEARCH_PROVIDER,
  )?.toLowerCase();
  const fileProvider = nonEmpty(file?.search?.provider)?.toLowerCase();

  const rawProvider = explicitProvider ?? envProvider ?? fileProvider;
  const providerSource: "explicit" | "env" | "file" | undefined =
    explicitProvider !== undefined
      ? "explicit"
      : envProvider !== undefined
        ? "env"
        : fileProvider !== undefined
          ? "file"
          : undefined;

  // 先独立校验显式传入或环境变量里的 endpoint / searchDepth 格式（即使未指定 provider 也不静默放过）。
  const explicitEndpoint = nonEmpty(options.search?.endpoint);
  if (explicitEndpoint !== undefined) {
    validateHttpUrl(explicitEndpoint, "search.endpoint");
  }
  const envEndpoint = nonEmpty(env.KOTANA_WEB_EXPLORER_SEARCH_ENDPOINT);
  if (envEndpoint !== undefined) {
    validateHttpUrl(envEndpoint, "search.endpoint");
  }
  const explicitDepth = nonEmpty(options.search?.searchDepth)?.toLowerCase();
  if (explicitDepth !== undefined) {
    validateSearchDepth(explicitDepth, "search.searchDepth");
  }
  const envDepth = nonEmpty(env.KOTANA_WEB_EXPLORER_SEARCH_DEPTH)?.toLowerCase();
  if (envDepth !== undefined) {
    validateSearchDepth(envDepth, "search.searchDepth");
  }

  let search: WebExplorerSearchConfig | undefined;
  let searchConfigError: string | undefined;

  if (rawProvider !== undefined && !DISABLED_SEARCH_PROVIDERS.has(rawProvider)) {
    const provider = validateSearchProviderKind(rawProvider, "search.provider");
    const canInheritEnv =
      providerSource !== "explicit" || envProvider === provider;
    const canInheritFile =
      providerSource === "file" || fileProvider === provider;

    const rawEndpoint =
      explicitEndpoint ??
      (canInheritEnv ? envEndpoint : undefined) ??
      (canInheritFile ? nonEmpty(file?.search?.endpoint) : undefined);
    const endpoint =
      rawEndpoint !== undefined
        ? validateHttpUrl(rawEndpoint, "search.endpoint")
        : undefined;

    const rawDepth =
      explicitDepth ??
      (canInheritEnv ? envDepth : undefined) ??
      (canInheritFile
        ? nonEmpty(file?.search?.searchDepth)?.toLowerCase()
        : undefined);
    const searchDepth =
      rawDepth !== undefined
        ? validateSearchDepth(rawDepth, "search.searchDepth")
        : undefined;

    const apiKey =
      nonEmpty(options.search?.apiKey) ??
      nonEmpty(env.KOTANA_WEB_EXPLORER_SEARCH_API_KEY);

    if (provider === "searxng" && endpoint === undefined) {
      searchConfigError =
        "搜索源 searxng 缺少 endpoint，请配置 KOTANA_WEB_EXPLORER_SEARCH_ENDPOINT 或 config.json 的 webExplorer.search.endpoint。";
    } else if (
      (provider === "brave" || provider === "tavily") &&
      apiKey === undefined
    ) {
      searchConfigError = `搜索源 ${provider} 缺少 KOTANA_WEB_EXPLORER_SEARCH_API_KEY，请通过环境变量注入密钥。`;
    } else {
      search = {
        provider,
        ...(endpoint === undefined ? {} : { endpoint }),
        ...(apiKey === undefined ? {} : { apiKey }),
        ...(provider === "tavily" && searchDepth !== undefined
          ? { searchDepth }
          : {}),
      };
    }
  }

  return validateWebExplorerConfig({
    allowProxyFakeIp,
    cacheEnabled,
    ...(cacheDir === undefined ? {} : { cacheDir }),
    ...(cacheTtlMs === undefined ? {} : { cacheTtlMs }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(maxBytes === undefined ? {} : { maxBytes }),
    ...(maxRedirects === undefined ? {} : { maxRedirects }),
    ...(maxTextChars === undefined ? {} : { maxTextChars }),
    ...(minDomainIntervalMs === undefined ? {} : { minDomainIntervalMs }),
    ...(allowedDomains === undefined ? {} : { allowedDomains }),
    ...(blockedDomains === undefined ? {} : { blockedDomains }),
    ...(userAgent === undefined ? {} : { userAgent }),
    ...(search === undefined ? {} : { search }),
    ...(searchConfigError === undefined ? {} : { searchConfigError }),
  });
}

/** 构造配置快照所需的输入。 */
export interface BuildWebExplorerConfigSnapshotOptions {
  readonly file: WebExplorerSettings;
  readonly effective: WebExplorerConfig;
  readonly searchConfigured: boolean;
  readonly searchProvider: WebExplorerSearchProviderKind | null;
  readonly env?: NodeJS.ProcessEnv;
}

const ENV_OVERRIDE_MAP: readonly {
  readonly key: WebExplorerEnvOverrideKey;
  readonly envName: string;
}[] = [
  { key: "allowProxyFakeIp", envName: "KOTANA_WEB_EXPLORER_ALLOW_PROXY_FAKE_IP" },
  { key: "cacheEnabled", envName: "KOTANA_WEB_EXPLORER_CACHE_ENABLED" },
  { key: "searchProvider", envName: "KOTANA_WEB_EXPLORER_SEARCH_PROVIDER" },
  { key: "searchEndpoint", envName: "KOTANA_WEB_EXPLORER_SEARCH_ENDPOINT" },
  { key: "searchDepth", envName: "KOTANA_WEB_EXPLORER_SEARCH_DEPTH" },
];

/** 检测当前进程环境变量覆写了哪些 web-explorer 可视化配置字段。 */
export function detectWebExplorerEnvOverrides(
  env: NodeJS.ProcessEnv = process.env,
): readonly WebExplorerEnvOverrideKey[] {
  const overrides: WebExplorerEnvOverrideKey[] = [];
  for (const item of ENV_OVERRIDE_MAP) {
    if (nonEmpty(env[item.envName]) !== undefined) {
      overrides.push(item.key);
    }
  }
  return Object.freeze(overrides);
}

/**
 * 将主界面提交的非敏感配置补丁合并到当前 `WebExplorerSettings`。
 *
 * - 严拒任何 `apiKey` / `searchApiKey` / 嵌套 `search.apiKey` 字段；
 * - 保留表单未暴露的高级设置（缓存 TTL、超时、字节上限、域名黑白名单等）；
 * - 切换搜索源且未显式传入新地址时禁止继承旧地址，防止密钥误发往旧端点。
 */
export function mergeWebExplorerSettingsPatch(
  current: WebExplorerSettings,
  patch: UpdateWebExplorerConfigInput,
): WebExplorerSettings {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
    throw new WebExplorerConfigValidationError(
      "webExplorer",
      "web-explorer 配置更新参数必须是对象",
    );
  }

  const raw = patch as unknown as Record<string, unknown>;
  if (Object.hasOwn(raw, "apiKey") || Object.hasOwn(raw, "searchApiKey")) {
    throw new WebExplorerConfigValidationError(
      "search.apiKey",
      "禁止通过主界面配置接口写入搜索密钥，请改用环境变量 KOTANA_WEB_EXPLORER_SEARCH_API_KEY。",
    );
  }
  if (
    typeof raw["search"] === "object" &&
    raw["search"] !== null &&
    Object.hasOwn(raw["search"], "apiKey")
  ) {
    throw new WebExplorerConfigValidationError(
      "search.apiKey",
      "禁止通过主界面配置接口写入搜索密钥，请改用环境变量 KOTANA_WEB_EXPLORER_SEARCH_API_KEY。",
    );
  }

  let allowProxyFakeIp = current.allowProxyFakeIp;
  if (patch.allowProxyFakeIp !== undefined) {
    if (typeof patch.allowProxyFakeIp !== "boolean") {
      throw new WebExplorerConfigValidationError(
        "allowProxyFakeIp",
        "allowProxyFakeIp 必须是布尔值",
      );
    }
    allowProxyFakeIp = patch.allowProxyFakeIp;
  }

  let cacheEnabled = current.cacheEnabled;
  if (patch.cacheEnabled !== undefined) {
    if (typeof patch.cacheEnabled !== "boolean") {
      throw new WebExplorerConfigValidationError(
        "cacheEnabled",
        "cacheEnabled 必须是布尔值",
      );
    }
    cacheEnabled = patch.cacheEnabled;
  }

  const currentSearch = current.search;
  let nextSearch: WebExplorerSearchSettings | undefined = currentSearch;

  const hasProviderPatch = patch.searchProvider !== undefined;
  const hasEndpointPatch = patch.searchEndpoint !== undefined;
  const hasDepthPatch = patch.searchDepth !== undefined;

  if (hasProviderPatch || hasEndpointPatch || hasDepthPatch) {
    let nextProvider: WebExplorerSearchProviderKind | undefined;
    if (hasProviderPatch) {
      if (patch.searchProvider === null || patch.searchProvider === "none") {
        nextProvider = undefined;
      } else if (typeof patch.searchProvider === "string") {
        nextProvider = validateSearchProviderKind(
          patch.searchProvider.trim().toLowerCase(),
          "searchProvider",
        );
      } else {
        throw new WebExplorerConfigValidationError(
          "searchProvider",
          "searchProvider 必须是 searxng、brave、tavily、none 或 null",
        );
      }
    } else {
      nextProvider = currentSearch?.provider;
    }

    if (nextProvider === undefined) {
      nextSearch = undefined;
    } else {
      const switchedProvider =
        hasProviderPatch && nextProvider !== currentSearch?.provider;

      let nextEndpoint: string | undefined;
      if (hasEndpointPatch) {
        if (patch.searchEndpoint === null) {
          nextEndpoint = undefined;
        } else if (typeof patch.searchEndpoint === "string") {
          const trimmed = patch.searchEndpoint.trim();
          nextEndpoint =
            trimmed === ""
              ? undefined
              : validateHttpUrl(trimmed, "searchEndpoint");
        } else {
          throw new WebExplorerConfigValidationError(
            "searchEndpoint",
            "searchEndpoint 必须是字符串或 null",
          );
        }
      } else if (!switchedProvider) {
        nextEndpoint = currentSearch?.endpoint;
      } else {
        // 切换搜索源时禁止沿用旧搜索源地址。
        nextEndpoint = undefined;
      }

      let nextDepth: WebExplorerSearchDepth | undefined;
      if (nextProvider !== "tavily") {
        nextDepth = undefined;
      } else if (hasDepthPatch) {
        if (patch.searchDepth === null) {
          nextDepth = undefined;
        } else if (typeof patch.searchDepth === "string") {
          nextDepth = validateSearchDepth(
            patch.searchDepth.trim().toLowerCase(),
            "searchDepth",
          );
        } else {
          throw new WebExplorerConfigValidationError(
            "searchDepth",
            'searchDepth 必须是 "basic"、"advanced" 或 null',
          );
        }
      } else if (!switchedProvider) {
        nextDepth = currentSearch?.searchDepth;
      } else {
        nextDepth = undefined;
      }

      nextSearch = {
        provider: nextProvider,
        ...(nextEndpoint === undefined ? {} : { endpoint: nextEndpoint }),
        ...(nextDepth === undefined ? {} : { searchDepth: nextDepth }),
      };
    }
  }

  return {
    ...(allowProxyFakeIp === undefined ? {} : { allowProxyFakeIp }),
    ...(cacheEnabled === undefined ? {} : { cacheEnabled }),
    ...(current.cacheTtlMs === undefined
      ? {}
      : { cacheTtlMs: current.cacheTtlMs }),
    ...(current.timeoutMs === undefined
      ? {}
      : { timeoutMs: current.timeoutMs }),
    ...(current.maxBytes === undefined ? {} : { maxBytes: current.maxBytes }),
    ...(current.maxRedirects === undefined
      ? {}
      : { maxRedirects: current.maxRedirects }),
    ...(current.maxTextChars === undefined
      ? {}
      : { maxTextChars: current.maxTextChars }),
    ...(current.minDomainIntervalMs === undefined
      ? {}
      : { minDomainIntervalMs: current.minDomainIntervalMs }),
    ...(current.allowedDomains === undefined
      ? {}
      : { allowedDomains: current.allowedDomains }),
    ...(current.blockedDomains === undefined
      ? {}
      : { blockedDomains: current.blockedDomains }),
    ...(current.userAgent === undefined
      ? {}
      : { userAgent: current.userAgent }),
    ...(nextSearch === undefined ? {} : { search: nextSearch }),
  };
}

/** 组装不含密钥的配置快照，区分已持久化值、当前生效值与环境变量覆写项。 */
export function buildWebExplorerConfigSnapshot(
  options: BuildWebExplorerConfigSnapshotOptions,
): WebExplorerConfigSnapshot {
  const env = options.env ?? process.env;
  const { file, effective } = options;
  const searchApiKeyConfigured =
    nonEmpty(effective.search?.apiKey) !== undefined ||
    nonEmpty(env.KOTANA_WEB_EXPLORER_SEARCH_API_KEY) !== undefined;

  return {
    persisted: {
      allowProxyFakeIp: file.allowProxyFakeIp ?? false,
      cacheEnabled: file.cacheEnabled ?? true,
      searchProvider: file.search?.provider ?? "none",
      searchEndpoint: file.search?.endpoint ?? null,
      searchDepth:
        file.search?.provider === "tavily"
          ? (file.search.searchDepth ?? null)
          : null,
    },
    effective: {
      allowProxyFakeIp: effective.allowProxyFakeIp,
      cacheEnabled: effective.cacheEnabled,
      cacheDir:
        effective.cacheEnabled && effective.cacheDir !== undefined
          ? effective.cacheDir
          : null,
      searchConfigured: options.searchConfigured,
      searchProvider: options.searchProvider,
      searchEndpoint: effective.search?.endpoint ?? null,
      searchDepth:
        options.searchProvider === "tavily"
          ? (effective.search?.searchDepth ?? null)
          : null,
      searchApiKeyConfigured,
      searchConfigError: effective.searchConfigError ?? null,
    },
    envOverrides: detectWebExplorerEnvOverrides(env),
  };
}
