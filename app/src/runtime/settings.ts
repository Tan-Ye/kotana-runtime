import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** Settings 文件中的 Provider 配置；不包含认证密钥。 */
export interface ProviderSettings {
  /** Provider 标识。 */
  readonly provider?: string;
  /** 模型名称。 */
  readonly model?: string;
  /** API 地址。 */
  readonly baseUrl?: string;
}

/** Settings 文件中的桌宠配置。 */
export interface PetSettings {
  /**
   * 是否在 Kotana 启动时拉起桌宠；缺省为 true。
   *
   * 这是持久化偏好，不由「本次运行」的启停按钮修改；
   * 旧版本写入的 `enabled` 仅保留兼容，不再决定启动行为。
   */
  readonly autostart?: boolean;
  /** 旧版本字段；保留解析但不参与启动判断。 */
  readonly enabled?: boolean;
  /**
   * 桌宠启动失败或异常退出时是否严格退出核心运行时；默认 false（降级继续运行）。
   * 仅作旧行为回滚兼容配置。
   */
  readonly strictExit?: boolean;
}

/** 认知模型角色键。 */
export type CognitionRoleKey = "chat" | "lightweight" | "reasoning" | "vision";

/** 单个模型角色的路由设置；不包含认证密钥。 */
export interface ModelRoleRouteSettings {
  /** 该角色使用的模型名称；未填时回退主模型。 */
  readonly model?: string;
}

/** Settings 文件中的认知分级与模型角色路由设置。 */
export interface CognitionSettings {
  /** 各认知角色对应的模型覆写。 */
  readonly roles?: Partial<Record<CognitionRoleKey, ModelRoleRouteSettings>>;
}

/** Settings 文件中的 web-explorer 搜索源非敏感设置（禁止包含 apiKey）。 */
export interface WebExplorerSearchSettings {
  /** 搜索源标识：searxng / brave / tavily。 */
  readonly provider?: "searxng" | "brave" | "tavily";
  /** 可信搜索服务地址（仅宿主配置，不由模型动态传入）。 */
  readonly endpoint?: string;
  /** Tavily 搜索深度。 */
  readonly searchDepth?: "basic" | "advanced";
}

/** Settings 文件中的 web-explorer 非敏感设置。 */
export interface WebExplorerSettings {
  /** 是否允许域名 DNS 解析到 198.18.0.0/15（TUN Fake-IP 代理）。 */
  readonly allowProxyFakeIp?: boolean;
  /** 是否启用磁盘缓存。 */
  readonly cacheEnabled?: boolean;
  /** 磁盘缓存有效期（毫秒）。 */
  readonly cacheTtlMs?: number;
  /** 单次请求总超时（毫秒）。 */
  readonly timeoutMs?: number;
  /** 单次响应体最大字节数。 */
  readonly maxBytes?: number;
  /** 最大重定向跳数。 */
  readonly maxRedirects?: number;
  /** 正文最大保留字符数。 */
  readonly maxTextChars?: number;
  /** 同一主机名两次请求的最小间隔（毫秒）。 */
  readonly minDomainIntervalMs?: number;
  /** 允许访问的域名白名单。 */
  readonly allowedDomains?: readonly string[];
  /** 禁止访问的域名黑名单。 */
  readonly blockedDomains?: readonly string[];
  /** 自定义 User-Agent。 */
  readonly userAgent?: string;
  /** 搜索源非敏感设置（认证密钥必须通过环境变量提供）。 */
  readonly search?: WebExplorerSearchSettings;
}

/** `<dataDir>/config.json` 的内容。 */
export interface KotanaSettings {
  /** 设置文件 schema 版本。 */
  readonly schemaVersion: 1;
  /** 非敏感 Provider 设置。 */
  readonly provider?: ProviderSettings;
  /** 桌宠设置。 */
  readonly pet?: PetSettings;
  /** 认知模型角色映射设置。 */
  readonly cognition?: CognitionSettings;
  /** web-explorer 非敏感设置。 */
  readonly webExplorer?: WebExplorerSettings;
}

