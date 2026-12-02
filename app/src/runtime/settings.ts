import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Settings 文件中的 Provider 配置；不包含认证密钥。 */
export interface ProviderSettings {
  /** Provider 标识。 */
  readonly provider?: string;
  /** 模型名称。 */
  readonly model?: string;
  /** API 地址。 */
  readonly baseUrl?: string;
}

/** `<dataDir>/config.json` 的内容。 */
export interface KotanaSettings {
  /** 设置文件 schema 版本。 */
  readonly schemaVersion: 1;
  /** 非敏感 Provider 设置。 */
  readonly provider?: ProviderSettings;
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

  return {
    schemaVersion: 1,
    ...(provider === undefined ? {} : { provider }),
  };
}

/** 只读取 Provider 部分；文件不存在时返回空对象。 */
export function loadProviderSettings(dataDir: string): ProviderSettings {
  return loadSettingsFile(dataDir).provider ?? {};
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
    throw new SettingsFileError(filePath, "设置文件 provider 必须是对象");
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
    throw new SettingsFileError(filePath, `设置文件 provider.${field} 必须是非空字符串`);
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
