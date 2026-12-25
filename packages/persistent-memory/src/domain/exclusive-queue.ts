import { AsyncLocalStorage } from "node:async_hooks";

/**
 * 进程内可重入串行执行队列。
 *
 * 同一队列中的异步操作严格按提交顺序串行执行，操作失败不会阻塞后续任务。
 * 通过 AsyncLocalStorage 支持同一异步调用链上的安全可重入，避免复合临界区内部
 * 再次进入队列时发生死锁。
 */
export class ExclusiveQueue {
  /** 队列尾部；始终被转换为已解决状态，保证队列可以继续运行。 */
  private tail: Promise<void> = Promise.resolve();

  /** 标记当前异步调用链是否已持有本队列临界区。 */
  private readonly reentrantContext = new AsyncLocalStorage<boolean>();

  /** 将一个操作加入队列，并返回该操作的结果。 */
  enqueue<T>(operation: () => Promise<T>): Promise<T> {
    if (this.reentrantContext.getStore() === true) {
      return Promise.resolve().then(operation);
    }

    const runInContext = () => this.reentrantContext.run(true, operation);
    const queuedOperation = this.tail.then(runInContext, runInContext);
    this.tail = queuedOperation.then(
      () => undefined,
      () => undefined,
    );
    return queuedOperation;
  }

  /** 等待当前已经提交的操作全部完成。 */
  async drain(): Promise<void> {
    if (this.reentrantContext.getStore() === true) {
      return;
    }

    await this.tail;
  }
}
