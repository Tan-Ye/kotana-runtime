/**
 * desktop-operator 宿主端口契约。
 *
 * 与独立工具 `tools/desktop-operator`（schemaVersion: 1）1:1 对齐；
 * 本模块仅定义纯类型、错误码常量与结构化错误类，不依赖工具源码或操作系统 API。
 */
import type {
  GuiAllowedKeyName,
  GuiClickCount,
  GuiCoordinateSpace,
  GuiFocusPolicy,
  GuiMouseButton,
  GuiPoint,
  GuiRegionRect,
  GuiWindowTarget,
} from "../domain/desktop-operator.js";

export interface DesktopOperatorPixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DesktopOperatorIntPoint {
  readonly x: number;
  readonly y: number;
}

export type DesktopOperatorWindowState =
  | "normal"
  | "minimized"
  | "maximized"
  | "hidden"
  | "cloaked";

export interface DesktopOperatorWindowSnapshot {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
  readonly processName: string;
  readonly title: string;
  readonly className: string;
  readonly state: DesktopOperatorWindowState;
  readonly bounds: DesktopOperatorPixelRect;
  readonly clientBounds: DesktopOperatorPixelRect;
  readonly dpi: number;
  readonly scaleFactor: number;
  readonly isForeground: boolean;
  readonly isMinimized: boolean;
  readonly isVisible: boolean;
  readonly isCloaked: boolean;
}

export interface DesktopOperatorCallOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface DesktopOperatorPreflightOptions
  extends DesktopOperatorCallOptions {
  readonly coordinateSpace?: GuiCoordinateSpace;
  readonly point?: GuiPoint;
  readonly allowedRegions?: readonly GuiRegionRect[];
}

export interface DesktopOperatorResolvedPoint {
  readonly localX: number;
  readonly localY: number;
  readonly screenX: number;
  readonly screenY: number;
}

export interface DesktopOperatorPreflightResult {
  readonly schemaVersion: 1;
  readonly checkedAt: string;
  readonly target: GuiWindowTarget;
  readonly window: DesktopOperatorWindowSnapshot;
  readonly operable: boolean;
  readonly blockers: readonly string[];
  readonly isForeground: boolean;
  readonly resolvedPoint?: DesktopOperatorResolvedPoint;
  readonly inAllowedRegion?: boolean;
  readonly occluded?: boolean;
  readonly hitRootHwnd?: string;
}

export interface DesktopOperatorClickOptions
  extends DesktopOperatorCallOptions {
  readonly point: GuiPoint;
  readonly allowedRegions: readonly GuiRegionRect[];
  readonly button?: GuiMouseButton;
  readonly clickCount?: GuiClickCount;
  readonly coordinateSpace?: GuiCoordinateSpace;
  readonly focusPolicy?: GuiFocusPolicy;
}

export interface DesktopOperatorClickResult {
  readonly schemaVersion: 1;
  readonly executedAt: string;
  readonly action: "click";
  readonly target: GuiWindowTarget;
  readonly activated: boolean;
  readonly screenPoint: DesktopOperatorIntPoint;
  readonly localPoint: DesktopOperatorIntPoint;
  readonly button: GuiMouseButton;
  readonly clickCount: GuiClickCount;
  readonly eventsInjected: number;
  readonly postVerified: true;
  readonly previousForegroundHwnd?: string;
  readonly durationMs: number;
}

export interface DesktopOperatorScrollOptions
  extends DesktopOperatorCallOptions {
  readonly point: GuiPoint;
  readonly allowedRegions: readonly GuiRegionRect[];
  readonly deltaY: number;
  readonly deltaX?: number;
  readonly coordinateSpace?: GuiCoordinateSpace;
  readonly focusPolicy?: GuiFocusPolicy;
}

export interface DesktopOperatorScrollResult {
  readonly schemaVersion: 1;
  readonly executedAt: string;
  readonly action: "scroll";
  readonly target: GuiWindowTarget;
  readonly activated: boolean;
  readonly screenPoint: DesktopOperatorIntPoint;
  readonly localPoint: DesktopOperatorIntPoint;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly eventsInjected: number;
  readonly postVerified: true;
  readonly previousForegroundHwnd?: string;
  readonly durationMs: number;
}

export interface DesktopOperatorTypeTextOptions
  extends DesktopOperatorCallOptions {
  readonly text: string;
  readonly focusPolicy?: GuiFocusPolicy;
}

