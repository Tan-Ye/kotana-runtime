import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { SOFTWARE_CATALOG } from "./catalog.ts";
import type { SoftwareDefinition, SoftwareKind } from "./catalog.ts";

const execFileAsync = promisify(execFile);

/** 软件连接测试结果。 */
export interface SoftwareConnectionInfo {
  /** ok：版本命令执行成功；failed：已安装但执行失败；skipped：未安装或不适用。 */
  readonly status: "ok" | "failed" | "skipped";
  /** 失败时的原始错误。 */
  readonly error?: string;
  /** 跳过测试的原因。 */
  readonly reason?: string;
  /** 可能原因。 */
  readonly hints?: readonly string[];
}

/** 一条结构化的能力定义。 */
export interface SoftwareAction {
  readonly id: string;
  /** 真实执行器标识，例如 windows-shell、chromium-headless。 */
  readonly executor: string;
  readonly risk: "low" | "medium" | "high";
  readonly description: string;
}

/** 一个被检测到的本机软件。 */
export interface SoftwareScanItem {
  readonly id: string;
  readonly name: string;
  /** cli：命令行工具；app：GUI 或 COM 软件；program：已安装但未收录调用方式的程序。 */
  readonly kind: SoftwareKind;
  /** 是否检测到安装。 */
  readonly available: boolean;
  /** 显式区分“已安装”；当前与 available 同义。 */
  readonly installed: boolean;
  /** 是否有版本探测方式。 */
  readonly probeable: boolean;
  /** 是否声明了自动化能力。 */
  readonly automationSupported: boolean;
  /** 声明动作里是否有当前宿主真正注册的执行器。 */
  readonly executorRegistered: boolean;
  /** 结构化的能力定义。 */
  readonly actions: readonly SoftwareAction[];
  /** 当前是否真的能调用；连接失败与未注册执行器都不算可调用。 */
  readonly callable: boolean;
  /** 能用来做什么。 */
  readonly capabilities: readonly string[];
  /** 可以直接派给它的具体任务示例。 */
  readonly tasks: readonly string[];
  /** 调用方式或命令示例。 */
  readonly methods: readonly string[];
  /** 不可用时的替代方案。 */
  readonly alternatives: readonly string[];
  /** 仅 GUI 软件的调用通道，例如 PowerShell COM。 */
  readonly callableVia?: string;
  /** 未安装时保留的命令名。 */
  readonly commands?: readonly string[];
  /** 已安装时实际命中的命令名。 */
  readonly command?: string;
  readonly path?: string;
  readonly version?: string;
  /** 发布者；全量模式下的注册表软件会带上。 */
  readonly publisher?: string;
  readonly error?: string;
  /** 连接测试结果。 */
  readonly connection: SoftwareConnectionInfo;
}

/** software-scanner 的结构化输出。 */
export interface SoftwareScanResult {
  readonly schemaVersion: 1;
  readonly scannedAt: string;
  readonly platform: NodeJS.Platform;
  /** 本次文件系统搜索使用的盘符；旧的扫描结果可能没有这个字段。 */
  readonly drives?: readonly string[];
  readonly items: readonly SoftwareScanItem[];
}

/** 版本读取函数，测试可注入。 */
export type VersionRunner = (
  commandPath: string,
  args: readonly string[],
  timeoutMs: number,
  platform: NodeJS.Platform,
) => Promise<string | undefined>;

/** 文件版本读取函数，测试可注入；用于浏览器等不能跑 --version 的程序。 */
export type FileVersionReader = (filePath: string) => Promise<string | undefined>;

/** 注册表卸载项里与软件检测相关的字段。 */
export interface WindowsAppRecord {
  readonly displayName: string;
  readonly displayVersion?: string;
  readonly publisher?: string;
  readonly installLocation?: string;
  readonly displayIcon?: string;
}

/** 读取 Windows 卸载项列表；测试可注入。 */
export type WindowsAppReader = () => Promise<readonly WindowsAppRecord[]>;

