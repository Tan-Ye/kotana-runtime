import type {
  AgentResultLayers,
  ExecutorSelfReport,
  ProcessExitStatus,
} from "../../ports/agent-executor.js";

/** 统一三层结果判定输入。 */
export interface ExecutionResultEvaluationInput {
  /** 是否超时。 */
  readonly timedOut: boolean;
  /** 是否收到取消信号。 */
  readonly cancelled?: boolean;
  /** 适配器层面的调用成功标记（如 agent-scanner 的 ok）。 */
  readonly ok?: boolean;
  /** 进程退出码；未退出或未知时为 null。 */
  readonly exitCode: number | null;
  /** 执行者输出正文。 */
  readonly text: string;
  /**
   * 当执行者未按「完成 / 未完成 / 需要授权」格式回传、但结构化结束事件明确成功时，
   * 是否允许验收通过（目前仅 dsh headless 在 `reasonKind === "completed"` 时启用）。
   */
  readonly acceptUnformattedOnCompleted?: boolean;
}

/**
 * 统一计算三层执行结果：
 * 1. `processExit`：客观进程退出状态；
 * 2. `selfReport`：按回传首行前缀解析的执行者自述；
 * 3. `acceptance`：Kotana 最终业务验收结论。
 */
export function evaluateExecutionResult(
  input: ExecutionResultEvaluationInput,
): AgentResultLayers {
  const processExit = resolveProcessExit(input);
  const selfReport = resolveSelfReport(input.text);
  const acceptance = resolveAcceptance(
    processExit,
    selfReport,
    input.ok,
    input.acceptUnformattedOnCompleted === true,
  );

  return { processExit, selfReport, acceptance };
}

/** 第一层：判定进程退出事实。 */
function resolveProcessExit(
  input: ExecutionResultEvaluationInput,
): ProcessExitStatus {
  if (input.cancelled === true) return "cancelled";
  if (input.timedOut) return "timed-out";
  if (input.exitCode === 0 && input.ok !== false) return "exited-zero";
  if (input.exitCode === null && input.ok === true) return "exited-zero";
  if (input.exitCode !== null && input.exitCode !== 0) return "exited-nonzero";
  if (input.ok === false) return "spawn-error";
  return "unknown";
}

/** 第二层：判定执行者自述（按首行非空文本）。 */
function resolveSelfReport(text: string): ExecutorSelfReport {
  if (text.trim() === "") return "empty";

  const first = (text.split(/\r?\n/u).map((line) => line.trim()).find(Boolean) ?? "").trim();
  if (first.startsWith("需要授权")) return "needs-approval";
  if (first.startsWith("未完成")) return "failed";
  if (first.startsWith("完成")) return "done";
  return "unformatted";
}

/** 第三层：综合进程退出事实与执行者自述得出业务验收结论。 */
function resolveAcceptance(
  processExit: ProcessExitStatus,
  selfReport: ExecutorSelfReport,
  ok: boolean | undefined,
  acceptUnformattedOnCompleted: boolean,
): AgentResultLayers["acceptance"] {
  if (processExit === "cancelled") return "cancelled";
  if (processExit === "timed-out") return "timed-out";
  if (
    processExit === "spawn-error" ||
    processExit === "exited-nonzero" ||
    ok === false
  ) {
    return "failed";
  }

  if (selfReport === "needs-approval") return "needs-approval";
  if (selfReport === "failed") return "failed";
  if (selfReport === "done") return "done";
  if (
    selfReport === "unformatted" &&
    acceptUnformattedOnCompleted &&
    processExit === "exited-zero"
  ) {
    return "done";
  }

  return "failed";
}
