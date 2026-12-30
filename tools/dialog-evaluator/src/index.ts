/**
 * dialog-evaluator 零副作用库入口。
 *
 * 仅导出类构造函数、类型化错误类与 TypeScript 类型；导入本模块不读 argv、
 * 不访问文件系统、不发起任何网络请求。
 */
export { DialogEvaluator } from "./evaluator.ts";
export { DialogEvaluatorError } from "./errors.ts";
export type { DialogEvaluatorErrorCode } from "./errors.ts";
export type {
  DialogAssertions,
  DialogCheckResult,
  DialogComparisonReport,
  DialogComparisonRow,
  DialogEvalReport,
  DialogEvaluateOptions,
  DialogEvaluatorOptions,
  DialogHistoryMessage,
  DialogMessage,
  DialogScenario,
  DialogScenarioResult,
  DialogScenarioStatus,
  DialogSummaryStats,
} from "./evaluator.ts";
