import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** CLI 智能体定义。 */
export interface CliAgentDefinition {
  readonly id: string;
  readonly name: string;
  readonly commands: readonly string[];
  readonly versionArgs?: readonly string[];
  readonly connectionArgs?: readonly string[];
  readonly methods?: readonly string[];
  /** 健康巡检使用的最低版本；未声明时不做版本兼容性判断。 */
  readonly minVersion?: string;
  readonly windowsApp?: WindowsAppRef;
  readonly windowsPaths?: readonly string[];
}

/** 桌面客户端引用（用于查询卸载注册表）。 */
export interface WindowsAppRef {
  readonly displayName: string;
}

/** 已知的桌面客户端定义。 */
export interface DesktopAppDefinition {
  readonly id: string;
  readonly name: string;
  readonly windowsApp?: WindowsAppRef;
  readonly windowsPaths?: readonly string[];
}

/** 本地模型服务的调用风格。 */
export type ServiceFlavor = "ollama" | "openai";

/** 已知的本地模型服务定义。 */
export interface LocalServiceDefinition {
  readonly id: string;
  readonly name: string;
  readonly endpoint: string;
  readonly flavor: ServiceFlavor;
}

/** agent 连接测试结果。 */
export interface AgentConnectionInfo {
  /** ok：探测命令或服务成功；failed：已安装但连接失败；skipped：未安装或不适用。 */
  readonly status: "ok" | "failed" | "skipped";
  /** 失败时的原始错误。 */
  readonly error?: string;
  /** 跳过测试的原因。 */
  readonly reason?: string;
  /** 可能原因。 */
  readonly hints?: readonly string[];
}

/** 一个被检测到的 agent 或本地模型服务。 */
export interface AgentScanItem {
  readonly id: string;
  readonly name: string;
  readonly kind: "cli" | "service" | "app";
  readonly available: boolean;
  readonly command?: string;
  readonly commands?: readonly string[];
  readonly path?: string;
  readonly version?: string;
  readonly endpoint?: string;
  readonly models?: readonly string[];
  /** 可用的调用方法：服务是 HTTP 路由，CLI 是子命令。 */
  readonly methods?: readonly string[];
  /** 是否支持 `/agents test` 的真实调用。 */
  readonly invokable?: boolean;
  readonly error?: string;
  /** 连接测试结果。 */
  readonly connection: AgentConnectionInfo;
}

/** agent-scanner 的结构化输出。 */
export interface AgentScanResult {
  readonly schemaVersion: 1;
  readonly scannedAt: string;
  readonly platform: string;
  readonly items: readonly AgentScanItem[];
}

/** 版本读取函数，测试可注入。 */
export type VersionRunner = (
  commandPath: string,
  args: readonly string[],
  timeoutMs: number,
  platform: NodeJS.Platform,
) => Promise<string | undefined>;

/** 路径解析选项。 */
export interface PathOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
}

/** 扫描选项。 */
export interface ScanOptions {
  /** 是否探测本地模型服务，默认 true。 */
  readonly includeServices?: boolean;
  /** 单项探测超时，默认 2000 毫秒。 */
  readonly timeoutMs?: number;
  /** 用于 PATH / PATHEXT 的环境变量。 */
  readonly env?: NodeJS.ProcessEnv;
  /** 目标平台，测试可注入。 */
  readonly platform?: NodeJS.Platform;
  /** 测试注入的版本读取函数。 */
  readonly runVersion?: VersionRunner;
  /** 测试注入的 fetch。 */
  readonly fetchImpl?: typeof fetch;
}

/** detectCliAgents 的选项。 */
export interface DetectCliAgentsOptions {
  readonly agents?: readonly CliAgentDefinition[];
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly runVersion?: VersionRunner;
  readonly resolveCommand?: (
    agent: CliAgentDefinition,
    options: PathOptions & { readonly timeoutMs: number },
  ) => Promise<string | undefined>;
  readonly platform?: NodeJS.Platform;
}

/** detectDesktopApps 的选项。 */
export interface DetectDesktopAppsOptions {
  readonly apps?: readonly DesktopAppDefinition[];
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly timeoutMs?: number;
}

