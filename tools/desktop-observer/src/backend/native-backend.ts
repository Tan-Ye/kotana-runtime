/**
 * 原生辅助进程通信后端：按次 spawn `desktop-observer-helper.exe`，
 * 通过 stdin JSON -> stdout JSON 通信，零常驻守护、支持超时与 AbortSignal 中止。
 * 绝不读取环境变量或 PATH 推断辅助程序路径。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DESKTOP_OBSERVER_ERROR_CODES,
  DesktopObserverError,
  isKnownErrorCode,
} from "../errors.ts";
import type {
  BackendCallControl,
  BackendCaptureRequest,
  BackendDiffRequest,
  BackendOcrImageRequest,
  BackendOcrWindowRequest,
  BackendUiaTreeRequest,
  CaptureResult,
  DesktopBackend,
  DiffResult,
  InspectWindowResult,
  ListWindowsResult,
  NormalizedListWindowsFilter,
  OcrResult,
  UiaTreeResult,
  WindowTarget,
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

function defaultHelperCandidates(): readonly string[] {
  return [
    // 正式便携包布局：<toolRoot>/desktop-observer-helper.exe
    path.join(TOOL_ROOT, "desktop-observer-helper.exe"),
    // 开发构建布局：<toolRoot>/native/target/{release,debug}/desktop-observer-helper.exe
    path.join(TOOL_ROOT, "native", "target", "release", "desktop-observer-helper.exe"),
    path.join(TOOL_ROOT, "native", "target", "debug", "desktop-observer-helper.exe"),
  ];
}

function mapNativeError(payload: NativeErrorPayload | undefined, fallbackMessage: string): DesktopObserverError {
  const rawCode = typeof payload?.code === "string" ? payload.code : "";
  const code = isKnownErrorCode(rawCode)
    ? rawCode
    : DESKTOP_OBSERVER_ERROR_CODES.HELPER_EXECUTION_FAILED;
  const message =
    typeof payload?.message === "string" && payload.message.length > 0
      ? payload.message
      : fallbackMessage;
  const details =
    typeof payload?.details === "object" && payload.details !== null && !Array.isArray(payload.details)
      ? (payload.details as Readonly<Record<string, unknown>>)
      : undefined;
  return new DesktopObserverError(code, message, details ? { details } : undefined);
}

/**
 * 调用本包原生 Rust 辅助可执行文件的 `DesktopBackend` 实现。
 */
export class NativeDesktopBackend implements DesktopBackend {
  private readonly explicitHelperPath?: string;

  constructor(helperPath?: string) {
    this.explicitHelperPath = helperPath;
  }

  private resolveHelperExecutable(): string {
    if (process.platform !== "win32") {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.PLATFORM_UNSUPPORTED,
        `desktop-observer 仅支持 Windows 宿主机（当前平台: ${process.platform}）`,
        { details: { platform: process.platform } },
      );
    }

    if (this.explicitHelperPath !== undefined) {
      if (!fs.existsSync(this.explicitHelperPath)) {
        throw new DesktopObserverError(
          DESKTOP_OBSERVER_ERROR_CODES.HELPER_NOT_FOUND,
          `显式指定的原生辅助程序不存在: ${this.explicitHelperPath}`,
          { details: { helperPath: this.explicitHelperPath } },
        );
      }
      return this.explicitHelperPath;
    }

    const candidates = defaultHelperCandidates();
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.HELPER_NOT_FOUND,
      "未找到 desktop-observer-helper.exe，请先执行 pnpm --dir tools/desktop-observer build:native",
      { details: { searchedPaths: candidates } },
    );
  }

  private invoke<T>(request: Record<string, unknown>, control: BackendCallControl): Promise<T> {
    if (control.signal?.aborted) {
      return Promise.reject(
        new DesktopObserverError(DESKTOP_OBSERVER_ERROR_CODES.ABORTED, "调用在启动前已被取消"),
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
      const finishReject = (error: DesktopObserverError) => {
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
          new DesktopObserverError(DESKTOP_OBSERVER_ERROR_CODES.ABORTED, "原生辅助调用已被取消"),
        );
      };

      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // 忽略子进程已退出的竞态
        }
        finishReject(
          new DesktopObserverError(
            DESKTOP_OBSERVER_ERROR_CODES.TIMEOUT,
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
          new DesktopObserverError(
            DESKTOP_OBSERVER_ERROR_CODES.HELPER_EXECUTION_FAILED,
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
            new DesktopObserverError(
              DESKTOP_OBSERVER_ERROR_CODES.HELPER_EXECUTION_FAILED,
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
            new DesktopObserverError(
              DESKTOP_OBSERVER_ERROR_CODES.HELPER_EXECUTION_FAILED,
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

  listWindows(
    filter: NormalizedListWindowsFilter,
    control: BackendCallControl,
  ): Promise<ListWindowsResult> {
    return this.invoke<ListWindowsResult>(
      { command: "list_windows", filter },
      control,
    );
  }

  inspectWindow(
    target: WindowTarget,
    control: BackendCallControl,
  ): Promise<InspectWindowResult> {
    return this.invoke<InspectWindowResult>(
      { command: "inspect_window", target },
      control,
    );
  }

  capture(
    request: BackendCaptureRequest,
    control: BackendCallControl,
  ): Promise<CaptureResult> {
    return this.invoke<CaptureResult>(
      {
        command: "capture",
        target: request.target,
        crop: request.crop,
        coordinateSpace: request.coordinateSpace,
        outputPath: request.outputPath,
        includeBase64: request.includeBase64,
      },
      control,
    );
  }

  diff(
    request: BackendDiffRequest,
    control: BackendCallControl,
  ): Promise<DiffResult> {
    return this.invoke<DiffResult>(
      {
        command: "diff",
        beforePath: request.beforePath,
        afterPath: request.afterPath,
        pixelDeltaThreshold: request.pixelDeltaThreshold,
        minChangedPixelRatio: request.minChangedPixelRatio,
        minDHashDistance: request.minDHashDistance,
      },
      control,
    );
  }

  ocrImage(
    request: BackendOcrImageRequest,
    control: BackendCallControl,
  ): Promise<OcrResult> {
    return this.invoke<OcrResult>(
      {
        command: "ocr_image",
        imagePath: request.imagePath,
        language: request.language,
        scaleFactor: request.scaleFactor,
      },
      control,
    );
  }

  ocrWindow(
    request: BackendOcrWindowRequest,
    control: BackendCallControl,
  ): Promise<OcrResult> {
    return this.invoke<OcrResult>(
      {
        command: "ocr_window",
        target: request.target,
        crop: request.crop,
        coordinateSpace: request.coordinateSpace,
        language: request.language,
        scaleFactor: request.scaleFactor,
      },
      control,
    );
  }

  uiaTree(
    request: BackendUiaTreeRequest,
    control: BackendCallControl,
  ): Promise<UiaTreeResult> {
    return this.invoke<UiaTreeResult>(
      {
        command: "uia_tree",
        target: request.target,
        maxDepth: request.maxDepth,
        maxNodes: request.maxNodes,
        includeOffscreen: request.includeOffscreen,
      },
      control,
    );
  }
}
