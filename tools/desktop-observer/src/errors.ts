/**
 * desktop-observer 稳定错误码集合。
 * 调用方应仅依据 code 字段判断失败类型，不得依赖 message 文本匹配。
 */
export const DESKTOP_OBSERVER_ERROR_CODES = {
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
} as const;

export type DesktopObserverErrorCode =
  (typeof DESKTOP_OBSERVER_ERROR_CODES)[keyof typeof DESKTOP_OBSERVER_ERROR_CODES];

const VALID_ERROR_CODE_SET: ReadonlySet<string> = new Set(
  Object.values(DESKTOP_OBSERVER_ERROR_CODES),
);

/** 判断字符串是否为已注册的稳定错误码。 */
export function isKnownErrorCode(value: string): value is DesktopObserverErrorCode {
  return VALID_ERROR_CODE_SET.has(value);
}

export interface DesktopObserverErrorOptions {
  /** 额外的结构化诊断信息（严禁包含敏感信息）。 */
  readonly details?: Readonly<Record<string, unknown>>;
  /** 原始底层错误。 */
  readonly cause?: unknown;
}

export interface SerializedDesktopObserverError {
  readonly name: "DesktopObserverError";
  readonly code: DesktopObserverErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/**
 * 统一结构化错误类型，兼容零构建原生类型剥离（不使用构造函数参数属性）。
 */
export class DesktopObserverError extends Error {
  readonly code: DesktopObserverErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: DesktopObserverErrorCode,
    message: string,
    options?: DesktopObserverErrorOptions,
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "DesktopObserverError";
    this.code = code;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }

  /**
   * 序列化为可安全写入 JSON / stderr 的纯对象。
   */
  toJSON(): SerializedDesktopObserverError {
    const out: {
      name: "DesktopObserverError";
      code: DesktopObserverErrorCode;
      message: string;
      details?: Readonly<Record<string, unknown>>;
    } = {
      name: "DesktopObserverError",
      code: this.code,
      message: this.message,
    };
    if (this.details !== undefined) {
      out.details = this.details;
    }
    return out;
  }
}

/**
 * 判断未知值是否为 DesktopObserverError 实例。
 */
export function isDesktopObserverError(value: unknown): value is DesktopObserverError {
  return value instanceof DesktopObserverError;
}
