/**
 * 通过 agent-desktop CLI 执行桌面工具。
 *
 * 每次调用起一个短命子进程，读取一个 JSON envelope 后结束；
 * Kotana 进程内不加载原生库、不直接操作 UI。
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type {
  DesktopToolCall,
  DesktopToolDefinition,
  DesktopToolExecutor,
  DesktopToolResult,
} from "../../ports/desktop-tool-executor.js";
import {
  DESKTOP_TOOL_CATALOG,
  findDesktopTool,
} from "./desktop-tool-catalog.js";
import { parseDesktopEnvelope } from "./desktop-result.js";
import { prepareDesktopStateDir } from "./desktop-state-dir.js";

const execFileAsync = promisify(execFile);

/** 默认单次调用超时；snapshot 等观察类命令在慢应用上可能更久。 */
const DEFAULT_TIMEOUT_MS = 45_000;

/** agent-desktop 子进程的 stdout 上限。 */
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;

/** 构造 CLI 执行器的选项。 */
export interface AgentDesktopCliExecutorOptions {
  /** agent-desktop 原生可执行文件绝对路径。 */
  readonly exePath: string;
  /** agent-desktop 的状态目录；会作为 AGENT_DESKTOP_HOME 传给子进程。 */
  readonly stateDir: string;
  /** 单次调用基础超时，默认 45 秒。 */
  readonly timeoutMs?: number;
  /** 测试注入：返回子进程 stdout。 */
  readonly run?: (
    args: readonly string[],
    input: string | undefined,
    signal: AbortSignal | undefined,
  ) => Promise<string>;
  /** 测试注入：替换状态目录准备逻辑。 */
  readonly prepareStateDir?: (dir: string) => Promise<void>;
}

/** 命令行参数构建结果。 */
export interface AgentDesktopCommand {
  /** 传给可执行文件的参数。 */
  readonly args: readonly string[];
  /** 需要写入 stdin 的文本；没有时为空。 */
  readonly input?: string;
}

/** 白名单工具到 CLI 子命令与位置参数的映射。 */
const COMMAND_MAP: Readonly<
  Record<
    string,
    { readonly command: readonly string[]; readonly positional: readonly string[] }
  >
> = {
  desktop_list_windows: { command: ["list-windows"], positional: [] },
  desktop_snapshot: { command: ["snapshot"], positional: [] },
  desktop_find: { command: ["find"], positional: [] },
  desktop_get: { command: ["get"], positional: ["ref_id"] },
  desktop_click: { command: ["click"], positional: ["ref_id"] },
  desktop_set_value: { command: ["set-value"], positional: ["ref_id"] },
  desktop_press: { command: ["press"], positional: ["combo"] },
  desktop_wait: { command: ["wait"], positional: ["ms"] },
  desktop_screenshot: { command: ["screenshot"], positional: ["output_path"] },
};

/** 永远不向 CLI 传递的危险参数。 */
const BLOCKED_ARGUMENTS = new Set(["force"]);

/**
 * agent-desktop CLI 执行器。
 *
 * listTools 返回静态白名单；call 负责把 MCP 风格的 snake_case 参数
 * 转成 CLI 的 kebab-case 参数。
 */
export class AgentDesktopCliExecutor implements DesktopToolExecutor {
  private readonly exePath: string;
  private readonly stateDir: string;
  private readonly timeoutMs: number;
  private readonly injectedRun: AgentDesktopCliExecutorOptions["run"];
  private readonly prepareStateDir: (dir: string) => Promise<void>;
  private stateDirReady: Promise<void> | undefined;

  constructor(options: AgentDesktopCliExecutorOptions) {
    this.exePath = options.exePath;
    this.stateDir = options.stateDir;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.injectedRun = options.run;
    this.prepareStateDir = options.prepareStateDir ?? prepareDesktopStateDir;
  }

  /** 返回白名单工具，CLI 与 MCP 对外暴露同一套定义。 */
  async listTools(): Promise<readonly DesktopToolDefinition[]> {
    if (!existsSync(this.exePath)) {
      throw new Error(
        `未找到 agent-desktop 可执行文件：${this.exePath}。请确认仓库/安装包内的 tools/agent-desktop 完整，或用 KOTANA_AGENT_DESKTOP_EXE 指定路径。`,
      );
    }

    return DESKTOP_TOOL_CATALOG;
  }

