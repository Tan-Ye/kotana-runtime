import { createDomainId } from "./identity.js";
import type { Message } from "./message.js";
import { normalizeIsoTimestamp } from "./time.js";

/** 会话当前是否仍然接受新的消息。 */
export type SessionStatus = "active" | "closed";

/** 会话用途；普通会话用于工作内容，companion 会话用于长期保留的一对一主对话。 */
export type SessionKind = "standard" | "companion";

/** 早前对话的摘要；用于避免每轮把整段历史发给 Provider。 */
export interface SessionSummary {
  /** 摘要正文。 */
  readonly text: string;
  /** 摘要覆盖到的最后一条消息 ID。 */
  readonly throughMessageId: string;
  /** 摘要生成时间。 */
  readonly updatedAt: string;
}

/** 长期保留的一对一主对话会话使用的稳定 ID（沿用旧 ID 保持兼容）。 */
export const COMPANION_SESSION_ID = "kotana-companion" as const;

/** 长期保留的一对一主对话会话标题。 */
export const COMPANION_SESSION_TITLE = "聊天" as const;

/** 外部联系人隔离会话 ID 前缀（不计入主对话会话唯一性约束）。 */
export const EXTERNAL_CONTACT_SESSION_PREFIX = "person-chat:" as const;

/** 创建会话时允许传入的字段。 */
export interface CreateSessionInput {
  /** 测试或数据迁移时可指定稳定 ID。 */
  id?: string;
  /** 便于用户识别会话的可选标题。 */
  title?: string;
  /** 会话用途；省略时创建普通会话。 */
  kind?: SessionKind;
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
  /** 会话用途；旧版文件没有该字段时视为普通会话。 */
  readonly kind?: SessionKind;
  /** 会话状态。 */
  readonly status: SessionStatus;
  /** 按创建顺序排列的会话消息。 */
  readonly messages: readonly Message[];
  /** 早前对话摘要；只覆盖滑动窗口之前的部分。 */
  readonly summary?: SessionSummary;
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
    ...(input.kind && input.kind !== "standard" ? { kind: input.kind } : {}),
    status: "active",
    messages: [],
    createdAt,
    updatedAt: createdAt,
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };
}

/** 创建长期保留的一对一聊天会话。 */
export function createCompanionSession(
  input: Omit<CreateSessionInput, "id" | "title" | "kind"> = {},
): Session {
  return createSession({
    ...input,
    id: COMPANION_SESSION_ID,
    title: COMPANION_SESSION_TITLE,
    kind: "companion",
  });
}

/** 判断会话 ID 是否属于外部联系人隔离会话。 */
export function isExternalContactSessionId(sessionId: string): boolean {
  return sessionId.startsWith(EXTERNAL_CONTACT_SESSION_PREFIX);
}

/** 判断一个会话是否为长期保留的伴侣聊天会话。 */
export function isCompanionSession(session: Session): boolean {
  return session.kind === "companion" || session.id === COMPANION_SESSION_ID;
}

/** 判断一个会话是否属于绑定人自己的主长期聊天会话（排除外部联系人隔离会话）。 */
export function isOwnerCompanionSession(session: Session): boolean {
  return isCompanionSession(session) && !isExternalContactSessionId(session.id);
}

/**
 * 不可变地向指定消息合并轻量元数据补丁（KRT-208）。
 *
 * 会话非 active 或目标消息不存在时原样返回，避免覆写已关闭会话。
 */
export function annotateMessageMetadata(
  session: Session,
  messageId: string,
  metadataPatch: Readonly<Record<string, unknown>>,
  updatedAt?: string,
): Session {
  if (session.status !== "active") {
    return session;
  }

  const index = session.messages.findIndex((item) => item.id === messageId);
  if (index < 0) {
    return session;
  }

  const target = session.messages[index]!;
  const updatedMessage: Message = {
    ...target,
    metadata: {
      ...(target.metadata ?? {}),
      ...metadataPatch,
    },
  };
  const nextMessages = [...session.messages];
  nextMessages[index] = updatedMessage;

  return {
    ...session,
    messages: nextMessages,
    updatedAt: normalizeIsoTimestamp(updatedAt, "会话更新时间"),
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

/** 写入或替换早前对话摘要；窗口本身不在这里裁剪。 */
export function withSessionSummary(
  session: Session,
  summary: SessionSummary,
): Session {
  return {
    ...session,
    summary,
    updatedAt: normalizeIsoTimestamp(summary.updatedAt, "摘要更新时间"),
  };
}

/** 将 active 会话关闭；关闭后的会话不能再追加消息。 */
export function closeSession(session: Session, closedAt?: string): Session {  if (session.status === "closed") {
    return session;
  }

  return {
    ...session,
    status: "closed",
    updatedAt: normalizeIsoTimestamp(closedAt, "会话关闭时间"),
  };
}


