/**
 * 原生辅助进程通信后端：按次 spawn `desktop-operator-helper.exe`，
 * 通过 stdin JSON -> stdout JSON 通信，零常驻守护、支持超时与 AbortSignal 中止。
 * 严禁读取环境变量或 PATH 推断辅助程序路径。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DESKTOP_OPERATOR_ERROR_CODES,
  DesktopOperatorError,
  isKnownErrorCode,
} from "../errors.ts";
import type {
  BackendCallControl,
  BackendClickRequest,
  BackendPreflightRequest,
  BackendPressKeyRequest,
  BackendRestoreForegroundRequest,
  BackendScrollRequest,
  BackendTypeTextRequest,
  ClickResult,
  DesktopOperatorBackend,
  PreflightResult,
  PressKeyResult,
  RestoreForegroundResult,
  ScrollResult,
  TypeTextResult,
} from "../types.ts";

interface NativeErrorPayload {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly details?: unknown;
}

interface NativeResponseEnvelope<T> {
  readonly ok?: unknown;
  readonly data?: T;
  readonly error?: NativeErrorPayload;
}

const TOOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function isExistingFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function defaultHelperCandidates(): readonly string[] {
  return [
    // 正式便携包布局：<toolRoot>/desktop-operator-helper.exe
    path.join(TOOL_ROOT, "desktop-operator-helper.exe"),
    // 开发构建布局：<toolRoot>/native/target/{release,debug}/desktop-operator-helper.exe
    path.join(TOOL_ROOT, "native", "target", "release", "desktop-operator-helper.exe"),
    path.join(TOOL_ROOT, "native", "target", "debug", "desktop-operator-helper.exe"),
  ];
}

function mapNativeError(
  payload: NativeErrorPayload | undefined,
  fallbackMessage: string,
): DesktopOperatorError {
  const rawCode = typeof payload?.code === "string" ? payload.code : "";
  const code = isKnownErrorCode(rawCode)
    ? rawCode
    : DESKTOP_OPERATOR_ERROR_CODES.HELPER_EXECUTION_FAILED;
  const message =
    typeof payload?.message === "string" && payload.message.length > 0
      ? payload.message
      : fallbackMessage;
  const details =
    typeof payload?.details === "object" &&
    payload.details !== null &&
    !Array.isArray(payload.details)
      ? (payload.details as Readonly<Record<string, unknown>>)
      : undefined;
  return new DesktopOperatorError(code, message, details ? { details } : undefined);
}

/**
 * 调用本包原生 Rust 辅助可执行文件的 `DesktopOperatorBackend` 实现。
 */
export class NativeDesktopOperatorBackend implements DesktopOperatorBackend {
  private readonly explicitHelperPath?: string;

  constructor(helperPath?: string) {
    this.explicitHelperPath = helperPath;
  }

  private resolveHelperExecutable(): string {
    if (process.platform !== "win32") {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.PLATFORM_UNSUPPORTED,
        `desktop-operator 仅支持 Windows 宿主机（当前平台: ${process.platform}）`,
        { details: { platform: process.platform } },
      );
    }

    if (this.explicitHelperPath !== undefined) {
      if (!isExistingFile(this.explicitHelperPath)) {
        throw new DesktopOperatorError(
          DESKTOP_OPERATOR_ERROR_CODES.HELPER_NOT_FOUND,
          `显式指定的原生辅助程序不存在或不是普通文件: ${this.explicitHelperPath}`,
          { details: { helperPath: this.explicitHelperPath } },
        );
      }
      return this.explicitHelperPath;
    }

