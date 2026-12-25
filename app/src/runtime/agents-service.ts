import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AgentHealthItem,
  AgentHealthResult,
  AgentHealthState,
  AgentInvokeResult,
  AgentScanItem,
  AgentScanResult,
} from "../adapters/agents/agent-scanner.js";

const execFileAsync = promisify(execFile);

/** 状态文件版本。 */
const AGENT_UI_STATE_SCHEMA_VERSION = 1;

/** 安装作用域：Kotana 私有目录或全局。 */
export type AgentInstallScope = "private" | "global";

/** 卡片状态。 */
export type AgentCardStatus = "missing" | "needs_login" | "available" | "error";

/** 健康巡检的中文状态文案；与 agent-scanner 工具保持一致。 */
const HEALTH_LABELS: Readonly<Record<AgentHealthState, string>> = {
  healthy: "可用",
  "not-installed": "未安装",
  "needs-login": "已安装未登录",
  "not-invokable": "不可真实调用",
  "version-incompatible": "版本不兼容",
  error: "探测失败",
};

/** 卡片上的健康巡检结论。 */
export interface AgentHealthView {
  readonly state: AgentHealthState;
  readonly label: string;
  readonly healthy: boolean;
  /** 本次巡检时间；用于展示「最近检查」。 */
  readonly checkedAt: string;
  readonly detail: string;
  readonly hints?: readonly string[];
  /** 巡检时的版本与可调用性；用于巡检失败后仍能展示快照。 */
  readonly version?: string;
  readonly invokable?: boolean;
}

/** 最近一次真实测试结果。 */
export interface AgentTestView {
  readonly ok: boolean;
  readonly at: string;
  readonly durationMs: number;
  readonly text?: string;
  readonly error?: string;
  readonly hints?: readonly string[];
}

/** 安装计划；前端据此展示包名与将执行的命令。 */
export interface AgentInstallPlan {
  /** npm：私有/全局安装；installer：官方安装器页面。 */
  readonly kind: "npm" | "installer";
  /** npm 包名。 */
  readonly packageName?: string;
  /** 官方安装页面地址（仅 installer）。 */
  readonly url?: string;
  /** 安装器说明（仅 installer）。 */
  readonly label?: string;
  /** 解析到的包管理器（npm / pnpm）。 */
  readonly manager?: string;
  /** 私有目录安装命令的可读形式。 */
  readonly privateCommand?: string;
  /** 全局安装命令的可读形式。 */
  readonly globalCommand?: string;
  /** 无法安装时的原因，例如缺少包管理器。 */
  readonly unavailableReason?: string;
}

/** 单张 agent 卡片。 */
export interface AgentCardView {
  readonly id: string;
  readonly name: string;
  readonly builtin: boolean;
  readonly status: AgentCardStatus;
  readonly version?: string;
  readonly path?: string;
  readonly capabilities: readonly string[];
  readonly loginHint: string;
  readonly lastTest?: AgentTestView;
  readonly install?: AgentInstallPlan;
  readonly invokable: boolean;
  /** 健康巡检结论；健康检查不可用时省略。 */
  readonly health?: AgentHealthView;
  /** 最近一次健康巡检时间。 */
  readonly lastCheckedAt?: string;
  readonly note?: string;
}

/** `GET /agents/status` 的响应。 */
export interface AgentsStatusView {
  readonly schemaVersion: 1;
  readonly scannedAt: string;
  readonly privateToolsDir: string;
  readonly items: readonly AgentCardView[];
}

/** 一次安装、测试或指定路径操作的结果。 */
export interface AgentActionView {
  readonly status: AgentsStatusView;
  readonly message: string;
  readonly result?: AgentTestView;
}

/** 只依赖扫描器两个方法的端口，便于测试注入。 */
export interface AgentScanPort {
  scan(options?: { pathPrepend?: readonly string[] }): Promise<AgentScanResult>;
  /** 健康巡检；未提供时由卡片状态在扫描结果上推导。 */
  health?(options?: {
    pathPrepend?: readonly string[];
  }): Promise<AgentHealthResult>;
  invoke(
    id: string,
    options?: {
      text?: string;
      timeoutMs?: number;
      pathPrepend?: readonly string[];
    },
  ): Promise<AgentInvokeResult>;
}