/** 扫描选项。 */
export interface ScanOptions {
  /** 替换默认目录，用于测试或裁剪范围。 */
  readonly catalog?: readonly SoftwareDefinition[];
  /** 单项版本探测超时，默认 5 秒。 */
  readonly timeoutMs?: number;
  /** 用于 PATH / PATHEXT / 已知路径变量。 */
  readonly env?: NodeJS.ProcessEnv;
  /** 目标平台，测试可注入。 */
  readonly platform?: NodeJS.Platform;
  /** 测试注入的版本读取函数。 */
  readonly runVersion?: VersionRunner;
  /** 测试注入的文件版本读取函数。 */
  readonly readFileVersion?: FileVersionReader;
  /** 测试注入的 Windows 卸载项读取函数。 */
  readonly readWindowsApps?: WindowsAppReader;
  /**
   * 文件系统搜索的盘符，例如 ["C:", "D:"]。
   *
   * 默认只搜系统盘；注册表卸载项始终作为已安装软件清单，不受此限制。
   */
  readonly drives?: readonly string[];
  /** 是否返回不可调用条目（GUI、连接失败、未安装）；默认只返回可调用软件。 */
  readonly includeUncallable?: boolean;
  /** 是否追加注册表里未收录的其他已安装程序；隐含 includeUncallable。 */
  readonly includeAll?: boolean;
  /**
   * 当前宿主真正注册的执行器标识。
   *
   * 只有声明动作的执行器在这里出现时，GUI 软件才算 callable；
   * 不传时按“没有任何宿主执行器注册”处理。
   */
  readonly registeredExecutors?: readonly string[];
}

/** 路径解析选项。 */
interface PathOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  /** 已归一化的文件系统搜索盘符；省略时按系统盘处理。 */
  readonly drives?: readonly string[];
}

/** 单项检测选项。 */
interface DetectOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly timeoutMs: number;
  readonly runVersion: VersionRunner;
  readonly readFileVersion: FileVersionReader;
  readonly registeredExecutors: readonly string[];
  /** 文件系统搜索盘符。 */
  readonly drives: readonly string[];
  /** 从注册表读到的 Windows 卸载项，用于发现非标准安装目录。 */
  readonly windowsApps: readonly WindowsAppRecord[];
}

/**
 * 扫描本机可调用软件。
 *
 * @param options 替换目录、超时、环境变量与平台，均可省略。
 * @returns 结构化扫描结果。
 */
export async function scan(options: ScanOptions = {}): Promise<SoftwareScanResult> {
  const catalog = options.catalog ?? SOFTWARE_CATALOG;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  // 目录里有二十来个软件，Windows 上并发起进程冷启动可能超过 2 秒；
  // 默认放宽到 5 秒，避免把「启动慢」误判成「版本为空」。
  const timeoutMs = options.timeoutMs ?? 5_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`timeoutMs 必须是正数：${String(timeoutMs)}`);
  }
  const runVersion = options.runVersion ?? runVersionCommand;
  const readFileVersion = options.readFileVersion ?? readFileVersionViaPowerShell;
  const registeredExecutors = options.registeredExecutors ?? [];
  const drives = normalizeScanDrives(options.drives, env, platform);
  const includeAll = options.includeAll === true;
  const includeUncallable = options.includeUncallable === true || includeAll;
  const windowsApps = await loadWindowsApps(
    catalog,
    { env, platform, drives },
    options.readWindowsApps,
    includeAll,
  );

  const detected = await mapWithConcurrency(catalog, 6, (entry) =>
    detectSoftware(entry, {
      env,
      platform,
      timeoutMs,
      runVersion,
      readFileVersion,
      registeredExecutors,
      drives,
      windowsApps,
    }),
  );
  const items = includeAll
    ? [...detected, ...buildInstalledPrograms(catalog, windowsApps)]
    : detected;

  return {
    schemaVersion: 1,
    scannedAt: new Date().toISOString(),
    platform,
    drives,
    items: includeUncallable
      ? items
      : items.filter(
          (item) =>
            item.available &&
            item.callable &&
            item.connection.status !== "failed",
        ),
  };
}

