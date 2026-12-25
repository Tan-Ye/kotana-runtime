import { ExclusiveQueue } from "../domain/exclusive-queue.js";
import {
  archiveMemory as archiveMemoryDomain,
  createMemory as createMemoryDomain,
  isMemoryExpired,
  updateMemory as updateMemoryDomain,
  type ArchiveMemoryOptions,
  type CreateMemoryInput,
  type Memory,
  type UpdateMemoryInput,
} from "../domain/memory.js";
import type {
  MemoryListOptions,
  MemorySearchOptions,
  MemoryStore,
} from "../ports/memory-store.js";

/** MemoryService 的依赖项。 */
export interface MemoryServiceOptions {
  /** 记忆持久化端口。 */
  readonly memoryStore: MemoryStore;
  /** 当前时间函数，测试时可以注入固定时间。 */
  readonly now?: () => string;
}

/** 创建记忆时由应用服务接收的输入。 */
export type CreateMemoryCommand = CreateMemoryInput;

/** 更新记忆时由应用服务接收的输入。 */
export type UpdateMemoryCommand = UpdateMemoryInput;

/** 批量归档过期记忆的可选参数。 */
export interface ArchiveExpiredOptions {
  /** 指定判定过期的参考时间；缺省使用服务当前时间。 */
  readonly now?: string;
}

/** 批量归档过期记忆的执行结果。 */
export interface ArchiveExpiredResult {
  /** 本次归档的记忆 ID 列表。 */
  readonly archivedIds: readonly string[];
  /** 本次归档后的记忆对象列表。 */
  readonly archived: readonly Memory[];
  /** 本次归档的总条数。 */
  readonly count: number;
}

/**
 * 记忆应用服务。
 *
 * 该服务负责串联领域规则和记忆存储端口：领域函数负责生成或变更
 * 合法的记忆对象，MemoryStore 负责保存原始记忆文件。
 */
export class MemoryService {
  /** 应用服务依赖。 */
  private readonly options: MemoryServiceOptions;

  /** 当存储未提供 runExclusive 时的进程内排他串行兜底队列。 */
  private readonly fallbackQueue = new ExclusiveQueue();

  /** 创建记忆应用服务。 */
  constructor(options: MemoryServiceOptions) {
    this.options = options;
  }

