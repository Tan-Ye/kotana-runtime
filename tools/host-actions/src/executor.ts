/**
 * 宿主机动作执行器。
 *
 * 只执行结构化的 `app.launch` 与 `browser.open`：前者按目标解析出的
 * 可执行文件启动，后者在指定浏览器或系统默认浏览器里打开 URL。
 * 启动走 CreateProcess / ShellExecute 路径，不经过 shell 拼接。
 */
import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import {
  HostActionValidationError,
  formatActionLabel,
  isImplementedAction,
  validateHttpUrl,
  type HostAction,
} from "./actions.ts";
import {
  TargetResolver,
  listHostTargets,
  type HostTargetDefinition,
  type ResolvedTarget,
  type TargetResolverOptions,
} from "./targets.ts";

const execFileAsync = promisify(execFile);

/** 结构化失败信息。 */
export interface HostActionErrorInfo {
  /** 稳定错误码，例如 TARGET_NOT_FOUND、LAUNCH_FAILED。 */
  readonly code: string;
  readonly message: string;
  /** 原始系统错误码，例如 ENOENT、EACCES。 */
  readonly nativeCode?: string | number;
}

/** 一次宿主机动作的结果。 */
export interface HostActionResult {
  /** JSON 输出协议版本。 */
  readonly schemaVersion: 1;
  readonly ok: boolean;
  /** 动作名称，例如 browser.open。 */
  readonly action: string;
  /** 目标标识，例如 chrome、default。 */
  readonly target: string;
  /** 启动的程序名称。 */
  readonly program?: string;
  /** 实际启动的可执行文件路径；默认浏览器可能没有。 */
  readonly path?: string;
  /** 启动的进程 ID；系统默认浏览器可能没有。 */
  readonly pid?: number;
  /** 启动后短暂检查进程是否仍存在。 */
  readonly pidAlive?: boolean;
  readonly error?: HostActionErrorInfo;
  readonly durationMs: number;
}

/** 启动进程的输入。 */
export interface StartProcessInput {
  readonly executable: string;
  readonly args: readonly string[];
}

/** 启动进程的抽象，测试可注入。 */
export type ProcessStarter = (
  input: StartProcessInput,
) => Promise<{ readonly pid?: number }>;

/** 用系统 ShellExecute 打开 URL 的抽象，测试可注入。 */
export type ShellOpener = (
  url: string,
) => Promise<{ readonly pid?: number }>;

/** 执行器选项。 */
export interface HostActionExecutorOptions {
  readonly platform?: NodeJS.Platform;
  readonly resolver?: Pick<TargetResolver, "resolve" | "findDefinition">;
  readonly targetOptions?: TargetResolverOptions;
  readonly startProcess?: ProcessStarter;
  readonly openWithShell?: ShellOpener;
  readonly isProcessAlive?: (pid: number) => boolean;
  readonly waitMs?: number;
}

/** 宿主机动作执行器。 */
export class HostActionExecutor {
  private readonly platform: NodeJS.Platform;
  private readonly resolver: Pick<TargetResolver, "resolve" | "findDefinition">;
  private readonly startProcess: ProcessStarter;
  private readonly openWithShell: ShellOpener;
  private readonly isProcessAlive: (pid: number) => boolean;
  private readonly waitMs: number;

  constructor(options: HostActionExecutorOptions = {}) {
    const waitMs = options.waitMs ?? 120;
    if (!Number.isFinite(waitMs) || waitMs < 0) {
      throw new HostActionValidationError("waitMs 必须是非负有限数字");
    }

    this.platform = options.platform ?? process.platform;
    this.resolver =
      options.resolver ??
      new TargetResolver({ ...options.targetOptions, platform: this.platform });
    this.startProcess = options.startProcess ?? startExecutable;
    this.openWithShell = options.openWithShell ?? openWithWindowsShell;
    this.isProcessAlive = options.isProcessAlive ?? isProcessAlive;
    this.waitMs = waitMs;
  }

  /** 列出当前执行器认识的目标。 */
  listTargets(): readonly HostTargetDefinition[] {
    return listHostTargets();
  }

