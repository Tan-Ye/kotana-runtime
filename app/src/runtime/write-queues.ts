import { FileWriteQueue } from "persistent-memory/adapters";

/**
 * 按文件冲突域划分的运行时写入队列集合（KRT-206）。
 *
 * 设计说明：
 * - 单进程内按相互独立的持久化目录/文件集合拆分队列，避免日志清理、记忆写入或
 *   用量记账阻塞会话读改写等高频交互路径；
 * - 同一冲突域内部仍共享同一条可重入串行队列（例如 `factLogs` 覆盖全部只增不减
 *   JSONL 日志及其清理探针 `FileFactLogProbe`），保证原子性与零竞态；
 * - 本队列仅负责单进程内串行互斥；跨进程互斥由启动层的 `instanceLock` 负责。
 */
export interface RuntimeWriteQueues {
  /** 会话快照与活动会话指针（sessions/）。 */
  readonly sessions: FileWriteQueue;
  /** 长期记忆与派生嵌入缓存（memories/）。 */
  readonly memory: FileWriteQueue;
  /** 运行模式、急停、引导、告警状态与角色配置。 */
  readonly runtimeState: FileWriteQueue;
  /** 审计、运行日志、审批、派活记录、用量/预算账本、监听记录与容量清理探针。 */
  readonly factLogs: FileWriteQueue;
  /** 个体核心状态、人格审计与兼容人格档案（individual/）。 */
  readonly individual: FileWriteQueue;
  /** 自主生活引擎、个人空间与成长反思（life/、home/、growth/）。 */
  readonly life: FileWriteQueue;
  /** 多维人际关系档案（relations/）。 */
  readonly relations: FileWriteQueue;
  /** 环境感知快照与审计（environment/）。 */
  readonly environment: FileWriteQueue;
  /** 多模态与受控空间记录（multimodal/）。 */
  readonly multimodal: FileWriteQueue;
  /** 主动关心设置与投递记录。 */
  readonly proactive: FileWriteQueue;
}

/** 创建 10 个相互独立的存储域写入队列。 */
export function createScopedWriteQueues(): RuntimeWriteQueues {
  return {
    sessions: new FileWriteQueue(),
    memory: new FileWriteQueue(),
    runtimeState: new FileWriteQueue(),
    factLogs: new FileWriteQueue(),
    individual: new FileWriteQueue(),
    life: new FileWriteQueue(),
    relations: new FileWriteQueue(),
    environment: new FileWriteQueue(),
    multimodal: new FileWriteQueue(),
    proactive: new FileWriteQueue(),
  };
}
