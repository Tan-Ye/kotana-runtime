import {
  COMPANION_SESSION_ID,
  COMPANION_SESSION_TITLE,
  annotateMessageMetadata as annotateMessageMetadataDomain,
  appendMessage as appendMessageDomain,
  closeSession as closeSessionDomain,
  createCompanionSession,
  createSession as createSessionDomain,
  isCompanionSession,
  isExternalContactSessionId,
  isOwnerCompanionSession,
  withSessionSummary,
  type CreateSessionInput,
  type Session,
  type SessionSummary,
} from "../domain/session.js";
import type { Message } from "../domain/message.js";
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
  /** 可选诊断告警回调（例如检测到多份旧主伴侣会话时输出提醒）。 */
  readonly onWarning?: (message: string) => void;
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
  /** 按会话 ID 串行化读改写操作，避免跨 await 的旧快照覆盖与状态冲突。 */
  private readonly sessionQueues = new Map<string, Promise<void>>();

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
    const requestedId = input.id?.trim();
    const isReservedCompanionId = requestedId === COMPANION_SESSION_ID;
    if (
      isReservedCompanionId ||
      (input.kind === "companion" &&
        !(requestedId && isExternalContactSessionId(requestedId)))
    ) {
      throw new Error(
        "主长期聊天会话唯一，请通过 getOrCreateCompanion() 获取，不要重复创建 companion 会话。",
      );
    }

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

  /** 按 sessionId 串行执行异步操作；失败不影响后续排队操作，空闲后释放条目。 */
  private runSerialized<T>(
    sessionId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const key = sessionId.trim();
    const previous = this.sessionQueues.get(key) ?? Promise.resolve();
    const current = previous.then(operation, operation);
    const tail = current.then(
      () => undefined,
      () => undefined,
    );
    this.sessionQueues.set(key, tail);
    void tail.finally(() => {
      if (this.sessionQueues.get(key) === tail) {
        this.sessionQueues.delete(key);
      }
    });
    return current;
  }

  /**
   * 获取长期保留的一对一聊天会话；首次使用时自动创建。
   * 优先直读固定 ID 文件，避免无关历史会话损坏拖垮伴侣会话与主聊天。
   */
  async getOrCreateCompanion(): Promise<Session> {
    const direct = await this.options.sessionStore.get(COMPANION_SESSION_ID);

    if (direct !== null) {
      if (direct.status === "closed") {
        throw new Error("长期聊天会话已关闭，无法继续使用");
      }
      return direct;
    }

    // 固定 ID 不存在时才扫描列表，兼容迁移早期非固定 ID 的主伴侣会话；
    // 严格排除外部联系人隔离会话（person-chat:*），且不删除任何旧文件。
    const sessions = await this.options.sessionStore.list();
    const legacyCandidates = sessions
      .filter((session) => isOwnerCompanionSession(session))
      .sort(compareLegacyCompanionCandidates);
    const legacy = legacyCandidates[0];

    if (legacy !== undefined) {
      if (legacy.status === "closed") {
        throw new Error("长期聊天会话已关闭，无法继续使用");
      }

      const duplicateIds = legacyCandidates.slice(1).map((item) => item.id);
      if (duplicateIds.length > 0) {
        this.options.onWarning?.(
          `检测到多份旧主长期聊天会话（共 ${legacyCandidates.length} 份），已选择 ${legacy.id} 迁移，其余旧会话保留原文件未删除：${duplicateIds.join(", ")}`,
        );
      }

      const migrated: Session = {
        id: COMPANION_SESSION_ID,
        title: legacy.title ?? COMPANION_SESSION_TITLE,
        kind: "companion",
        status: "active",
        messages: [...legacy.messages],
        ...(legacy.summary === undefined ? {} : { summary: legacy.summary }),
        createdAt: legacy.createdAt,
        updatedAt: legacy.updatedAt,
        metadata: {
          ...(legacy.metadata ?? {}),
          migratedFromSessionId: legacy.id,
          ...(duplicateIds.length > 0
            ? { duplicateCompanionSessionIds: duplicateIds }
            : {}),
        },
      };

      try {
        await this.options.sessionStore.create(migrated);
        this.emitChange({ sessionId: migrated.id });
        return migrated;
      } catch (error) {
        const created = await this.options.sessionStore.get(COMPANION_SESSION_ID);
        if (created && isCompanionSession(created)) return created;
        throw error;
      }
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

  /**
   * 按 sessionId 串行追加一条消息。
   *
   * 临界区内重读最新快照再应用追加，避免并发对话或主动问候用旧快照互相覆盖，
   * 也防止已关闭会话被异步迟到写入覆写回 active。同一 message.id 保持幂等。
   */
  async appendMessage(
    sessionId: string,
    message: Message,
    updatedAt?: string,
  ): Promise<Session> {
    const normalizedId = sessionId.trim();
    if (!normalizedId) {
      throw new Error("会话 ID 不能为空");
    }

    return this.runSerialized(normalizedId, async () => {
      const session = await this.getRequiredSession(normalizedId);

      if (session.status !== "active") {
        throw new Error("已关闭的会话不能追加消息");
      }

      if (session.messages.some((item) => item.id === message.id)) {
        return session;
      }

      const next = appendMessageDomain(session, message, updatedAt ?? this.now());
      await this.options.sessionStore.save(next);
      this.emitChange({ sessionId: next.id });
      return next;
    });
  }

  /**
   * 按 sessionId 串行合并指定消息的轻量元数据（KRT-208）。
   *
   * 会话不存在、已关闭或目标消息不存在时返回 null，绝不覆写 closed 状态。
   */
  async annotateMessageMetadata(
    sessionId: string,
    messageId: string,
    metadataPatch: Readonly<Record<string, unknown>>,
    updatedAt?: string,
  ): Promise<Session | null> {
    const normalizedId = sessionId.trim();
    if (!normalizedId || !messageId.trim()) {
      return null;
    }

    return this.runSerialized(normalizedId, async () => {
      const session = await this.options.sessionStore.get(normalizedId);
      if (!session || session.status !== "active") {
        return null;
      }

      const next = annotateMessageMetadataDomain(
        session,
        messageId,
        metadataPatch,
        updatedAt ?? this.now(),
      );
      if (next === session) {
        return null;
      }

      await this.options.sessionStore.save(next);
      this.emitChange({ sessionId: next.id });
      return next;
    });
  }

  /**
   * 按 sessionId 串行更新会话摘要。
   *
   * 仅基于最新快照替换 summary，保留摘要生成期间并发追加的消息；
   * 会话已不存在或已关闭时返回 null，不覆写 closed 状态。
   */
  async updateSummary(
    sessionId: string,
    summary: SessionSummary,
  ): Promise<Session | null> {
    const normalizedId = sessionId.trim();
    if (!normalizedId) {
      throw new Error("会话 ID 不能为空");
    }

    return this.runSerialized(normalizedId, async () => {
      const session = await this.options.sessionStore.get(normalizedId);

      if (!session || session.status !== "active") {
        return null;
      }

      const next = withSessionSummary(session, summary);
      await this.options.sessionStore.save(next);
      this.emitChange({ sessionId: next.id });
      return next;
    });
  }

  /** 关闭一个会话，并持久化关闭后的快照。 */
  async close(sessionId: string): Promise<Session> {
    const normalizedId = sessionId.trim();
    if (!normalizedId) {
      throw new Error("会话 ID 不能为空");
    }

    return this.runSerialized(normalizedId, async () => {
      const session = await this.getRequiredSession(normalizedId);
      if (isCompanionSession(session)) {
        throw new Error("长期聊天会话不能关闭");
      }

      const closed = closeSessionDomain(session, this.now());

      if (closed !== session) {
        await this.options.sessionStore.save(closed);
        this.emitChange({ sessionId: closed.id });
      }

      return closed;
    });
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

/**
 * 确定性排序多份旧主长期聊天会话候选（KRT-209）：
 * active 优先 → updatedAt 降序 → messages.length 降序 → id 字典序升序。
 */
function compareLegacyCompanionCandidates(left: Session, right: Session): number {
  const leftActive = left.status === "active" ? 0 : 1;
  const rightActive = right.status === "active" ? 0 : 1;
  if (leftActive !== rightActive) {
    return leftActive - rightActive;
  }

  const leftUpdated = Date.parse(left.updatedAt);
  const rightUpdated = Date.parse(right.updatedAt);
  if (!Number.isNaN(leftUpdated) && !Number.isNaN(rightUpdated) && leftUpdated !== rightUpdated) {
    return rightUpdated - leftUpdated;
  }
  if (left.updatedAt !== right.updatedAt) {
    return right.updatedAt.localeCompare(left.updatedAt);
  }

  if (left.messages.length !== right.messages.length) {
    return right.messages.length - left.messages.length;
  }

  return left.id.localeCompare(right.id);
}