    const candidates = defaultHelperCandidates();
    for (const candidate of candidates) {
      if (isExistingFile(candidate)) {
        return candidate;
      }
    }

    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.HELPER_NOT_FOUND,
      "未找到 desktop-operator-helper.exe，请先执行 pnpm --dir tools/desktop-operator build:native",
      { details: { searchedPaths: candidates } },
    );
  }

  private invoke<T>(request: Record<string, unknown>, control: BackendCallControl): Promise<T> {
    if (control.signal?.aborted) {
      return Promise.reject(
        new DesktopOperatorError(DESKTOP_OPERATOR_ERROR_CODES.ABORTED, "调用在启动前已被取消"),
      );
    }

    let helperExe: string;
    try {
      helperExe = this.resolveHelperExecutable();
    } catch (err) {
      return Promise.reject(err);
    }

    const payload = JSON.stringify(request);

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finishReject = (error: DesktopOperatorError) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const finishResolve = (value: T) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };

      const child = spawn(helperExe, [], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];

      const onAbort = () => {
        try {
          child.kill();
        } catch {
          // 忽略子进程已退出的竞态
        }
        finishReject(
          new DesktopOperatorError(DESKTOP_OPERATOR_ERROR_CODES.ABORTED, "原生辅助调用已被取消"),
        );
      };

      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // 忽略子进程已退出的竞态
        }
        finishReject(
          new DesktopOperatorError(
            DESKTOP_OPERATOR_ERROR_CODES.TIMEOUT,
            `原生辅助调用超时（${control.timeoutMs}ms）`,
            { details: { timeoutMs: control.timeoutMs } },
          ),
        );
      }, control.timeoutMs);

      const cleanup = () => {
        clearTimeout(timer);
        if (control.signal) {
          control.signal.removeEventListener("abort", onAbort);
        }
      };

      if (control.signal) {
        control.signal.addEventListener("abort", onAbort, { once: true });
      }

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutChunks.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk);
      });

      child.on("error", (err) => {
        finishReject(
          new DesktopOperatorError(
            DESKTOP_OPERATOR_ERROR_CODES.HELPER_EXECUTION_FAILED,
            `启动原生辅助进程失败: ${err.message}`,
            { cause: err },
          ),
        );
      });

      child.on("close", (exitCode) => {
        const stdoutText = Buffer.concat(stdoutChunks).toString("utf8").trim();
        const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();

        if (stdoutText.length === 0) {
          finishReject(
            new DesktopOperatorError(
              DESKTOP_OPERATOR_ERROR_CODES.HELPER_EXECUTION_FAILED,
              `原生辅助进程异常退出（code=${String(exitCode)}）且无响应输出`,
              { details: { exitCode, stderr: stderrText || undefined } },
            ),
          );
          return;
        }

        let envelope: NativeResponseEnvelope<T>;
        try {
          envelope = JSON.parse(stdoutText) as NativeResponseEnvelope<T>;
        } catch (err) {
          finishReject(
            new DesktopOperatorError(
              DESKTOP_OPERATOR_ERROR_CODES.HELPER_EXECUTION_FAILED,
              `原生辅助进程返回了非法 JSON（code=${String(exitCode)}）`,
              { details: { exitCode, stderr: stderrText || undefined }, cause: err },
            ),
          );
          return;
        }

        if (envelope.ok === true && envelope.data !== undefined) {
          finishResolve(envelope.data);
          return;
        }

        finishReject(
          mapNativeError(
            envelope.error,
            `原生辅助进程返回失败（code=${String(exitCode)}）`,
          ),
        );
      });

      child.stdin.on("error", () => {
        // 子进程提前退出时 stdin 可能产生 EPIPE，由 close 事件统一报错
      });
      child.stdin.end(payload, "utf8");
    });
  }

  preflight(
    request: BackendPreflightRequest,
    control: BackendCallControl,
  ): Promise<PreflightResult> {
    return this.invoke<PreflightResult>(
      {
        command: "preflight",
        target: request.target,
        coordinateSpace: request.coordinateSpace,
        point: request.point,
        allowedRegions: request.allowedRegions,
      },
      control,
    );
  }

  click(
    request: BackendClickRequest,
    control: BackendCallControl,
  ): Promise<ClickResult> {
    return this.invoke<ClickResult>(
      {
        command: "click",
        target: request.target,
        point: request.point,
        allowedRegions: request.allowedRegions,
        button: request.button,
        clickCount: request.clickCount,
        coordinateSpace: request.coordinateSpace,
        focusPolicy: request.focusPolicy,
      },
      control,
    );
  }

  scroll(
    request: BackendScrollRequest,
    control: BackendCallControl,
  ): Promise<ScrollResult> {
    return this.invoke<ScrollResult>(
      {
        command: "scroll",
        target: request.target,
        point: request.point,
        allowedRegions: request.allowedRegions,
        deltaX: request.deltaX,
        deltaY: request.deltaY,
        coordinateSpace: request.coordinateSpace,
        focusPolicy: request.focusPolicy,
      },
      control,
    );
  }

  typeText(
    request: BackendTypeTextRequest,
    control: BackendCallControl,
  ): Promise<TypeTextResult> {
    return this.invoke<TypeTextResult>(
      {
        command: "type_text",
        target: request.target,
        text: request.text,
        focusPolicy: request.focusPolicy,
      },
      control,
    );
  }

  pressKey(
    request: BackendPressKeyRequest,
    control: BackendCallControl,
  ): Promise<PressKeyResult> {
    return this.invoke<PressKeyResult>(
      {
        command: "press_key",
        target: request.target,
        key: request.key,
        focusPolicy: request.focusPolicy,
      },
      control,
    );
  }

  restoreForeground(
    request: BackendRestoreForegroundRequest,
    control: BackendCallControl,
  ): Promise<RestoreForegroundResult> {
    return this.invoke<RestoreForegroundResult>(
      {
        command: "restore_foreground",
        hwnd: request.hwnd,
      },
      control,
    );
  }
}
