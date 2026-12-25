import type {
  Memory,
  MemorySessionKind,
  MemorySource,
  MemoryStatus,
} from "../domain/memory.js";

/** 查询记忆列表时使用的筛选条件。 */
export interface MemoryListOptions {
  /** 只返回指定生命周期状态的记忆。 */
  readonly status?: MemoryStatus;
  /** 要求记忆包含这些标签。 */
  readonly tags?: readonly string[];
  /** 只返回指定来源渠道的记忆。 */
  readonly source?: MemorySource;
  /** 只返回指定会话类型的记忆。 */
  readonly sessionKind?: MemorySessionKind;
  /** 只返回指定主题键的记忆（兼容旧数据的 metadata.key）。 */
  readonly topicKey?: string;
  /** 是否包含已过期记忆；默认 true 以保持原始列表全量可见。 */
  readonly includeExpired?: boolean;
  /** 配合 `includeExpired: false` 使用的当前时间（ISO 8601）。 */
  readonly now?: string;
}

/** 搜索本地记忆时使用的选项。 */
export interface MemorySearchOptions {
  /** 只搜索指定生命周期状态的记忆。 */
  readonly status?: MemoryStatus;
  /** 最多返回多少条匹配记忆。 */
  readonly limit?: number;
}

/**
 * 模型无关的记忆持久化端口。
 *
 * 记忆原文必须由实现持久化保存；搜索结果只能是从原始记忆派生出的结果。
 */
export interface MemoryStore {
  /** 创建新记忆，已存在相同 ID 时拒绝覆盖。 */
  create(memory: Memory): Promise<void>;

  /** 按 ID 读取记忆；不存在时返回 null。 */
  get(memoryId: string): Promise<Memory | null>;

  /** 保存记忆快照，允许新增或覆盖。 */
  save(memory: Memory): Promise<void>;

  /** 列出记忆；默认返回全部状态。 */
  list(options?: MemoryListOptions): Promise<readonly Memory[]>;

  /**
   * 真正删除一条记忆。
   *
   * 返回 true 表示文件被移除，false 表示原本就不存在；归档仍然保留原文，
   * 删除则不可恢复，调用方必须在界面上明确区分两者。
   */
  delete(memoryId: string): Promise<boolean>;

  /** 按本地确定性文本规则搜索记忆。 */
  search(
    query: string,
    options?: MemorySearchOptions,
  ): Promise<readonly Memory[]>;

  /**
   * 在排他临界区内执行跨记录复合操作（例如「查重 → 新建 → 归档旧条目」）。
   *
   * 未实现时由应用层使用进程内串行队列兜底。
   */
  runExclusive?<T>(operation: () => Promise<T>): Promise<T>;
}