/** detectLocalServices 的选项。 */
export interface DetectLocalServicesOptions {
  readonly services?: readonly LocalServiceDefinition[];
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

/** 一条待探测的 HTTP 路由。 */
interface ServiceRoute {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body?: Record<string, unknown>;
}

/** 从卸载注册表解析出的应用信息。 */
interface WindowsAppInfo {
  readonly installLocation?: string;
  readonly version?: string;
}

/** 探测用的无效模型名；服务应返回“模型不存在”，不会真正加载模型。 */
const PROBE_MODEL = "__kotana_probe__";

/** Ollama 常见调用方法。 */
const OLLAMA_ROUTES: readonly ServiceRoute[] = [
  { method: "GET", path: "/api/version" },
  { method: "GET", path: "/api/tags" },
  { method: "GET", path: "/api/ps" },
  { method: "POST", path: "/api/show", body: { name: PROBE_MODEL } },
  {
    method: "POST",
    path: "/api/chat",
    body: { model: PROBE_MODEL, messages: [{ role: "user", content: "ping" }], stream: false },
  },
  {
    method: "POST",
    path: "/api/generate",
    body: { model: PROBE_MODEL, prompt: "ping", stream: false },
  },
  { method: "POST", path: "/api/embed", body: { model: PROBE_MODEL, input: "ping" } },
  { method: "POST", path: "/api/embeddings", body: { model: PROBE_MODEL, prompt: "ping" } },
  { method: "GET", path: "/v1/models" },
  {
    method: "POST",
    path: "/v1/chat/completions",
    body: {
      model: PROBE_MODEL,
      messages: [{ role: "user", content: "ping" }],
      max_tokens: 1,
    },
  },
  {
    method: "POST",
    path: "/v1/completions",
    body: { model: PROBE_MODEL, prompt: "ping", max_tokens: 1 },
  },
  { method: "POST", path: "/v1/embeddings", body: { model: PROBE_MODEL, input: "ping" } },
];

/** OpenAI 兼容服务的常见调用方法。 */
const OPENAI_ROUTES: readonly ServiceRoute[] = [
  { method: "GET", path: "/v1/models" },
  {
    method: "POST",
    path: "/v1/chat/completions",
    body: {
      model: PROBE_MODEL,
      messages: [{ role: "user", content: "ping" }],
      max_tokens: 1,
    },
  },
  {
    method: "POST",
    path: "/v1/completions",
    body: { model: PROBE_MODEL, prompt: "ping", max_tokens: 1 },
  },
  { method: "POST", path: "/v1/embeddings", body: { model: PROBE_MODEL, input: "ping" } },
  {
    method: "POST",
    path: "/v1/responses",
    body: { model: PROBE_MODEL, input: "ping" },
  },
];

/** 已知的 CLI 编码智能体。 */
export const CLI_AGENTS: readonly CliAgentDefinition[] = [
  {
    id: "dsh",
    name: "dsh (DeepSeek Harness)",
    commands: ["dsh"],
    versionArgs: ["--version"],
    methods: ["headless", "web", "tui", "rescue", "plugin"],
    minVersion: "0.1.0",
  },
  {
    id: "doubao",
    name: "豆包 (Doubao CLI)",
    commands: ["doubao"],
    versionArgs: ["--version"],
    methods: ["-p", "--output-format json", "--output-format stream-json", "acp serve"],
    minVersion: "0.1.0",
  },
  { id: "codex", name: "Codex CLI", commands: ["codex"], versionArgs: ["--version"] },
  {
    id: "claude",
    name: "Claude Code",
    commands: ["claude"],
    versionArgs: ["--version"],
    minVersion: "1.0.0",
  },
  {
    id: "trae",
    name: "TRAE",
    commands: ["trae"],
    versionArgs: ["--version"],
    methods: ["chat", "serve-web", "tunnel"],
  },
  {
    id: "trae-cn",
    name: "TRAE CN",
    commands: ["trae-cn"],
    versionArgs: ["--version"],
    methods: ["chat", "serve-web", "tunnel"],
    windowsApp: { displayName: "TRAE CN" },
  },
  { id: "gemini", name: "Gemini CLI", commands: ["gemini"], versionArgs: ["--version"] },
  {
    id: "antigravity",
    name: "Antigravity",
    commands: ["antigravity", "language_server"],
    connectionArgs: ["agentapi", "--help"],
    methods: [
      "agentapi new-conversation",
      "agentapi send-message",
      "agentapi get-conversation-metadata",
    ],
    windowsApp: { displayName: "Antigravity" },
    windowsPaths: [
      "%LOCALAPPDATA%\\Programs\\antigravity\\resources\\bin\\language_server.exe",
    ],
    minVersion: "1.0.0",
  },
  { id: "qwen", name: "Qwen Code", commands: ["qwen"], versionArgs: ["--version"] },
  { id: "opencode", name: "OpenCode", commands: ["opencode"], versionArgs: ["--version"] },
  { id: "cursor-agent", name: "Cursor Agent", commands: ["cursor-agent"], versionArgs: ["--version"] },
  { id: "aider", name: "Aider", commands: ["aider"], versionArgs: ["--version"] },
  { id: "kimi", name: "Kimi CLI", commands: ["kimi"], versionArgs: ["--version"] },
  { id: "grok", name: "Grok CLI", commands: ["grok"], versionArgs: ["--version"] },
  { id: "hermes", name: "Hermes Agent", commands: ["hermes"], versionArgs: ["--version"] },
];

/** 支持真实调用的 agent；与 invoke.ts 的调用定义保持一致。 */
export const INVOKABLE_AGENT_IDS: readonly string[] = [
  "dsh",
  "claude",
  "antigravity",
  "doubao",
];

/** 已知的桌面客户端；只展示，不提供 CLI 调用方式。 */
export const DESKTOP_APPS: readonly DesktopAppDefinition[] = [
  {
    id: "gemini-desktop",
    name: "Gemini 桌面版",
    windowsApp: { displayName: "Gemini" },
    windowsPaths: ["%LOCALAPPDATA%\\Google\\Gemini\\Gemini.exe"],
  },
];

/** 已知的本地模型服务。 */
export const LOCAL_SERVICES: readonly LocalServiceDefinition[] = [
  {
    id: "ollama",
    name: "Ollama",
    endpoint: "http://127.0.0.1:11434",
    flavor: "ollama",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    endpoint: "http://127.0.0.1:1234",
    flavor: "openai",
  },
  {
    id: "openai-8000",
    name: "OpenAI 兼容服务（8000）",
    endpoint: "http://127.0.0.1:8000",
    flavor: "openai",
  },
];

/**
 * 扫描本机可用 agent。
 *
 * @param options 是否探测服务、超时、环境变量与注入的 fetch。
 * @returns 结构化扫描结果。
 */
export async function scan(options: ScanOptions = {}): Promise<AgentScanResult> {
  const timeoutMs = options.timeoutMs ?? 2_000;
  const platform = options.platform ?? process.platform;
  const detectionOptions: DetectCliAgentsOptions = {
    timeoutMs,
    platform,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.runVersion === undefined ? {} : { runVersion: options.runVersion }),
  };

