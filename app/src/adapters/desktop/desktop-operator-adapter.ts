/**
 * 独立工具 `tools/desktop-operator` 适配器。
 *
 * - 构造阶段零 I/O、零窗口操作、零子进程调用；
 * - 首次调用时按 `libPath` 动态加载零副作用库入口并缓存实例；
 * - 加载失败不缓存失败 Promise，工具补齐后同一实例可直接重试；
 * - 所有异常统一转换为 `DesktopOperatorPortError` 并保留稳定错误码。
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { GuiWindowTarget } from "../../domain/desktop-operator.js";
import {
  DESKTOP_OPERATOR_PORT_ERROR_CODES,
  DesktopOperatorPortError,
  type DesktopOperatorCallOptions,
  type DesktopOperatorClickOptions,
  type DesktopOperatorClickResult,
  type DesktopOperatorPort,
  type DesktopOperatorPortErrorCode,
  type DesktopOperatorPreflightOptions,
  type DesktopOperatorPreflightResult,
  type DesktopOperatorPressKeyOptions,
  type DesktopOperatorPressKeyResult,
  type DesktopOperatorRestoreForegroundResult,
  type DesktopOperatorScrollOptions,
  type DesktopOperatorScrollResult,
  type DesktopOperatorTypeTextOptions,
  type DesktopOperatorTypeTextResult,
} from "../../ports/desktop-operator.js";

export interface DesktopOperatorAdapterOptions {
  /** tools/desktop-operator 零副作用库入口绝对路径。 */
  readonly libPath: string;
  /** 可选原生辅助可执行文件绝对路径（正式环境便携包或测试副本显式传入）。 */
  readonly helperPath?: string;
  /** 单次调用默认超时（毫秒）。 */
  readonly timeoutMs?: number;
  /** 单次文本键入字符上限。 */
  readonly maxTextLength?: number;
  /** 测试注入：自定义模块加载器。 */
  readonly loadModule?: (libPath: string) => Promise<unknown>;
  /** 测试注入：原生后端替身。 */
  readonly backend?: unknown;
  /** 诊断日志回调。 */
  readonly log?: (level: "info" | "warn", message: string) => void;
}

interface ToolDesktopOperatorInstance {
  preflight(
    target: GuiWindowTarget,
    options?: DesktopOperatorPreflightOptions,
  ): Promise<DesktopOperatorPreflightResult>;
  click(
    target: GuiWindowTarget,
    options: DesktopOperatorClickOptions,
  ): Promise<DesktopOperatorClickResult>;
  scroll(
    target: GuiWindowTarget,
    options: DesktopOperatorScrollOptions,
  ): Promise<DesktopOperatorScrollResult>;
  typeText(
    target: GuiWindowTarget,
    options: DesktopOperatorTypeTextOptions,
  ): Promise<DesktopOperatorTypeTextResult>;
  pressKey(
    target: GuiWindowTarget,
    options: DesktopOperatorPressKeyOptions,
  ): Promise<DesktopOperatorPressKeyResult>;
  restoreForeground?(
    hwnd: string,
    options?: DesktopOperatorCallOptions,
  ): Promise<DesktopOperatorRestoreForegroundResult>;
}

interface ToolDesktopOperatorModule {
  readonly DesktopOperator: new (
    options?: Record<string, unknown>,
  ) => ToolDesktopOperatorInstance;
}

const VALID_ERROR_CODES = new Set<string>(
  Object.values(DESKTOP_OPERATOR_PORT_ERROR_CODES),
);

export class DesktopOperatorAdapter implements DesktopOperatorPort {
  private readonly libPath: string;
  private readonly helperPath: string | undefined;
  private readonly timeoutMs: number | undefined;
  private readonly maxTextLength: number | undefined;
  private readonly customLoader:
    | ((libPath: string) => Promise<unknown>)
    | undefined;
  private readonly backend: unknown;
  private readonly log: (level: "info" | "warn", message: string) => void;
  private instancePromise: Promise<ToolDesktopOperatorInstance> | undefined;

  constructor(options: DesktopOperatorAdapterOptions) {
    const trimmed = options.libPath.trim();
    if (!trimmed) {
      throw new DesktopOperatorPortError(
        DESKTOP_OPERATOR_PORT_ERROR_CODES.INVALID_CONFIG,
        "desktop-operator libPath 不能为空",
      );
    }
    this.libPath = path.resolve(trimmed);
    this.helperPath = options.helperPath
      ? path.resolve(options.helperPath)
      : undefined;
    this.timeoutMs = options.timeoutMs;
    this.maxTextLength = options.maxTextLength;
    this.customLoader = options.loadModule;
    this.backend = options.backend;
    this.log = options.log ?? (() => undefined);
  }