/** agent 目录项；安装包名与能力在这里集中声明，不在界面里硬编码。 */
export interface AgentCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly builtin?: boolean;
  /** agent-scanner 使用的命令名；用于校验用户指定的路径。 */
  readonly commandNames: readonly string[];
  readonly capabilities: readonly string[];
  readonly loginHint: string;
  readonly install?:
    | { readonly kind: "npm"; readonly packageName: string }
    | { readonly kind: "installer"; readonly url: string; readonly label: string };
}

/**
 * 设置中心 Agents 页展示的 agent。
 *
 * 能力文案与 `message/capability-routing.ts` 的声明保持一致；
 * 状态与版本来自 agent-scanner 的扫描结果，不在 Runtime 内另写探测逻辑。
 */
export const AGENT_CATALOG: readonly AgentCatalogEntry[] = [
  {
    id: "dsh",
    name: "dsh (DeepSeek Harness)",
    commandNames: ["dsh"],
    capabilities: ["代码开发", "运维部署", "通用执行"],
    loginHint: "在终端运行 dsh 并按提示登录，或按官方文档配置 DeepSeek API Key。",
    install: { kind: "npm", packageName: "@deepseek-ai/dsh" },
  },
  {
    id: "doubao",
    name: "豆包 (Doubao CLI)",
    commandNames: ["doubao"],
    capabilities: ["文档处理", "研究分析", "数据处理"],
    loginHint: "在终端运行 doubao login，按提示完成扫码登录。",
    install: { kind: "npm", packageName: "@bytedance/doubao-cli" },
  },
  {
    id: "claude",
    name: "Claude Code",
    commandNames: ["claude"],
    capabilities: ["代码开发", "运维部署"],
    loginHint: "在终端运行 claude 并按提示登录，或配置 ANTHROPIC_API_KEY。",
    install: { kind: "npm", packageName: "@anthropic-ai/claude-code" },
  },
  {
    id: "antigravity",
    name: "Antigravity",
    commandNames: ["antigravity", "language_server"],
    capabilities: ["代码开发"],
    loginHint: "启动 Antigravity 桌面客户端并登录 Google 账号后，agentapi 才可调用。",
    install: {
      kind: "installer",
      url: "https://antigravity.google/docs/getting-started/",
      label: "Antigravity 官方安装文档",
    },
  },
  {
    id: "agent-desktop",
    name: "内置桌面工具",
    builtin: true,
    commandNames: [],
    capabilities: ["启动软件", "打开浏览器或网址", "桌面界面操作", "发送即时消息"],
    loginHint: "Kotana 内置工具，无需登录。",
  },
];

/** 服务构造选项。 */
export interface AgentsServiceOptions {
  /** Kotana 数据目录；状态文件写在这里。 */
  readonly dataDir: string;
  /** 安装根目录；私有工具目录为 `<installDir>/tools/agents`。 */
  readonly installDir: string;
  /** agent-scanner 适配器。 */
  readonly scanner: AgentScanPort;
  /** agent-desktop 可执行文件路径。 */
  readonly agentDesktopExe?: string;
  /** 当前时间函数，测试可注入。 */
  readonly now?: () => string;
  /** 固定命令执行函数，测试可注入。 */
  readonly runCommand?: (
    command: string,
    args: readonly string[],
    timeoutMs: number,
  ) => Promise<{ stdout: string; stderr: string }>;
  /** 读取 PATH 的环境，测试可注入。 */
  readonly pathEnv?: NodeJS.ProcessEnv;
  /** 目标平台，测试可注入。 */
  readonly platform?: NodeJS.Platform;
}

/** 持久化的界面状态。 */
interface AgentUiStateDocument {
  readonly schemaVersion: 1;
  readonly type: "agent-ui-state";
  readonly updatedAt: string;
  /** 用户指定的已有安装路径。 */
  readonly paths: Record<string, string>;
  /** 最近一次真实测试结果。 */
  readonly lastTests: Record<string, AgentTestView>;
  /** 最近一次健康巡检快照；巡检失败时保留上一次结论。 */
  readonly health?: {
    readonly checkedAt: string;
    readonly items: Record<string, AgentHealthView>;
  };
}

