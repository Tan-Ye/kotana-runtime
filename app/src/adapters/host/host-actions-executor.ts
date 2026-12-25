import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type {
  HostAction,
  HostActionExecutor,
  HostActionResult,
} from "../../ports/host-action-executor.js";

const execFileAsync = promisify(execFile);

/** 适配器选项。 */
export interface HostActionsToolExecutorOptions {
  /** host-actions 进程入口；由 Runtime 按部署布局解析后显式传入。 */
  readonly entryPath: string;
  /** 单次动作超时；默认 15 秒。 */
  readonly timeoutMs?: number;
  /** 测试注入：直接返回工具 stdout。 */
  readonly run?: (args: readonly string[], signal?: AbortSignal) => Promise<string>;
}

/**
 * 调用独立 host-actions 工具执行宿主机动作。
 *
 * 每次动作起一次短命子进程，读完 JSON 就结束；Kotana 进程内不启动 GUI。
 */
export class HostActionsToolExecutor implements HostActionExecutor {
  private readonly entryPath: string;
  private readonly timeoutMs: number;
  private readonly injectedRun:
    | ((args: readonly string[], signal?: AbortSignal) => Promise<string>)
    | undefined;

  constructor(options: HostActionsToolExecutorOptions) {
    const entryPath = options.entryPath.trim();

    if (entryPath === "") {
      throw new Error("host-actions entryPath 不能为空");
    }

    const timeoutMs = options.timeoutMs ?? 15_000;

    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error("host-actions timeoutMs 必须是正数");
    }

    this.entryPath = path.resolve(entryPath);
    this.timeoutMs = timeoutMs;
    this.injectedRun = options.run;
  }

  /** 执行一个结构化动作。 */
  async run(
    action: HostAction,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<HostActionResult> {
    const startedAt = Date.now();

    if (options.signal?.aborted === true) {
      return cancelled(action, startedAt);
    }

    // 入口路径是部署契约的一部分。启动子进程前先检查，避免把「工具未随包
    // 部署」误报成一次具体动作失败，也避免无意义地创建子进程。
    if (
      this.injectedRun === undefined &&
      (!existsSync(this.entryPath) || !isRegularFile(this.entryPath))
    ) {
      return {
        schemaVersion: 1,
        ok: false,
        action: action.action,
        target: readTarget(action),
        error: {
          code: "TOOL_NOT_FOUND",
          message: `host-actions 工具入口不存在：${this.entryPath}`,
        },
        durationMs: Date.now() - startedAt,
      };
    }

    const args = [
      this.entryPath,
      "run",
      "--json",
      JSON.stringify(action),
    ];

    try {
      const stdout =
        this.injectedRun === undefined
          ? await this.runTool(args, options.signal)
          : await this.injectedRun(args, options.signal);
      return parseHostActionResult(stdout, action, startedAt);
    } catch (error) {
      if (isAbortError(error)) {
        return cancelled(action, startedAt);
      }

      const nativeCode = toolNativeCode(error);

      return {
        schemaVersion: 1,
        ok: false,
        action: action.action,
        target: readTarget(action),
        error: {
          code: toolErrorCode(error),
          message: toolErrorMessage(error),
          ...(nativeCode === undefined ? {} : { nativeCode }),
        },
        durationMs: Date.now() - startedAt,
      };
    }
  }

  private async runTool(
    args: readonly string[],
    signal: AbortSignal | undefined,
  ): Promise<string> {
    try {
      const { stdout } = await execFileAsync(process.execPath, args, {
        timeout: this.timeoutMs + 5_000,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        ...(signal === undefined ? {} : { signal }),
      });
      return stdout;
    } catch (error) {
      // 取消必须保留原始 AbortError，不能被下面的诊断包装吞掉。
      if (isAbortError(error)) {
        throw error;
      }

      // host-actions 在动作失败时仍把结构化结果写到 stdout；优先用它。
      const stdout =
        typeof error === "object" && error !== null && "stdout" in error
          ? String((error as { stdout?: unknown }).stdout ?? "").trim()
          : "";

      if (stdout.startsWith("{")) {
        return stdout;
      }

      const stderr =
        typeof error === "object" && error !== null && "stderr" in error
          ? String((error as { stderr?: unknown }).stderr ?? "").trim()
          : "";
      const source = error as {
        code?: unknown;
        errno?: unknown;
        stderr?: unknown;
      };
      const wrapped = new Error(
        `host-actions 执行失败：${stderr || (error instanceof Error ? error.message : String(error))}`,
      ) as Error & { code?: unknown; errno?: unknown; stderr?: unknown };
      wrapped.code = source.code;
      wrapped.errno = source.errno;
      wrapped.stderr = stderr;
      throw wrapped;
    }
  }
}

