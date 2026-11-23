import type { RuntimeState } from "../domain/runtime-state.js";

/** 运行状态快照持久化端口。 */
export interface RuntimeStateStore {
  /** 读取当前运行状态；尚未初始化时返回 null。 */
  get(): Promise<RuntimeState | null>;

  /** 覆盖保存当前运行状态快照。 */
  save(state: RuntimeState): Promise<void>;
}