/**
 * 设置中心 Agents 页的业务层。
 *
 * 状态检测复用 agent-scanner；本服务只负责把扫描结果整理成卡片、
 * 执行固定安装命令、记录测试结果和用户指定的安装路径。
 */
export class AgentsService {
  private readonly dataDir: string;
  private readonly installDir: string;
  private readonly scanner: AgentScanPort;
  private readonly agentDesktopExe: string | undefined;
  private readonly now: () => string;
  private readonly runCommand: (
    command: string,
    args: readonly string[],
    timeoutMs: number,
  ) => Promise<{ stdout: string; stderr: string }>;
  private readonly pathEnv: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly statePath: string;

  constructor(options: AgentsServiceOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.installDir = path.resolve(options.installDir);
    this.scanner = options.scanner;
    this.agentDesktopExe = options.agentDesktopExe;
    this.now = options.now ?? (() => new Date().toISOString());
    this.runCommand = options.runCommand ?? ((command, args, timeoutMs) =>
      this.defaultRunCommand(command, args, timeoutMs));
    this.pathEnv = options.pathEnv ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.statePath = path.join(this.dataDir, "agents", "ui-state.json");
  }

  /** Kotana 私有安装目录。 */
  get privateToolsDir(): string {
    return path.join(this.installDir, "tools", "agents");
  }

  /** 私有安装目录里的可执行文件目录；扫描时临时追加到 PATH。 */
  get privateBinDir(): string {
    return path.join(this.privateToolsDir, "node_modules", ".bin");
  }

  /** 读取卡片列表，默认同时刷新一次健康巡检。 */
  async list(): Promise<AgentsStatusView> {
    const state = await this.readState();
    const pathPrepend = this.extraPathDirs(state);
    const checked = await this.checkAgents(pathPrepend);
    const checkedAt =
      checked.health?.checkedAt ?? checked.scan?.scannedAt ?? this.now();
    const items = checked.health?.items ?? checked.scan?.items ?? [];
    const itemsById = new Map(items.map((item) => [item.id, item]));
    const healthById = new Map(
      (checked.health?.items ?? []).map((item) => [item.id, item]),
    );

    // 巡检成功就留一份快照；下次扫描或巡检失败时仍能展示最近结论与时间。
    if (checked.health !== undefined) {
      await this.writeState({
        ...state,
        health: {
          checkedAt: checked.health.checkedAt,
          items: Object.fromEntries(
            checked.health.items.map((item) => [item.id, toHealthView(item)]),
          ),
        },
      }).catch(() => undefined);
    }

    return {
      schemaVersion: 1,
      scannedAt: checkedAt,
      privateToolsDir: this.privateToolsDir,
      items: AGENT_CATALOG.map((entry) =>
        this.buildCard(
          entry,
          itemsById.get(entry.id),
          state,
          healthById.get(entry.id),
          checkedAt,
        ),
      ),
    };
  }

  /**
   * 启动时或按需刷新一次健康巡检。
   *
   * 与 `list()` 使用同一条链路，保证值班台刷新与启动检查看到的是同一份数据。
   */
  async checkHealth(): Promise<AgentsStatusView> {
    return this.list();
  }

  /** 真实调用一次 agent 并记录结果。 */
  async test(id: string): Promise<AgentActionView> {
    const entry = requireEntry(id);

    if (entry.builtin === true) {
      throw new Error("内置桌面工具随 Kotana 提供，不需要真实测试。");
    }

    const state = await this.readState();
    const pathPrepend = this.extraPathDirs(state);
    const scan = await this.scanner.scan({ pathPrepend });
    const item = scan.items.find((candidate) => candidate.id === id);

    if (item === undefined || item.available !== true) {
      throw new Error(`${entry.name} 未安装或当前不可用，无法测试。`);
    }

    if (item.invokable !== true) {
      throw new Error(`${entry.name} 暂不支持真实调用。`);
    }

    const result = await this.scanner.invoke(id, { pathPrepend });
    const view = toTestView(result);
    await this.saveTest(id, view);

    return {
      status: await this.list(),
      message: view.ok
        ? `${entry.name} 测试成功。`
        : `${entry.name} 测试失败：${view.error ?? "未知错误"}`,
      result: view,
    };
  }

