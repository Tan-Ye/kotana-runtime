import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { RuntimeCommandApprovalMode } from "../ports/runtime-command-approver.js";

/** 用于选择开发环境和正式安装环境默认数据目录的运行环境。 */
export type RuntimeEnvironment = "development" | "production";

/** 解析 Kotana 运行环境和本地数据目录时使用的输入参数。 */
export interface DataDirectoryOptions {
  /** 相对路径解析基准，同时也是开发环境的默认目录基准。 */
  cwd?: string;
  /** 要读取的环境变量；未传入时使用当前进程环境变量。 */
  env?: NodeJS.ProcessEnv;
  /** 显式指定的运行环境，优先级高于 KOTANA_ENV。 */
  environment?: RuntimeEnvironment;
  /** 正式环境下使用的数据安装根目录。 */
  installDir?: string;
}

/** 解析完整 Runtime 配置时使用的选项。 */
export interface RuntimeConfigOptions extends DataDirectoryOptions {
  /** 显式指定本地命令审批策略；未指定时读取环境变量。 */
  commandApprovalMode?: RuntimeCommandApprovalMode;
}

/** 从环境变量和选项中解析出的最小运行时配置。 */
export interface RuntimeConfig {
  /** 当前选择的运行环境。 */
  environment: RuntimeEnvironment;
  /** 保存记忆、会话、任务和日志的绝对路径。 */
  dataDir: string;
  /** 本地命令审批策略。 */
  commandApprovalMode: RuntimeCommandApprovalMode;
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

/** 解析本地命令审批策略。 */
export function resolveCommandApprovalMode(
  env: NodeJS.ProcessEnv = process.env,
): RuntimeCommandApprovalMode {
  const value = nonEmpty(env.KOTANA_COMMAND_APPROVAL_MODE) ?? "reject-all";

  if (value === "reject-all" || value === "approve-all") {
    return value;
  }

  throw new Error(
    `Invalid KOTANA_COMMAND_APPROVAL_MODE value: ${value}. Expected "reject-all" or "approve-all".`,
  );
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

/** 将运行环境和数据目录解析为一个配置对象。 */
export function loadRuntimeConfig(
  options: RuntimeConfigOptions = {},
): RuntimeConfig {
  const environment = options.environment ?? resolveRuntimeEnvironment(options.env);

  return {
    environment,
    dataDir: resolveDataDirectory({ ...options, environment }),
    commandApprovalMode:
      options.commandApprovalMode ?? resolveCommandApprovalMode(options.env),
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








