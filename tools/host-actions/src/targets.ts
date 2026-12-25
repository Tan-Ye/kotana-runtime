/**
 * 宿主机可启动目标的解析。
 *
 * 目标只按显式标识解析：先查已知 Windows 安装路径，再查注册表 App Paths。
 * 不扫描 PATH、不做全量软件枚举，避免一次「打开浏览器」引发整机扫描。
 */
import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** 一个可启动目标的静态定义。 */
export interface HostTargetDefinition {
  readonly id: string;
  readonly name: string;
  /** 已知安装路径，支持 %ProgramFiles% 这类变量。 */
  readonly windowsPaths: readonly string[];
  /** 注册表 App Paths 下要查找的可执行文件名。 */
  readonly appPathExecutables: readonly string[];
  /** 是否支持把 URL 作为第一个参数直接打开。 */
  readonly supportsUrl: boolean;
}

/** 解析后的可执行目标。 */
export interface ResolvedTarget {
  readonly id: string;
  readonly name: string;
  /** 可执行文件绝对路径。 */
  readonly path: string;
}

/** 当前执行器认识的目标；只收录有稳定安装路径的常用程序。 */
export const HOST_TARGETS: readonly HostTargetDefinition[] = [
  {
    id: "chrome",
    name: "Google Chrome",
    supportsUrl: true,
    windowsPaths: [
      "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe",
      "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe",
      "%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe",
    ],
    appPathExecutables: ["chrome.exe"],
  },
  {
    id: "edge",
    name: "Microsoft Edge",
    supportsUrl: true,
    windowsPaths: [
      "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe",
      "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
    appPathExecutables: ["msedge.exe"],
  },
];

/** 读取一个注册表 App Paths 值；测试可注入。 */
export type AppPathReader = (executable: string) => Promise<string | undefined>;

/** 判断文件是否存在；测试可注入。 */
export type FileChecker = (filePath: string) => boolean;

/** 目标解析选项。 */
export interface TargetResolverOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly fileExists?: FileChecker;
  readonly readAppPath?: AppPathReader;
}

/** 列出执行器认识的目标，供 CLI 与调用方展示。 */
export function listHostTargets(
  targets: readonly HostTargetDefinition[] = HOST_TARGETS,
): readonly HostTargetDefinition[] {
  return targets;
}

/**
 * 解析目标可执行文件。
 *
 * 显式 path 优先；否则按已知路径、注册表 App Paths 的顺序查找。
 * 找不到时返回 undefined，由调用方给出真实错误。
 */
export class TargetResolver {
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly fileExists: FileChecker;
  private readonly readAppPath: AppPathReader;
  private readonly targets: readonly HostTargetDefinition[];

  constructor(options: TargetResolverOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.fileExists = options.fileExists ?? isExistingFile;
    this.readAppPath = options.readAppPath ?? readAppPathFromRegistry;
    this.targets = HOST_TARGETS;
  }

  /** 目标定义。 */
  findDefinition(targetId: string): HostTargetDefinition | undefined {
    return this.targets.find((target) => target.id === targetId);
  }

  /** 解析显式路径或目标 id。 */
  async resolve(
    targetId: string,
    explicitPath?: string,
  ): Promise<ResolvedTarget | undefined> {
    if (explicitPath !== undefined) {
      const name = this.findDefinition(targetId)?.name ?? targetId;

      return this.fileExists(explicitPath)
        ? { id: targetId, name, path: explicitPath }
        : undefined;
    }

    const definition = this.findDefinition(targetId);

    if (definition === undefined || this.platform !== "win32") {
      return undefined;
    }

    for (const template of definition.windowsPaths) {
      const expanded = expandEnv(template, this.env);
      if (/%[^%]+%/u.test(expanded) || !isSafeLocalWinPath(expanded)) {
        continue;
      }
      const candidate = path.win32.normalize(expanded);

      if (this.fileExists(candidate)) {
        return { id: definition.id, name: definition.name, path: candidate };
      }
    }

    for (const executable of definition.appPathExecutables) {
      const candidate = await this.readAppPath(executable).catch(() => undefined);

      if (
        candidate !== undefined &&
        isSafeLocalWinPath(candidate) &&
        this.fileExists(candidate)
      ) {
        return { id: definition.id, name: definition.name, path: candidate };
      }
    }

    return undefined;
  }
}

/** 展开 %VAR% 形式的环境变量；未知变量保留原样。 */
export function expandEnv(
  template: string,
  env: NodeJS.ProcessEnv,
): string {
  return template.replace(/%([^%]+)%/gu, (_match, name: string) => {
    const direct = env[name];

    if (direct !== undefined && direct !== "") {
      return direct;
    }

    const key = Object.keys(env).find(
      (candidate) => candidate.toLocaleLowerCase() === name.toLocaleLowerCase(),
    );

    return key === undefined ? `%${name}%` : (env[key] ?? `%${name}%`);
  });
}

/** 从注册表 App Paths 读取默认值。 */
async function readAppPathFromRegistry(
  executable: string,
): Promise<string | undefined> {
  const roots = ["HKLM", "HKCU"];
  const regExe = path.win32.join(
    process.env["SystemRoot"]?.trim() || "C:\\Windows",
    "System32",
    "reg.exe",
  );

  for (const root of roots) {
    const key = `${root}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${executable}`;

    try {
      const { stdout } = await execFileAsync(
        regExe,
        ["query", key, "/ve"],
        { timeout: 3_000, windowsHide: true, encoding: "utf8" },
      );
      const value = parseRegDefaultValue(stdout);

      if (value !== undefined) {
        return value;
      }
    } catch {
      // 键不存在或没有权限，继续查下一个根。
    }
  }

  return undefined;
}

/** 解析 `reg query /ve` 输出里的默认值（支持 REG_SZ 与 REG_EXPAND_SZ）。 */
export function parseRegDefaultValue(output: string): string | undefined {
  for (const line of output.split(/\r?\n/u)) {
    const match = /REG_(?:EXPAND_)?SZ\s+(.+)$/u.exec(line.trim());

    if (match?.[1] !== undefined) {
      return match[1].trim().replace(/^"(.*)"$/u, "$1");
    }
  }

  return undefined;
}

/** 校验为本地盘符绝对路径且不含 `..`。 */
function isSafeLocalWinPath(candidate: string): boolean {
  return (
    /^[A-Za-z]:[\\/]/u.test(candidate) &&
    !candidate.split(/[\\/]/u).includes("..")
  );
}

/** 判断路径是否是已存在的普通文件（拒绝符号链接/重解析点）。 */
function isExistingFile(candidate: string): boolean {
  try {
    const info = lstatSync(candidate);
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}