  /**
   * 安装 agent。
   *
   * 只接受目录里声明的 id 与作用域，不接受任意命令；安装完成后自动
   * 扫描一次（读取 --version）并执行一次真实测试。
   */
  async install(id: string, scope: AgentInstallScope): Promise<AgentActionView> {
    const entry = requireEntry(id);

    if (entry.builtin === true) {
      throw new Error("内置桌面工具随 Kotana 提供，不提供安装。");
    }

    if (entry.install === undefined) {
      throw new Error(`${entry.name} 没有可用的安装方式。`);
    }

    if (entry.install.kind === "installer") {
      await this.openUrl(entry.install.url);
      return {
        status: await this.list(),
        message: `已打开 ${entry.install.label}；安装完成后点击刷新。`,
      };
    }

    if (scope !== "private" && scope !== "global") {
      throw new Error("安装作用域只能是 private 或 global。");
    }

    const manager = this.resolvePackageManager();

    if (manager === undefined) {
      throw new Error("未找到 npm 或 pnpm，请先安装 Node.js。");
    }

    const args = this.installArgs(manager.name, entry.install.packageName, scope);
    await this.runCommand(manager.command, args, 300_000);

    return this.autoTestAfterInstall(id, entry);
  }

  /**
   * 保存或清除用户指定的已有安装路径。
   *
   * 只接受与 agent-scanner 命令同名的可执行文件，避免把任意程序
   * 伪装成 agent；空字符串表示清除。
   */
  async setPath(id: string, value: string): Promise<AgentActionView> {
    const entry = requireEntry(id);

    if (entry.builtin === true) {
      throw new Error("内置桌面工具随 Kotana 提供，不能指定安装路径。");
    }

    const state = await this.readState();
    const trimmed = value.trim();

    if (trimmed === "") {
      delete state.paths[id];
      await this.writeState(state);
      return { status: await this.list(), message: `已清除 ${entry.name} 的指定路径。` };
    }

    const resolved = path.resolve(trimmed);

    if (!existsSync(resolved)) {
      throw new Error(`路径不存在：${resolved}`);
    }

    const baseName = path.basename(resolved, path.extname(resolved)).toLowerCase();
    const allowed = entry.commandNames.some(
      (command) => command.toLowerCase() === baseName,
    );

    if (!allowed) {
      throw new Error(
        `请选择 ${entry.commandNames.join(" / ")} 的可执行文件；收到：${path.basename(resolved)}`,
      );
    }

    state.paths[id] = resolved;
    await this.writeState(state);

    // 立刻用新路径扫描一次；检测不到就回滚，避免界面显示一个无效路径。
    const scan = await this.scanner.scan({
      pathPrepend: this.extraPathDirs(state),
    });
    const item = scan.items.find((candidate) => candidate.id === id);

    if (item === undefined || item.available !== true) {
      delete state.paths[id];
      await this.writeState(state);
      throw new Error("没能从该路径检测到命令，请确认可执行文件名称与权限。");
    }

    return {
      status: await this.list(),
      message: `已保存 ${entry.name} 的安装路径。`,
    };
  }

  /**
   * 优先使用健康巡检；巡检不可用或失败时退回扫描。
   *
   * 巡检失败不能让 Agents 页变成空列表，也不能把失败说成「未安装」。
   */
  private async checkAgents(
    pathPrepend: readonly string[],
  ): Promise<{ readonly health?: AgentHealthResult; readonly scan?: AgentScanResult }> {
    if (this.scanner.health !== undefined) {
      try {
        return { health: await this.scanner.health({ pathPrepend }) };
      } catch {
        // 巡检失败时继续用扫描结果兜底，保留安装与版本信息。
      }
    }

    return { scan: await this.scanner.scan({ pathPrepend }) };
  }