/** 设置文件格式错误。 */
export class SettingsFileError extends Error {
  /** 出错的设置文件路径。 */
  readonly filePath: string;

  /** 创建设置文件错误。 */
  constructor(filePath: string, message: string) {
    super(`${message}：${filePath}`);
    this.name = "SettingsFileError";
    this.filePath = filePath;
  }
}

/** 设置文件路径。 */
export function settingsFilePath(dataDir: string): string {
  return join(dataDir, "config.json");
}

/**
 * 读取 `<dataDir>/config.json`。
 *
 * 文件不存在时返回空设置；文件损坏或字段非法时抛错，避免静默忽略用户配置。
 * 认证密钥不写入这个文件，仍由环境变量或系统凭据提供。
 */
export function loadSettingsFile(dataDir: string): KotanaSettings {
  const filePath = settingsFilePath(dataDir);
  let content: string;

  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    if (isFileNotFoundError(error)) {
      return { schemaVersion: 1 };
    }

    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new SettingsFileError(filePath, "设置文件不是有效 JSON");
  }

  if (!isRecord(parsed)) {
    throw new SettingsFileError(filePath, "设置文件必须是对象");
  }

  if (parsed["schemaVersion"] !== 1) {
    throw new SettingsFileError(filePath, "设置文件 schemaVersion 必须是 1");
  }

  const provider = readProviderSettings(parsed["provider"], filePath);
  const pet = readPetSettings(parsed["pet"], filePath);
  const cognition = readCognitionSettings(parsed["cognition"], filePath);
  const webExplorer = readWebExplorerSettings(parsed["webExplorer"], filePath);

  return {
    schemaVersion: 1,
    ...(provider === undefined ? {} : { provider }),
    ...(pet === undefined ? {} : { pet }),
    ...(cognition === undefined ? {} : { cognition }),
    ...(webExplorer === undefined ? {} : { webExplorer }),
  };
}

/** 只读取 Provider 部分；文件不存在时返回空对象。 */
export function loadProviderSettings(dataDir: string): ProviderSettings {
  return loadSettingsFile(dataDir).provider ?? {};
}

/**
 * 是否随 Kotana 启动桌宠；文件不存在或未配置时默认启用。
 *
 * 旧的 `pet.enabled=false` 视为「上次会话关闭桌宠」，不再阻止下次启动。
 */
export function loadPetAutostart(dataDir: string): boolean {
  return loadSettingsFile(dataDir).pet?.autostart !== false;
}

/** 读取桌宠严格退出兼容开关；缺省为 false（默认降级运行不杀核心）。 */
export function loadPetStrictExit(dataDir: string): boolean {
  return loadSettingsFile(dataDir).pet?.strictExit === true;
}

/** 只读取认知模型角色路由设置；文件不存在或未配置时返回空对象。 */
export function loadCognitionSettings(dataDir: string): CognitionSettings {
  return loadSettingsFile(dataDir).cognition ?? {};
}

/** 只读取 web-explorer 非敏感设置；文件不存在或未配置时返回空对象。 */
export function loadWebExplorerSettings(dataDir: string): WebExplorerSettings {
  return loadSettingsFile(dataDir).webExplorer ?? {};
}

/** 原子写入 `<dataDir>/config.json`。 */
function writeSettingsFileAtomic(filePath: string, next: KotanaSettings): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    renameSync(tempPath, filePath);
  } finally {
    try {
      unlinkSync(tempPath);
    } catch {
      // 临时文件已原子替换完成时忽略。
    }
  }
}

/**
 * 原子保存认知模型角色路由到 `<dataDir>/config.json`。
 *
 * 只更新 `cognition` 字段，保留 `provider`、`pet` 与 `webExplorer` 设置，绝不写入 API 密钥。
 */