  /**
   * 在排他临界区内执行跨记录复合操作。
   *
   * 若底层存储支持 `runExclusive`（如 `FileMemoryStore` 的 `FileWriteQueue`），
   * 则直接复用底层写锁；否则退回进程内串行队列。
   */
  runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.options.memoryStore.runExclusive !== undefined) {
      return this.options.memoryStore.runExclusive(operation);
    }

    return this.fallbackQueue.enqueue(operation);
  }

  /** 创建并持久化一条新记忆。 */
  async create(input: CreateMemoryCommand): Promise<Memory> {
    const memory = createMemoryDomain({
      ...input,
      createdAt: input.createdAt ?? this.now(),
    });

    await this.options.memoryStore.create(memory);
    return memory;
  }

  /** 按 ID 读取记忆；不存在时返回 null。 */
  async get(memoryId: string): Promise<Memory | null> {
    return this.options.memoryStore.get(memoryId);
  }

  /** 更新并持久化一条已有记忆。 */
  async update(
    memoryId: string,
    input: UpdateMemoryCommand,
  ): Promise<Memory> {
    const memory = await this.getRequiredMemory(memoryId);
    const updated = updateMemoryDomain(memory, {
      ...input,
      updatedAt: input.updatedAt ?? this.now(),
    });

    await this.options.memoryStore.save(updated);
    return updated;
  }

  /** 归档并持久化一条已有记忆；可选记录替代它的新记忆 ID。 */
  async archive(
    memoryId: string,
    options?: ArchiveMemoryOptions,
  ): Promise<Memory> {
    const memory = await this.getRequiredMemory(memoryId);
    const archived = archiveMemoryDomain(memory, this.now(), options);

    if (archived !== memory) {
      await this.options.memoryStore.save(archived);
    }

    return archived;
  }

  /**
   * 归档所有已过期的 active 记忆。
   *
   * 为周期性记忆整理预留的无模型依赖维护接口；整个扫描与归档过程在
   * 排他临界区内完成，避免与并发写入交错。
   */
  async archiveExpired(
    options: ArchiveExpiredOptions = {},
  ): Promise<ArchiveExpiredResult> {
    return this.runExclusive(async () => {
      const referenceTime = options.now ?? this.now();
      const active = await this.options.memoryStore.list({ status: "active" });
      const archived: Memory[] = [];

      for (const memory of active) {
        if (!isMemoryExpired(memory, referenceTime)) {
          continue;
        }

        const next = archiveMemoryDomain(memory, referenceTime);
        if (next !== memory) {
          await this.options.memoryStore.save(next);
          archived.push(next);
        }
      }

      return {
        archivedIds: archived.map((memory) => memory.id),
        archived,
        count: archived.length,
      };
    });
  }

  /**
   * 沿 `supersedes` / `supersededBy` 指针追溯一条记忆的完整演化链。
   *
   * 返回顺序从最早版本到最新版本；遇到环路或缺失节点时安全终止。
   */
  async getEvolutionChain(memoryId: string): Promise<readonly Memory[]> {
    const anchor = await this.getRequiredMemory(memoryId);
    const visited = new Set<string>([anchor.id]);
    const ancestors: Memory[] = [];
    const descendants: Memory[] = [];

    let previousId = anchor.supersedes;
    while (previousId !== undefined && !visited.has(previousId)) {
      visited.add(previousId);
      const previous = await this.get(previousId);
      if (previous === null) {
        break;
      }
      ancestors.push(previous);
      previousId = previous.supersedes;
    }

    let nextId = anchor.supersededBy;
    while (nextId !== undefined && !visited.has(nextId)) {
      visited.add(nextId);
      const next = await this.get(nextId);
      if (next === null) {
        break;
      }
      descendants.push(next);
      nextId = next.supersededBy;
    }

    ancestors.reverse();
    return [...ancestors, anchor, ...descendants];
  }

  /** 按条件列出原始记忆。 */
  async list(options?: MemoryListOptions): Promise<readonly Memory[]> {
    return this.options.memoryStore.list(options);
  }

  /**
   * 真正删除一条记忆。
   *
   * 与归档不同，删除会移除原始文件；返回 false 表示记忆本来就不存在。
   */
  async delete(memoryId: string): Promise<boolean> {
    const normalizedId = memoryId.trim();

    if (!normalizedId) {
      throw new Error("记忆 ID 不能为空");
    }

    return this.options.memoryStore.delete(normalizedId);
  }

  /**
   * 导出全部记忆（含归档）为可读 JSON 文本。
   *
   * 只导出原始记忆事实，不包含索引、向量或运行时缓存；文件由调用方决定
   * 写到哪里，记忆库本身不假设导出位置。
   */
  async exportAll(): Promise<string> {
    const memories = await this.options.memoryStore.list();

    return `${JSON.stringify(
      {
        schemaVersion: 1,
        exportedAt: this.now(),
        count: memories.length,
        memories,
      },
      null,
      2,
    )}\n`;
  }

  /** 按本地确定性规则搜索原始记忆。 */
  async search(
    query: string,
    options?: MemorySearchOptions,
  ): Promise<readonly Memory[]> {
    return this.options.memoryStore.search(query, options);
  }

  /** 读取必须存在的记忆，并统一生成应用层错误。 */
  private async getRequiredMemory(memoryId: string): Promise<Memory> {
    const memory = await this.get(memoryId);

    if (!memory) {
      throw new Error(`记忆不存在：${memoryId.trim()}`);
    }

    return memory;
  }

  /** 获取当前时间。 */
  private now(): string {
    return (this.options.now ?? (() => new Date().toISOString()))();
  }
}