/** 检测单个软件：先找路径，再做安全的版本探测。 */
async function detectSoftware(
  entry: SoftwareDefinition,
  options: DetectOptions,
): Promise<SoftwareScanItem> {
  const directPath = resolveSoftwarePath(entry, options);
  const fromRegistry =
    directPath === undefined
      ? resolveRegistrySoftwarePath(entry, options.windowsApps)
      : undefined;
  const softwarePath = directPath ?? fromRegistry?.path;
  const registryVersion = fromRegistry?.version;
  const actions: readonly SoftwareAction[] = (entry.actions ?? []).map(
    (action) => ({ ...action }),
  );
  const automationSupported =
    entry.automationSupported ?? actions.length > 0;
  const probeable =
    Array.isArray(entry.versionArgs) || entry.versionSource === "file";
  const executorRegistered = actions.some((action) =>
    options.registeredExecutors.includes(action.executor),
  );
  const base = {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    capabilities: entry.capabilities ?? [],
    tasks: entry.tasks ?? [],
    methods: entry.methods ?? [],
    alternatives: entry.alternatives ?? [],
    actions,
    probeable,
    automationSupported,
    ...(entry.callableVia === undefined ? {} : { callableVia: entry.callableVia }),
  };

  if (softwarePath === undefined) {
    return {
      ...base,
      available: false,
      installed: false,
      executorRegistered: false,
      callable: false,
      ...(entry.commands === undefined ? {} : { commands: entry.commands }),
      connection: { status: "skipped", reason: "未安装" },
    };
  }

  // 版本优先读文件（浏览器等程序执行 --version 会拉起 GUI 或直接失败）。
  let version: string | undefined = registryVersion;
  let error: string | undefined;
  let connection: SoftwareConnectionInfo;

  if (entry.versionSource === "file") {
    try {
      const fileVersion = await options.readFileVersion(softwarePath);

      if (fileVersion === undefined || fileVersion === "") {
        connection = {
          status: "skipped",
          reason: "已安装，但未能读取文件版本",
        };
      } else {
        version = fileVersion;
        connection = { status: "ok" };
      }
    } catch (failure) {
      error = messageOf(failure);
      connection = {
        status: "failed",
        error,
        hints: buildConnectionHints(entry, failure),
      };
    }
  } else if (Array.isArray(entry.versionArgs)) {
    try {
      const output = await options.runVersion(
        softwarePath,
        entry.versionArgs,
        options.timeoutMs,
        options.platform,
      );
      version = output;
      connection = { status: "ok" };
    } catch (failure) {
      error = messageOf(failure);
      connection = {
        status: "failed",
        error,
        hints: buildConnectionHints(entry, failure),
      };
    }
  } else {
    connection = { status: "skipped", reason: "没有可用的连接测试命令" };
  }

  if (entry.kind === "app") {
    return {
      ...base,
      available: true,
      installed: true,
      executorRegistered,
      // GUI 软件只有在声明动作且宿主注册了执行器时才算可调用。
      callable: executorRegistered && connection.status !== "failed",
      path: softwarePath,
      ...(version === undefined ? {} : { version }),
      ...(error === undefined ? {} : { error }),
      connection:
        connection.status === "failed"
          ? connection
          : {
              status: connection.status,
              reason: buildAppConnectionReason(entry, executorRegistered),
            },
    };
  }

  return {
    ...base,
    available: true,
    installed: true,
    executorRegistered,
    // 命令行工具只要安装且版本探测没有失败，就仍可交给 agent 调用。
    callable: connection.status !== "failed",
    command: (entry.commands ?? [])[0],
    path: softwarePath,
    ...(version === undefined ? {} : { version }),
    ...(error === undefined ? {} : { error }),
    connection,
  };
}

/** GUI 软件的连接说明：区分“仅 GUI”和“执行器未注册”。 */
function buildAppConnectionReason(
  entry: SoftwareDefinition,
  executorRegistered: boolean,
): string {
  if ((entry.actions?.length ?? 0) > 0) {
    return executorRegistered
      ? "已安装，声明的执行器在当前宿主可用"
      : "已安装并声明了动作，但当前宿主没有注册对应执行器";
  }

  return entry.callableVia === undefined
    ? "仅桌面 GUI，没有可用的命令行或脚本入口"
    : `仅 GUI，需要通过 ${entry.callableVia} 调用；当前宿主未注册该执行器`;
}

/**
 * 把检测结果排成终端可读清单。
 *
 * 可用软件展示用途与调用方式；未安装软件展示替代方案；
 * 已安装但版本探测失败的单独列出，避免被误认为可用。
 *
 * @param result 至少包含扫描时间与条目。
 * @returns 终端文本。
 */
