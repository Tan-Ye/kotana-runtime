import {
  closeSession as closeSessionDomain,
  createCompanionSession,
  createSession as createSessionDomain,
  isCompanionSession,
  type CreateSessionInput,
  type Session,
} from "../domain/session.js";
import type { ActiveSessionStore } from "../ports/active-session-store.js";
import type { SessionStore } from "../ports/session-store.js";

/** SessionService 的依赖项。 */
export interface SessionServiceOptions {
  /** 会话持久化端口。 */
  readonly sessionStore: SessionStore;
  /** 活动会话指针持久化端口。 */
  readonly activeSessionStore: ActiveSessionStore;
  /** 当前时间函数，测试时可以注入固定时间。 */
  readonly now?: () => string;
}

/** 会话变更事件载荷。 */
export interface SessionChangeEvent {
  readonly sessionId?: string;
  readonly activeSessionId?: string;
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
  /** 会话列表与活动会话变更订阅者。 */
  private readonly changeListeners = new Set<
    (event: SessionChangeEvent) => void
  >();

  /** 创建会话应用服务。 */
  constructor(options: SessionServiceOptions) {
    this.options = options;
  }

  /** 订阅会话变更；返回取消订阅函数。 */
  onChange(listener: (event: SessionChangeEvent) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  /** 安全通知外部订阅者会话变更。 */
  private emitChange(event: SessionChangeEvent): void {
    for (const listener of this.changeListeners) {
      try {
        listener(event);
      } catch {
        // 订阅者异常不能破坏会话主链路。
      }
    }
  }

  /** 创建并持久化一个 active 会话。 */
  async create(input: CreateSessionInput = {}): Promise<Session> {
    const session = createSessionDomain({
      ...input,
      createdAt: input.createdAt ?? this.now(),
    });

    await this.options.sessionStore.create(session);
    this.emitChange({ sessionId: session.id });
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

  /**
   * 读取当前活动会话。
   *
   * 指针缺失、指向已关闭或已删除的会话、或指针文件损坏时，回退到长期聊天
   * 会话并把回退结果写回指针，保证所有入口下一条消息都进入同一会话。
   */
  async getActive(): Promise<Session> {
    let pointer: string | null = null;

    try {
      pointer = await this.options.activeSessionStore.read();
    } catch {
      // 指针损坏只影响「当前用哪条会话」，不丢会话数据；回退后重写指针修复。
      pointer = null;
    }

    if (pointer !== null) {
      const session = await this.get(pointer);

      if (session !== null && session.status === "active") {
        return session;
      }
    }

    const companion = await this.getOrCreateCompanion();
    await this.options.activeSessionStore.write(companion.id);
    this.emitChange({ sessionId: companion.id, activeSessionId: companion.id });
    return companion;
  }

  /** 读取当前活动会话 ID；没有可用指针时回退 companion 并修复指针。 */
  async activeSessionId(): Promise<string> {
    return (await this.getActive()).id;
  }

  /** 切换活动会话；只接受存在且仍为 active 的会话。 */
  async activate(sessionId: string): Promise<Session> {
    const session = await this.getRequiredSession(sessionId);

    if (session.status !== "active") {
      throw new Error(`会话已关闭，不能切换：${session.id}`);
    }

    await this.options.activeSessionStore.write(session.id);
    this.emitChange({ sessionId: session.id, activeSessionId: session.id });
    return session;
  }

  /** 创建普通会话并立即切换为活动会话。 */
  async createAndActivate(input: CreateSessionInput = {}): Promise<Session> {
    const session = await this.create(input);
    await this.options.activeSessionStore.write(session.id);
    this.emitChange({ sessionId: session.id, activeSessionId: session.id });
    return session;
  }

  /** 关闭会话后回退到长期聊天会话，并把它设为活动会话。 */
  async closeAndFallback(sessionId: string): Promise<Session> {
    await this.close(sessionId);
    const companion = await this.getOrCreateCompanion();
    await this.options.activeSessionStore.write(companion.id);
    this.emitChange({ sessionId: companion.id, activeSessionId: companion.id });
    return companion;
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
      this.emitChange({ sessionId: closed.id });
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
