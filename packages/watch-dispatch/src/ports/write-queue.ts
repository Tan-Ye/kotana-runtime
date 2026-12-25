/**
 * 持久化写入串行化队列端口。
 *
 * 宿主可将 `persistent-memory` 的 `FileWriteQueue` 或自定义实现按结构注入，
 * 使多个本地文件存储共享同一串行写入顺序，而不必在包依赖上强绑定。
 */
export interface WriteQueue {
  /** 把一个异步写操作排进队列并等待其完成。 */
  enqueue<T>(operation: () => Promise<T>): Promise<T>;
  /** 等待当前队列中已入队的写入全部完成。 */
  drain(): Promise<void>;
}