  /** 执行一个结构化动作；失败也返回结果，不向调用方抛异常。 */
  async run(action: HostAction): Promise<HostActionResult> {
    const startedAt = Date.now();
    const actionName = formatActionLabel(action);
    const target =
      action.action === "browser.open"
        ? (action.target ?? "default")
        : "target" in action
          ? (action.target ?? action.action)
          : action.action;

    if (!isImplementedAction(action)) {
      return fail(actionName, target, startedAt, {
        code: "UNSUPPORTED_ACTION",
        message: `动作尚未实现：${action.action}`,
      });
    }

    if (this.platform !== "win32") {
      return fail(actionName, target, startedAt, {
        code: "UNSUPPORTED_PLATFORM",
        message: `宿主机动作当前只支持 Windows，当前平台：${this.platform}`,
      });
    }

    try {
      if (action.action === "browser.open") {
        return await this.openBrowser(action, actionName, target, startedAt);
      }

      return await this.launchApp(action, actionName, target, startedAt);
    } catch (error) {
      return fail(actionName, target, startedAt, toErrorInfo(error));
    }
  }

  private async openBrowser(
    action: Extract<HostAction, { action: "browser.open" }>,
    actionName: string,
    target: string,
    startedAt: number,
  ): Promise<HostActionResult> {
    const url =
      action.url === undefined ? undefined : validateHttpUrl(action.url, "url");

    // default 交给系统 URL 处理器；只接受校验通过的 http/https URL。
    if (target === "default") {
      const opened = await this.openWithShell(url ?? "https://about.blank");

      return {
        schemaVersion: 1,
        ok: true,
        action: actionName,
        target,
        program: "系统默认浏览器",
        ...(opened.pid === undefined ? {} : { pid: opened.pid }),
        ...(opened.pid === undefined
          ? {}
          : { pidAlive: await this.checkAlive(opened.pid) }),
        durationMs: Date.now() - startedAt,
      };
    }

    const resolved = await this.resolver.resolve(target);

    if (resolved === undefined) {
      return fail(actionName, target, startedAt, {
        code: "TARGET_NOT_FOUND",
        message: `没有找到 ${target} 的可执行文件；可先确认已安装，或在动作里显式提供 path。`,
      });
    }

    const started = await this.startProcess({
      executable: resolved.path,
      args: url === undefined ? [] : ["--", url],
    });

    return {
      schemaVersion: 1,
      ok: true,
      action: actionName,
      target,
      program: resolved.name,
      path: resolved.path,
      ...(started.pid === undefined ? {} : { pid: started.pid }),
      ...(started.pid === undefined
        ? {}
        : { pidAlive: await this.checkAlive(started.pid) }),
      durationMs: Date.now() - startedAt,
    };
  }

  private async launchApp(
    action: Extract<HostAction, { action: "app.launch" }>,
    actionName: string,
    target: string,
    startedAt: number,
  ): Promise<HostActionResult> {
    const resolved = await this.resolver.resolve(target, action.path);

    if (resolved === undefined) {
      return fail(actionName, target, startedAt, {
        code: "TARGET_NOT_FOUND",
        message: `没有找到 ${target} 的可执行文件；可先确认已安装，或在动作里显式提供 path。`,
      });
    }

    const url =
      action.args?.url === undefined
        ? undefined
        : validateHttpUrl(action.args.url, "args.url");
    const args = url === undefined ? [] : ["--", url];
    const started = await this.startProcess({
      executable: resolved.path,
      args,
    });

    return this.succeeded(actionName, target, resolved, started.pid, startedAt);
  }

  private async succeeded(
    action: string,
    target: string,
    resolved: ResolvedTarget,
    pid: number | undefined,
    startedAt: number,
  ): Promise<HostActionResult> {
    return {
      schemaVersion: 1,
      ok: true,
      action,
      target,
      program: resolved.name,
      path: resolved.path,
      ...(pid === undefined ? {} : { pid }),
      ...(pid === undefined ? {} : { pidAlive: await this.checkAlive(pid) }),
      durationMs: Date.now() - startedAt,
    };
  }

