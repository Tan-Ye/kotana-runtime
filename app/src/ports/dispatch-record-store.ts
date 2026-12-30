/**
 * 派活记录端口。
 *
 * 每次派活都按生命周期追加事件，最新状态由事件归并得出；
 * 这是 `/task status`、取消与重启恢复的事实来源。
 *
 * 中间步骤与生命周期分开：状态机仍只写 `dispatch-events.jsonl`，
 * agent 的工具调用、思考摘要与最终回传写进步骤事件，避免污染状态判断。
 */
import type { ActionableError } from "../domain/actionable-error.js";

/** 派活生命周期状态。 */
export type DispatchRecordStatus =
  | "submitted"
  | "planned"
  | "dispatched"
  | "running"
  | "cancellation-requested"
  | "needs-approval"
  | "completed"
  | "failed"
  | "timed-out"
  | "cancelled";

/** 一条派活事件，对应 JSONL 的一行。 */
export interface DispatchRecordEvent {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly status: DispatchRecordStatus;
  readonly at: string;
  /** 任务原文。 */
  readonly text: string;
  /** 规划结果；订阅方按需读取。 */
  readonly plan?: unknown;
  readonly agentId?: string;
  /** 本次派活需要的能力与执行者展示名；用于回看「为什么是他」。 */
  readonly capability?: string;
  readonly capabilityLabel?: string;
  readonly agentName?: string;
  /** 能力路由的首选执行者与实际切换原因。 */
  readonly preferredAgentId?: string;
  readonly preferredAgentName?: string;
  readonly fallbackReason?: string;
  /** 交给管家后生成的工单 ID；用于与验收报告关联，避免重复展示。 */
  readonly stewardTaskId?: string;
  readonly cwd?: string;
  /** 人类可读的附加说明，例如失败原因。 */
  readonly message?: string;
  /** 结构化的可操作错误；旧记录没有该字段时回退到 `message`。 */
  readonly error?: ActionableError;
  /** 总耗时；终态事件写入。 */
  readonly durationMs?: number;
  /** 重试自哪一单；只写在新记录的第一条事件上。 */
  readonly retryOf?: string;
  /** 从回传文本里解析出的产物路径；终态事件写入。 */
  readonly artifacts?: readonly DispatchArtifact[];
  readonly exitCode?: number | null;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly toolCalls?: readonly unknown[];
  readonly conclusion?: string;
}

/** 步骤事件类别。 */
export type DispatchStepKind =
  | "status"
  | "thinking"
  | "tool_call"
  | "tool_result"
  | "text"
  | "final";

/** 一条中间步骤，对应步骤 JSONL 的一行。 */
export interface DispatchStepEvent {
  readonly schemaVersion: 1;
  readonly dispatchId: string;
  readonly at: string;
  readonly kind: DispatchStepKind;
  /** 时间线上的一行标题，例如「工具调用：read_file」。 */
  readonly title: string;
  /** 摘要；已脱敏并截断。 */
  readonly detail?: string;
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly durationMs?: number;
}

/** agent 回传的产物。 */
export interface DispatchArtifact {
  readonly label: string;
  readonly path: string;
  readonly kind: "file" | "directory";
}

/** 归并后的派活记录。 */
export interface DispatchRecord {
  readonly id: string;
  readonly status: DispatchRecordStatus;
  readonly text: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly plan?: unknown;
  readonly agentId?: string;
  readonly capability?: string;
  readonly capabilityLabel?: string;
  readonly agentName?: string;
  /** 能力路由的首选执行者与实际切换原因。 */
  readonly preferredAgentId?: string;
  readonly preferredAgentName?: string;
  readonly fallbackReason?: string;
  /** 交给管家后生成的工单 ID；用于与验收报告关联，避免重复展示。 */
  readonly stewardTaskId?: string;
  readonly cwd?: string;
  readonly message?: string;
  readonly error?: ActionableError;
  /** 总耗时；终态时写入。 */
  readonly durationMs?: number;
  /** 重试自哪一单。 */
  readonly retryOf?: string;
  /** 从回传文本里解析出的产物路径。 */
  readonly artifacts?: readonly DispatchArtifact[];
  /** 中间步骤；列表接口默认不读，避免列表变重。 */
  readonly steps?: readonly DispatchStepEvent[];
  readonly exitCode?: number | null;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly toolCalls?: readonly unknown[];
  readonly conclusion?: string;
  /** 该派活的全部生命周期事件，按写入顺序。 */
  readonly events: readonly DispatchRecordEvent[];
}

/** 派活记录存储。 */
export interface DispatchRecordStore {
  /** 追加一条生命周期事件。 */
  append(event: DispatchRecordEvent): Promise<void>;
  /**
   * 尝试追加终态事件；在同一存储队列中检查当前状态，确保取消与完成只有一个生效。
   * 返回实际状态，调用方不能把未生效的结果当作最终状态。
   */
  tryAppendTerminal(
    event: DispatchRecordEvent & {
      readonly status: "completed" | "failed" | "timed-out" | "cancelled";
    },
  ): Promise<{ readonly applied: boolean; readonly status: DispatchRecordStatus | null }>;
  /** 记录取消请求；如果任务已进入终态则拒绝请求。 */
  requestCancellation(
    event: DispatchRecordEvent & { readonly status: "cancellation-requested" },
  ): Promise<{ readonly accepted: boolean; readonly status: DispatchRecordStatus | null }>;
  /** 读取一条派活的归并状态（含 steps）。 */
  get(id: string): Promise<DispatchRecord | null>;
  /** 查找某次失败派活当前仍在执行的重试；用于防止重复派发。 */
  findActiveRetry(sourceId: string): Promise<DispatchRecord | null>;
  /** 读取最近的派活记录，最新在前；默认不读 steps。 */
  list(limit?: number): Promise<readonly DispatchRecord[]>;
  /** 读取所有未进入终态的派活；急停用于避免留下僵尸记录。 */
  listActive(): Promise<readonly DispatchRecord[]>;
  /** 追加一条步骤事件。 */
  appendStep(event: DispatchStepEvent): Promise<void>;
  /** 读取一条派活的全部步骤。 */
  getSteps(dispatchId: string): Promise<readonly DispatchStepEvent[]>;
  /** 批量读取步骤；未命中的派活返回空数组。 */
  listSteps(dispatchIds: readonly string[]): Promise<readonly DispatchStepEvent[]>;
  /**
   * 追加一条验收报告，供主界面历史使用。
   *
   * 报告行与生命周期事件分开存放，保持主界面既有的 `{ at, report }` 结构。
   */
  appendReport(at: string, report: unknown): Promise<void>;
  /** 把上次进程遗留的未完成派活标记为失败；返回处理条数。 */
  recoverInterrupted(): Promise<number>;
}
