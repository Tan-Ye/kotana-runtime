import type { Session } from "../../src/domain/session.js";
import type { SessionStore } from "../../src/ports/session-store.js";

/**
 * 仅供端口契约测试使用的内存会话存储。
 * 它不是正式适配器，用于在文件存储实现之前验证接口设计。
 */
export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, Session>();

  /** 创建新会话，拒绝覆盖相同 ID 的会话。 */
  async create(session: Session): Promise<void> {
    if (this.sessions.has(session.id)) {
      throw new Error(`会话已存在：${session.id}`);
    }

    this.sessions.set(session.id, session);
  }

  /** 读取会话；找不到时返回 null。 */
  async get(sessionId: string): Promise<Session | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  /** 保存会话快照，允许新增或覆盖。 */
  async save(session: Session): Promise<void> {
    this.sessions.set(session.id, session);
  }

  /** 返回当前存储中的全部会话。 */
  async list(): Promise<readonly Session[]> {
    return [...this.sessions.values()];
  }

  /** 删除会话，并返回是否实际删除了记录。 */
  async delete(sessionId: string): Promise<boolean> {
    return this.sessions.delete(sessionId);
  }
}