/** 解析工具输出；格式不对时返回结构化失败，而不是抛给调用方。 */
export function parseHostActionResult(
  text: string,
  action: HostAction,
  startedAt = Date.now(),
): HostActionResult {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      schemaVersion: 1,
      ok: false,
      action: action.action,
      target: readTarget(action),
      error: { code: "INVALID_OUTPUT", message: "host-actions 输出不是有效 JSON" },
      durationMs: Date.now() - startedAt,
    };
  }

  if (!isRecord(parsed) || typeof parsed["ok"] !== "boolean") {
    return {
      schemaVersion: 1,
      ok: false,
      action: action.action,
      target: readTarget(action),
      error: { code: "INVALID_OUTPUT", message: "host-actions 输出缺少 ok 字段" },
      durationMs: Date.now() - startedAt,
    };
  }

  const error = readError(parsed["error"]);
  const schemaVersion = parsed["schemaVersion"];

  if (schemaVersion !== undefined && schemaVersion !== 1) {
    return {
      schemaVersion: 1,
      ok: false,
      action: action.action,
      target: readTarget(action),
      error: {
        code: "INVALID_OUTPUT",
        message: "host-actions 输出使用了不受支持的 schemaVersion",
      },
      durationMs: Date.now() - startedAt,
    };
  }

  if (parsed["ok"] === false && error === undefined) {
    return {
      schemaVersion: 1,
      ok: false,
      action: action.action,
      target: readTarget(action),
      error: {
        code: "INVALID_OUTPUT",
        message: "host-actions 失败结果缺少 error 字段",
      },
      durationMs: Date.now() - startedAt,
    };
  }

  return {
    schemaVersion: 1,
    ok: parsed["ok"],
    action: readString(parsed["action"]) ?? action.action,
    target: readString(parsed["target"]) ?? readTarget(action),
    ...readOptionalString(parsed, "program"),
    ...readOptionalString(parsed, "path"),
    ...(typeof parsed["pid"] === "number" ? { pid: parsed["pid"] } : {}),
    ...(typeof parsed["pidAlive"] === "boolean"
      ? { pidAlive: parsed["pidAlive"] }
      : {}),
    ...(error === undefined ? {} : { error }),
    durationMs:
      typeof parsed["durationMs"] === "number"
        ? parsed["durationMs"]
        : Date.now() - startedAt,
  };
}

function cancelled(action: HostAction, startedAt: number): HostActionResult {
  return {
    schemaVersion: 1,
    ok: false,
    action: action.action,
    target: readTarget(action),
    error: { code: "CANCELLED", message: "动作已取消" },
    durationMs: Date.now() - startedAt,
  };
}

/** 判断工具入口是否为普通文件。 */
function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** 把子进程启动错误收敛成 Runtime 可处理的稳定错误码。 */
function toolErrorCode(error: unknown): string {
  if (isNodeError(error, "ETIMEDOUT")) {
    return "TOOL_TIMEOUT";
  }

  if (isNodeError(error, "ENOENT")) {
    return "TOOL_NOT_FOUND";
  }

  if (isNodeError(error, "EACCES") || isNodeError(error, "EPERM")) {
    return "TOOL_PERMISSION_DENIED";
  }

  return "TOOL_FAILED";
}

/** 提取子进程错误中的原生错误码。 */
function toolNativeCode(error: unknown): string | number | undefined {
  if (!isRecord(error)) {
    return undefined;
  }

  const code = error["code"];
  const errno = error["errno"];

  if (typeof code === "string" || typeof code === "number") {
    return code;
  }

  return typeof errno === "number" ? errno : undefined;
}

/** 生成不重复堆栈、且尽量保留 stderr 的工具错误文案。 */
function toolErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const candidate = error as Error & { stderr?: unknown };
    const stderr =
      typeof candidate.stderr === "string" ? candidate.stderr.trim() : "";
    const message = stderr || error.message;

    return message.length <= 1_000 ? message : `${message.slice(0, 1_000)}…`;
  }

  return String(error);
}

function isNodeError(error: unknown, code: string): boolean {
  return isRecord(error) && error["code"] === code;
}

function readTarget(action: HostAction): string {
  return action.action === "browser.open"
    ? (action.target ?? "default")
    : action.target;
}

function readError(value: unknown): HostActionResult["error"] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const code = readString(value["code"]);
  const message = readString(value["message"]);

  if (code === undefined || message === undefined) {
    return undefined;
  }

  return {
    code,
    message,
    ...(typeof value["nativeCode"] === "string" ||
    typeof value["nativeCode"] === "number"
      ? { nativeCode: value["nativeCode"] }
      : {}),
  };
}

function readOptionalString(
  value: Record<string, unknown>,
  key: string,
): Record<string, string> {
  const field = value[key];
  return typeof field === "string" ? { [key]: field } : {};
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || /aborted/iu.test(error.message))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
