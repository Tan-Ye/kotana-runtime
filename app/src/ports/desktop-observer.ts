/**
 * desktop-observer 宿主端口契约。
 *
 * 与独立工具 `tools/desktop-observer`（schemaVersion: 1）1:1 对齐；
 * 本模块仅定义纯类型、错误码常量与结构化错误类，不依赖工具源码或操作系统 API。
 */

/** 强绑定窗口目标：防止多实例 PID/HWND 复用串号。 */
export interface DesktopWindowTarget {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
}

export interface DesktopPixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DesktopImageSize {
  readonly width: number;
  readonly height: number;
}

export type DesktopCropRect =
  | {
      readonly unit: "normalized";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly unit: "pixels";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };

export type DesktopCoordinateSpace = "window" | "client";

export type DesktopWindowState =
  | "normal"
  | "minimized"
  | "maximized"
  | "hidden"
  | "cloaked";

export interface DesktopWindowInfo {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
  readonly processStartTimeIso: string;
  readonly processName: string;
  readonly executablePath: string;
  readonly title: string;
  readonly className: string;
  readonly state: DesktopWindowState;
  readonly bounds: DesktopPixelRect;
  readonly clientBounds: DesktopPixelRect;
  readonly dpi: number;
  readonly scaleFactor: number;
  readonly isForeground: boolean;
  readonly isMinimized: boolean;
  readonly isVisible: boolean;
  readonly isCloaked: boolean;
  readonly zOrder: number;
}