export async function saveCognitionSettings(
  dataDir: string,
  cognition: CognitionSettings,
): Promise<CognitionSettings> {
  const filePath = settingsFilePath(dataDir);
  const current = loadSettingsFile(dataDir);
  const normalizedRoles: Partial<Record<CognitionRoleKey, ModelRoleRouteSettings>> = {};
  const allowedRoles: readonly CognitionRoleKey[] = [
    "chat",
    "lightweight",
    "reasoning",
    "vision",
  ];

  if (cognition.roles !== undefined) {
    for (const role of allowedRoles) {
      const entry = cognition.roles[role];
      const model = entry?.model?.trim();
      if (model) {
        normalizedRoles[role] = { model };
      }
    }
  }

  const nextCognition: CognitionSettings =
    Object.keys(normalizedRoles).length > 0 ? { roles: normalizedRoles } : {};
  const next: KotanaSettings = {
    schemaVersion: 1,
    ...(current.provider === undefined ? {} : { provider: current.provider }),
    ...(current.pet === undefined ? {} : { pet: current.pet }),
    ...(Object.keys(nextCognition).length > 0
      ? { cognition: nextCognition }
      : {}),
    ...(current.webExplorer === undefined
      ? {}
      : { webExplorer: current.webExplorer }),
  };

  writeSettingsFileAtomic(filePath, next);
  return nextCognition;
}

/**
 * 原子保存 web-explorer 非敏感设置到 `<dataDir>/config.json`。
 *
 * 严格校验并拒绝任何 `search.apiKey` 落盘；保留 `provider`、`pet` 与 `cognition` 字段。
 */
export async function saveWebExplorerSettings(
  dataDir: string,
  webExplorer: WebExplorerSettings,
): Promise<WebExplorerSettings> {
  const filePath = settingsFilePath(dataDir);
  const normalized = readWebExplorerSettings(webExplorer, filePath) ?? {};
  const current = loadSettingsFile(dataDir);
  const next: KotanaSettings = {
    schemaVersion: 1,
    ...(current.provider === undefined ? {} : { provider: current.provider }),
    ...(current.pet === undefined ? {} : { pet: current.pet }),
    ...(current.cognition === undefined ? {} : { cognition: current.cognition }),
    ...(Object.keys(normalized).length > 0 ? { webExplorer: normalized } : {}),
  };

  writeSettingsFileAtomic(filePath, next);
  return normalized;
}

/** 解析并校验 Provider 设置。 */
function readProviderSettings(
  value: unknown,
  filePath: string,
): ProviderSettings | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    throw new SettingsFileError(filePath, "设置文件里的模型服务配置必须是对象。");
  }

  const provider = readOptionalString(value["provider"], "provider", filePath);
  const model = readOptionalString(value["model"], "model", filePath);
  const baseUrl = readOptionalString(value["baseUrl"], "baseUrl", filePath);

  return {
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
  };
}

/** 解析并校验桌宠设置。 */
function readPetSettings(
  value: unknown,
  filePath: string,
): PetSettings | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    throw new SettingsFileError(filePath, "设置文件 pet 必须是对象");
  }

  const autostart = value["autostart"];
  const enabled = value["enabled"];
  const strictExit = value["strictExit"];

  if (autostart !== undefined && typeof autostart !== "boolean") {
    throw new SettingsFileError(filePath, "设置文件 pet.autostart 必须是布尔值");
  }

  if (enabled !== undefined && typeof enabled !== "boolean") {
    throw new SettingsFileError(filePath, "设置文件 pet.enabled 必须是布尔值");
  }

  if (strictExit !== undefined && typeof strictExit !== "boolean") {
    throw new SettingsFileError(filePath, "设置文件 pet.strictExit 必须是布尔值");
  }

  return {
    ...(autostart === undefined ? {} : { autostart }),
    ...(enabled === undefined ? {} : { enabled }),
    ...(strictExit === undefined ? {} : { strictExit }),
  };
}