export interface DesktopOperatorTypeTextResult {
  readonly schemaVersion: 1;
  readonly executedAt: string;
  readonly action: "type_text";
  readonly target: GuiWindowTarget;
  readonly activated: boolean;
  readonly charCount: number;
  readonly utf16UnitCount: number;
  readonly eventsInjected: number;
  readonly postVerified: true;
  readonly previousForegroundHwnd?: string;
  readonly durationMs: number;
}

export interface DesktopOperatorPressKeyOptions
  extends DesktopOperatorCallOptions {
  readonly key: GuiAllowedKeyName;
  readonly focusPolicy?: GuiFocusPolicy;
}

export interface DesktopOperatorPressKeyResult {
  readonly schemaVersion: 1;
  readonly executedAt: string;
  readonly action: "press_key";
  readonly target: GuiWindowTarget;
  readonly activated: boolean;
  readonly key: GuiAllowedKeyName;
  readonly eventsInjected: number;
  readonly postVerified: true;
  readonly previousForegroundHwnd?: string;
  readonly durationMs: number;
}

export interface DesktopOperatorRestoreForegroundResult {
  readonly schemaVersion: 1;
  readonly executedAt: string;
  readonly action: "restore_foreground";
  readonly hwnd: string;
  readonly restored: boolean;
  readonly alreadyForeground: boolean;
  readonly reason?: string;
  readonly durationMs: number;
}

/** 稳定错误码集合（与工具 24 个错误码 1:1 对齐，并补充宿主适配器错误码）。 */
export const DESKTOP_OPERATOR_PORT_ERROR_CODES = {
  INVALID_CONFIG: "INVALID_CONFIG",
  INVALID_TARGET: "INVALID_TARGET",
  INVALID_POINT: "INVALID_POINT",
  INVALID_REGION: "INVALID_REGION",
  INVALID_INPUT: "INVALID_INPUT",
  DISALLOWED_KEY: "DISALLOWED_KEY",
  PLATFORM_UNSUPPORTED: "PLATFORM_UNSUPPORTED",
  HELPER_NOT_FOUND: "HELPER_NOT_FOUND",
  HELPER_EXECUTION_FAILED: "HELPER_EXECUTION_FAILED",
  TIMEOUT: "TIMEOUT",
  ABORTED: "ABORTED",
  WINDOW_NOT_FOUND: "WINDOW_NOT_FOUND",
  WINDOW_BINDING_MISMATCH: "WINDOW_BINDING_MISMATCH",
  WINDOW_MINIMIZED: "WINDOW_MINIMIZED",
  WINDOW_HIDDEN: "WINDOW_HIDDEN",
  WINDOW_CLOAKED: "WINDOW_CLOAKED",
  WINDOW_EMPTY_BOUNDS: "WINDOW_EMPTY_BOUNDS",
  WINDOW_NOT_FOREGROUND: "WINDOW_NOT_FOREGROUND",
  ACTIVATION_FAILED: "ACTIVATION_FAILED",
  OUT_OF_ALLOWED_REGION: "OUT_OF_ALLOWED_REGION",
  TARGET_OCCLUDED: "TARGET_OCCLUDED",
  FOCUS_LOST_DURING_INPUT: "FOCUS_LOST_DURING_INPUT",
  INPUT_INJECTION_BLOCKED: "INPUT_INJECTION_BLOCKED",
  ACCESS_DENIED: "ACCESS_DENIED",
  TOOL_NOT_FOUND: "TOOL_NOT_FOUND",
  TOOL_LOAD_FAILED: "TOOL_LOAD_FAILED",
  CANCELLED: "CANCELLED",
} as const;

export type DesktopOperatorPortErrorCode =
  (typeof DESKTOP_OPERATOR_PORT_ERROR_CODES)[keyof typeof DESKTOP_OPERATOR_PORT_ERROR_CODES];

export interface DesktopOperatorPortErrorOptions {
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** desktop-operator 端口统一结构化错误。 */
export class DesktopOperatorPortError extends Error {
  readonly code: DesktopOperatorPortErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: DesktopOperatorPortErrorCode,
    message: string,
    options?: DesktopOperatorPortErrorOptions,
  ) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "DesktopOperatorPortError";
    this.code = code;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }
}

/** 判断未知值是否为 DesktopOperatorPortError。 */
export function isDesktopOperatorPortError(
  value: unknown,
): value is DesktopOperatorPortError {
  return value instanceof DesktopOperatorPortError;
}

/** desktop-operator 宿主抽象端口。 */
export interface DesktopOperatorPort {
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