  /** 组装一张卡片。 */
  private buildCard(
    entry: AgentCatalogEntry,
    item: AgentScanItem | undefined,
    state: AgentUiStateDocument,
    healthItem: AgentHealthItem | undefined,
    checkedAt: string,
  ): AgentCardView {
    const lastTest = state.lastTests[entry.id];
    const install = this.buildInstallPlan(entry);
    const persistedHealth = state.health?.items[entry.id];

    if (entry.builtin === true) {
      const available =
        this.agentDesktopExe !== undefined && existsSync(this.agentDesktopExe);
      const version = available
        ? readAgentDesktopVersion(this.agentDesktopExe, this.installDir)
        : undefined;

      return {
        id: entry.id,
        name: entry.name,
        builtin: true,
        status: available ? "available" : "missing",
        ...(available ? { path: this.agentDesktopExe } : {}),
        ...(version === undefined ? {} : { version }),
        capabilities: entry.capabilities,
        loginHint: entry.loginHint,
        invokable: false,
        health: {
          state: available ? "healthy" : "not-installed",
          label: available ? HEALTH_LABELS.healthy : HEALTH_LABELS["not-installed"],
          healthy: available,
          checkedAt,
          detail: available ? "内置工具的可执行文件存在。" : "内置工具缺失，请重新安装 Kotana。",
        },
        lastCheckedAt: checkedAt,
        note: "随 Kotana 提供的私有二进制，不提供安装入口。",
      };
    }

    const health =
      healthItem === undefined
        ? persistedHealth
        : toHealthView(healthItem);
    const status = health === undefined
      ? deriveStatus(entry, item, lastTest)
      : statusFromHealth(health.state, lastTest);

    return {
      id: entry.id,
      name: entry.name,
      builtin: false,
      status,
      ...(health?.version === undefined
        ? item?.version === undefined
          ? {}
          : { version: item.version }
        : { version: health.version }),
      ...(item?.path === undefined ? {} : { path: item.path }),
      capabilities: entry.capabilities,
      loginHint: entry.loginHint,
      ...(lastTest === undefined ? {} : { lastTest }),
      ...(install === undefined ? {} : { install }),
      invokable: health?.invokable ?? item?.invokable === true,
      ...(health === undefined ? {} : { health }),
      ...(health === undefined ? {} : { lastCheckedAt: health.checkedAt }),
    };
  }

  /** 构造安装计划；命令只从目录声明生成，不接受自由输入。 */
  private buildInstallPlan(entry: AgentCatalogEntry): AgentInstallPlan | undefined {
    if (entry.install === undefined) {
      return undefined;
    }

    if (entry.install.kind === "installer") {
      return {
        kind: "installer",
        url: entry.install.url,
        label: entry.install.label,
      };
    }

    const manager = this.resolvePackageManager();

    if (manager === undefined) {
      return {
        kind: "npm",
        packageName: entry.install.packageName,
        unavailableReason: "未找到 npm 或 pnpm，请先安装 Node.js。",
      };
    }

    return {
      kind: "npm",
      packageName: entry.install.packageName,
      manager: manager.name,
      privateCommand: formatCommand(
        manager.name,
        this.installArgs(manager.name, entry.install.packageName, "private"),
        this.platform,
      ),
      globalCommand: formatCommand(
        manager.name,
        this.installArgs(manager.name, entry.install.packageName, "global"),
        this.platform,
      ),
    };
  }

  /** 生成固定安装参数。 */
  private installArgs(
    manager: string,
    packageName: string,
    scope: AgentInstallScope,
  ): string[] {
    if (manager === "pnpm") {
      return scope === "private"
        ? ["add", "--dir", this.privateToolsDir, packageName]
        : ["add", "--global", packageName];
    }

    return scope === "private"
      ? [
          "install",
          "--prefix",
          this.privateToolsDir,
          packageName,
          "--no-fund",
          "--no-audit",
        ]
      : ["install", "--global", packageName, "--no-fund", "--no-audit"];
  }