/** 解析并校验认知模型角色路由设置。 */
function readCognitionSettings(
  value: unknown,
  filePath: string,
): CognitionSettings | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    throw new SettingsFileError(filePath, "设置文件里的认知模型路由配置必须是对象。");
  }

  const rawRoles = value["roles"];
  if (rawRoles === undefined) {
    return {};
  }

  if (!isRecord(rawRoles)) {
    throw new SettingsFileError(filePath, "设置文件里的模型角色配置必须是对象。");
  }

  const allowedRoles: readonly CognitionRoleKey[] = [
    "chat",
    "lightweight",
    "reasoning",
    "vision",
  ];
  const roles: Partial<Record<CognitionRoleKey, ModelRoleRouteSettings>> = {};

  for (const role of allowedRoles) {
    const entry = rawRoles[role];
    if (entry === undefined) continue;
    if (!isRecord(entry)) {
      throw new SettingsFileError(
        filePath,
        `设置文件里的模型角色 ${role} 必须是对象。`,
      );
    }
    const model = readOptionalString(
      entry["model"],
      `cognition.roles.${role}.model`,
      filePath,
    );
    if (model !== undefined) {
      roles[role] = { model };
    }
  }

  return Object.keys(roles).length > 0 ? { roles } : {};
}

/** 解析并校验 web-explorer 非敏感设置；硬拒绝任何 search.apiKey 落盘。 */
function readWebExplorerSettings(
  value: unknown,
  filePath: string,
): WebExplorerSettings | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    throw new SettingsFileError(filePath, "设置文件 webExplorer 必须是对象");
  }

  const allowProxyFakeIp = readOptionalBoolean(
    value["allowProxyFakeIp"],
    "webExplorer.allowProxyFakeIp",
    filePath,
  );
  const cacheEnabled = readOptionalBoolean(
    value["cacheEnabled"],
    "webExplorer.cacheEnabled",
    filePath,
  );
  const cacheTtlMs = readOptionalPositiveInt(
    value["cacheTtlMs"],
    "webExplorer.cacheTtlMs",
    filePath,
  );
  const timeoutMs = readOptionalPositiveInt(
    value["timeoutMs"],
    "webExplorer.timeoutMs",
    filePath,
  );
  const maxBytes = readOptionalPositiveInt(
    value["maxBytes"],
    "webExplorer.maxBytes",
    filePath,
  );
  const maxRedirects = readOptionalNonNegativeInt(
    value["maxRedirects"],
    "webExplorer.maxRedirects",
    filePath,
  );
  const maxTextChars = readOptionalPositiveInt(
    value["maxTextChars"],
    "webExplorer.maxTextChars",
    filePath,
  );
  const minDomainIntervalMs = readOptionalNonNegativeInt(
    value["minDomainIntervalMs"],
    "webExplorer.minDomainIntervalMs",
    filePath,
  );
  const allowedDomains = readOptionalDomainArray(
    value["allowedDomains"],
    "webExplorer.allowedDomains",
    filePath,
  );
  const blockedDomains = readOptionalDomainArray(
    value["blockedDomains"],
    "webExplorer.blockedDomains",
    filePath,
  );
  const userAgent = readOptionalNonEmptyString(
    value["userAgent"],
    "webExplorer.userAgent",
    filePath,
  );
  const search = readWebExplorerSearchSettings(value["search"], filePath);

  return {
    ...(allowProxyFakeIp === undefined ? {} : { allowProxyFakeIp }),
    ...(cacheEnabled === undefined ? {} : { cacheEnabled }),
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
  };
}

