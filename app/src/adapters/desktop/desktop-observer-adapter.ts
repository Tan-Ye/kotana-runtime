/**
 * 独立工具 `tools/desktop-observer` 适配器。
 *
 * - 构造阶段零 I/O、零窗口枚举、零子进程调用；
 * - 首次调用时按 `libPath` 动态加载零副作用库入口并缓存实例；
 * - 加载失败不缓存失败 Promise，工具构建或补齐后同一实例可直接重试；
 * - 所有异常统一转换为 `DesktopObserverPortError` 并保留稳定错误码。
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  DESKTOP_OBSERVER_PORT_ERROR_CODES,
  DesktopObserverPortError,
  type DesktopCallOptions,
  type DesktopCaptureOptions,
  type DesktopCaptureResult,
  type DesktopDiffOptions,
  type DesktopDiffResult,
  type DesktopInspectWindowResult,
  type DesktopListWindowsFilter,
  type DesktopListWindowsResult,
  type DesktopObserverPort,
  type DesktopObserverPortErrorCode,
  type DesktopOcrImageOptions,
  type DesktopOcrResult,
  type DesktopOcrWindowOptions,
  type DesktopUiaTreeOptions,
  type DesktopUiaTreeResult,
  type DesktopWindowTarget,
} from "../../ports/desktop-observer.js";

export interface DesktopObserverAdapterOptions {
  /** tools/desktop-observer 零副作用库入口绝对路径。 */
  readonly libPath: string;
  /** 受控截图输出根目录（绝对路径）。 */
  readonly outputDir?: string;
  /** 可选原生辅助可执行文件绝对路径（正式环境便携包显式传入）。 */
  readonly helperPath?: string;
  /** 单次调用默认超时（毫秒）。 */
  readonly timeoutMs?: number;
  /** 测试注入：自定义模块加载器。 */
  readonly loadModule?: (libPath: string) => Promise<unknown>;
  /** 测试注入：原生后端替身。 */
  readonly backend?: unknown;
  /** 诊断日志回调。 */
  readonly log?: (level: "info" | "warn", message: string) => void;
}

interface ToolDesktopObserverInstance {
  listWindows(
    filter?: DesktopListWindowsFilter,
  ): Promise<DesktopListWindowsResult>;
  inspectWindow(
    target: DesktopWindowTarget,
    options?: DesktopCallOptions,
  ): Promise<DesktopInspectWindowResult>;
  capture(
    target: DesktopWindowTarget,
    options?: DesktopCaptureOptions,
  ): Promise<DesktopCaptureResult>;
  diff(
    beforeImagePath: string,
    afterImagePath: string,
    options?: DesktopDiffOptions,
  ): Promise<DesktopDiffResult>;
  ocrImage(
    imagePath: string,
    options?: DesktopOcrImageOptions,
  ): Promise<DesktopOcrResult>;
  ocrWindow(
    target: DesktopWindowTarget,
    options?: DesktopOcrWindowOptions,
  ): Promise<DesktopOcrResult>;
  uiaTree(
    target: DesktopWindowTarget,
    options?: DesktopUiaTreeOptions,
  ): Promise<DesktopUiaTreeResult>;
}

interface ToolDesktopObserverModule {
  readonly DesktopObserver: new (
    options?: Record<string, unknown>,
  ) => ToolDesktopObserverInstance;
}

const VALID_ERROR_CODES = new Set<string>(
  Object.values(DESKTOP_OBSERVER_PORT_ERROR_CODES),
);

export class DesktopObserverAdapter implements DesktopObserverPort {
  private readonly libPath: string;
  private readonly outputDir: string | undefined;
  private readonly helperPath: string | undefined;
  private readonly timeoutMs: number | undefined;
  private readonly customLoader:
    | ((libPath: string) => Promise<unknown>)
    | undefined;
  private readonly backend: unknown;
  private readonly log: (level: "info" | "warn", message: string) => void;
  private instancePromise: Promise<ToolDesktopObserverInstance> | undefined;

  constructor(options: DesktopObserverAdapterOptions) {
    const trimmed = options.libPath.trim();
    if (!trimmed) {
      throw new DesktopObserverPortError(
        DESKTOP_OBSERVER_PORT_ERROR_CODES.INVALID_CONFIG,
        "desktop-observer libPath 不能为空",
      );
    }
    this.libPath = path.resolve(trimmed);
    this.outputDir = options.outputDir
      ? path.resolve(options.outputDir)
      : undefined;
    this.helperPath = options.helperPath
      ? path.resolve(options.helperPath)
      : undefined;
    this.timeoutMs = options.timeoutMs;
    this.customLoader = options.loadModule;
    this.backend = options.backend;
    this.log = options.log ?? (() => undefined);
  }