  /** 安装后自动扫描并测试；测试失败不推翻安装成功。 */
  private async autoTestAfterInstall(
    id: string,
    entry: AgentCatalogEntry,
  ): Promise<AgentActionView> {
    const state = await this.readState();
    const pathPrepend = this.extraPathDirs(state);
    const scan = await this.scanner.scan({ pathPrepend });
    const item = scan.items.find((candidate) => candidate.id === id);

    if (item === undefined || item.available !== true) {
      return {
        status: await this.list(),
        message: `${entry.name} 安装命令已执行，但还没有检测到命令；请检查安装日志或手动指定路径。`,
      };
    }

    if (item.invokable !== true) {
      return {
        status: await this.list(),
        message: `${entry.name} 已安装；该执行者不支持自动测试。`,
      };
    }

    try {
      const result = await this.scanner.invoke(id, { pathPrepend });
      const view = toTestView(result);
      await this.saveTest(id, view);
      return {
        status: await this.list(),
        message: view.ok
          ? `${entry.name} 已安装并通过测试。`
          : `${entry.name} 已安装；自动测试失败：${view.error ?? "未知错误"}`,
        result: view,
      };
    } catch (error) {
      return {
        status: await this.list(),
        message: `${entry.name} 已安装；自动测试未能执行：${errorText(error)}`,
      };
    }
  }

  /** 扫描时需要追加的目录：用户指定路径优先，其次是私有 bin。 */
  private extraPathDirs(state: AgentUiStateDocument): string[] {
    const dirs = Object.values(state.paths).map((filePath) => path.dirname(filePath));
    dirs.push(this.privateBinDir);

    return [...new Set(dirs)];
  }

  /** 查找 npm 或 pnpm；优先 npm。 */
  private resolvePackageManager():
    | { readonly name: string; readonly command: string }
    | undefined {
    const candidates =
      this.platform === "win32"
        ? [
            { name: "npm", commands: ["npm.cmd", "npm.exe"] },
            { name: "pnpm", commands: ["pnpm.cmd", "pnpm.exe"] },
          ]
        : [
            { name: "npm", commands: ["npm"] },
            { name: "pnpm", commands: ["pnpm"] },
          ];

    for (const candidate of candidates) {
      for (const command of candidate.commands) {
        const found = findOnPath(command, this.pathEnv, this.platform);

        if (found !== undefined) {
          return { name: candidate.name, command: found };
        }
      }
    }

    return undefined;
  }

  /** 默认命令执行器：固定参数，不拼接用户输入。 */
  private async defaultRunCommand(
    command: string,
    args: readonly string[],
    timeoutMs: number,
  ): Promise<{ stdout: string; stderr: string }> {
    const isWindowsScript =
      this.platform === "win32" && /\.(cmd|bat)$/iu.test(command);
    const options = {
      timeout: timeoutMs,
      windowsHide: true,
      encoding: "utf8" as const,
      maxBuffer: 8 * 1024 * 1024,
      env: this.pathEnv,
    };

    if (isWindowsScript) {
      const line = [quoteCmdArg(command), ...args.map(quoteCmdArg)].join(" ");
      const result = await execFileAsync(
        this.pathEnv["ComSpec"] ?? "cmd.exe",
        ["/d", "/s", "/c", line],
        options,
      );
      return { stdout: result.stdout, stderr: result.stderr };
    }

    const result = await execFileAsync(command, [...args], options);
    return { stdout: result.stdout, stderr: result.stderr };
  }

  /** 打开官方安装页面；URL 来自固定目录。 */
  private async openUrl(url: string): Promise<void> {
    if (this.platform === "win32") {
      await this.runCommand(
        this.pathEnv["ComSpec"] ?? "cmd.exe",
        ["/d", "/s", "/c", `start "" "${url}"`],
        10_000,
      );
      return;
    }

    const opener = this.platform === "darwin" ? "open" : "xdg-open";
    await this.runCommand(opener, [url], 10_000);
  }

  /** 读取界面状态；文件损坏时显式报错。 */
  private async readState(): Promise<AgentUiStateDocument> {
    let content: string;

    try {
      content = await readFile(this.statePath, "utf8");
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return emptyState(this.now());
      }

      throw error;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(content);
    } catch (error) {
      throw new Error(`执行者状态文件不是有效 JSON：${this.statePath}`, {
        cause: error,
      });
    }

    if (!isUiStateDocument(parsed)) {
      throw new Error(`执行者状态文件格式无效：${this.statePath}`);
    }