export function formatScanReport(
  result: Pick<SoftwareScanResult, "scannedAt" | "items"> & {
    readonly drives?: readonly string[];
  },
): string {
  const callable = result.items.filter(
    (item) =>
      item.available === true &&
      item.kind !== "program" &&
      item.callable === true &&
      connectionStatus(item) !== "failed",
  );
  const failed = result.items.filter(
    (item) =>
      item.available === true &&
      item.kind !== "program" &&
      connectionStatus(item) === "failed",
  );
  const guiOnly = result.items.filter(
    (item) =>
      item.available === true &&
      item.kind !== "program" &&
      item.callable !== true &&
      connectionStatus(item) !== "failed",
  );
  const missing = result.items.filter((item) => item.available !== true);
  const programs = result.items.filter((item) => item.kind === "program");
  const summaryParts = [`检测到 ${callable.length} 个可调用软件`];

  if (guiOnly.length > 0) {
    summaryParts.push(`另有 ${guiOnly.length} 个已安装但仅 GUI`);
  }

  if (programs.length > 0) {
    summaryParts.push(`${programs.length} 个其他已安装软件未收录调用方式`);
  }

  if (failed.length > 0) {
    summaryParts.push(`${failed.length} 个已安装但连接失败`);
  }

  if (missing.length > 0) {
    summaryParts.push(`${missing.length} 个未安装（附替代方案）`);
  }

  const lines = [
    `${summaryParts.join("，")}（${new Date(result.scannedAt).toLocaleString("zh-CN")}）。`,
    ...(Array.isArray(result.drives) && result.drives.length > 0
      ? [`扫描盘：${result.drives.join("、")}（注册表安装清单不受盘符限制）。`]
      : []),
    "",
    "可调用软件：",
    ...callable.map((item) => formatSoftwareItem(item, "available")),
  ];

  if (guiOnly.length > 0 || failed.length > 0 || missing.length > 0) {
    lines.push("", "不可调用软件：");
  }

  if (guiOnly.length > 0) {
    lines.push(
      "",
      "已安装但仅 GUI（可启动，需要 UI 自动化或协议）：",
      ...guiOnly.map((item) => formatSoftwareItem(item, "gui")),
    );
  }

  if (failed.length > 0) {
    lines.push("", "已安装但连接失败：", ...failed.map((item) => formatSoftwareItem(item, "failed")));
  }

  if (missing.length > 0) {
    lines.push("", "未安装软件：", ...missing.map((item) => formatSoftwareItem(item, "missing")));
  }

  if (programs.length > 0) {
    lines.push(
      "",
      "其他已安装软件（未收录调用方式）：",
      ...programs.map((item) => formatSoftwareItem(item, "program")),
    );
  }

  return lines.join("\n");
}

/** 格式化单个软件条目。 */
function formatSoftwareItem(
  item: SoftwareScanItem,
  mode: "available" | "failed" | "missing" | "gui" | "program",
): string {
  if (mode === "program") {
    return [
      `  [未收录] ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path ?? "路径未知"}）`,
      ...(item.publisher === undefined ? [] : [`    发布者：${item.publisher}`]),
      "    软件功能：未收录",
      "    可执行任务：未收录",
      "    调用方式：未收录",
      formatAlternatives(item),
    ].join("\n");
  }
  if (mode === "missing") {
    const commandName = item.command ?? item.commands?.[0];
    const command = commandName === undefined ? "" : `（${commandName}）`;
    return [
      `  [未安装] ${item.name}${command}`,
      formatCapabilities(item),
      formatTasks(item),
      formatAlternatives(item),
    ]
      .filter(Boolean)
      .join("\n");
  }

  const label =
    mode === "gui"
      ? "[仅 GUI]"
      : mode === "failed"
        ? "[已安装]"
        : "[可用]";
  const lines = [
    `  ${label} ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path}）`,
    formatCapabilities(item),
    formatTasks(item),
  ];

  if (mode === "available") {
    const methods =
      Array.isArray(item.methods) && item.methods.length > 0
        ? `    调用方式：${item.methods.join("；")}`
        : "";
    lines.push(methods, formatConnection(item));
  } else if (mode === "gui") {
    const methods =
      Array.isArray(item.methods) && item.methods.length > 0
        ? `    启动/自动化方式：${item.methods.join("；")}`
        : "";
    lines.push(methods, formatConnection(item), formatAlternatives(item));
  } else {
    lines.push(formatConnection(item), formatAlternatives(item));
  }

  return lines.filter(Boolean).join("\n");
}

/** 统一输出用途行。 */
function formatCapabilities(item: SoftwareScanItem): string {
  const capabilities = Array.isArray(item.capabilities) ? item.capabilities : [];
  return capabilities.length === 0 ? "" : `    软件功能：${capabilities.join("；")}`;
}

/** 统一输出可执行任务行。 */
function formatTasks(item: SoftwareScanItem): string {
  const tasks = Array.isArray(item.tasks) ? item.tasks : [];
  return tasks.length === 0 ? "" : `    可执行任务：${tasks.join("；")}`;
}

