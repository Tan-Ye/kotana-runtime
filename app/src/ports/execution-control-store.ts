/**
 * 执行控制状态的持久化端口。
 *
 * 急停状态需要跨进程重启保留：恢复必须由用户显式操作，不能因为重启就
 * 悄悄恢复接受任务。读取使用同步方式，保证 Runtime 组装完成后即可参与
 * 新任务的放行判断。
 */
import type { ExecutionControlState } from "../domain/execution-control.js";

/** 执行控制状态存储。 */
export interface ExecutionControlStore {
  /** 同步读取当前状态；文件不存在或损坏时返回未暂停。 */
  load(): ExecutionControlState;

  /** 持久化最新状态。 */
  save(state: ExecutionControlState): Promise<void>;
}
