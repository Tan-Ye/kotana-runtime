import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

/** 用于选择开发环境和正式安装环境默认数据目录的运行环境。 */
export type RuntimeEnvironment = "development" | "production";

/**
 * Kotana 运行模式：
 * - `desktop`：默认拉起桌宠；桌宠启动失败或异常退出时默认降级运行，不杀死核心；
 * - `headless`：不拉起桌宠，仅运行核心、控制接口与可选 QQ / 值班台；
 * - `development`：开发与调试模式，按需挂载渠道。
 */
export type RuntimeMode = "desktop" | "headless" | "development";

/** 解析 Kotana 运行环境和本地数据目录时使用的输入参数。 */
export interface DataDirectoryOptions {
  /** 相对路径解析基准，同时也是开发环境的默认目录基准。 */
  cwd?: string;
  /** 要读取的环境变量；未传入时使用当前进程环境变量。 */
  env?: NodeJS.ProcessEnv;
  /** 显式指定的运行环境，优先级高于 KOTANA_ENV。 */
  environment?: RuntimeEnvironment;
  /** 显式指定的运行模式，优先级高于 KOTANA_MODE 与环境默认值。 */
  mode?: RuntimeMode;
  /** 正式环境下使用的数据安装根目录。 */
  installDir?: string;
}

/** 解析完整 Runtime 配置时使用的选项。 */
export interface RuntimeConfigOptions extends DataDirectoryOptions {}

/** 从环境变量和选项中解析出的最小运行时配置。 */
export interface RuntimeConfig {
  /** 当前选择的运行环境。 */
  environment: RuntimeEnvironment;
  /** 当前选择的运行模式（控制桌宠等表达载体策略）。 */
  mode: RuntimeMode;
  /** 保存记忆、会话、任务和日志的绝对路径。 */
  dataDir: string;
  /** 安装根目录：开发环境是仓库根，正式环境是安装目录；用于定位独立工具。 */
  installDir: string;
}

/** 将只包含空白字符的环境变量视为未设置。 */
function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * 解析 Kotana 运行环境。
 * 默认使用开发环境，避免本地代码仓库误用正式安装目录。
 */
export function resolveRuntimeEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): RuntimeEnvironment {
  const value = nonEmpty(env.KOTANA_ENV) ?? "development";

  if (value === "development" || value === "production") {
    return value;
  }

  throw new Error(
    `Invalid KOTANA_ENV value: ${value}. Expected "development" or "production".`,
  );
}

/**
 * 解析 Kotana 运行模式。
 * 优先级：显式 mode > 环境变量 KOTANA_MODE > 由 environment 推导
 *（development → development，production → desktop）。
 */
export function resolveRuntimeMode(options: {
  readonly env?: NodeJS.ProcessEnv;
  readonly environment?: RuntimeEnvironment;
  readonly mode?: RuntimeMode;
} = {}): RuntimeMode {
  if (options.mode !== undefined) {
    return options.mode;
  }

  const env = options.env ?? process.env;
  const raw = nonEmpty(env.KOTANA_MODE);
  if (raw !== undefined) {
    if (raw === "desktop" || raw === "headless" || raw === "development") {
      return raw;
    }

    throw new Error(
      `Invalid KOTANA_MODE value: ${raw}. Expected "desktop", "headless", or "development".`,
    );
  }

  const environment = options.environment ?? resolveRuntimeEnvironment(env);
  return environment === "production" ? "desktop" : "development";
}

/**
 * 解析「桌宠失败/退出时严格杀死核心」的回滚兼容开关。
 * 默认 false（降级继续运行）；优先级：KOTANA_PET_STRICT_EXIT > config.json pet.strictExit > false。
 */
export function resolvePetStrictExit(
  env: NodeJS.ProcessEnv = process.env,
  fileStrictExit?: boolean,
): boolean {
  const raw = nonEmpty(env.KOTANA_PET_STRICT_EXIT)?.toLowerCase();
  if (raw !== undefined) {
    if (raw === "1" || raw === "true" || raw === "yes" || raw === "on") {
      return true;
    }
    if (raw === "0" || raw === "false" || raw === "no" || raw === "off") {
      return false;
    }
    throw new Error(
      `Invalid KOTANA_PET_STRICT_EXIT value: ${raw}. Expected boolean ("true"/"false"/"1"/"0").`,
    );
  }

  return fileStrictExit === true;
}

/**
 * 解析绝对运行数据目录。
 * KOTANA_DATA_DIR 优先级最高；未设置时，开发环境使用 .kotana-dev，
 * 正式环境使用安装目录下的 data/。
 */
export function resolveDataDirectory(
  options: DataDirectoryOptions = {},
): string {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const override = nonEmpty(env.KOTANA_DATA_DIR);

  // 让相对数据目录可以基于 cwd 解析，同时也支持绝对路径覆盖。
  if (override) {
    return resolve(cwd, override);
  }

  const environment = options.environment ?? resolveRuntimeEnvironment(env);

  if (environment === "development") {
    return resolve(cwd, ".kotana-dev");
  }

  const installDir =
    nonEmpty(options.installDir) ?? nonEmpty(env.KOTANA_INSTALL_DIR) ?? cwd;
  return resolve(installDir, "data");
}

/** 将运行环境、数据目录和安装根解析为一个配置对象。 */
export function loadRuntimeConfig(
  options: RuntimeConfigOptions = {},
): RuntimeConfig {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const environment = options.environment ?? resolveRuntimeEnvironment(env);
  const mode = resolveRuntimeMode({
    env,
    environment,
    ...(options.mode === undefined ? {} : { mode: options.mode }),
  });
  // 启动器会显式注入 KOTANA_INSTALL_DIR；直接运行 CLI 时退回当前目录。
  const installDir =
    nonEmpty(options.installDir) ?? nonEmpty(env.KOTANA_INSTALL_DIR) ?? cwd;

  return {
    environment,
    mode,
    dataDir: resolveDataDirectory({ ...options, environment }),
    installDir: resolve(cwd, installDir),
  };
}

/**
 * 创建配置的数据目录（如果不存在），并返回其绝对路径。
 * 已存在的目录和文件不会被修改。
 */
export async function ensureDataDirectory(
  options: DataDirectoryOptions = {},
): Promise<string> {
  const dataDir = resolveDataDirectory(options);
  await mkdir(dataDir, { recursive: true });
  return dataDir;
}