/** 统一输出替代方案行。 */
function formatAlternatives(item: SoftwareScanItem): string {
  const alternatives = Array.isArray(item.alternatives) ? item.alternatives : [];
  return alternatives.length === 0
    ? ""
    : `    替代方案：${alternatives.map((text) => `\n      - ${text}`).join("")}`;
}

/** 取连接状态；旧数据没有 connection 时按 available 推断。 */
function connectionStatus(item: SoftwareScanItem): string {
  if (
    item.connection !== undefined &&
    typeof item.connection.status === "string"
  ) {
    return item.connection.status;
  }

  return item.available === true ? "ok" : "failed";
}

/** 格式化连接状态、报错与可能原因。 */
function formatConnection(item: SoftwareScanItem): string {
  const connection = item.connection;

  if (connection === undefined) {
    return "";
  }

  if (connection.status === "ok") {
    return "    连接：正常";
  }

  if (connection.status === "skipped") {
    return connection.reason === undefined
      ? ""
      : `    连接：跳过（${connection.reason}）`;
  }

  const error = connection.error === undefined ? "" : `：${connection.error}`;
  const hints =
    Array.isArray(connection.hints) && connection.hints.length > 0
      ? `\n    可能原因：${connection.hints.map((hint) => `\n      - ${hint}`).join("")}`
      : "";

  return `    连接失败${error}${hints}`;
}

/** 解析软件路径：PATH 优先，其次定义里的已知 Windows 路径。 */
function resolveSoftwarePath(
  entry: SoftwareDefinition,
  options: PathOptions,
): string | undefined {
  const fromPath = findCommand(entry.commands ?? [], options);

  if (fromPath !== undefined) {
    return fromPath;
  }

  return resolveKnownWindowsPath(entry, options);
}