/** 解析并校验 webExplorer.search，禁止写入 apiKey。 */
function readWebExplorerSearchSettings(
  value: unknown,
  filePath: string,
): WebExplorerSearchSettings | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    throw new SettingsFileError(
      filePath,
      "设置文件 webExplorer.search 必须是对象",
    );
  }

  // 硬防认证凭据落盘：即使为空字符串也不允许出现 apiKey 字段。
  if (Object.hasOwn(value, "apiKey")) {
    throw new SettingsFileError(
      filePath,
      "webExplorer.search.apiKey 禁止写入 config.json，请改用环境变量 KOTANA_WEB_EXPLORER_SEARCH_API_KEY",
    );
  }

  const rawProvider = value["provider"];
  let provider: WebExplorerSearchSettings["provider"];
  if (rawProvider !== undefined) {
    if (
      rawProvider !== "searxng" &&
      rawProvider !== "brave" &&
      rawProvider !== "tavily"
    ) {
      throw new SettingsFileError(
        filePath,
        '设置文件 webExplorer.search.provider 必须是 "searxng"、"brave" 或 "tavily"',
      );
    }
    provider = rawProvider;
  }

  const endpoint = readOptionalNonEmptyString(
    value["endpoint"],
    "webExplorer.search.endpoint",
    filePath,
  );
  if (endpoint !== undefined) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(endpoint);
    } catch {
      throw new SettingsFileError(
        filePath,
        "设置文件 webExplorer.search.endpoint 必须是有效的绝对 URL",
      );
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new SettingsFileError(
        filePath,
        "设置文件 webExplorer.search.endpoint 只支持 http 或 https",
      );
    }
    if (parsedUrl.username !== "" || parsedUrl.password !== "") {
      throw new SettingsFileError(
        filePath,
        "设置文件 webExplorer.search.endpoint 禁止包含用户名或密码凭据",
      );
    }
  }

  const rawDepth = value["searchDepth"];
  let searchDepth: WebExplorerSearchSettings["searchDepth"];
  if (rawDepth !== undefined) {
    if (rawDepth !== "basic" && rawDepth !== "advanced") {
      throw new SettingsFileError(
        filePath,
        '设置文件 webExplorer.search.searchDepth 必须是 "basic" 或 "advanced"',
      );
    }
    searchDepth = rawDepth;
  }

  if (
    provider === undefined &&
    endpoint === undefined &&
    searchDepth === undefined
  ) {
    return undefined;
  }

  return {
    ...(provider === undefined ? {} : { provider }),
    ...(endpoint === undefined ? {} : { endpoint }),
    ...(searchDepth === undefined ? {} : { searchDepth }),
  };
}

/** 读取可选布尔值字段。 */
function readOptionalBoolean(
  value: unknown,
  field: string,
  filePath: string,
): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new SettingsFileError(filePath, `设置文件 ${field} 必须是布尔值`);
  }
  return value;
}

/** 读取可选正整数字段。 */
function readOptionalPositiveInt(
  value: unknown,
  field: string,
  filePath: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new SettingsFileError(filePath, `设置文件 ${field} 必须是正整数`);
  }
  return value;
}

/** 读取可选非负整数字段。 */
function readOptionalNonNegativeInt(
  value: unknown,
  field: string,
  filePath: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new SettingsFileError(filePath, `设置文件 ${field} 必须是非负整数`);
  }
  return value;
}

/** 读取可选域名字符串数组字段。 */
function readOptionalDomainArray(
  value: unknown,
  field: string,
  filePath: string,
): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new SettingsFileError(filePath, `设置文件 ${field} 必须是字符串数组`);
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) {
      throw new SettingsFileError(
        filePath,
        `设置文件 ${field} 的每一项必须是非空字符串`,
      );
    }
    const normalized = item.trim();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

/** 读取可选非空字符串字段（使用完整字段路径报错）。 */
function readOptionalNonEmptyString(
  value: unknown,
  field: string,
  filePath: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || !value.trim()) {
    throw new SettingsFileError(
      filePath,
      `设置文件 ${field} 必须是非空字符串`,
    );
  }
  return value.trim();
}

/** 读取可选的非空字符串字段。 */
function readOptionalString(
  value: unknown,
  field: string,
  filePath: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string" || !value.trim()) {
    throw new SettingsFileError(
      filePath,
      `设置文件 provider.${field} 必须是非空字符串`,
    );
  }

  return value.trim();
}

/** 判断值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 判断错误是否为文件不存在。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
