import { createDomainId } from "./identity.js";
import { normalizeIsoTimestamp } from "./time.js";

/** Kotana 第一阶段支持的运行模式。 */
export type Mode = "leisure" | "work";

/** 创建模式状态时允许传入的字段。 */
export interface CreateModeStateInput {
  /** 初始模式，未指定时默认为休闲模式。 */
  mode?: Mode;
  /** 测试或数据恢复时可指定模式生效时间。 */
  changedAt?: string;
  /** 测试或数据恢复时可指定稳定 ID。 */
  id?: string;
}

/** 当前运行模式及其最近一次变更信息。 */
export interface ModeState {
  /** 模式状态唯一标识。 */
  readonly id: string;
  /** 当前模式。 */
  readonly mode: Mode;
  /** 当前模式生效时间。 */
  readonly changedAt: string;
}

/** 创建一个初始模式状态，默认从休闲模式开始。 */
export function createModeState(
  input: CreateModeStateInput = {},
): ModeState {
  return {
    id: input.id?.trim() || createDomainId(),
    mode: input.mode ?? "leisure",
    changedAt: normalizeIsoTimestamp(input.changedAt, "模式变更时间"),
  };
}

/**
 * 切换运行模式并返回新的状态对象。
 * 切换到当前模式时保持幂等，不更新时间也不创建新对象。
 */
export function switchMode(
  state: ModeState,
  mode: Mode,
  changedAt?: string,
): ModeState {
  if (state.mode === mode) {
    return state;
  }

  return {
    ...state,
    mode,
    changedAt: normalizeIsoTimestamp(changedAt, "模式变更时间"),
  };
}