  async preflight(
    target: GuiWindowTarget,
    options?: DesktopOperatorPreflightOptions,
  ): Promise<DesktopOperatorPreflightResult> {
    this.assertNotAborted(options?.signal, "窗口操作预检已取消");
    try {
      const op = await this.load();
      return await op.preflight(target, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async click(
    target: GuiWindowTarget,
    options: DesktopOperatorClickOptions,
  ): Promise<DesktopOperatorClickResult> {
    this.assertNotAborted(options.signal, "受控点击已取消");
    try {
      const op = await this.load();
      return await op.click(target, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async scroll(
    target: GuiWindowTarget,
    options: DesktopOperatorScrollOptions,
  ): Promise<DesktopOperatorScrollResult> {
    this.assertNotAborted(options.signal, "受控滚动已取消");
    try {
      const op = await this.load();
      return await op.scroll(target, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async typeText(
    target: GuiWindowTarget,
    options: DesktopOperatorTypeTextOptions,
  ): Promise<DesktopOperatorTypeTextResult> {
    this.assertNotAborted(options.signal, "受控文本输入已取消");
    try {
      const op = await this.load();
      return await op.typeText(target, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async pressKey(
    target: GuiWindowTarget,
    options: DesktopOperatorPressKeyOptions,
  ): Promise<DesktopOperatorPressKeyResult> {
    this.assertNotAborted(options.signal, "受控按键已取消");
    try {
      const op = await this.load();
      return await op.pressKey(target, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  async restoreForeground(
    hwnd: string,
    options?: DesktopOperatorCallOptions,
  ): Promise<DesktopOperatorRestoreForegroundResult> {
    this.assertNotAborted(options?.signal, "恢复前台窗口已取消");
    try {
      const op = await this.load();
      if (typeof op.restoreForeground !== "function") {
        throw new DesktopOperatorPortError(
          DESKTOP_OPERATOR_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
          "当前 desktop-operator 版本不支持 restoreForeground",
        );
      }
      return await op.restoreForeground(hwnd, options);
    } catch (error) {
      throw this.normalizeError(error);
    }
  }

  private assertNotAborted(
    signal: AbortSignal | undefined,
    message: string,
  ): void {
    if (signal?.aborted === true) {
      throw new DesktopOperatorPortError(
        DESKTOP_OPERATOR_PORT_ERROR_CODES.CANCELLED,
        message,
      );
    }
  }

  private async load(): Promise<ToolDesktopOperatorInstance> {
    if (this.instancePromise !== undefined) {
      return this.instancePromise;
    }

    const promise = (async () => {
      if (this.customLoader === undefined && !existsSync(this.libPath)) {
        throw new DesktopOperatorPortError(
          DESKTOP_OPERATOR_PORT_ERROR_CODES.TOOL_NOT_FOUND,
          `未找到 desktop-operator 工具入口：${this.libPath}`,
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
        throw new DesktopOperatorPortError(
          DESKTOP_OPERATOR_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
          `加载 desktop-operator 失败：${error instanceof Error ? error.message : String(error)}`,
          { details: { libPath: this.libPath }, cause: error },
        );
      }

      const mod = loaded as Partial<ToolDesktopOperatorModule> | null;
      if (!mod || typeof mod.DesktopOperator !== "function") {
        throw new DesktopOperatorPortError(
          DESKTOP_OPERATOR_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
          "desktop-operator 模块未导出 DesktopOperator 构造函数",
          { details: { libPath: this.libPath } },
        );
      }

      const ctorOptions: Record<string, unknown> = {};
      if (this.helperPath !== undefined) {
        ctorOptions["helperPath"] = this.helperPath;
      }
      if (this.timeoutMs !== undefined) {
        ctorOptions["timeoutMs"] = this.timeoutMs;
      }
      if (this.maxTextLength !== undefined) {
        ctorOptions["maxTextLength"] = this.maxTextLength;
      }
      if (this.backend !== undefined) {
        ctorOptions["backend"] = this.backend;
      }

      this.log("info", `已加载 desktop-operator：${this.libPath}`);
      return new mod.DesktopOperator(ctorOptions);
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

  private normalizeError(error: unknown): DesktopOperatorPortError {
    if (error instanceof DesktopOperatorPortError) {
      return error;
    }
    if (typeof error === "object" && error !== null) {
      const rec = error as Record<string, unknown>;
      const rawCode = typeof rec["code"] === "string" ? rec["code"] : "";
      const code: DesktopOperatorPortErrorCode = VALID_ERROR_CODES.has(rawCode)
        ? (rawCode as DesktopOperatorPortErrorCode)
        : DESKTOP_OPERATOR_PORT_ERROR_CODES.HELPER_EXECUTION_FAILED;
      const message =
        typeof rec["message"] === "string" && rec["message"].trim().length > 0
          ? rec["message"]
          : "desktop-operator 执行失败";
      const details =
        typeof rec["details"] === "object" &&
        rec["details"] !== null &&
        !Array.isArray(rec["details"])
          ? (rec["details"] as Readonly<Record<string, unknown>>)
          : undefined;
      return new DesktopOperatorPortError(code, message, {
        ...(details === undefined ? {} : { details }),
        cause: error,
      });
    }
    return new DesktopOperatorPortError(
      DESKTOP_OPERATOR_PORT_ERROR_CODES.HELPER_EXECUTION_FAILED,
      String(error),
      { cause: error },
    );
  }
}
