import { createDomainId } from "./identity.js";
import type { Message } from "./message.js";
import { normalizeIsoTimestamp } from "./time.js";

/** 会话当前是否仍然接受新的消息。 */
export type SessionStatus = "active" | "closed";

/** 创建会话时允许传入的字段。 */
export interface CreateSessionInput {
  /** 测试或数据迁移时可指定稳定 ID。 */
  id?: string;
  /** 便于用户识别会话的可选标题。 */
  title?: string;
  /** 测试或数据迁移时可指定创建时间。 */
  createdAt?: string;
  /** 与模型无关的会话元数据。 */
  metadata?: Readonly<Record<string, unknown>>;
}

/**
 * Kotana 内部保存的会话领域模型。
 * 会话只持有规范化消息，不依赖具体 Provider 或持久化实现。
 */
export interface Session {
  /** 会话唯一标识。 */
  readonly id: string;
  /** 可选的用户可读标题。 */
  readonly title?: string;
  /** 会话状态。 */
  readonly status: SessionStatus;
  /** 按创建顺序排列的会话消息。 */
  readonly messages: readonly Message[];
  /** 会话创建时间。 */
  readonly createdAt: string;
  /** 会话最近一次发生领域变化的时间。 */
  readonly updatedAt: string;
  /** 与模型无关的扩展元数据。 */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** 创建一个没有消息、状态为 active 的新会话。 */
export function createSession(input: CreateSessionInput = {}): Session {
  const createdAt = normalizeIsoTimestamp(input.createdAt, "会话创建时间");
  const title = input.title?.trim();

  return {
    id: input.id?.trim() || createDomainId(),
    ...(title ? { title } : {}),
    status: "active",
    messages: [],
    createdAt,
    updatedAt: createdAt,
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };
}

/**
 * 向 active 会话追加一条消息。
 * 函数返回新对象，不直接修改原会话，便于后续持久化和测试。
 */
export function appendMessage(
  session: Session,
  message: Message,
  updatedAt?: string,
): Session {
  if (session.status !== "active") {
    throw new Error("已关闭的会话不能追加消息");
  }

  return {
    ...session,
    messages: [...session.messages, message],
    updatedAt: normalizeIsoTimestamp(updatedAt, "会话更新时间"),
  };
}

/** 将 active 会话关闭；关闭后的会话不能再追加消息。 */
export function closeSession(session: Session, closedAt?: string): Session {
  if (session.status === "closed") {
    return session;
  }

  return {
    ...session,
    status: "closed",
    updatedAt: normalizeIsoTimestamp(closedAt, "会话关闭时间"),
  };
}


