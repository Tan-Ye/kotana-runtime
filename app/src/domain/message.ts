import { createDomainId } from "./identity.js";
import { normalizeIsoTimestamp } from "./time.js";

/** 会话消息的发送方类型，保持与具体模型供应商无关。 */
export type MessageRole = "system" | "user" | "assistant" | "tool";

/**
 * 用户消息的来源入口。
 *
 * 只用于展示与排查，不参与人格、记忆和上下文装配；渠道不是权限边界。
 */
export type MessageOrigin = "cli" | "qq" | "web" | "system";

/** Provider 请求或模型响应中的规范化工具调用。 */
export interface MessageToolCall {
  /** 当前工具调用的稳定 ID。 */
  readonly id: string;
  /** 工具名称。 */
  readonly name: string;
  /** 已解析的工具参数。 */
  readonly arguments: Readonly<Record<string, unknown>>;
}

/** 创建消息时允许由调用方传入的字段。 */
export interface CreateMessageInput {
  /** 消息发送方。 */
  role: MessageRole;
  /** 当前阶段统一使用文本内容。工具调用消息可以为空。 */
  content: string;
  /** 工具消息对应的工具调用 ID。仅 tool 角色允许设置。 */
  toolCallId?: string;
  /** assistant 消息发起的工具调用列表。 */
  toolCalls?: readonly MessageToolCall[];
  /** 可扩展的业务元数据，不参与模型协议转换。 */
  metadata?: Readonly<Record<string, unknown>>;
  /** 测试或数据迁移时可指定稳定 ID。 */
  id?: string;
  /** 测试或数据迁移时可指定创建时间。 */
  createdAt?: string;
}

/**
 * 回合在未生成 assistant 回复时结束的轻量结果元数据（KRT-208）。
 *
 * 挂在对应 user 消息的 `metadata.turnOutcome` 下，避免取消或失败后
 * 出现无上下文说明的悬挂 user 消息，且不伪造 assistant 回复。
 */
export interface MessageTurnOutcome {
  /** 本轮交互的 runId，便于与运行日志关联。 */
  readonly runId: string;
  /** 终态类别：取消或失败。 */
  readonly status: "cancelled" | "failed";
  /** 记录该终态的 ISO 8601 时间戳。 */
  readonly recordedAt: string;
  /** 取消原因（例如 signal / provider_abort / consumer_closed）。 */
  readonly reason?: string;
  /** 已流式吐出但未落盘为 assistant 消息的字符数。 */
  readonly partialTextLength?: number;
  /** 失败时的可读错误说明。 */
  readonly error?: string;
}

/**
 * Kotana 内部保存的规范化消息。
 * 该结构不直接复用任何 Provider 的消息类型。
 */
export interface Message {
  /** 消息唯一标识。 */
  readonly id: string;
  /** 消息发送方。 */
  readonly role: MessageRole;
  /** 消息文本内容，创建时保留原始空白字符。 */
  readonly content: string;
  /** 工具消息对应的工具调用 ID。 */
  readonly toolCallId?: string;
  /** assistant 消息发起的工具调用列表。 */
  readonly toolCalls?: readonly MessageToolCall[];
  /** 与模型无关的扩展元数据。 */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** 使用 ISO 8601 格式保存的创建时间。 */
  readonly createdAt: string;
}

/**
 * 创建一个经过基础校验的领域消息。
 * 这里只负责消息自身的不变量，不负责会话存储或 Provider 转换。
 */
export function createMessage(input: CreateMessageInput): Message {
  const toolCalls = input.toolCalls?.length
    ? input.toolCalls.map(normalizeToolCall)
    : undefined;

  if (!input.content.trim() && !toolCalls) {
    throw new Error("消息内容不能为空");
  }

  if (input.role !== "tool" && input.toolCallId !== undefined) {
    throw new Error("只有 tool 角色的消息可以设置 toolCallId");
  }

  if (input.role === "tool" && !input.toolCallId?.trim()) {
    throw new Error("tool 角色的消息必须设置 toolCallId");
  }

  if (toolCalls && input.role !== "assistant") {
    throw new Error("只有 assistant 角色的消息可以设置 toolCalls");
  }

  return {
    id: input.id?.trim() || createDomainId(),
    role: input.role,
    content: input.content,
    ...(input.toolCallId ? { toolCallId: input.toolCallId.trim() } : {}),
    ...(toolCalls ? { toolCalls } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
    createdAt: normalizeIsoTimestamp(input.createdAt, "消息创建时间"),
  };
}

/** 校验并规范化一条工具调用。 */
function normalizeToolCall(toolCall: MessageToolCall): MessageToolCall {
  if (!toolCall.id.trim()) {
    throw new Error("工具调用 ID 不能为空");
  }

  if (!toolCall.name.trim()) {
    throw new Error("工具调用名称不能为空");
  }

  if (!isRecord(toolCall.arguments)) {
    throw new Error(`工具调用参数必须是对象：${toolCall.name}`);
  }

  return {
    id: toolCall.id.trim(),
    name: toolCall.name.trim(),
    arguments: toolCall.arguments,
  };
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}



