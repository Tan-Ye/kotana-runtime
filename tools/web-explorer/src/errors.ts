/**
 * web-explorer 稳定错误码集合。
 * 调用方应仅依据 code 字段判断失败类型，不得依赖 message 文本匹配。
 */
export const WEB_EXPLORER_ERROR_CODES = {
  INVALID_CONFIG: "INVALID_CONFIG",
  INVALID_URL: "INVALID_URL",
  SSRF_BLOCKED: "SSRF_BLOCKED",
  TOO_MANY_REDIRECTS: "TOO_MANY_REDIRECTS",
  RESPONSE_TOO_LARGE: "RESPONSE_TOO_LARGE",
  UNSUPPORTED_CONTENT_TYPE: "UNSUPPORTED_CONTENT_TYPE",
  BLOCKED_BY_GATE: "BLOCKED_BY_GATE",
  RATE_LIMITED: "RATE_LIMITED",
  TIMEOUT: "TIMEOUT",
  NETWORK_ERROR: "NETWORK_ERROR",
  HTTP_ERROR: "HTTP_ERROR",
  PARSE_ERROR: "PARSE_ERROR",
  SEARCH_NOT_CONFIGURED: "SEARCH_NOT_CONFIGURED",
} as const;

export type WebExplorerErrorCode =
  (typeof WEB_EXPLORER_ERROR_CODES)[keyof typeof WEB_EXPLORER_ERROR_CODES];

export interface WebExplorerErrorOptions {
  /** 关联的 HTTP 状态码（若有）。 */
  readonly statusCode?: number;
  /** 关联的目标 URL（严禁包含凭据或 API Key）。 */
  readonly url?: string;
  /** 额外的结构化诊断信息（严禁包含敏感凭据）。 */
  readonly details?: Readonly<Record<string, unknown>>;
  /** 原始底层错误。 */
  readonly cause?: unknown;
}

export interface SerializedWebExplorerError {
  readonly name: "WebExplorerError";
  readonly code: WebExplorerErrorCode;
  readonly message: string;
  readonly statusCode?: number;
  readonly url?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/**
 * 统一结构化错误类型，兼容零构建原生类型剥离（不使用构造函数参数属性）。
 */
export class WebExplorerError extends Error {
  readonly code: WebExplorerErrorCode;
  readonly statusCode?: number;
  readonly url?: string;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: WebExplorerErrorCode,
    message: string,
    options?: WebExplorerErrorOptions,
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "WebExplorerError";
    this.code = code;
    if (options?.statusCode !== undefined) {
      this.statusCode = options.statusCode;
    }
    if (options?.url !== undefined) {
      this.url = options.url;
    }
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }

  /**
   * 序列化为可安全写入 JSON / stderr 的纯对象，不包含堆栈与底层敏感对象。
   */
  toJSON(): SerializedWebExplorerError {
    const out: {
      name: "WebExplorerError";
      code: WebExplorerErrorCode;
      message: string;
      statusCode?: number;
      url?: string;
      details?: Readonly<Record<string, unknown>>;
    } = {
      name: "WebExplorerError",
      code: this.code,
      message: this.message,
    };
    if (this.statusCode !== undefined) {
      out.statusCode = this.statusCode;
    }
    if (this.url !== undefined) {
      out.url = this.url;
    }
    if (this.details !== undefined) {
      out.details = this.details;
    }
    return out;
  }
}

/**
 * 判断未知值是否为 WebExplorerError 实例。
 */
export function isWebExplorerError(value: unknown): value is WebExplorerError {
  return value instanceof WebExplorerError;
}
