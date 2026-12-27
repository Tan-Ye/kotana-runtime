/**
 * 解析独立工具的安装位置。
 *
 * 工具本身不放在运行数据目录里；工具的**运行数据**必须放在当前环境的数据目录下。
 * 工具路径按以下优先级解析：
 * 1. 显式环境变量：`KOTANA_BUTLER_LIB`、`KOTANA_COLLECTOR_EXE`、
 *    `KOTANA_COLLECTOR_DATA_DIR`、`KOTANA_HOST_ACTIONS_ENTRY`、
 *    `KOTANA_AGENT_DESKTOP_EXE`；
 * 2. 开发环境：仓库根 `tools/` 下的 `butler/`、`behavior-collector/`、`host-actions/`、`agent-desktop/`；
 *    以及锁定版本的内置工具 `tools/agent-desktop/`；
 * 3. 正式环境：安装根下的 `<installDir>/tools/…`。
 *
 * agent-desktop 只使用仓库/安装包内锁定的官方二进制，不再从全局 pnpm/npm
 * 安装或 PATH 上寻找副本，避免换机器后版本漂移或在不知情时调用外部副本。
 * 采集器实例数据固定为 `<dataDir>/collector`，agent-desktop 状态目录固定为
 * `<dataDir>/agent-desktop`（启动器下开发环境即仓库根 `.kotana-dev/…`）。
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { RuntimeConfig } from "./config.js";

/** 采集、分析与宿主机动作的工具路径。 */
export interface ToolPaths {
  /** butler 分析库入口（lib.js）。 */
  readonly butlerLib: string;
  /** BehaviorCollector 可执行文件。 */
  readonly collectorExe: string;
  /** 采集器实例数据目录（含 events.db）。 */
  readonly collectorDataDir: string;
  /** host-actions 进程入口；用于启动软件和打开 URL。 */
  readonly hostActionsEntry: string;
  /** agent-scanner 进程入口；用于探测本机 CLI 智能体与服务。 */
  readonly agentScannerEntry: string;
  /** software-scanner 进程入口；用于探测本机可调用软件。 */
  readonly softwareScannerEntry: string;
  /** agent-desktop 原生可执行文件；用于桌面观察与操作。 */
  readonly agentDesktopExe: string;
  /** agent-desktop 状态目录（AGENT_DESKTOP_HOME）。 */
  readonly agentDesktopStateDir: string;
}

/** 空字符串和纯空白都视为未配置。 */
function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * 解析独立工具路径。
 *
 * 环境变量优先；其余按运行环境选择部署布局。这里只给出候选路径，
 * 是否存在由使用方在启动或加载时报错。
 */