export interface DesktopListWindowsFilter {
  readonly processName?: string;
  readonly titleContains?: string;
  readonly pid?: number;
  readonly includeMinimized?: boolean;
  readonly includeHidden?: boolean;
  readonly includeCloaked?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface DesktopListWindowsResult {
  readonly schemaVersion: 1;
  readonly windows: readonly DesktopWindowInfo[];
  readonly total: number;
  readonly skippedInaccessible: number;
}

export interface DesktopCallOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface DesktopInspectWindowResult {
  readonly schemaVersion: 1;
  readonly window: DesktopWindowInfo;
  readonly capturable: boolean;
  readonly uncapturableReason?: string;
}

export interface DesktopCaptureOptions extends DesktopCallOptions {
  readonly crop?: DesktopCropRect;
  readonly coordinateSpace?: DesktopCoordinateSpace;
  readonly outputPath?: string;
  readonly includeBase64?: boolean;
}

export interface DesktopFrameFingerprint {
  readonly sha256: string;
  readonly dHash: string;
  readonly meanLuma: number;
  readonly lumaStdDev: number;
  readonly isLikelyBlank: boolean;
}

export interface DesktopCaptureResult {
  readonly schemaVersion: 1;
  readonly target: DesktopWindowTarget;
  readonly windowSize: DesktopImageSize;
  readonly coordinateSpace: DesktopCoordinateSpace;
  readonly appliedCrop: DesktopPixelRect;
  readonly imageSize: DesktopImageSize;
  readonly dpi: number;
  readonly scaleFactor: number;
  readonly outputPath: string | null;
  readonly imageBase64?: string;
  readonly byteLength: number;
  readonly fingerprint: DesktopFrameFingerprint;
  readonly capturedAt: string;
  readonly durationMs: number;
}

export interface DesktopDiffOptions extends DesktopCallOptions {
  readonly pixelDeltaThreshold?: number;
  readonly minChangedPixelRatio?: number;
  readonly minDHashDistance?: number;
}

export interface DesktopDiffResult {
  readonly schemaVersion: 1;
  readonly changed: boolean;
  readonly exactMatch: boolean;
  readonly dimensionsMatch: boolean;
  readonly reason: string;
  readonly beforeSize: DesktopImageSize;
  readonly afterSize: DesktopImageSize;
  readonly changedPixelCount: number;
  readonly totalPixelCount: number;
  readonly changedPixelRatio: number;
  readonly meanAbsDiff: number;
  readonly dHashDistance: number;
  readonly changedBounds: DesktopPixelRect | null;
  readonly thresholds: {
    readonly pixelDeltaThreshold: number;
    readonly minChangedPixelRatio: number;
    readonly minDHashDistance: number;
  };
  readonly durationMs: number;
}

export interface DesktopOcrImageOptions extends DesktopCallOptions {
  readonly language?: string;
  readonly scaleFactor?: number;
}

export interface DesktopOcrWindowOptions extends DesktopOcrImageOptions {
  readonly crop?: DesktopCropRect;
  readonly coordinateSpace?: DesktopCoordinateSpace;
}

export interface DesktopOcrResult {
  readonly schemaVersion: 1;
  readonly engine: "winrt-ocr";
  readonly language: string;
  readonly scaleFactor: number;
  readonly imageSize: DesktopImageSize;
  readonly text: string;
  readonly normalizedText: string;
  readonly textSha256: string;
  readonly lines: readonly {
    readonly text: string;
    readonly bounds: DesktopPixelRect;
    readonly words: readonly {
      readonly text: string;
      readonly bounds: DesktopPixelRect;
    }[];
  }[];
  readonly durationMs: number;
}

export interface DesktopUiaTreeOptions extends DesktopCallOptions {
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly includeOffscreen?: boolean;
}

export interface DesktopUiaNode {
  readonly controlType: string;
  readonly name: string;
  readonly automationId: string;
  readonly className: string;
  readonly bounds: DesktopPixelRect;
  readonly isEnabled: boolean;
  readonly isOffscreen: boolean;
  readonly valuePreview?: string;
  readonly children: readonly DesktopUiaNode[];
}

export interface DesktopUiaTreeResult {
  readonly schemaVersion: 1;
  readonly target: DesktopWindowTarget;
  readonly root: DesktopUiaNode;
  readonly nodeCount: number;
  readonly truncated: boolean;
  readonly maxDepthReached: boolean;
  readonly durationMs: number;
}

/** 稳定错误码集合（与工具 21 个错误码 1:1 对齐，并补充宿主适配器错误码）。 */
export const DESKTOP_OBSERVER_PORT_ERROR_CODES = {
  INVALID_CONFIG: "INVALID_CONFIG",
  INVALID_TARGET: "INVALID_TARGET",
  INVALID_CROP_RECT: "INVALID_CROP_RECT",
  PATH_OUTSIDE_OUTPUT_DIR: "PATH_OUTSIDE_OUTPUT_DIR",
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
  ACCESS_DENIED: "ACCESS_DENIED",
  CAPTURE_FAILED: "CAPTURE_FAILED",
  IMAGE_READ_FAILED: "IMAGE_READ_FAILED",
  OCR_LANGUAGE_UNAVAILABLE: "OCR_LANGUAGE_UNAVAILABLE",
  OCR_FAILED: "OCR_FAILED",
  UIA_FAILED: "UIA_FAILED",
  TOOL_NOT_FOUND: "TOOL_NOT_FOUND",
  TOOL_LOAD_FAILED: "TOOL_LOAD_FAILED",
  CANCELLED: "CANCELLED",
} as const;

export type DesktopObserverPortErrorCode =
  (typeof DESKTOP_OBSERVER_PORT_ERROR_CODES)[keyof typeof DESKTOP_OBSERVER_PORT_ERROR_CODES];

export interface DesktopObserverPortErrorOptions {
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** desktop-observer 端口统一结构化错误。 */
export class DesktopObserverPortError extends Error {
  readonly code: DesktopObserverPortErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: DesktopObserverPortErrorCode,
    message: string,
    options?: DesktopObserverPortErrorOptions,
  ) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "DesktopObserverPortError";
    this.code = code;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }
}

/** 判断未知值是否为 DesktopObserverPortError。 */
export function isDesktopObserverPortError(
  value: unknown,
): value is DesktopObserverPortError {
  return value instanceof DesktopObserverPortError;
}

/** desktop-observer 宿主抽象端口。 */
export interface DesktopObserverPort {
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
