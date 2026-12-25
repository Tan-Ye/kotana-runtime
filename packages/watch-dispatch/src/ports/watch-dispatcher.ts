import type { WatchRule } from "../domain/watch.js";
import type { WatchDirectoryEntry } from "./watch-file-system.js";

/** 自动派单交给宿主派活链路的状态。 */
export type WatchDispatchStatus =
  | "blocked"
  | "rejected"
  | "completed"
  | "failed"
  | "timed-out"
  | "cancelled"
  | "needs-approval";

/** 一次自动派活的输入。 */
export interface WatchDispatchInput {
  /** 渲染后的完整任务文本。 */
  readonly text: string;
  readonly rule: WatchRule;
  readonly file: WatchDirectoryEntry;
  readonly fingerprint: string;
}

/** 一次自动派活的结果。 */
export interface WatchDispatchResult {
  readonly status: WatchDispatchStatus;
  readonly dispatchId?: string;
  readonly agentId?: string;
  readonly agentName?: string;
  readonly capability?: string;
  readonly capabilityLabel?: string;
  readonly message?: string;
  readonly error?: string;
}

/** 宿主派活端口；实现方必须走现有风险判定与能力路由。 */
export interface WatchDispatcher {
  dispatch(input: WatchDispatchInput): Promise<WatchDispatchResult>;
}

/** 结果通知端口；失败不允许影响记录与其它规则。 */
export interface WatchNotifier {
  notify(text: string): Promise<void>;
}