    return parsed;
  }

  /** 原子写入界面状态。 */
  private async writeState(state: AgentUiStateDocument): Promise<void> {
    const next: AgentUiStateDocument = {
      ...state,
      schemaVersion: 1,
      type: "agent-ui-state",
      updatedAt: this.now(),
    };
    const directory = path.dirname(this.statePath);
    const temporaryPath = `${this.statePath}.${process.pid}.tmp`;

    await mkdir(directory, { recursive: true });

    try {
      await writeFile(temporaryPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
      await rename(temporaryPath, this.statePath);
    } finally {
      await unlink(temporaryPath).catch(() => undefined);
    }
  }

  /** 记录一次测试结果。 */
  private async saveTest(id: string, result: AgentTestView): Promise<void> {
    const state = await this.readState();
    await this.writeState({
      ...state,
      lastTests: { ...state.lastTests, [id]: result },
    });
  }
}

/** 把巡检条目转成卡片上的健康视图。 */
function toHealthView(item: AgentHealthItem): AgentHealthView {
  return {
    state: item.state,
    label: HEALTH_LABELS[item.state],
    healthy: item.healthy,
    checkedAt: item.checkedAt,
    detail: item.detail,
    ...(item.hints === undefined || item.hints.length === 0
      ? {}
      : { hints: item.hints }),
    ...(item.version === undefined ? {} : { version: item.version }),
    ...(item.invokable === undefined ? {} : { invokable: item.invokable }),
  };
}

/** 健康状态映射成卡片状态；最近一次真实测试仍作为补充证据。 */
function statusFromHealth(
  state: AgentHealthState,
  lastTest: AgentTestView | undefined,
): AgentCardStatus {
  if (lastTest?.ok === false) {
    // 真实测试比巡检更接近真实调用；失败时按登录/异常展示。
    return isAuthTest(lastTest) ? "needs_login" : "error";
  }

  switch (state) {
    case "healthy":
      return "available";
    case "not-installed":
      return "missing";
    case "needs-login":
      return "needs_login";
    case "not-invokable":
    case "version-incompatible":
    case "error":
      return "error";
  }
}

/** 从扫描结果推导卡片状态。 */
function deriveStatus(
  entry: AgentCatalogEntry,
  item: AgentScanItem | undefined,
  lastTest: AgentTestView | undefined,
): AgentCardStatus {
  if (item === undefined || item.available !== true) {
    return "missing";
  }

  const connection = item.connection;

  if (connection?.status === "failed" && isAuthText(connection.error)) {
    return "needs_login";
  }

  if (lastTest !== undefined && lastTest.ok === false) {
    return isAuthTest(lastTest) ? "needs_login" : "error";
  }

  if (connection?.status === "failed") {
    return "error";
  }

  return "available";
}

/** 失败信息看起来像未登录或缺少凭据。 */
function isAuthTest(result: AgentTestView): boolean {
  return isAuthText(result.error) || (result.hints ?? []).some(isAuthText);
}

/** 判断文本是否指向登录/凭据问题。 */
function isAuthText(text: string | undefined): boolean {
  if (text === undefined) {
    return false;
  }

  return /auth|login|log in|sign in|unauthorized|forbidden|401|403|credential|api[ -]?key|登录|凭据|未授权/iu.test(
    text,
  );
}

/**
 * 读取 agent-desktop 版本。
 *
 * 打包环境优先使用二进制旁的 version.json；开发环境回退到根目录
 * `agent-desktop.source.json` 的 tag。
 */
function readAgentDesktopVersion(
  exePath: string | undefined,
  installDir: string,
): string | undefined {
  if (exePath === undefined) {
    return undefined;
  }

  for (const filePath of [
    path.join(path.dirname(exePath), "version.json"),
    path.join(installDir, "agent-desktop.source.json"),
  ]) {
    try {
      const parsed: unknown = JSON.parse(readFileSyncSafe(filePath));

      if (typeof parsed !== "object" || parsed === null) {
        continue;
      }

      const version = (parsed as { version?: unknown }).version;
      const tag = (parsed as { tag?: unknown }).tag;

      if (typeof version === "string" && version.trim() !== "") {
        return version.trim();
      }

      if (typeof tag === "string" && tag.trim() !== "") {
        return tag.trim().replace(/^v/iu, "");
      }
    } catch {
      // 文件缺失或格式不符时继续尝试下一个来源。
    }
  }

  return undefined;
}

