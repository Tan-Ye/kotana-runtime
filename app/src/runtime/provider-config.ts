import type { ProviderConfig } from "../ports/provider-config.js";
import type { CognitionRoleKey, CognitionSettings, ProviderSettings } from "./settings.js";

/** Provider 配置解析选项。 */
export interface ProviderConfigOptions {
  /** 显式指定 Provider 标识。 */
  readonly provider?: string;
  /** 显式指定模型名称。 */
  readonly model?: string;
  /** 显式指定认证密钥。 */
  readonly apiKey?: string;
  /** 显式指定 API 地址。 */
  readonly baseUrl?: string;
  /** 显式指定超时时间。 */
  readonly timeoutMs?: number;
  /** 显式指定失败后的最大重试次数。 */
  readonly maxRetries?: number;
  /** 显式指定重试基础等待时间。 */
  readonly retryDelayMs?: number;
  /** 显式指定时间窗口内的最大请求数；0 表示不限制。 */
  readonly rateLimitMaxRequests?: number;
  /** 显式指定限流时间窗口。 */
  readonly rateLimitWindowMs?: number;
  /** 读取配置的环境变量；未提供时使用当前进程环境变量。 */
  readonly env?: NodeJS.ProcessEnv;
  /** 从 `<dataDir>/config.json` 读取的非敏感设置；优先级低于环境变量。 */
  readonly file?: ProviderSettings;
}

/** Provider 配置校验失败时抛出的错误。 */
export class ProviderConfigValidationError extends Error {
  /** 发生错误的配置字段。 */
  readonly field: string;

  /** 创建 Provider 配置校验错误。 */
  constructor(field: string, message: string) {
    super(message);
    this.name = "ProviderConfigValidationError";
    this.field = field;
  }
}

/** 默认 Provider 请求超时时间。 */
const DEFAULT_PROVIDER_TIMEOUT_MS = 30_000;
/** 默认最多重试次数，不包含第一次请求。 */
const DEFAULT_PROVIDER_MAX_RETRIES = 2;
/** 默认重试基础等待时间。 */
const DEFAULT_PROVIDER_RETRY_DELAY_MS = 250;
/** 默认不启用 Provider 限流。 */
const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 0;
/** 默认限流窗口，单位为毫秒。 */
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

/** 将空字符串和空白字符串视为未设置。 */
function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * 校验并复制 Provider 配置。
 *
 * 这个函数只做模型无关的边界校验，不判断具体 Provider 是否已注册，
 * 也不把 API Key 写入任何文件。返回冻结的新对象，避免调用方在 Runtime
 * 启动后修改配置或把原始配置对象当作持久化数据使用。
 */
export function validateProviderConfig(value: ProviderConfig): ProviderConfig {
  if (!isRecord(value)) {
    throw new ProviderConfigValidationError(
      "providerConfig",
      "模型服务配置必须是对象。",
    );
  }

  const provider = readRequiredString(value.provider, "provider");

  if (!/^[a-z][a-z0-9._-]*$/.test(provider)) {
    throw new ProviderConfigValidationError(
      "provider",
      "模型服务标识只能包含小写字母、数字、点、下划线和连字符，且必须以小写字母开头。",
    );
  }

  const model = readOptionalString(value.model, "model");
  const apiKey = readOptionalString(value.apiKey, "apiKey");
  const baseUrl = readOptionalString(value.baseUrl, "baseUrl");

  if (baseUrl !== undefined) {
    validateBaseUrl(baseUrl);
  }

  const timeoutMs = resolvePositiveInteger(
    value.timeoutMs,
    "timeoutMs",
    "模型服务的超时时间必须是正整数毫秒。",
  );
  const maxRetries = resolveNonNegativeInteger(
    value.maxRetries,
    DEFAULT_PROVIDER_MAX_RETRIES,
    "maxRetries",
  );
  const retryDelayMs = resolveNonNegativeInteger(
    value.retryDelayMs,
    DEFAULT_PROVIDER_RETRY_DELAY_MS,
    "retryDelayMs",
  );
  const rateLimitMaxRequests = resolveNonNegativeInteger(
    value.rateLimitMaxRequests,
    DEFAULT_RATE_LIMIT_MAX_REQUESTS,
    "rateLimitMaxRequests",
  );
  const rateLimitWindowMs = resolvePositiveInteger(
    value.rateLimitWindowMs,
    "rateLimitWindowMs",
    "模型服务的限流窗口必须是正整数毫秒。",
    DEFAULT_RATE_LIMIT_WINDOW_MS,
  );

  return Object.freeze({
    provider,
    ...(model === undefined ? {} : { model }),
    // API Key 只存在于返回的进程内配置对象中；持久化适配器不会接收它。
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    timeoutMs,
    maxRetries,
    retryDelayMs,
    rateLimitMaxRequests,
    rateLimitWindowMs,
  });
}

/**
 * 从显式选项、环境变量和设置文件解析 Provider 配置。
 *
 * 优先级为显式选项 > 环境变量 > `<dataDir>/config.json` > 默认值；
 * API 密钥只保留在内存配置中，不能写入会话、记忆或运行日志文件。
 */
