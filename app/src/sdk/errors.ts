/** SDK 对外统一错误。 */
export class KotanaSdkError extends Error {
  /** 稳定错误码。 */
  readonly code: string;

  /** 创建 SDK 错误。 */
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "KotanaSdkError";
    this.code = code;
  }
}

/** SDK 对外统一的取消错误。 */
export class KotanaCancellationError extends KotanaSdkError {
  /** 创建取消错误。 */
  constructor(options?: ErrorOptions) {
    super("CANCELLED", "Kotana 交互已取消", options);
    this.name = "KotanaCancellationError";
  }
}

/** 判断错误是否为 SDK 取消错误。 */
export function isKotanaCancellationError(error: unknown): error is KotanaCancellationError {
  return error instanceof KotanaCancellationError ||
    (error instanceof Error && (error.name === "AbortError" || error.name === "KotanaCancellationError"));
}

/** 将底层错误转换为 SDK 稳定错误；未知错误保留原始对象。 */
export function normalizeSdkError(error: unknown): unknown {
  if (isKotanaCancellationError(error)) {
    return error instanceof KotanaCancellationError
      ? error
      : new KotanaCancellationError({ cause: error });
  }

  return error;
}
