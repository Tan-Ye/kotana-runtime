/**
 * 执行代理（下属）的端口。
 *
 * 管家只负责派活和验收，具体干活的是这个端口背后的实现：
 * 当前唯一实现是 dsh headless，未来可以换成别的执行器。
 */

/** 派给下属的一份活。 */
export interface AgentTask {
  /** 任务 id，用于留痕与汇报对应。 */
  readonly id: string;
  /** 工单全文（已由上层按模板装配好）。 */
  readonly prompt: string;
  /** 下属的工作目录，必须显式指定。 */
  readonly cwd: string;
  /** 目标 agent id；由派活选择决定，未提供时使用默认执行器。 */
  readonly agentId?: string;
  /** 超时时间，单位为毫秒；未提供时由实现使用默认值。 */
  readonly timeoutMs?: number;
}

/** 下属执行期间产生的进度事件。 */
export interface AgentEvent {
  /** 事件类别；未知类别统一归为 status。 */
  readonly kind: "status" | "thinking" | "tool_call" | "tool_result" | "text" | "final";
  /** 原始事件对象，便于上层按需读取字段。 */
  readonly raw: Record<string, unknown>;
  /** 产生时间，ISO 字符串。 */
  readonly at: string;
}

/** 验收结论。 */
export type AgentOutcome = "done" | "failed" | "needs-approval" | "timed-out";

/** 一次派活的最终结果。 */
export interface AgentResult {
  /** 验收结论。 */
  readonly outcome: AgentOutcome;
  /** 下属的原话（final.text）；超时或未输出时为空字符串。 */
  readonly text: string;
  /** 执行期间收到的全部事件。 */
  readonly events: readonly AgentEvent[];
  /** 进程退出码；未正常退出时为 null。 */
  readonly exitCode: number | null;
  /** 从开始到结束的耗时，单位为毫秒。 */
  readonly durationMs: number;
}

/** 执行代理端口。 */
export interface AgentExecutor {
  /**
   * 执行一份活。
   *
   * 实现必须自行处理超时与失败，永远返回结果而不抛异常；
   * 这样管家不需要区分「下属失败」和「派发失败」。
   */
  run(
    task: AgentTask,
    onEvent?: (event: AgentEvent) => void,
  ): Promise<AgentResult>;
}