/** 同步读取小文件；失败返回空字符串，由调用方决定是否忽略。 */
function readFileSyncSafe(filePath: string): string {
  try {
    // 这里只读几十字节的版本文件，用同步读取避免把卡片组装改成异步。
    return readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

/** 在 PATH 中查找可执行文件。 */
function findOnPath(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  const current = env["PATH"] ?? env["Path"] ?? "";
  const separator = platform === "win32" ? ";" : ":";

  for (const directory of current.split(separator)) {
    const clean = directory.trim().replace(/^"(.*)"$/u, "$1");

    if (!clean) {
      continue;
    }

    const candidate = path.join(clean, command);

    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

/** 把固定命令排成可读文本；只用于展示。 */
function formatCommand(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform,
): string {
  const quote = (value: string): string =>
    platform === "win32"
      ? quoteCmdArg(value)
      : /[\s"]/u.test(value)
        ? `"${value.replace(/"/gu, '\\"')}"`
        : value;

  return [command, ...args].map(quote).join(" ");
}

/** Windows 命令参数转义。 */
function quoteCmdArg(value: string): string {
  if (value === "") {
    return '""';
  }

  return /[\s"&|<>^]/u.test(value) ? `"${value.replace(/"/gu, '""')}"` : value;
}

/** 空状态。 */
function emptyState(now: string): AgentUiStateDocument {
  return {
    schemaVersion: 1,
    type: "agent-ui-state",
    updatedAt: now,
    paths: {},
    lastTests: {},
  };
}

/** 校验状态文件结构。 */
function isUiStateDocument(value: unknown): value is AgentUiStateDocument {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    record["schemaVersion"] === AGENT_UI_STATE_SCHEMA_VERSION &&
    record["type"] === "agent-ui-state" &&
    typeof record["updatedAt"] === "string" &&
    isStringRecord(record["paths"]) &&
    isTestRecord(record["lastTests"]) &&
    (record["health"] === undefined || isHealthSnapshot(record["health"]))
  );
}

/** 校验健康巡检快照；旧状态文件没有该字段。 */
function isHealthSnapshot(
  value: unknown,
): value is NonNullable<AgentUiStateDocument["health"]> {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;
  const items = record["items"];

  if (typeof record["checkedAt"] !== "string" || typeof items !== "object" || items === null) {
    return false;
  }

  return Object.values(items).every((item) => {
    if (typeof item !== "object" || item === null) {
      return false;
    }

    const view = item as Record<string, unknown>;

    return (
      isHealthState(view["state"]) &&
      typeof view["label"] === "string" &&
      typeof view["healthy"] === "boolean" &&
      typeof view["checkedAt"] === "string" &&
      typeof view["detail"] === "string"
    );
  });
}

/** 校验健康状态值。 */
function isHealthState(value: unknown): value is AgentHealthState {
  return (
    value === "healthy" ||
    value === "not-installed" ||
    value === "needs-login" ||
    value === "not-invokable" ||
    value === "version-incompatible" ||
    value === "error"
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "string")
  );
}

function isTestRecord(value: unknown): value is Record<string, AgentTestView> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  return Object.values(value).every((item) => {
    if (typeof item !== "object" || item === null) {
      return false;
    }

    const record = item as Record<string, unknown>;

    return (
      typeof record["ok"] === "boolean" &&
      typeof record["at"] === "string" &&
      typeof record["durationMs"] === "number"
    );
  });
}

/** 把真实调用结果转成卡片上的测试结果。 */
function toTestView(result: AgentInvokeResult): AgentTestView {
  const text = result.text.trim();

  return {
    ok: result.ok,
    at: result.invokedAt,
    durationMs: result.durationMs,
    ...(text === "" ? {} : { text: text.slice(0, 2_000) }),
    ...(result.error === undefined ? {} : { error: result.error.slice(0, 1_000) }),
    ...(result.hints === undefined || result.hints.length === 0
      ? {}
      : { hints: result.hints }),
  };
}

/** 找目录项；未知 id 直接拒绝。 */
function requireEntry(id: string): AgentCatalogEntry {
  const entry = AGENT_CATALOG.find((candidate) => candidate.id === id);

  if (entry === undefined) {
    throw new Error(`未知的执行者：${id}`);
  }

  return entry;
}

function isFileNotFoundError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