  async listWindows(
    filter?: DesktopListWindowsFilter,
  ): Promise<DesktopListWindowsResult> {
    this.assertNotAborted(filter?.signal, "窗口列表枚举已取消");
    try {
      const obs = await this.load();
      return await obs.listWindows(filter);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async inspectWindow(
    target: DesktopWindowTarget,
    options?: DesktopCallOptions,
  ): Promise<DesktopInspectWindowResult> {
    this.assertNotAborted(options?.signal, "窗口状态检查已取消");
    try {
      const obs = await this.load();
      return await obs.inspectWindow(target, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async capture(
    target: DesktopWindowTarget,
    options?: DesktopCaptureOptions,
  ): Promise<DesktopCaptureResult> {
    this.assertNotAborted(options?.signal, "窗口截图已取消");
    try {
      const obs = await this.load();
      return await obs.capture(target, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async diff(
    beforeImagePath: string,
    afterImagePath: string,
    options?: DesktopDiffOptions,
  ): Promise<DesktopDiffResult> {
    this.assertNotAborted(options?.signal, "帧差异检测已取消");
    try {
      const obs = await this.load();
      return await obs.diff(beforeImagePath, afterImagePath, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async ocrImage(
    imagePath: string,
    options?: DesktopOcrImageOptions,
  ): Promise<DesktopOcrResult> {
    this.assertNotAborted(options?.signal, "本地 OCR 已取消");
    try {
      const obs = await this.load();
      return await obs.ocrImage(imagePath, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async ocrWindow(
    target: DesktopWindowTarget,
    options?: DesktopOcrWindowOptions,
  ): Promise<DesktopOcrResult> {
    this.assertNotAborted(options?.signal, "窗口 OCR 已取消");
    try {
      const obs = await this.load();
      return await obs.ocrWindow(target, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async uiaTree(
    target: DesktopWindowTarget,
    options?: DesktopUiaTreeOptions,
  ): Promise<DesktopUiaTreeResult> {
    this.assertNotAborted(options?.signal, "UIA 树遍历已取消");
    try {
      const obs = await this.load();
      return await obs.uiaTree(target, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  private assertNotAborted(
    signal: AbortSignal | undefined,
    message: string,
  ): void {
    if (signal?.aborted === true) {
      throw new DesktopObserverPortError(
        DESKTOP_OBSERVER_PORT_ERROR_CODES.CANCELLED,
        message,
      );
    }
  }

  private async load(): Promise<ToolDesktopObserverInstance> {
    if (this.instancePromise !== undefined) {
      return this.instancePromise;
    }

    const promise = (async () => {
      if (this.customLoader === undefined && !existsSync(this.libPath)) {
        throw new DesktopObserverPortError(
          DESKTOP_OBSERVER_PORT_ERROR_CODES.TOOL_NOT_FOUND,
          `未找到 desktop-observer 工具入口：${this.libPath}`,
          { details: { libPath: this.libPath } },
        );
      }

      let loaded: unknown;
      try {
        loaded =
          this.customLoader !== undefined
            ? await this.customLoader(this.libPath)
            : await import(pathToFileURL(this.libPath).href);
      } catch (error) {
        throw new DesktopObserverPortError(
          DESKTOP_OBSERVER_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
          `加载 desktop-observer 失败：${error instanceof Error ? error.message : String(error)}`,
          { details: { libPath: this.libPath }, cause: error },
        );
      }

      const mod = loaded as Partial<ToolDesktopObserverModule> | null;
      if (!mod || typeof mod.DesktopObserver !== "function") {
        throw new DesktopObserverPortError(
          DESKTOP_OBSERVER_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
          "desktop-observer 模块未导出 DesktopObserver 构造函数",
          { details: { libPath: this.libPath } },
        );
      }

      const ctorOptions: Record<string, unknown> = {};
      if (this.outputDir !== undefined) {
        ctorOptions["outputDir"] = this.outputDir;
      }
      if (this.helperPath !== undefined) {
        ctorOptions["helperPath"] = this.helperPath;
      }
      if (this.timeoutMs !== undefined) {
        ctorOptions["timeoutMs"] = this.timeoutMs;
      }
      if (this.backend !== undefined) {
        ctorOptions["backend"] = this.backend;
      }

      this.log("info", `已加载 desktop-observer：${this.libPath}`);
      return new mod.DesktopObserver(ctorOptions);
    })();

    this.instancePromise = promise;
    try {
      return await promise;
    } catch (error) {
      // 不缓存失败 Promise，方便补齐工具后直接重试
      this.instancePromise = undefined;
      throw error;
    }
  }

  private normalizeError(error: unknown): DesktopObserverPortError {
    if (error instanceof DesktopObserverPortError) {
      return error;
    }
    if (typeof error === "object" && error !== null) {
      const rec = error as Record<string, unknown>;
      const rawCode = typeof rec["code"] === "string" ? rec["code"] : "";
      const code: DesktopObserverPortErrorCode = VALID_ERROR_CODES.has(rawCode)
        ? (rawCode as DesktopObserverPortErrorCode)
        : DESKTOP_OBSERVER_PORT_ERROR_CODES.HELPER_EXECUTION_FAILED;
      const message =
        typeof rec["message"] === "string" && rec["message"].trim().length > 0
          ? rec["message"]
          : "desktop-observer 执行失败";
      const details =
        typeof rec["details"] === "object" &&
        rec["details"] !== null &&
        !Array.isArray(rec["details"])
          ? (rec["details"] as Readonly<Record<string, unknown>>)
          : undefined;
      return new DesktopObserverPortError(code, message, {
        ...(details === undefined ? {} : { details }),
        cause: error,
      });
    }
    return new DesktopObserverPortError(
      DESKTOP_OBSERVER_PORT_ERROR_CODES.HELPER_EXECUTION_FAILED,
      String(error),
      { cause: error },
    );
  }
}
