import {
  closeSession as closeSessionDomain,
  createCompanionSession,
  createSession as createSessionDomain,
  isCompanionSession,
  type CreateSessionInput,
  type Session,
} from "../domain/session.js";
import type { SessionStore } from "../ports/session-store.js";

/** SessionService 的依赖项。 */
export interface SessionServiceOptions {
  /** 会话持久化端口。 */
  readonly sessionStore: SessionStore;
  /** 当前时间函数，测试时可以注入固定时间。 */
  readonly now?: () => string;
}

/**
 * 会话应用服务。
 *
 * 该服务负责串联会话领域规则和 SessionStore，向 CLI、UI 或其他入口
 * 提供统一的会话生命周期操作。
 */
export class SessionService {
  /** 应用服务依赖。 */
  private readonly options: SessionServiceOptions;

  /** 创建会话应用服务。 */
  constructor(options: SessionServiceOptions) {
    this.options = options;
  }

  /** 创建并持久化一个 active 会话。 */
  async create(input: CreateSessionInput = {}): Promise<Session> {
    const session = createSessionDomain({
      ...input,
      createdAt: input.createdAt ?? this.now(),
    });

    await this.options.sessionStore.create(session);
    return session;
  }

  /** 按 ID 读取会话；不存在时返回 null。 */
  async get(sessionId: string): Promise<Session | null> {
    return this.options.sessionStore.get(sessionId);
  }

  /** 列出全部会话。 */
  async list(): Promise<readonly Session[]> {
    return this.options.sessionStore.list();
  }

  /**
   * 获取长期保留的一对一聊天会话；首次使用时自动创建。
   * 伴侣会话使用固定 ID，应用重启后仍然会回到同一份本地文件。
   */
  async getOrCreateCompanion(): Promise<Session> {
    const sessions = await this.options.sessionStore.list();
    const existing = sessions.find((session) => isCompanionSession(session));

    if (existing) {
      if (existing.status === "closed") {
        throw new Error("长期聊天会话已关闭，无法继续使用");
      }
      return existing;
    }

    const session = createCompanionSession({ createdAt: this.now() });
    try {
      await this.options.sessionStore.create(session);
      return session;
    } catch (error) {
      // 兼容多个入口同时首次打开时的先创建者获胜。
      const created = await this.options.sessionStore.get(session.id);
      if (created && isCompanionSession(created)) return created;
      throw error;
    }
  }

  /** 关闭一个会话，并持久化关闭后的快照。 */
  async close(sessionId: string): Promise<Session> {
    const session = await this.getRequiredSession(sessionId);
    if (isCompanionSession(session)) {
      throw new Error("长期聊天会话不能关闭");
    }

    const closed = closeSessionDomain(session, this.now());

    if (closed !== session) {
      await this.options.sessionStore.save(closed);
    }

    return closed;
  }

  /** 读取必须存在的会话，并统一生成应用层错误。 */
  private async getRequiredSession(sessionId: string): Promise<Session> {
    const normalizedId = sessionId.trim();

    if (!normalizedId) {
      throw new Error("会话 ID 不能为空");
    }

    const session = await this.get(normalizedId);

    if (!session) {
      throw new Error(`会话不存在：${normalizedId}`);
    }

    return session;
  }

  /** 获取当前时间。 */
  private now(): string {
    return (this.options.now ?? (() => new Date().toISOString()))();
  }
}