  const [agents, apps, services] = await Promise.all([
    detectCliAgents(detectionOptions),
    detectDesktopApps({
      timeoutMs,
      platform,
      ...(options.env === undefined ? {} : { env: options.env }),
    }),
    options.includeServices === false
      ? Promise.resolve([])
      : detectLocalServices({
          timeoutMs: Math.min(timeoutMs, 1_500),
          ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        }),
  ]);

  return {
    schemaVersion: 1,
    scannedAt: new Date().toISOString(),
    platform,
    items: [...agents, ...apps, ...services],
  };
}

/**
 * 把检测结果排成终端可读的清单。
 *
 * @param result 至少包含扫描时间与条目。
 * @returns 终端文本。
 */
export function formatScanReport(
  result: Pick<AgentScanResult, "scannedAt" | "items">,
): string {
  const callable = result.items.filter(
    (item) => item.kind !== "app" && connectionStatus(item) === "ok",
  );
  const failed = result.items.filter(
    (item) =>
      item.kind !== "app" &&
      item.available === true &&
      connectionStatus(item) === "failed",
  );
  const desktopAvailable = result.items.filter(
    (item) => item.kind === "app" && item.available === true,
  );
  const cli = result.items.filter((item) => item.kind === "cli");
  const apps = result.items.filter((item) => item.kind === "app");
  const services = result.items.filter((item) => item.kind === "service");
  const summaryParts = [`检测到 ${callable.length} 个可调用 agent`];

  if (failed.length > 0) {
    summaryParts.push(`${failed.length} 个已安装但连接失败`);
  }

  if (desktopAvailable.length > 0) {
    summaryParts.push(`另有 ${desktopAvailable.length} 个仅桌面客户端`);
  }

  const lines = [
    `${summaryParts.join("，")}（${new Date(result.scannedAt).toLocaleString("zh-CN")}）。`,
    "",
    "CLI 智能体：",
    ...cli.map((item) => {
      if (item.available !== true) {
        return `  [未安装] ${item.name}（${(item.commands ?? []).join(" / ")}）`;
      }

      const label = connectionStatus(item) === "failed" ? "[已安装]" : "[可用]";
      const methods =
        Array.isArray(item.methods) && item.methods.length > 0
          ? `\n    调用方式：${item.methods.join("、")}`
          : "";
      return `  ${label} ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path}）${methods}${formatConnection(item)}`;
    }),
    ...(apps.length === 0
      ? []
      : [
          "桌面客户端：",
          ...apps.map((item) => {
            if (item.available !== true) {
              return `  [未安装] ${item.name}`;
            }

            return `  [仅桌面] ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path}；不可通过 CLI 调用）${formatConnection(item)}`;
          }),
        ]),
    "本地模型服务：",
    ...services.map((item) => {
      if (item.available !== true) {
        const connection =
          formatConnection(item) ||
          (item.error === undefined ? "" : `\n    连接失败：${item.error}`);
        return `  [不可用] ${item.name}（${item.endpoint}）${connection}`;
      }

      const models = Array.isArray(item.models) && item.models.length > 0
        ? `；模型：${item.models.join("、")}`
        : "";
      const methods =
        Array.isArray(item.methods) && item.methods.length > 0
          ? `\n    调用方法：${item.methods.join("、")}`
          : "";
      return `  [可用] ${item.name}${item.version ? ` ${item.version}` : ""}（${item.endpoint}${models}）${methods}${formatConnection(item)}`;
    }),
  ];

  return lines.join("\n");
}

