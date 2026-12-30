/**
 * retrieval-evaluator 零副作用库入口。
 *
 * 仅导出类构造函数、类型化错误类与 TypeScript 类型；导入本模块不读 argv、
 * 不访问文件系统、不发起任何网络请求。
 */
export { RetrievalEvaluator } from "./evaluator.ts";
export { RetrievalEvaluatorError } from "./errors.ts";
export type { RetrievalEvaluatorErrorCode } from "./errors.ts";
export type {
  RetrievalComparisonRow,
  RetrievalDataset,
  RetrievalDocument,
  RetrievalEvalReport,
  RetrievalEvaluateOptions,
  RetrievalEvaluatorOptions,
  RetrievalHit,
  RetrievalLatencySummary,
  RetrievalQueryCase,
  RetrievalQueryEvalResult,
  RetrievalReportComparison,
  RetrievalStrategy,
  RetrievalStrategyDelta,
  StrategyEvalSummary,
} from "./evaluator.ts";
