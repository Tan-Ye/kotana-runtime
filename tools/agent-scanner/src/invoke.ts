import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { findCommand, resolveKnownWindowsPath } from "./scan.ts";

/** 默认测试文本：只要求回一个词，尽量少消耗额度。 */
export const DEFAULT_INVOKE_TEXT = "回复 ok";

/** 默认真实调用超时：120 秒。 */
export const DEFAULT_INVOKE_TIMEOUT_MS = 120_000;

/** 输出解析函数。 */
export type ParseOutput = (stdout: string) => string;

/** 一个 agent 的真实调用定义。 */
export interface InvokeSpec {
  readonly name: string;
  readonly commands: readonly string[];
  readonly args: readonly string[];
  /** 提示词是否通过 stdin 传入。 */
  readonly stdin?: boolean;
  /** 提示词是否作为最后一个参数传入。 */
  readonly promptAsArg?: boolean;
  /** PATH 找不到时的已知 Windows 安装路径。 */
  readonly windowsPaths?: readonly string[];
  /** 从原始输出中提取文本。 */
  readonly parse: ParseOutput;
}

/** 一次真实调用的结构化结果。 */
export interface AgentInvokeResult {
  readonly schemaVersion: 1;
  readonly invokedAt: string;
  readonly id: string;
  readonly name: string;
  /** 调用是否成功；agent 的业务失败也用 false 表达，不抛异常。 */
  readonly ok: boolean;
  readonly command: string;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly text: string;
  readonly error?: string;
  /** 失败时的可能原因。 */
  readonly hints?: readonly string[];
}

/** invokeAgent 的选项。 */
export interface InvokeOptions {
  /** 发送的文本。 */
  readonly text?: string;
  /** 超时，默认 120 秒。 */
  readonly timeoutMs?: number;
  /** 用于 PATH / PATHEXT。 */
  readonly env?: NodeJS.ProcessEnv;
  /** 目标平台，测试可注入。 */
  readonly platform?: NodeJS.Platform;
  /** 测试注入的调用定义。 */
  readonly specs?: Record<string, InvokeSpec | undefined>;
  /** 测试注入的命令路径。 */
  readonly commandPath?: string;
}

/** 一次子进程执行的结果。 */
export interface ProcessResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly spawnError?: string;
  readonly durationMs: number;
}

/** formatInvokeResult 接受的最小结果形状。 */
export interface InvokeResultView {
  readonly ok: boolean;
  readonly name: string;
  readonly durationMs: number;
  readonly text?: string;
  readonly error?: string;
  readonly hints?: readonly string[];
}

/**
 * 支持真实调用的 agent。
 *
 * 只收录有非交互入口的 agent：
 * - dsh：`headless --json -`，任务从 stdin 传入，结果按 NDJSON 事件读取。
 * - Claude Code：`-p` 打印模式，提示词从 stdin 传入。
 * - Antigravity：`agentapi new-conversation <prompt>`，提示词作为参数。
 * - 豆包：`-p -` 单次任务模式，提示词从 stdin 传入，默认输出纯文本。
 *
 * 其余 agent 没有稳定的非交互入口，明确报“不支持真实测试”，不猜测参数。
 */
export const INVOKE_SPECS: Record<string, InvokeSpec> = {
  dsh: {
    name: "dsh (DeepSeek Harness)",
    commands: ["dsh"],
    args: ["headless", "--json", "-"],
    stdin: true,
    parse: parseDshOutput,
  },
  claude: {
    name: "Claude Code",
    commands: ["claude"],
    args: ["-p", "--output-format", "text"],
    stdin: true,
    parse: parsePlainOutput,
  },
  antigravity: {
    name: "Antigravity",
    commands: ["language_server", "antigravity"],
    windowsPaths: [
      "%LOCALAPPDATA%\\Programs\\antigravity\\resources\\bin\\language_server.exe",
    ],
    args: ["agentapi", "new-conversation"],
    promptAsArg: true,
    parse: parsePlainOutput,
  },
  doubao: {
    name: "豆包 (Doubao CLI)",
    commands: ["doubao"],
    args: ["-p", "-"],
    stdin: true,
    parse: parsePlainOutput,
  },
};

/** 不支持的 agent。 */
export class UnsupportedAgentError extends Error {
  readonly code = "UNSUPPORTED_AGENT";

  /** 创建错误。 */
  constructor(id: string) {
    super(`agent ${id} 暂不支持真实调用；当前支持：dsh、claude、antigravity、doubao`);
    this.name = "UnsupportedAgentError";
  }
}