/** 取连接状态；旧数据没有 connection 时按 available 推断。 */
function connectionStatus(item: AgentScanItem): string {
  if (
    item.connection !== undefined &&
    typeof item.connection.status === "string"
  ) {
    return item.connection.status;
  }

  return item.available === true ? "ok" : "failed";
}

/** 格式化连接状态、报错与可能原因。 */
function formatConnection(item: AgentScanItem): string {
  const connection = item.connection;

  if (connection === undefined) {
    return "";
  }

  if (connection.status === "ok") {
    return "\n    连接：正常";
  }

  if (connection.status === "skipped") {
    return connection.reason === undefined
      ? ""
      : `\n    连接：跳过（${connection.reason}）`;
  }

  const error = connection.error === undefined ? "" : `：${connection.error}`;
  const hints =
    Array.isArray(connection.hints) && connection.hints.length > 0
      ? `\n    可能原因：${connection.hints.map((hint) => `\n      - ${hint}`).join("")}`
      : "";

  return `\n    连接失败${error}${hints}`;
}

/**
 * 检测 CLI 智能体。
 *
 * 只做 PATH 查找和 `--version` 读取，不启动交互式会话。
 */
export async function detectCliAgents(
  options: DetectCliAgentsOptions = {},
): Promise<AgentScanItem[]> {
  const agents = options.agents ?? CLI_AGENTS;
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? 2_000;
  const runVersion = options.runVersion ?? runVersionCommand;
  const resolveCommand = options.resolveCommand ?? resolveCommandPath;
  const platform = options.platform ?? process.platform;

  return Promise.all(
    agents.map(async (agent) => {
      const commandPath = await resolveCommand(agent, { env, platform, timeoutMs });

      if (commandPath === undefined) {
        return {
          id: agent.id,
          name: agent.name,
          kind: "cli",
          available: false,
          invokable: false,
          commands: agent.commands,
          connection: { status: "skipped", reason: "未安装" },
        };
      }

      const probeArgs = agent.connectionArgs ?? agent.versionArgs;
      let version: string | undefined;
      let error: string | undefined;
      let connection: AgentConnectionInfo;

      if (probeArgs !== undefined) {
        try {
          const output = await runVersion(commandPath, probeArgs, timeoutMs, platform);

          if (agent.versionArgs !== undefined) {
            version = output;
          }

          connection = { status: "ok" };
        } catch (failure) {
          error = messageOf(failure);
          connection = {
            status: "failed",
            error,
            hints: buildCliConnectionHints(agent, failure),
          };
        }
      } else {
        connection = { status: "skipped", reason: "没有可用的连接测试命令" };
      }

      if (version === undefined && agent.windowsApp !== undefined) {
        // 没有 CLI 版本参数时，用卸载注册表里的 DisplayVersion。
        const info = await findWindowsAppInfo(agent.windowsApp.displayName, timeoutMs);
        version = info?.version;
      }

      return {
        id: agent.id,
        name: agent.name,
        kind: "cli",
        available: true,
        command: agent.commands[0],
        path: commandPath,
        invokable: INVOKABLE_AGENT_IDS.includes(agent.id),
        ...(version === undefined ? {} : { version }),
        ...(agent.methods === undefined ? {} : { methods: agent.methods }),
        ...(error === undefined ? {} : { error }),
        connection,
      };
    }),
  );
}

