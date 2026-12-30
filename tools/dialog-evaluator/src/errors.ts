/** dialog-evaluator 稳定错误码。 */
export type DialogEvaluatorErrorCode =
  | "INVALID_ARGUMENT"
  | "INVALID_SCENARIO"
  | "INVALID_REPORT"
  | "PATH_NOT_ABSOLUTE"
  | "FILE_NOT_FOUND"
  | "RUN_FAILED";

/** 带稳定错误码的评测工具异常。 */
export class DialogEvaluatorError extends Error {
  readonly code: DialogEvaluatorErrorCode;

  constructor(code: DialogEvaluatorErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DialogEvaluatorError";
    this.code = code;
  }
}