/**
 * 真实调用一次 agent。
 *
 * 这是一次会消耗额度或创建会话的显式动作，只能由调用方在用户确认后触发；
 * 扫描和连接测试不会走到这里。返回值始终是可序列化的结果，调用失败用
 * `ok:false` 表达，不把 agent 的业务失败伪装成工具崩溃。
 *
 * @param id agent id。
 * @param options 文本、超时、环境变量与注入项。
 * @returns 可序列化的调用结果。
 */
export async function invokeAgent(
  id: string,
  options: InvokeOptions = {},
): Promise<AgentInvokeResult> {
  const specs = options.specs ?? INVOKE_SPECS;
  const spec = Object.hasOwn(specs, id) ? specs[id] : undefined;

  if (spec === undefined) {
    throw new UnsupportedAgentError(id);
  }

  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? DEFAULT_INVOKE_TIMEOUT_MS;
  const text = normalizeText(options.text);
  const commandPath =
    options.commandPath ??
    findCommand(spec.commands, { env, platform }) ??
    resolveKnownWindowsPath(spec, { env, platform });
  const invokedAt = new Date().toISOString();

  if (commandPath === undefined) {
    return {
      schemaVersion: 1,
      invokedAt,
      id,
      name: spec.name,
      ok: false,
      command: spec.commands.join(" / "),
      exitCode: null,
      durationMs: 0,
      text: "",
      error: `未找到命令：${spec.commands.join(" / ")}`,
      hints: ["先安装该 agent 并确保命令在 PATH 中", "用 agent-scanner scan 确认检测结果"],
    };
  }

  const args = [...spec.args, ...(spec.promptAsArg === true ? ["--", text] : [])];
  const run = await runProcess(
    commandPath,
    args,
    spec.stdin === true ? text : undefined,
    timeoutMs,
    env,
    platform,
  );
  const output = spec.parse(run.stdout);
  const textOut = output.trim();
  const error = buildInvokeError(run, textOut, timeoutMs);

  return {
    schemaVersion: 1,
    invokedAt,
    id,
    name: spec.name,
    ok: error === undefined,
    command: commandPath,
    exitCode: run.exitCode,
    durationMs: run.durationMs,
    text: textOut.slice(0, 4_000),
    ...(error === undefined
      ? {}
      : { error, hints: buildInvokeHints(id, error, run.timedOut) }),
  };
}

/**
 * 把调用结果排成终端文本。
 *
 * @param result invokeAgent 的返回值。
 * @returns 终端文本。
 */
export function formatInvokeResult(result: InvokeResultView): string {
  const seconds = (result.durationMs / 1_000).toFixed(1);

  if (result.ok === true) {
    const lines = [`${result.name} 调用成功（${seconds} 秒）。`];

    if (result.text) {
      lines.push("", "输出：", result.text);
    }

    return lines.join("\n");
  }

  const lines = [`${result.name} 调用失败：${result.error ?? "未知错误"}`];

  if (Array.isArray(result.hints) && result.hints.length > 0) {
    lines.push("", "可能原因：", ...result.hints.map((hint) => `  - ${hint}`));
  }

  if (result.text) {
    lines.push("", "已产生的输出：", result.text);
  }

  return lines.join("\n");
}

/** 解析 dsh 的 NDJSON 事件流，取最后一个 final 事件的 text。 */
export function parseDshOutput(stdout: string): string {
  let finalText: string | undefined;

  for (const line of String(stdout ?? "").split(/\r?\n/u)) {
    const trimmed = line.trim();

    if (!trimmed.startsWith("{")) {
      continue;
    }

    try {
      const event: unknown = JSON.parse(trimmed);

      if (
        isRecord(event) &&
        event["type"] === "final" &&
        typeof event["text"] === "string"
      ) {
        finalText = event["text"];
      }
    } catch {
      // 非 JSON 行是诊断噪声，忽略。
    }
  }

  return finalText ?? String(stdout ?? "");
}

/** 普通文本输出。 */
export function parsePlainOutput(stdout: string): string {
  return String(stdout ?? "");
}

/** 归一化发送文本；空文本使用默认的短提示。 */
function normalizeText(text: string | undefined): string {
  const trimmed = typeof text === "string" ? text.trim() : "";
  return trimmed === "" ? DEFAULT_INVOKE_TEXT : trimmed;
}

/** 根据进程结果生成失败原因；成功返回 undefined。 */
function buildInvokeError(
  run: ProcessResult,
  textOut: string,
  timeoutMs: number,
): string | undefined {
  if (run.timedOut) {
    return `调用超时（${timeoutMs}ms）`;
  }

  if (run.spawnError !== undefined) {
    return run.spawnError;
  }

  if (run.exitCode !== 0) {
    const detail = run.stderr.trim() || run.stdout.trim().slice(-600);
    return detail || `退出码 ${String(run.exitCode)}`;
  }

  if (textOut === "") {
    return "命令没有输出任何内容";
  }

  return undefined;
}