/**
 * 检测已知的桌面客户端。
 *
 * 只确认安装路径与版本，不启动 GUI；桌面客户端没有 CLI 调用方式。
 */
export async function detectDesktopApps(
  options: DetectDesktopAppsOptions = {},
): Promise<AgentScanItem[]> {
  const apps = options.apps ?? DESKTOP_APPS;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? 2_000;

  return Promise.all(
    apps.map(async (app) => {
      const appPath = resolveKnownWindowsPath(app, { env, platform });

      if (appPath === undefined) {
        return {
          id: app.id,
          name: app.name,
          kind: "app",
          available: false,
          connection: { status: "skipped", reason: "未安装" },
        };
      }

      let version: string | undefined;

      if (app.windowsApp !== undefined) {
        const info = await findWindowsAppInfo(app.windowsApp.displayName, timeoutMs);
        version = info?.version;
      }

      return {
        id: app.id,
        name: app.name,
        kind: "app",
        available: true,
        path: appPath,
        ...(version === undefined ? {} : { version }),
        connection: {
          status: "skipped",
          reason: "仅桌面客户端，没有 CLI 或本地 API 入口",
        },
      };
    }),
  );
}

/**
 * 探测本地模型服务。
 *
 * 先确认服务可用，再探测各 API 路由；HTTP 调用全部带超时。
 * 服务没开时返回 available:false，不抛异常。
 */
export async function detectLocalServices(
  options: DetectLocalServicesOptions = {},
): Promise<AgentScanItem[]> {
  const services = options.services ?? LOCAL_SERVICES;
  const timeoutMs = options.timeoutMs ?? 1_500;
  const fetchImpl = options.fetchImpl ?? fetch;

  return Promise.all(
    services.map((service) => probeService(service, timeoutMs, fetchImpl)),
  );
}

/**
 * 在 PATH 中查找命令。
 *
 * Windows 会按 PATHEXT 依次尝试 .COM/.EXE/.BAT/.CMD，兼容 npm 生成的 .cmd 包装。
 *
 * @param commands 候选命令名。
 * @param options 环境变量与平台。
 * @returns 找到的命令路径。
 */