  /** 等一小段时间再检查进程，避免把「刚启动就退出」误报成仍在运行。 */
  private async checkAlive(pid: number): Promise<boolean> {
    await delay(this.waitMs);
    return this.isProcessAlive(pid);
  }
}

/** 用 child_process 启动可执行文件；返回真实 PID，并设 15s 超时防挂起。 */
function startExecutable(
  input: StartProcessInput,
): Promise<{ readonly pid?: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(input.executable, [...input.args], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const timeoutError = new Error("启动进程超时") as NodeJS.ErrnoException;
      timeoutError.code = "ETIMEDOUT";
      reject(timeoutError);
    }, 15_000);
    timer.unref();

    child.once("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });

    child.once("spawn", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const pid = child.pid;
      child.unref();
      resolve(pid === undefined ? {} : { pid });
    });
  });
}

/** 解析 Windows System32 下的系统可执行文件路径，防止 PATH/CWD 劫持。 */
function resolveSystemExe(relativePath: string): string {
  const root = process.env["SystemRoot"]?.trim() || "C:\\Windows";
  return path.win32.join(root, "System32", relativePath);
}

/**
 * 用 PowerShell 的 Start-Process 打开已校验的 http/https URL。
 *
 * URL 通过环境变量传入，脚本本身固定，不把用户输入拼进命令文本。
 */
async function openWithWindowsShell(
  url: string,
): Promise<{ readonly pid?: number }> {
  const safeUrl = validateHttpUrl(url, "url");
  const script = [
    "$ErrorActionPreference='Stop';",
    "$p = Start-Process -FilePath $env:KOTANA_HOST_ACTION_URL -PassThru;",
    "if ($p) { [Console]::Out.Write($p.Id) }",
  ].join(" ");
  const { stdout } = await execFileAsync(
    resolveSystemExe("WindowsPowerShell\\v1.0\\powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      timeout: 15_000,
      windowsHide: true,
      encoding: "utf8",
      env: { ...process.env, KOTANA_HOST_ACTION_URL: safeUrl },
    },
  );
  const pid = Number.parseInt(stdout.trim(), 10);

  return Number.isFinite(pid) ? { pid } : {};
}

/** 判断进程是否仍存在（EPERM 表示进程存活但无权发信号）。 */
function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    );
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fail(
  action: string,
  target: string,
  startedAt: number,
  error: HostActionErrorInfo,
): HostActionResult {
  return {
    schemaVersion: 1,
    ok: false,
    action,
    target,
    error,
    durationMs: Date.now() - startedAt,
  };
}

/** 把 Node / 系统错误收敛成稳定错误信息。 */
function toErrorInfo(error: unknown): HostActionErrorInfo {
  if (error instanceof HostActionValidationError) {
    return { code: error.code, message: error.message };
  }

  if (error instanceof Error) {
    const candidate = error as NodeJS.ErrnoException & {
      readonly killed?: boolean;
      readonly signal?: string | null;
    };
    const nativeCode =
      candidate.errno ??
      (typeof candidate.code === "string" || typeof candidate.code === "number"
        ? candidate.code
        : undefined);

    return {
      code: mapNativeErrorCode(candidate),
      message: error.message,
      ...(nativeCode === undefined ? {} : { nativeCode }),
    };
  }

  return { code: "LAUNCH_FAILED", message: String(error) };
}

/** 业务层只依赖稳定码，Node 的 errno/code 通过 nativeCode 保留。 */
function mapNativeErrorCode(
  error: NodeJS.ErrnoException & {
    readonly killed?: boolean;
    readonly signal?: string | null;
  },
): string {
  if (
    error.code === "ETIMEDOUT" ||
    (error.killed === true &&
      (error.signal === "SIGTERM" || error.signal === "SIGKILL"))
  ) {
    return "ACTION_TIMEOUT";
  }

  switch (error.code) {
    case "EACCES":
    case "EPERM":
      return "PERMISSION_DENIED";
    default:
      return "LAUNCH_FAILED";
  }
}