  /** 执行一次桌面工具调用。 */
  async call(
    input: DesktopToolCall,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<DesktopToolResult> {
    const startedAt = Date.now();

    if (options.signal?.aborted === true) {
      return cancelled(input.name, startedAt);
    }

    // 真实调用前先确认内置二进制存在；测试注入 run 时跳过，避免依赖真实文件。
    if (this.injectedRun === undefined && !existsSync(this.exePath)) {
      return {
        ok: false,
        tool: input.name,
        text: "",
        error: {
          code: "EXECUTABLE_NOT_FOUND",
          message: `未找到 agent-desktop 可执行文件：${this.exePath}。请确认仓库/安装包内的 tools/agent-desktop 完整，或用 KOTANA_AGENT_DESKTOP_EXE 指定路径。`,
        },
        durationMs: Date.now() - startedAt,
      };
    }

    if (findDesktopTool(input.name) === undefined) {
      return {
        ok: false,
        tool: input.name,
        text: "",
        error: {
          code: "TOOL_NOT_ALLOWED",
          message: `不在桌面工具白名单内：${input.name}`,
        },
        durationMs: Date.now() - startedAt,
      };
    }

    const command = buildAgentDesktopCommand(input);
    const timeoutMs = resolveTimeoutMs(this.timeoutMs, input);

    try {
      await this.ensureStateDir();
      const stdout =
        this.injectedRun === undefined
          ? await this.runTool(command.args, command.input, timeoutMs, options.signal)
          : await this.injectedRun(command.args, command.input, options.signal);

      return parseDesktopEnvelope(stdout, input.name, { startedAt });
    } catch (error) {
      if (isAbortError(error)) {
        return cancelled(input.name, startedAt);
      }

      // agent-desktop 在业务失败时也会输出 envelope；优先解析它。
      const stdout = readErrorStdout(error);

      if (stdout !== undefined) {
        const parsed = parseDesktopEnvelope(stdout, input.name, { startedAt });

        if (parsed.error?.code !== "INVALID_OUTPUT") {
          return parsed;
        }
      }

      return {
        ok: false,
        tool: input.name,
        text: "",
        error: {
          code: "TOOL_FAILED",
          message: error instanceof Error ? error.message : String(error),
        },
        durationMs: Date.now() - startedAt,
      };
    }
  }

  /** 准备 agent-desktop 状态目录；Windows 下收紧 DACL。 */
  private ensureStateDir(): Promise<void> {
    this.stateDirReady ??= this.prepareStateDir(this.stateDir);
    return this.stateDirReady;
  }

  /** 启动 CLI 子进程。 */
  private async runTool(
    args: readonly string[],
    input: string | undefined,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const { stdout } = await execFileAsync(this.exePath, [...args], {
      timeout: timeoutMs,
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: MAX_STDOUT_BYTES,
      env: { ...process.env, AGENT_DESKTOP_HOME: this.stateDir },
      ...(input === undefined ? {} : { input }),
      ...(signal === undefined ? {} : { signal }),
    });

    return stdout;
  }
}

/**
 * 把一次工具调用转换成 agent-desktop 命令行参数。
 *
 * 位置参数按命令定义提取；其余参数 snake_case → --kebab-case。
 * 布尔值 true 只传开关，false 省略；数组重复传同一个开关。
 */
export function buildAgentDesktopCommand(
  call: DesktopToolCall,
): AgentDesktopCommand {
  const mapping = COMMAND_MAP[call.name];

  if (mapping === undefined) {
    throw new Error(`不支持的桌面工具：${call.name}`);
  }

  const args: string[] = [...mapping.command];
  const positionalValues: string[] = [];
  let input: string | undefined;

  for (const key of mapping.positional) {
    const value = call.arguments[key];

    if (typeof value === "number") {
      positionalValues.push(String(value));
      continue;
    }

    if (typeof value === "string" && value !== "") {
      positionalValues.push(value);
    }
  }

  // set-value 的文本走 stdin，避免长文本和敏感内容出现在进程参数中。
  if (
    call.name === "desktop_set_value" &&
    typeof call.arguments["value"] === "string"
  ) {
    args.push("--stdin");
    input = call.arguments["value"];
  }

  for (const [key, value] of Object.entries(call.arguments)) {
    if (
      key === "value" ||
      mapping.positional.includes(key) ||
      BLOCKED_ARGUMENTS.has(key) ||
      value === undefined ||
      value === null
    ) {
      continue;
    }

    const flag = `--${key.replaceAll("_", "-")}`;

    if (typeof value === "boolean") {
      if (value) {
        args.push(flag);
      }

      continue;
    }

    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string" || typeof item === "number") {
          args.push(flag, String(item));
        }
      }

      continue;
    }

    if (typeof value === "string" || typeof value === "number") {
      args.push(flag, String(value));
    }
  }

  args.push(...positionalValues);

  return {
    args,
    ...(input === undefined ? {} : { input }),
  };
}

/** 根据工具参数延长超时，保证 wait --timeout 等场景不会被外层提前杀掉。 */
function resolveTimeoutMs(baseTimeoutMs: number, call: DesktopToolCall): number {
  const requested = call.arguments["timeout_ms"] ?? call.arguments["timeout"];
  const extra =
    typeof requested === "number" && Number.isFinite(requested) && requested > 0
      ? requested + 5_000
      : 0;

  return Math.max(baseTimeoutMs, extra);
}

/** 取消结果。 */
function cancelled(tool: string, startedAt: number): DesktopToolResult {
  return {
    ok: false,
    tool,
    text: "",
    error: { code: "CANCELLED", message: "桌面工具调用已取消" },
    durationMs: Date.now() - startedAt,
  };
}

/** 从 execFile 错误中取出 stdout。 */
function readErrorStdout(error: unknown): string | undefined {
  if (!isRecord(error) || typeof error["stdout"] !== "string") {
    return undefined;
  }

  const stdout = error["stdout"].trim();
  return stdout.startsWith("{") ? stdout : undefined;
}

/** 判断异常是否表示取消。 */
function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || /aborted|cancel/iu.test(error.message))
  );
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