/** 在 PATH 中查找任一命令。 */
function findCommand(
  commands: readonly string[],
  options: PathOptions,
): string | undefined {
  for (const command of commands) {
    const found = findExecutable(command, options);

    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

/** 在 PATH 中查找单个可执行文件，Windows 按 PATHEXT 尝试包装脚本。 */
function findExecutable(command: string, options: PathOptions): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const pathEnv = env["PATH"] ?? "";
  const separator = platform === "win32" ? ";" : ":";
  const extensions =
    platform === "win32"
      ? (env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
      : [""];

  for (const directory of pathEnv.split(separator)) {
    const cleanDirectory = directory.trim().replace(/^"(.*)"$/u, "$1");

    if (!cleanDirectory) {
      continue;
    }

    for (const extension of extensions) {
      const candidate = path.join(cleanDirectory, `${command}${extension}`);

      try {
        if (statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // 不存在或没权限，继续找下一个候选。
      }
    }
  }

  return undefined;
}

/** 解析定义里的 Windows 已知路径，支持 %LOCALAPPDATA% 这类环境变量。 */
/** 解析并校验文件系统扫描盘符。 */
export function normalizeScanDrives(
  drives: readonly string[] | undefined,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): readonly string[] {
  if (platform !== "win32") {
    return [];
  }

  const systemDrive = env.SystemDrive ?? env.HOMEDRIVE ?? "C:";
  const source =
    drives === undefined || drives.length === 0
      ? [systemDrive]
      : [systemDrive, ...drives];
  const result: string[] = [];

  for (const raw of source) {
    const cleaned = raw.trim().replace(/[\\/]+$/u, "").toUpperCase();
    const drive = /^[A-Z]$/u.test(cleaned) ? `${cleaned}:` : cleaned;

    if (!/^[A-Z]:$/u.test(drive)) {
      throw new Error(`扫描盘必须是盘符，例如 C:，收到：${raw}`);
    }

    if (!result.includes(drive)) {
      result.push(drive);
    }
  }

  return result;
}

/**
 * 把一个 Windows 路径模板展开成候选路径。
 *
 * `%ProgramFiles%` / `%ProgramFiles(x86)%` 开头的模板会按扫描盘生成多个候选，
 * 这样用户添加 D: 后能覆盖 D 盘的程序目录；其他变量按当前环境展开。
 */
export function buildWindowsPathCandidates(
  template: string,
  options: { readonly env?: NodeJS.ProcessEnv; readonly drives?: readonly string[] },
): readonly string[] {
  const env = options.env ?? process.env;
  const drives =
    options.drives ?? normalizeScanDrives(undefined, env, process.platform);
  const programFiles = /^%(ProgramFiles(?:\(x86\))?)%(.*)$/iu.exec(template);

  if (programFiles !== null) {
    const folder =
      programFiles[1].toLocaleLowerCase() === "programfiles(x86)"
        ? "Program Files (x86)"
        : "Program Files";
    const rest = programFiles[2].replace(/^[\\/]+/u, "");
    const candidates = drives.map((drive) =>
      path.win32.join(`${drive}\\`, folder, rest),
    );
    const envRoot = readEnv(env, folder.replace(/ /gu, ""));

    if (envRoot !== undefined) {
      candidates.push(path.win32.join(envRoot, rest));
    }

    return [...new Set(candidates)];
  }

  return [
    template.replace(
      /%([^%]+)%/gu,
      (_match: string, name: string) => env[name] ?? `%${name}%`,
    ),
  ];
}

/** 读取环境变量；Windows 环境变量名大小写不敏感。 */
function readEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];

  if (direct !== undefined && direct !== "") {
    return direct;
  }

  const key = Object.keys(env).find(
    (candidate) => candidate.toLocaleLowerCase() === name.toLocaleLowerCase(),
  );

  return key === undefined ? undefined : env[key];
}

function resolveKnownWindowsPath(
  entry: { readonly windowsPaths?: readonly string[] },
  options: PathOptions,
): string | undefined {
  if (options.platform !== "win32" || entry.windowsPaths === undefined) {
    return undefined;
  }

  const env = options.env ?? process.env;
  const drives =
    options.drives ?? normalizeScanDrives(undefined, env, options.platform);

  for (const template of entry.windowsPaths) {
    for (const expanded of buildWindowsPathCandidates(template, { env, drives })) {
      const candidate = path.resolve(expanded);

      try {
        if (statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // 不存在或没权限，继续找下一个候选。
      }
    }
  }

  return undefined;
}

/**
 * 读取 Windows 卸载项。
 *
 * 只有目录里的 GUI 软件在 PATH 和已知路径都找不到时才查注册表，避免每次扫描
 * 都多起一个 PowerShell；注册表不可读时退化为只用已知路径，不让整次检测失败。
 */
async function loadWindowsApps(
  catalog: readonly SoftwareDefinition[],
  options: PathOptions,
  reader: WindowsAppReader | undefined,
  force = false,
): Promise<readonly WindowsAppRecord[]> {
  if (options.platform !== "win32") {
    return [];
  }

  const needsRegistry =
    force ||
    catalog.some(
      (entry) =>
        (entry.windowsDisplayNames?.length ?? 0) > 0 &&
        resolveSoftwarePath(entry, options) === undefined,
    );

  if (!needsRegistry) {
    return [];
  }

  try {
    return await (reader ?? readWindowsAppsViaPowerShell)();
  } catch {
    return [];
  }
}

/**
 * 把注册表里未收录的程序转成不可调用条目。
 *
 * 只给名称、版本、发布者和路径；不猜测功能、任务或调用方式。
 */
function buildInstalledPrograms(
  catalog: readonly SoftwareDefinition[],
  apps: readonly WindowsAppRecord[],
): readonly SoftwareScanItem[] {
  const covered = new Set<string>();

  for (const entry of catalog) {
    covered.add(normalizeDisplayName(entry.name));

    for (const name of entry.windowsDisplayNames ?? []) {
      covered.add(normalizeDisplayName(name));
    }
  }

  const sorted = [...apps].sort((left, right) =>
    left.displayName.localeCompare(right.displayName, "zh-CN"),
  );
  const items: SoftwareScanItem[] = [];

  for (const app of sorted) {
    if (covered.has(normalizeDisplayName(app.displayName))) {
      continue;
    }

    const softwarePath =
      normalizeWindowsPath(app.installLocation) ??
      normalizeDisplayIcon(app.displayIcon);

    items.push({
      id: `installed:${items.length + 1}`,
      name: app.displayName,
      kind: "program",
      available: true,
      installed: true,
      probeable: false,
      automationSupported: false,
      executorRegistered: false,
      actions: [],
      callable: false,
      capabilities: [],
      tasks: [],
      methods: [],
      alternatives: [
        "未收录调用方式；可在软件界面操作，或补充到 software-scanner 目录",
      ],
      ...(softwarePath === undefined ? {} : { path: softwarePath }),
      ...(app.displayVersion === undefined
        ? {}
        : { version: app.displayVersion }),
      ...(app.publisher === undefined ? {} : { publisher: app.publisher }),
      connection: { status: "skipped", reason: "未收录调用方式" },
    });
  }

  return items;
}

/** 从注册表卸载项里解析出可执行文件路径。 */
function resolveRegistrySoftwarePath(
  entry: SoftwareDefinition,
  apps: readonly WindowsAppRecord[],
): { readonly path: string; readonly version?: string } | undefined {
  const names = entry.windowsDisplayNames;

  if (names === undefined || names.length === 0 || apps.length === 0) {
    return undefined;
  }

  const targets = new Set(names.map(normalizeDisplayName));
  const app = apps.find((record) =>
    targets.has(normalizeDisplayName(record.displayName)),
  );

  if (app === undefined) {
    return undefined;
  }

  const iconPath = normalizeDisplayIcon(app.displayIcon);
  const installRoot =
    normalizeWindowsPath(app.installLocation) ??
    (iconPath === undefined ? undefined : path.win32.dirname(iconPath));
  const candidates: string[] = [];

  if (installRoot !== undefined) {
    for (const exeName of entry.windowsExeNames ?? []) {
      candidates.push(path.win32.join(installRoot, exeName));
    }
  }

  if (iconPath !== undefined) {
    candidates.push(iconPath);
  }

  for (const candidate of candidates) {
    if (
      /uninstall/iu.test(path.win32.basename(candidate)) ||
      !isExistingFile(candidate)
    ) {
      continue;
    }

    return {
      path: candidate,
      ...(app.displayVersion === undefined
        ? {}
        : { version: app.displayVersion }),
    };
  }

  return undefined;
}

/** 通过 PowerShell 读取三处卸载注册表，输出 JSON。 */
async function readWindowsAppsViaPowerShell(): Promise<readonly WindowsAppRecord[]> {
  const script = [
    "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;",
    "$paths=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
    "'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
    "'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*');",
    "Get-ItemProperty $paths -ErrorAction SilentlyContinue |",
    "Where-Object { $_.DisplayName -and $_.SystemComponent -ne 1 -and -not $_.ParentKeyName -and $_.DisplayName -notmatch '^(KB\\d+|Update for |Security Update|Hotfix )' } |",
    "Select-Object DisplayName,DisplayVersion,Publisher,InstallLocation,DisplayIcon |",
    "ConvertTo-Json -Compress",
  ].join(" ");
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      timeout: 8_000,
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  const text = stdout.replace(/^\uFEFF/u, "").trim();

  if (text === "") {
    return [];
  }

  const parsed: unknown = JSON.parse(text);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.flatMap((value) => {
    const record = toWindowsAppRecord(value);
    return record === undefined ? [] : [record];
  });
}

/** 把 PowerShell 输出的一项转成内部记录。 */
function toWindowsAppRecord(value: unknown): WindowsAppRecord | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const displayName = value["DisplayName"];

  if (typeof displayName !== "string" || displayName.trim() === "") {
    return undefined;
  }

  const displayVersion = value["DisplayVersion"];
  const publisher = value["Publisher"];
  const installLocation = value["InstallLocation"];
  const displayIcon = value["DisplayIcon"];

  return {
    displayName,
    ...(typeof displayVersion === "string" && displayVersion.trim() !== ""
      ? { displayVersion }
      : {}),
    ...(typeof publisher === "string" && publisher.trim() !== ""
      ? { publisher }
      : {}),
    ...(typeof installLocation === "string" && installLocation.trim() !== ""
      ? { installLocation }
      : {}),
    ...(typeof displayIcon === "string" && displayIcon.trim() !== ""
      ? { displayIcon }
      : {}),
  };
}

/** 注册表显示名比较前统一大小写与空白。 */
function normalizeDisplayName(value: string): string {
  return value.trim().toLocaleLowerCase();
}

/** 去掉路径两侧引号与空白。 */
function normalizeWindowsPath(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const cleaned = value.trim().replace(/^"(.*)"$/u, "$1").trim();
  return cleaned === "" ? undefined : cleaned;
}

/** DisplayIcon 可能带 ",0" 或 ",-101" 图标序号，需先剥离序号再去外层引号。 */
function normalizeDisplayIcon(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const withoutIndex = value.trim().replace(/,-?\d+$/u, "").trim();
  return normalizeWindowsPath(withoutIndex);
}

/** 判断路径是否是已存在的文件。 */
function isExistingFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * 读取文件版本。
 *
 * 浏览器等程序执行 `--version` 会拉起 GUI 或直接退出；这里改为读 PE 文件
 * 的 ProductVersion/FileVersion，路径通过环境变量传入，不拼进脚本。
 */
async function readFileVersionViaPowerShell(
  filePath: string,
): Promise<string | undefined> {
  const script = [
    "$ErrorActionPreference='Stop';",
    "$v=(Get-Item -LiteralPath $env:KOTANA_VERSION_PATH).VersionInfo;",
    "if ($v.ProductVersion) { [Console]::Out.Write($v.ProductVersion) }",
    "elseif ($v.FileVersion) { [Console]::Out.Write($v.FileVersion) }",
  ].join(" ");
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      timeout: 5_000,
      windowsHide: true,
      encoding: "utf8",
      env: { ...process.env, KOTANA_VERSION_PATH: filePath },
    },
  );

  return firstLine(stdout);
}

