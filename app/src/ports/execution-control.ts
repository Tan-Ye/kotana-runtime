/**
 * 全局执行控制端口。
 *
 * 派活服务与桌面任务服务通过它读取暂停状态，并在急停时登记中止器：
 * - `isPaused()` 用于拒绝新任务；
 * - `registerStopHandler()` 让派活服务在急停时把正在运行与排队的任务落到终态；
 * - `registerRun()` 让不经过派活链路的桌面任务也能被同一键急停中止。
 *
 * 具体状态与持久化由应用层实现，本端口不依赖文件系统。
 */
export interface ExecutionControl {
  /** 当前是否暂停接受新任务。 */
  isPaused(): boolean;

  /** 注册急停时执行的停止逻辑；返回本次停止的任务数量。 */
  registerStopHandler(handler: (reason: string) => Promise<number>): void;

  /**
   * 登记一个可被急停中止的运行。
   *
   * 返回注销函数；运行结束时必须调用，避免急停误伤已结束的控制器。
   */
  registerRun(controller: AbortController): () => void;
}
