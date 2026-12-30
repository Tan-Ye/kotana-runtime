/** retrieval-evaluator 稳定错误码。 */
export type RetrievalEvaluatorErrorCode =
  | "INVALID_ARGUMENT"
  | "INVALID_DATASET"
  | "INVALID_STRATEGY"
  | "INVALID_REPORT"
  | "PATH_NOT_ABSOLUTE"
  | "FILE_NOT_FOUND"
  | "STRATEGY_FAILED";

/** 带稳定错误码的检索评测工具异常。 */
export class RetrievalEvaluatorError extends Error {
  readonly code: RetrievalEvaluatorErrorCode;

  constructor(code: RetrievalEvaluatorErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RetrievalEvaluatorError";
    this.code = code;
  }
}