export function resolveToolPaths(
  config: RuntimeConfig,
  env: NodeJS.ProcessEnv = process.env,
): ToolPaths {
  const explicitButler = nonEmpty(env.KOTANA_BUTLER_LIB);
  const explicitCollector = nonEmpty(env.KOTANA_COLLECTOR_EXE);
  const explicitCollectorDataDir = nonEmpty(env.KOTANA_COLLECTOR_DATA_DIR);
  const explicitHostActions = nonEmpty(env.KOTANA_HOST_ACTIONS_ENTRY);
  const explicitAgentScanner = nonEmpty(env.KOTANA_AGENT_SCANNER_ENTRY);
  const explicitSoftwareScanner = nonEmpty(env.KOTANA_SOFTWARE_SCANNER_ENTRY);
  const explicitAgentDesktop = nonEmpty(env.KOTANA_AGENT_DESKTOP_EXE);

  // agent-desktop 的状态属于运行数据，跟随当前环境的数据目录。
  const agentDesktopStateDir = path.join(config.dataDir, "agent-desktop");
  const agentDesktopBinary = agentDesktopBinaryName();

  // 采集数据属于运行数据，跟随当前环境的数据目录，而不是工具源码/安装目录。
  const collectorDataDir =
    explicitCollectorDataDir === undefined
      ? path.join(config.dataDir, "collector")
      : path.resolve(explicitCollectorDataDir);

  if (config.environment === "development") {
    const root = findDevelopmentRoot(config.installDir);

    return {
      butlerLib:
        explicitButler === undefined
          ? path.join(root, "tools", "butler", "src", "lib.js")
          : path.resolve(explicitButler),
      collectorExe:
        explicitCollector === undefined
          ? findDevelopmentCollector(root)
          : path.resolve(explicitCollector),
      collectorDataDir,
      hostActionsEntry:
        explicitHostActions === undefined
          ? path.join(root, "tools", "host-actions", "src", "main.ts")
          : path.resolve(explicitHostActions),
      agentScannerEntry:
        explicitAgentScanner === undefined
          ? path.join(root, "tools", "agent-scanner", "src", "main.ts")
          : path.resolve(explicitAgentScanner),
      softwareScannerEntry:
        explicitSoftwareScanner === undefined
          ? path.join(root, "tools", "software-scanner", "src", "main.ts")
          : path.resolve(explicitSoftwareScanner),
      agentDesktopExe:
        explicitAgentDesktop === undefined
          ? path.join(root, "tools", "agent-desktop", agentDesktopBinary)
          : path.resolve(explicitAgentDesktop),
      agentDesktopStateDir,
    };
  }

  const toolsRoot = path.join(config.installDir, "tools");

  return {
    butlerLib:
      explicitButler === undefined
        ? path.join(toolsRoot, "butler", "lib.js")
        : path.resolve(explicitButler),
    collectorExe:
      explicitCollector === undefined
        ? path.join(toolsRoot, "collector", "BehaviorCollector.exe")
        : path.resolve(explicitCollector),
    collectorDataDir,
    hostActionsEntry:
      explicitHostActions === undefined
        ? path.join(toolsRoot, "host-actions", "main.ts")
        : path.resolve(explicitHostActions),
    agentScannerEntry:
      explicitAgentScanner === undefined
        ? path.join(toolsRoot, "agent-scanner", "src", "main.ts")
        : path.resolve(explicitAgentScanner),
    softwareScannerEntry:
      explicitSoftwareScanner === undefined
        ? path.join(toolsRoot, "software-scanner", "src", "main.ts")
        : path.resolve(explicitSoftwareScanner),
    agentDesktopExe:
      explicitAgentDesktop === undefined
        ? path.join(toolsRoot, "agent-desktop", agentDesktopBinary)
        : path.resolve(explicitAgentDesktop),
    agentDesktopStateDir,
  };
}

/**
 * agent-desktop 包内原生可执行文件名。
 *
 * 随包只锁定官方 win-x64 release 二进制；这里按当前平台拼出同一个
 * 命名规则，缺失时由调用方给出明确错误。
 */
function agentDesktopBinaryName(): string {
  const extension = process.platform === "win32" ? ".exe" : "";

  return `agent-desktop-${process.platform}-${process.arch}${extension}`;
}

/**
 * 找开发环境的仓库根。
 *
 * 启动器会注入仓库根；直接运行 CLI 时可能停在 `app/`，所以再看一层父目录。
 * butler 尚未构建时仍按仓库根返回候选路径，让后续错误信息指向正确位置。
 */
function findDevelopmentRoot(installDir: string): string {
  const candidates = [installDir, path.dirname(installDir)];

  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "tools", "butler", "src", "lib.js"))) {
      return candidate;
    }
  }

  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "tools", "butler", "package.json"))) {
      return candidate;
    }
  }

  return installDir;
}

/**
 * 找开发环境的采集器 exe。
 *
 * 优先使用项目约定的 `artifacts-review` 构建（README 记录的开发入口），
 * 再退回 `src/…/bin/{Release,Debug}/net*-windows`；都没有时回退到
 * 部署约定 `<root>/tools/collector/BehaviorCollector.exe`，由调用方报告缺失。
 */
function findDevelopmentCollector(root: string): string {
  const artifactRoot = path.join(
    root,
    "tools",
    "behavior-collector",
    "artifacts-review",
    "bin",
    "BehaviorCollector.App",
  );

  for (const configuration of ["debug", "release"]) {
    const exe = path.join(artifactRoot, configuration, "BehaviorCollector.exe");

    if (existsSync(exe)) {
      return exe;
    }
  }

  const binRoot = path.join(
    root,
    "tools",
    "behavior-collector",
    "src",
    "BehaviorCollector.App",
    "bin",
  );

  for (const configuration of ["Release", "Debug"]) {
    const configDir = path.join(binRoot, configuration);

    if (!existsSync(configDir)) {
      continue;
    }

    let frameworks: string[];

    try {
      frameworks = readdirSync(configDir).sort();
    } catch {
      continue;
    }

    for (const framework of frameworks) {
      if (!framework.startsWith("net")) {
        continue;
      }

      const exe = path.join(configDir, framework, "BehaviorCollector.exe");

      if (existsSync(exe)) {
        return exe;
      }
    }
  }

  return path.join(root, "tools", "collector", "BehaviorCollector.exe");
}
