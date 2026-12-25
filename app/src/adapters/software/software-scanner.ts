import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";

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

/** 一个本机软件。 */
export interface SoftwareScanItem {
  readonly id: string;
  readonly name: string;
  /** cli：命令行工具；app：GUI 或 COM 软件；program：已安装但未收录调用方式。 */
  readonly kind: "cli" | "app" | "program";
  /** 是否检测到安装。 */
  readonly available: boolean;
  /** 语义同 available，显式区分“已安装”。 */
  readonly installed?: boolean;
  /** 是否有版本探测方式。 */
  readonly probeable?: boolean;
  /** 是否有可声明的自动化能力。 */
  readonly automationSupported?: boolean;
  /** 声明动作里是否有当前宿主真正注册的执行器。 */
  readonly executorRegistered?: boolean;
  /** 结构化的能力定义；为空表示只有文字说明。 */
  readonly actions?: readonly SoftwareAction[];
  /** 当前是否真的能调用。 */
  readonly callable: boolean;
  readonly command?: string;
  readonly path?: string;
  readonly version?: string;
  /** 发布者；全量模式下的注册表软件会带上。 */
  readonly publisher?: string;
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
  /** 连接测试结果。 */
  readonly connection?: SoftwareConnectionInfo;
}

/** 软件声明的结构化动作。 */
export interface SoftwareAction {
  readonly id: string;
  /** 真实执行器标识，例如 windows-shell、chromium-headless。 */
  readonly executor: string;
  readonly risk: "low" | "medium" | "high";
  readonly description?: string;
}

/** software-scanner 的结构化输出。 */
export interface SoftwareScanResult {
  readonly schemaVersion: 1;
  readonly scannedAt: string;
  readonly platform: string;
  /** 本次文件系统搜索使用的盘符。 */
  readonly drives?: readonly string[];
  readonly items: readonly SoftwareScanItem[];
}

/** 一次扫描的可选参数。 */
export interface SoftwareScanOptions {
  /** 追加的文件系统搜索盘符，例如 ["C:", "D:"]；省略时用系统盘。 */
  readonly drives?: readonly string[];
  /** 是否返回不可调用条目；默认只返回可调用软件。 */
  readonly includeUncallable?: boolean;
  /** 是否追加未收录的其他已安装程序；隐含 includeUncallable。 */
  readonly includeAll?: boolean;
  /** 当前宿主真正注册的执行器；用于区分“理论上能调”和“现在能调”。 */
  readonly registeredExecutors?: readonly string[];
}

/** 适配器选项。 */
export interface SoftwareScannerOptions {
  /** 工具入口；默认解析 workspace 包 `software-scanner/entry`。 */
  readonly entryPath?: string;
  /** 单项探测超时；默认 5 秒。 */
  readonly timeoutMs?: number;
  /** 当前宿主真正注册的执行器；会追加到每次扫描参数里。 */
  readonly registeredExecutors?: readonly string[];
  /** 测试注入：直接返回工具 stdout；参数为传给工具入口的完整 argv。 */
  readonly run?: (args: readonly string[]) => Promise<string>;
}

/**
 * 本机可调用软件检测工具适配器。
 *
 * 每次 scan 起一次短命子进程，读完 JSON 就结束；不在 Kotana 进程内
 * 扫描 PATH 或执行版本命令，避免阻塞事件循环。
 */
export class SoftwareScanner {
  private readonly entryPath: string | undefined;
  private readonly timeoutMs: number;
  private readonly registeredExecutors: readonly string[];
  private readonly run: ((args: readonly string[]) => Promise<string>) | undefined;

  /** 创建适配器。 */
  constructor(options: SoftwareScannerOptions = {}) {
    this.entryPath = options.entryPath;
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.registeredExecutors = options.registeredExecutors ?? [];
    this.run = options.run;
  }

  /** 检测本机可调用软件。 */
  async scan(options: SoftwareScanOptions = {}): Promise<SoftwareScanResult> {
    const args = this.buildArgs(options);
    const stdout =
      this.run === undefined ? await this.runTool(args) : await this.run(args);
    return parseSoftwareScanResult(stdout);
  }

  /** 组装工具入口参数。 */
  private buildArgs(options: SoftwareScanOptions): readonly string[] {
    const args = [
      resolveEntry(this.entryPath),
      "scan",
      "--json",
      "--timeout",
      String(this.timeoutMs),
    ];

    if (options.drives !== undefined && options.drives.length > 0) {
      args.push("--drives", options.drives.join(","));
    }

    if (options.includeAll === true) {
      args.push("--all");
    } else if (options.includeUncallable === true) {
      args.push("--include-uncallable");
    }

    const executors = options.registeredExecutors ?? this.registeredExecutors;

    if (executors.length > 0) {
      args.push("--registered-executors", executors.join(","));
    }

    return args;
  }

