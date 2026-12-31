/**
 * desktop-operator 稳定错误码集合。
 * 调用方应仅依据 code 字段判断失败类型，不得依赖 message 文本匹配。
 * 与 native/src/protocol.rs 中的 error_codes 严格一一对应。
 */
export const DESKTOP_OPERATOR_ERROR_CODES = {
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
} as const;

export type DesktopOperatorErrorCode =
  (typeof DESKTOP_OPERATOR_ERROR_CODES)[keyof typeof DESKTOP_OPERATOR_ERROR_CODES];

const VALID_ERROR_CODE_SET: ReadonlySet<string> = new Set(
  Object.values(DESKTOP_OPERATOR_ERROR_CODES),
);

/** 判断字符串是否为已注册的稳定错误码。 */
export function isKnownErrorCode(value: string): value is DesktopOperatorErrorCode {
  return VALID_ERROR_CODE_SET.has(value);
}

export interface DesktopOperatorErrorOptions {
  /** 额外的结构化诊断信息（严禁包含敏感信息或遮挡窗口标题/进程名）。 */
  readonly details?: Readonly<Record<string, unknown>>;
  /** 原始底层错误。 */
  readonly cause?: unknown;
}

export interface SerializedDesktopOperatorError {
  readonly name: "DesktopOperatorError";
  readonly code: DesktopOperatorErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/**
 * 统一结构化错误类型，兼容零构建原生类型剥离（不使用构造函数参数属性）。
 */
export class DesktopOperatorError extends Error {
  readonly code: DesktopOperatorErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: DesktopOperatorErrorCode,
    message: string,
    options?: DesktopOperatorErrorOptions,
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "DesktopOperatorError";
    this.code = code;
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }

  /**
   * 序列化为可安全写入 JSON / stderr 的纯对象。
   */
  toJSON(): SerializedDesktopOperatorError {
    const out: {
      name: "DesktopOperatorError";
      code: DesktopOperatorErrorCode;
      message: string;
      details?: Readonly<Record<string, unknown>>;
    } = {
      name: "DesktopOperatorError",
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
 * 判断未知值是否为 DesktopOperatorError 实例。
 */
export function isDesktopOperatorError(value: unknown): value is DesktopOperatorError {
  return value instanceof DesktopOperatorError;
}
