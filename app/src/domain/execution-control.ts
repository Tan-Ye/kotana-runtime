/**
 * 全局执行控制领域模型。
 *
 * 急停是领域规则，而不是界面状态：暂停后不再接受新任务，恢复必须显式操作。
 * 这里只放纯函数与状态结构，不依赖文件系统、进程或 UI；持久化与中止运行中
 * 任务分别由端口和应用服务负责。
 */
import { normalizeIsoTimestamp } from "./time.js";

/** 执行控制的持久化状态。 */
export interface ExecutionControlState {
  /** 是否处于急停（暂停接受新任务）。 */
  readonly paused: boolean;
  /** 进入急停的时间；恢复后清空。 */
  readonly pausedAt?: string;
  /** 进入急停的原因，便于各入口解释。 */
  readonly reason?: string;
}

/** 未急停时的初始状态。 */
export function createExecutionControlState(): ExecutionControlState {
  return { paused: false };
}

/** 进入急停：保留原因与时间，供三个入口展示同一事实。 */
export function pauseExecution(
  state: ExecutionControlState,
  pausedAt: string,
  reason?: string,
): ExecutionControlState {
  const at = normalizeIsoTimestamp(pausedAt, "急停时间");
  const text = reason?.trim();

  return {
    paused: true,
    pausedAt: at,
    ...(text ? { reason: text } : {}),
  };
}

/** 恢复执行：只有显式恢复才清空暂停状态。 */
export function resumeExecution(
  state: ExecutionControlState,
  resumedAt: string,
): ExecutionControlState {
  normalizeIsoTimestamp(resumedAt, "恢复时间");
  return { paused: false };
}

/** 当前是否暂停接受新任务。 */
export function isExecutionPaused(state: ExecutionControlState): boolean {
  return state.paused;
}

/** 急停期间尝试派发新任务时抛出的领域错误。 */
export class ExecutionPausedError extends Error {
  /** 稳定错误码，供渠道生成统一文案。 */
  readonly code = "EXECUTION_PAUSED";

  constructor(message = "已急停：暂停接受新任务，请先恢复执行。") {
    super(message);
    this.name = "ExecutionPausedError";
  }
}

/** 断言当前可以接受新任务；暂停时抛出领域错误。 */
export function assertExecutionAccepting(state: ExecutionControlState): void {
  if (state.paused) {
    throw new ExecutionPausedError();
  }
}

/** 结构校验：从文件恢复时使用。 */
export function isExecutionControlState(
  value: unknown,
): value is ExecutionControlState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    typeof record["paused"] === "boolean" &&
    (record["pausedAt"] === undefined ||
      (typeof record["pausedAt"] === "string" &&
        !Number.isNaN(Date.parse(record["pausedAt"])))) &&
    (record["reason"] === undefined || typeof record["reason"] === "string")
  );
}
