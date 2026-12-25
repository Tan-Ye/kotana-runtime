import type { WriteQueue } from "../../ports/write-queue.js";

/**
 * 零依赖的进程内串行写入队列。
 *
 * 供未注入外部共享队列的文件存储默认使用，保证同一存储实例内的文件写入
 * 按入队顺序依次落盘，单个操作失败不会阻塞后续队列执行。
 */
export class SerialWriteQueue implements WriteQueue {
  private tail: Promise<void> = Promise.resolve();

  /** 串行执行一个异步写操作。 */
  enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.tail.then(operation, operation);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 等待当前挂起的写入全部结束。 */
  async drain(): Promise<void> {
    await this.tail;
  }
}