export function findCommand(
  commands: readonly string[],
  options: PathOptions = {},
): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;

  for (const command of commands) {
    const found = findExecutable(command, { env, platform });

    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

/**
 * 在 PATH 中查找单个可执行文件。
 *
 * @param command 命令名。
 * @param options 环境变量与平台。
 * @returns 找到的命令路径。
 */
export function findExecutable(
  command: string,
  options: PathOptions = {},
): string | undefined {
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

/**
 * 解析命令路径。
 *
 * 先走 PATH；Windows 上 PATH 找不到时，再根据卸载注册表里的安装目录
 * 找 `bin/<命令>.cmd`，覆盖安装器没有写入 PATH 的应用（如 TRAE CN）。
 */
async function resolveCommandPath(
  agent: CliAgentDefinition,
  options: PathOptions & { readonly timeoutMs: number },
): Promise<string | undefined> {
  const fromPath = findCommand(agent.commands, options);

  if (fromPath !== undefined) {
    return fromPath;
  }

  if (options.platform !== "win32") {
    return undefined;
  }

  const fromKnownPath = resolveKnownWindowsPath(agent, options);

  if (fromKnownPath !== undefined) {
    return fromKnownPath;
  }

  if (agent.windowsApp === undefined) {
    return undefined;
  }

  const info = await findWindowsAppInfo(agent.windowsApp.displayName, options.timeoutMs);
  const installDir = info?.installLocation;

  if (installDir === undefined) {
    return undefined;
  }

  for (const command of agent.commands) {
    for (const extension of [".cmd", ".exe"]) {
      const candidate = path.join(installDir, "bin", `${command}${extension}`);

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
export function resolveKnownWindowsPath(
  agent: { readonly windowsPaths?: readonly string[] },
  options: PathOptions = {},
): string | undefined {
  if (options.platform !== "win32" || agent.windowsPaths === undefined) {
    return undefined;
  }

  const env = options.env ?? process.env;

  for (const template of agent.windowsPaths) {
    const expanded = template.replace(
      /%([^%]+)%/gu,
      (_match: string, name: string) => env[name] ?? `%${name}%`,
    );
    const candidate = path.resolve(expanded);

    try {
      if (statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // 不存在或没权限，继续找下一个候选。
    }
  }

  return undefined;
}

/** 从 Windows 卸载注册表读取安装目录与版本。 */
async function findWindowsAppInfo(
  displayName: string,
  timeoutMs: number,
): Promise<WindowsAppInfo | undefined> {
  const roots = [
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  ];

  const regExe = `${process.env["SystemRoot"]?.trim() || "C:\\Windows"}\\System32\\reg.exe`;

  for (const root of roots) {
    try {
      const { stdout } = await execFileAsync(
        regExe,
        ["query", root, "/s", "/f", displayName, "/d"],
        {
          timeout: Math.max(timeoutMs, 3_000),
          windowsHide: true,
          encoding: "utf8",
          maxBuffer: 4 * 1024 * 1024,
        },
      );

      // `/f ... /d` 只返回命中的值，DisplayVersion 往往不在结果里；
      // 先定位键路径，再完整查询一次。
      for (const keyPath of findMatchingKeys(stdout, displayName)) {
        try {
          const { stdout: full } = await execFileAsync(regExe, ["query", keyPath], {
            timeout: Math.max(timeoutMs, 3_000),
            windowsHide: true,
            encoding: "utf8",
            maxBuffer: 1024 * 1024,
          });
          const info = parseAppInfo(full, displayName);

          if (info !== undefined) {
            return info;
          }
        } catch {
          // 键可能刚被删除，继续查下一个候选。
        }
      }

      const fallback = parseAppInfo(stdout, displayName);

      if (fallback !== undefined) {
        return fallback;
      }
    } catch {
      // 没有匹配项或注册表不可读，继续查下一个根键。
    }
  }

  return undefined;
}

/** 从 `reg query` 搜索结果里提取 DisplayName 匹配的键路径。 */
function findMatchingKeys(output: unknown, displayName: string): string[] {
  const keys: string[] = [];
  let currentKey: string | undefined;
  let matched = false;

  for (const line of String(output).split(/\r?\n/u)) {
    const keyLine = line.match(/^(HKEY_[^\r\n]+?)\s*$/u);

    if (keyLine !== null) {
      if (currentKey !== undefined && matched) {
        keys.push(currentKey);
      }

      currentKey = keyLine[1].trim();
      matched = false;
      continue;
    }

    const display = line.match(/^\s*DisplayName\s+REG_SZ\s+(.+?)\s*$/iu);

    if (display !== null && matchesDisplayName(display[1].trim(), displayName)) {
      matched = true;
    }
  }

  if (currentKey !== undefined && matched) {
    keys.push(currentKey);
  }

  return keys;
}

/** 判断 DisplayName 是否属于目标应用。 */
function matchesDisplayName(label: string, displayName: string): boolean {
  return (
    label === displayName ||
    label.startsWith(`${displayName} (`) ||
    label.startsWith(`${displayName} `)
  );
}

/** 从 `reg query` 输出中解析匹配应用的安装目录与版本。 */
function parseAppInfo(output: unknown, displayName: string): WindowsAppInfo | undefined {
  for (const block of String(output).split(/\r?\n\r?\n/u)) {
    const display = block.match(/^\s*DisplayName\s+REG_SZ\s+(.+?)\s*$/imu);

    if (display === null) {
      continue;
    }

    const label = display[1].trim();

    if (!matchesDisplayName(label, displayName)) {
      continue;
    }

    const location = block.match(/^\s*InstallLocation\s+REG_SZ\s+(.+?)\s*$/imu);
    const version = block.match(/^\s*DisplayVersion\s+REG_SZ\s+(.+?)\s*$/imu);
    // 有些安装器的 DisplayName 直接带版本号，如「Antigravity 2.36.0」。
    const embeddedVersion =
      label === displayName ? undefined : label.slice(displayName.length).trim();
    const candidate = version === null ? embeddedVersion : version[1].trim();
    const versionText =
      candidate !== undefined && /\d+\.\d+/u.test(candidate)
        ? candidate.replace(/^\(|\)$/gu, "").trim()
        : undefined;

    return {
      ...(location === null ? {} : { installLocation: location[1].trim() }),
      ...(versionText === undefined ? {} : { version: versionText }),
    };
  }

  return undefined;
}

/** 执行 `--version` 并取第一行非空输出。 */
async function runVersionCommand(
  commandPath: string,
  args: readonly string[],
  timeoutMs: number,
  platform: NodeJS.Platform,
): Promise<string | undefined> {
  const isWindowsScript =
    platform === "win32" && /\.(cmd|bat)$/iu.test(commandPath);

  try {
    const result = isWindowsScript
      ? await execFileAsync(
          process.env["ComSpec"] ?? "cmd.exe",
          ["/d", "/c", commandPath, ...args],
          { timeout: timeoutMs, windowsHide: true, encoding: "utf8", maxBuffer: 1024 * 1024 },
        )
      : await execFileAsync(commandPath, args, {
          timeout: timeoutMs,
          windowsHide: true,
          encoding: "utf8",
          maxBuffer: 1024 * 1024,
        });

    return firstLine(result.stdout) ?? firstLine(result.stderr);
  } catch (error) {
    // 超时或被信号终止一律按失败处理，不能把残留报错行当成版本号。
    if (isRecord(error) && error["killed"] === true) {
      throw error;
    }

    const stdout = isRecord(error) ? error["stdout"] : undefined;
    const stderr = isRecord(error) ? error["stderr"] : undefined;
    const partial = `${String(stdout ?? "")}\n${String(stderr ?? "")}`;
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

/** 探测单个服务。 */
/** 校验本地服务 endpoint 必须为本机回环地址，防止 SSRF。 */
function assertLoopbackEndpoint(endpoint: string): void {
  const parsed = new URL(endpoint);
  const host = parsed.hostname.toLowerCase();
  const isLoopback =
    host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !isLoopback) {
    throw new Error(`只允许探测本机回环服务，拒绝：${endpoint}`);
  }
}

/** 有界读取 HTTP 响应文本（默认上限 1 MiB），防止恶意服务导致 OOM。 */
async function readBoundedText(response: Response, maxBytes = 1024 * 1024): Promise<string> {
  if (response.body === null) {
    return (await response.text()).slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      const remain = maxBytes - total;
      if (remain <= 0) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value.byteLength > remain ? value.subarray(0, remain) : value);
      total += Math.min(value.byteLength, remain);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function probeService(
  service: LocalServiceDefinition,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<AgentScanItem> {
  const base = {
    id: service.id,
    name: service.name,
    kind: "service",
    endpoint: service.endpoint,
  } as const;

  try {
    assertLoopbackEndpoint(service.endpoint);
    if (service.flavor === "ollama") {
      const [versionResult, tagsResult] = await Promise.allSettled([
        fetchJson(`${service.endpoint}/api/version`, timeoutMs, fetchImpl),
        fetchJson(`${service.endpoint}/api/tags`, timeoutMs, fetchImpl),
      ]);

      if (versionResult.status === "rejected" && tagsResult.status === "rejected") {
        throw tagsResult.reason;
      }

      const version =
        versionResult.status === "fulfilled" &&
        isRecord(versionResult.value) &&
        typeof versionResult.value["version"] === "string"
          ? versionResult.value["version"]
          : undefined;
      const tagsValue = tagsResult.status === "fulfilled" && isRecord(tagsResult.value)
        ? tagsResult.value["models"]
        : undefined;
      const rawModels: unknown[] = Array.isArray(tagsValue) ? tagsValue : [];
      const models = rawModels
        .map((model) => (isRecord(model) ? model["name"] ?? model["model"] : undefined))
        .filter((name): name is string => typeof name === "string");
      const methods = await probeRoutes(service.endpoint, OLLAMA_ROUTES, timeoutMs, fetchImpl);

      return {
        ...base,
        available: true,
        ...(version === undefined ? {} : { version }),
        models,
        methods,
        connection: { status: "ok" },
      };
    }

    const payload: unknown = await fetchJson(`${service.endpoint}/v1/models`, timeoutMs, fetchImpl);

    if (!isRecord(payload) || !Array.isArray(payload["data"])) {
      throw new Error("响应不是有效的 /v1/models 列表");
    }

    const rawModels: unknown[] = payload["data"];
    const models = rawModels
      .map((model) => (isRecord(model) ? model["id"] : undefined))
      .filter((id): id is string => typeof id === "string");
    const methods = await probeRoutes(service.endpoint, OPENAI_ROUTES, timeoutMs, fetchImpl);

    return { ...base, available: true, models, methods, connection: { status: "ok" } };
  } catch (error) {
    const errorText = messageOf(error);
    return {
      ...base,
      available: false,
      error: errorText,
      connection: {
        status: "failed",
        error: errorText,
        hints: buildServiceConnectionHints(errorText),
      },
    };
  }
}

/** 根据命令执行失败信息给出可能原因。 */
function buildCliConnectionHints(
  agent: CliAgentDefinition,
  error: unknown,
): string[] {
  const message = messageOf(error).toLowerCase();
  const hints: string[] = [];

  if (message.includes("eacces") || message.includes("permission")) {
    hints.push("命令没有执行权限");
  }

  if (message.includes("enoent")) {
    hints.push("命令或依赖文件缺失，安装可能不完整");
  }

  if (message.includes("timed out") || message.includes("timeout")) {
    hints.push("命令启动超时，可能卡在登录或初始化");
  }

  if (agent.id === "antigravity") {
    hints.push("需要确认 Antigravity 已登录且 agentapi 可用");
  }

  if (hints.length === 0) {
    hints.push("可能是权限、依赖缺失或安装损坏，尝试在终端手动执行该命令");
  }

  return hints.slice(0, 3);
}

/** 根据服务错误信息给出可能原因。 */
function buildServiceConnectionHints(error: string): string[] {
  const message = error.toLowerCase();
  const hints: string[] = [];

  if (message.includes("econnrefused") || message.includes("fetch failed")) {
    hints.push("服务没有启动，或端口没有监听");
  }

  if (message.includes("timeout") || message.includes("aborted")) {
    hints.push("端口被防火墙拦截，或服务响应超时");
  }

  if (
    message.includes("401") ||
    message.includes("403") ||
    message.includes("unauthorized")
  ) {
    hints.push("服务需要鉴权，检查 API Key");
  }

  if (message.includes("enotfound")) {
    hints.push("地址解析失败，检查 endpoint 配置");
  }

  if (hints.length === 0) {
    hints.push("检查服务是否启动、端口是否正确");
  }

  return hints.slice(0, 3);
}

/** 并发探测一组路由，返回可用的「方法 路径」。 */
async function probeRoutes(
  endpoint: string,
  routes: readonly ServiceRoute[],
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<string[]> {
  const results = await Promise.all(
    routes.map(async (route) => {
      const supported = await probeRoute(endpoint, route, timeoutMs, fetchImpl);
      return supported ? `${route.method} ${route.path}` : undefined;
    }),
  );

  return results.filter((item): item is string => typeof item === "string");
}

/**
 * 探测单个路由是否存在。
 *
 * 探测请求故意使用无效模型名，避免真正加载模型。
 */
async function probeRoute(
  endpoint: string,
  route: ServiceRoute,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  try {
    const headers: Record<string, string> = { accept: "application/json" };

    if (route.body !== undefined) {
      headers["content-type"] = "application/json";
    }

    const response = await fetchImpl(`${endpoint}${route.path}`, {
      method: route.method,
      headers,
      redirect: "error",
      ...(route.body === undefined ? {} : { body: JSON.stringify(route.body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await readBoundedText(response);

    return looksLikeSupportedRoute(response.status, text);
  } catch {
    return false;
  }
}

/**
 * 判断响应是否说明路由存在。
 *
 * 路由存在时，服务会因无效模型返回业务错误（通常是 4xx JSON）；
 * 路由不存在时，多半是框架的 404 文本页或方法不允许。
 */
function looksLikeSupportedRoute(status: number, text: string): boolean {
  if (status >= 200 && status < 300) {
    return true;
  }

  if (
    /404 page not found|cannot (get|post)|method not allowed|not implemented|does not support|not supported|unsupported/iu.test(
      text,
    )
  ) {
    return false;
  }

  try {
    const payload: unknown = JSON.parse(text);
    const serialized = JSON.stringify(payload);
    return /model|messages|prompt|input|embed|required|invalid/iu.test(serialized);
  } catch {
    return false;
  }
}

/** 读取 JSON；非 2xx 视为失败。 */
async function fetchJson(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const text = await readBoundedText(response);
  return JSON.parse(text);
}

function firstLine(text: unknown): string | undefined {
  const line = String(text ?? "")
    .split(/\r?\n/u)
    .map((part) => part.trim())
    .find(Boolean);

  return line === undefined ? undefined : line.slice(0, 160);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