  /** 调用独立工具并取 stdout。 */
  private async runTool(args: readonly string[]): Promise<string> {
    try {
      const { stdout } = await execFileAsync(process.execPath, args, {
        timeout: this.timeoutMs + 10_000,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 10 * 1024 * 1024,
      });
      return stdout;
    } catch (error) {
      const stderr =
        typeof error === "object" && error !== null && "stderr" in error
          ? String((error as { stderr?: unknown }).stderr ?? "").trim()
          : "";
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`software-scanner 执行失败：${stderr || message}`);
    }
  }
}

/** 解析并校验工具输出。 */
export function parseSoftwareScanResult(text: string): SoftwareScanResult {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("software-scanner 输出不是有效 JSON");
  }

  if (!isRecord(parsed) || parsed["schemaVersion"] !== 1 || !Array.isArray(parsed["items"])) {
    throw new Error("software-scanner 输出格式无效：缺少 schemaVersion=1 或 items");
  }

  const scannedAt = parsed["scannedAt"];
  const platform = parsed["platform"];
  const drives = parsed["drives"];

  return {
    schemaVersion: 1,
    scannedAt: typeof scannedAt === "string" ? scannedAt : new Date().toISOString(),
    platform: typeof platform === "string" ? platform : "unknown",
    ...(Array.isArray(drives)
      ? { drives: drives.filter((drive): drive is string => typeof drive === "string") }
      : {}),
    items: parsed["items"].map(parseItem),
  };
}

/** 解析单个条目；字段不符直接报错，避免把坏数据渲染给用户。 */
function parseItem(value: unknown, index: number): SoftwareScanItem {
  if (!isRecord(value)) {
    throw new Error(`software-scanner 第 ${index + 1} 项不是对象`);
  }

  const id = value["id"];
  const name = value["name"];
  const kind = value["kind"];

  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    (kind !== "cli" && kind !== "app" && kind !== "program") ||
    typeof value["available"] !== "boolean" ||
    typeof value["callable"] !== "boolean"
  ) {
    throw new Error(
      `software-scanner 第 ${index + 1} 项缺少 id/name/kind/available/callable`,
    );
  }

  return {
    id,
    name,
    kind,
    available: value["available"],
    callable: value["callable"],
    ...(typeof value["installed"] === "boolean"
      ? { installed: value["installed"] }
      : {}),
    ...(typeof value["probeable"] === "boolean"
      ? { probeable: value["probeable"] }
      : {}),
    ...(typeof value["automationSupported"] === "boolean"
      ? { automationSupported: value["automationSupported"] }
      : {}),
    ...(typeof value["executorRegistered"] === "boolean"
      ? { executorRegistered: value["executorRegistered"] }
      : {}),
    ...(Array.isArray(value["actions"])
      ? { actions: value["actions"].flatMap(readAction) }
      : {}),
    ...readString(value, "command"),
    ...readString(value, "path"),
    ...readString(value, "version"),
    ...readString(value, "publisher"),
    ...readString(value, "callableVia"),
    capabilities: readStringArray(value, "capabilities"),
    tasks: readStringArray(value, "tasks"),
    methods: readStringArray(value, "methods"),
    alternatives: readStringArray(value, "alternatives"),
    ...readConnection(value),
  };
}

/** 读取可选的连接测试结果。 */
function readConnection(
  value: Record<string, unknown>,
): Record<string, SoftwareConnectionInfo> {
  const field = value["connection"];

  if (!isRecord(field)) {
    return {};
  }

  const status = field["status"];

  if (status !== "ok" && status !== "failed" && status !== "skipped") {
    return {};
  }

  return {
    connection: {
      status,
      ...readString(field, "error"),
      ...readString(field, "reason"),
      ...(readStringArray(field, "hints").length > 0
        ? { hints: readStringArray(field, "hints") }
        : {}),
    },
  };
}

/** 读取单个结构化动作；缺少关键字段时忽略。 */
function readAction(value: unknown): readonly SoftwareAction[] {
  if (!isRecord(value)) {
    return [];
  }

  const id = value["id"];
  const executor = value["executor"];
  const risk = value["risk"];

  if (
    typeof id !== "string" ||
    typeof executor !== "string" ||
    (risk !== "low" && risk !== "medium" && risk !== "high")
  ) {
    return [];
  }

  return [
    {
      id,
      executor,
      risk,
      ...readString(value, "description"),
    },
  ];
}

/** 读取可选字符串字段。 */
function readString(
  value: Record<string, unknown>,
  key: string,
): Record<string, string> {
  const field = value[key];
  return typeof field === "string" ? { [key]: field } : {};
}

/** 读取字符串数组；缺失时返回空数组。 */
function readStringArray(
  value: Record<string, unknown>,
  key: string,
): readonly string[] {
  const field = value[key];

  if (!Array.isArray(field)) {
    return [];
  }

  return field.filter((item): item is string => typeof item === "string");
}

/** 解析 workspace 包入口。 */
function resolveEntry(explicit: string | undefined): string {
  if (explicit !== undefined) {
    return path.resolve(explicit);
  }

  const require = createRequire(import.meta.url);
  return require.resolve("software-scanner/entry");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