export function loadProviderConfig(
  options: ProviderConfigOptions = {},
): ProviderConfig {
  const env = options.env ?? process.env;
  const file = options.file;
  const provider =
    nonEmpty(options.provider) ??
    nonEmpty(env.KOTANA_PROVIDER) ??
    nonEmpty(file?.provider) ??
    "fake";
  const model =
    nonEmpty(options.model) ?? nonEmpty(env.KOTANA_MODEL) ?? nonEmpty(file?.model);
  const apiKey = nonEmpty(options.apiKey) ?? nonEmpty(env.KOTANA_API_KEY);
  const baseUrl =
    nonEmpty(options.baseUrl) ??
    nonEmpty(env.KOTANA_BASE_URL) ??
    nonEmpty(file?.baseUrl);
  const timeoutMs = options.timeoutMs ?? nonEmpty(env.KOTANA_PROVIDER_TIMEOUT_MS);
  const maxRetries = options.maxRetries ?? nonEmpty(env.KOTANA_PROVIDER_MAX_RETRIES);
  const retryDelayMs = options.retryDelayMs ?? nonEmpty(env.KOTANA_PROVIDER_RETRY_DELAY_MS);
  const rateLimitMaxRequests =
    options.rateLimitMaxRequests ??
    nonEmpty(env.KOTANA_PROVIDER_RATE_LIMIT_MAX_REQUESTS);
  const rateLimitWindowMs =
    options.rateLimitWindowMs ??
    nonEmpty(env.KOTANA_PROVIDER_RATE_LIMIT_WINDOW_MS);

  return validateProviderConfig({
    provider,
    ...(model === undefined ? {} : { model }),
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    timeoutMs: resolvePositiveInteger(
      timeoutMs,
      "timeoutMs",
      "模型服务的超时时间必须是正整数毫秒。",
      DEFAULT_PROVIDER_TIMEOUT_MS,
    ),
    maxRetries: resolveNonNegativeInteger(
      maxRetries,
      DEFAULT_PROVIDER_MAX_RETRIES,
      "maxRetries",
    ),
    retryDelayMs: resolveNonNegativeInteger(
      retryDelayMs,
      DEFAULT_PROVIDER_RETRY_DELAY_MS,
      "retryDelayMs",
    ),
    rateLimitMaxRequests: resolveNonNegativeInteger(
      rateLimitMaxRequests,
      DEFAULT_RATE_LIMIT_MAX_REQUESTS,
      "rateLimitMaxRequests",
    ),
    rateLimitWindowMs: resolvePositiveInteger(
      rateLimitWindowMs,
      "rateLimitWindowMs",
      "模型服务的限流窗口必须是正整数毫秒。",
      DEFAULT_RATE_LIMIT_WINDOW_MS,
    ),
  });
}

/** 按角色解析认知模型映射，优先级：环境变量 > config.json > 默认主模型。 */
export function resolveCognitionModelRouting(options: {
  readonly defaultModel?: string;
  readonly file?: CognitionSettings;
  readonly env?: NodeJS.ProcessEnv;
}): Readonly<Partial<Record<CognitionRoleKey, string>>> {
  const env = options.env ?? process.env;
  const envNames: Readonly<Record<CognitionRoleKey, string>> = {
    chat: "KOTANA_MODEL_CHAT",
    lightweight: "KOTANA_MODEL_LIGHTWEIGHT",
    reasoning: "KOTANA_MODEL_REASONING",
    vision: "KOTANA_MODEL_VISION",
  };
  const result: Partial<Record<CognitionRoleKey, string>> = {};
  const roles: readonly CognitionRoleKey[] = [
    "chat",
    "lightweight",
    "reasoning",
    "vision",
  ];

  for (const role of roles) {
    const model =
      nonEmpty(env[envNames[role]]) ??
      nonEmpty(options.file?.roles?.[role]?.model) ??
      nonEmpty(options.defaultModel);
    if (model !== undefined) {
      result[role] = model;
    }
  }

  return Object.freeze(result);
}

/** 解析正整数配置。 */
function resolvePositiveInteger(
  value: number | string | undefined,
  field: string,
  message: string,
  defaultValue?: number,
): number {
  if (value === undefined) {
    if (defaultValue !== undefined) {
      return defaultValue;
    }

    throw new ProviderConfigValidationError(field, message);
  }

  const parsed = typeof value === "number" ? value : Number(value.trim());

  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ProviderConfigValidationError(field, message);
  }

  return parsed;
}

/** 解析允许为零的非负整数配置。 */
function resolveNonNegativeInteger(
  value: number | string | undefined,
  defaultValue: number,
  field: string,
): number {
  if (value === undefined) {
    return defaultValue;
  }

  const parsed = typeof value === "number" ? value : Number(value.trim());

  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ProviderConfigValidationError(
      field,
      `Provider 配置的 ${field} 必须是非负整数`,
    );
  }

  return parsed;
}

/** 读取必填字符串配置并去除首尾空白。 */
function readRequiredString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new ProviderConfigValidationError(field, `Provider 配置的 ${field} 必须是字符串`);
  }

  const normalized = value.trim();

  if (!normalized) {
    throw new ProviderConfigValidationError(field, `Provider 配置的 ${field} 不能为空`);
  }

  return normalized;
}

/** 读取可选字符串配置；显式空白值视为配置错误而不是静默丢弃。 */
function readOptionalString(
  value: unknown,
  field: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  return readRequiredString(value, field);
}

/** 校验自定义 Provider 地址，避免把明显无效的地址传入适配器。 */
function validateBaseUrl(baseUrl: string): void {
  let url: URL;

  try {
    url = new URL(baseUrl);
  } catch (error) {
    throw new ProviderConfigValidationError(
      "baseUrl",
      "模型服务的 Base URL 必须是有效的绝对地址。",
    );
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProviderConfigValidationError(
      "baseUrl",
      "模型服务的 Base URL 只支持 http 或 https。",
    );
  }
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
