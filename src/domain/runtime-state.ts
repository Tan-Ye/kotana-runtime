import { normalizeIsoTimestamp } from "./time.js";
import { createModeState, type ModeState } from "./mode.js";
import type { Task } from "./task.js";

/** 创建运行状态快照时允许传入的字段。 */
export interface CreateRuntimeStateInput {
  /** 当前模式；未提供时创建默认的休闲模式。 */
  mode?: ModeState;
  /** 当前已知的全部任务。 */
  tasks?: readonly Task[];
  /** 快照更新时间。 */
  updatedAt?: string;
}

/** Kotana 运行时需要恢复的模型无关状态快照。 */
export interface RuntimeState {
  /** 当前运行模式。 */
  readonly mode: ModeState;
  /** 当前已持久化的全部任务。 */
  readonly tasks: readonly Task[];
  /** 快照最近一次更新时间。 */
  readonly updatedAt: string;
}

/** 创建一个默认的运行状态快照。 */
export function createRuntimeState(
  input: CreateRuntimeStateInput = {},
): RuntimeState {
  return {
    mode: input.mode ?? createModeState(),
    tasks: [...(input.tasks ?? [])],
    updatedAt: normalizeIsoTimestamp(input.updatedAt, "运行状态更新时间"),
  };
}