/** 执行版本探测并取第一行非空输出。 */
async function runVersionCommand(
  commandPath: string,
  args: readonly string[],
  timeoutMs: number,
  platform: NodeJS.Platform,
): Promise<string | undefined> {
  const isWindowsScript =
    platform === "win32" && /\.(cmd|bat)$/iu.test(commandPath);

  const comSpec =
    process.env["ComSpec"]?.trim() ||
    `${process.env["SystemRoot"]?.trim() || "C:\\Windows"}\\System32\\cmd.exe`;

  try {
    const result = isWindowsScript
      ? await execFileAsync(
          comSpec,
          ["/d", "/c", commandPath, ...args],
          { timeout: timeoutMs, windowsHide: true, encoding: "buffer", maxBuffer: 1024 * 1024 },
        )
      : await execFileAsync(commandPath, args, {
          timeout: timeoutMs,
          windowsHide: true,
          encoding: "buffer",
          maxBuffer: 1024 * 1024,
        });

    return firstLine(decodeOutput(result.stdout)) ?? firstLine(decodeOutput(result.stderr));
  } catch (error) {
    if (isRecord(error) && error["killed"] === true) {
      throw error;
    }

    // 有些工具用非零码输出版本；过滤明显报错行后再匹配版本号。
    const stdout = isRecord(error) ? error["stdout"] : undefined;
    const stderr = isRecord(error) ? error["stderr"] : undefined;
    const partial = `${decodeOutput(stdout)}\n${decodeOutput(stderr)}`;
    const line = firstLine(partial);

    if (
      line !== undefined &&
      !/econnrefused|http\s+1\.1|not found|error|failed|exception/iu.test(line) &&
      /\d+\.\d+/u.test(line)
    ) {
      return line;
    }

    throw error;
  }
}

