import type { Session } from "../domain/session.js";

/**
 * 会话持久化端口。
 *
 * 该接口只描述应用层需要的存储能力，不关心底层使用 JSON、文件系统、
 * 数据库还是其他存储方式。
 */
export interface SessionStore {
  /**
   * 创建一个新会话。
   * 如果同一个 ID 已经存在，实现应拒绝覆盖已有会话。
   */
  create(session: Session): Promise<void>;

  /**
   * 按 ID 读取会话。
   * 会话不存在时返回 null，而不是抛出异常。
   */
  get(sessionId: string): Promise<Session | null>;

  /**
   * 保存会话快照。
   * 该操作允许新增或覆盖，用于会话发生领域变化后的持久化。
   */
  save(session: Session): Promise<void>;

  /**
   * 列出当前存储中的全部会话。
   * 返回顺序由具体实现决定，调用方不应依赖默认顺序。
   */
  list(): Promise<readonly Session[]>;

  /**
   * 删除指定会话。
   * 返回 true 表示成功删除，返回 false 表示会话原本不存在。
   */
  delete(sessionId: string): Promise<boolean>;
}
