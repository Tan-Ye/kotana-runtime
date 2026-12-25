import { ExclusiveQueue } from "../../domain/exclusive-queue.js";

/**
 * 文件写入队列。
 *
 * 同一个队列中的写操作严格按提交顺序执行，避免多个异步调用同时
 * 修改同一数据目录时互相覆盖或交错写入。操作失败不会阻塞后续操作。
 *
 * 继承自进程内可重入串行队列：当上层复合事务（如「查重 → 新建 → 归档旧条目」）
 * 已持有本队列临界区时，内部再次调用 `enqueue` 或 `drain` 会直接放行而不死锁，
 * 临界区之外的并发调用仍需等待整个事务完成。
 */
export class FileWriteQueue extends ExclusiveQueue {}