/** 解码子进程输出：wsl.exe 等工具会输出 UTF-16LE，其余按 UTF-8。 */
function decodeOutput(value: unknown): string {
  if (Buffer.isBuffer(value)) {
    const utf8 = value.toString("utf8");
    // UTF-16LE 的 ASCII 内容每个字符后跟一个 0 字节。
    return utf8.includes("\u0000") ? value.toString("utf16le") : utf8;
  }

  return String(value ?? "");
}

/** 取第一行非空输出；去掉 BOM 和空字符。 */
function firstLine(text: string): string | undefined {
  const line = String(text ?? "")
    .replace(/\uFEFF/gu, "")
    .replace(/\u0000/gu, "")
    .split(/\r?\n/u)
    .map((part) => part.trim())
    .find(Boolean);

  return line === undefined ? undefined : line.slice(0, 160);
}

/** 根据失败信息给出可能原因。 */
function buildConnectionHints(entry: SoftwareDefinition, error: unknown): string[] {
  const message = messageOf(error).toLowerCase();
  const hints: string[] = [];

  if (message.includes("eacces") || message.includes("permission")) {
    hints.push("命令没有执行权限");
  }

  if (message.includes("enoent")) {
    hints.push("命令或依赖文件缺失，安装可能不完整");
  }

  if (message.includes("timed out") || message.includes("timeout")) {
    hints.push("命令启动超时，可能卡在初始化或登录");
  }

  if (entry.id === "docker") {
    hints.push("需要确认 Docker Desktop 已启动");
  }

  if (hints.length === 0) {
    hints.push("可能是权限、依赖缺失或安装损坏，尝试在终端手动执行该命令");
  }

  return hints.slice(0, 3);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 有界并发映射，避免同时拉起过多探测子进程造成误超时。 */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(Math.max(1, limit), items.length) },
    async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await worker(items[index]!);
      }
    },
  );
  await Promise.all(runners);
  return results;
}