/** 根据失败信息给出可能原因。 */
function buildInvokeHints(id: string, error: string, timedOut: boolean): string[] {
  const message = String(error).toLowerCase();
  const hints: string[] = [];

  if (timedOut) {
    hints.push("agent 可能卡在登录或网络请求，可调大 --timeout");
  }

  if (/auth|login|api key|unauthorized|401|403|credential/u.test(message)) {
    hints.push(
      id === "doubao"
        ? "需要先运行 doubao login 完成扫码登录"
        : "需要先登录或配置 API Key（dsh 可检查 ~/.dsh/.credentials.yaml）",
    );
  }

  if (/econnrefused|enotfound|fetch failed|network|socket/u.test(message)) {
    hints.push("网络不可达或服务地址错误");
  }

  if (id === "antigravity") {
    hints.push("确认 Antigravity 已登录，且 agentapi 能创建会话");
  }

  if (hints.length === 0) {
    hints.push("在终端手动运行该命令，检查登录、网络与权限");
  }

  return hints.slice(0, 3);
}

/**
 * 执行子进程并收集输出。
 *
 * 提示词走 stdin 或独立参数，不拼进 shell 字符串；cmd 包装只用于固定参数，
 * 避免用户文本被 shell 解释。
 */
function runProcess(
  commandPath: string,
  args: readonly string[],
  stdinText: string | undefined,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let killFallbackTimer: NodeJS.Timeout | undefined;

    const finish = (exitCode: number | null, spawnError?: string): void => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      clearTimeout(killFallbackTimer);
      resolve({
        stdout,
        stderr,
        exitCode,
        timedOut,
        spawnError,
        durationMs: Date.now() - startedAt,
      });
    };

    let child: ChildProcess;

    try {
      child = spawnInvokable(commandPath, args, { env, platform });
    } catch (error) {
      finish(null, messageOf(error));
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // kill 后 close 事件不一定可靠，兜底直接结算；退出时清理避免拖住事件循环。
      killFallbackTimer = setTimeout(() => finish(null), 1_500);
      killFallbackTimer.unref();
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendBounded(stderr, chunk);
    });
    child.on("error", (error) => {
      finish(null, error.message);
    });
    child.on("close", (code) => {
      finish(code);
    });
    child.stdin?.on("error", () => {
      // agent 提前退出时写入会失败，最终以退出码和输出为准。
    });

    if (stdinText !== undefined) {
      child.stdin?.end(stdinText, "utf8");
    } else {
      child.stdin?.end();
    }
  });
}

/** 解析命令并创建子进程；Windows 的 .cmd/.bat 包装需要经过 cmd.exe。 */
function spawnInvokable(
  commandPath: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv; readonly platform: NodeJS.Platform },
): ChildProcess {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isWindowsScript =
    platform === "win32" && /\.(cmd|bat)$/iu.test(commandPath);
  const spawnOptions: SpawnOptions = {
    env,
    windowsHide: true,
    detached: platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
  };

  if (isWindowsScript) {
    const line = [quoteCmdArg(commandPath), ...args.map(quoteCmdArg)].join(" ");
    const comSpec =
      env["ComSpec"]?.trim() ||
      process.env["ComSpec"]?.trim() ||
      `${process.env["SystemRoot"]?.trim() || "C:\\Windows"}\\System32\\cmd.exe`;
    return spawn(comSpec, ["/d", "/s", "/c", line], spawnOptions);
  }

  return spawn(commandPath, [...args], spawnOptions);
}

/** cmd.exe 参数安全转义；拒绝换行与不可安全转义的 shell 元字符，防止命令注入。 */
function quoteCmdArg(value: string): string {
  if (/[\r\n\u0000"%&|<>^!]/u.test(value)) {
    throw new Error("Windows .cmd/.bat 参数包含不安全的 shell 元字符或换行符，已拒绝执行");
  }

  if (value === "") {
    return "\"\"";
  }

  if (!/\s/u.test(value)) {
    return value;
  }

  return `"${value}"`;
}

/** 限制输出内存占用，保留尾部。 */
function appendBounded(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > 1_000_000 ? next.slice(-1_000_000) : next;
}

/** 结束子进程；Windows 下连同子进程树一起结束。 */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) {
    return;
  }

  if (process.platform === "win32") {
    const taskkillExe = `${process.env["SystemRoot"]?.trim() || "C:\\Windows"}\\System32\\taskkill.exe`;
    const killer = spawn(taskkillExe, ["/T", "/F", "/PID", String(child.pid)], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 忽略已退出进程
      }
    });
    return;
  }

  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
