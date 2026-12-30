/**
 * chat 页面时间线与多类型卡片的纯数据映射层。
 *
 * 将会话持久化消息、派活工单卡、长期记忆写入提示、命令输出与可操作错误
 * 统一收敛为带判别字段（`kind`）的联合类型，确保设计稿中出现的每一种卡片、
 * 状态、来源、步骤与记忆分类都与领域层类型严格一一对应。
 */
import type {
  ActionableError,
  ApprovalOrigin,
  CapabilityExecutorStatus,
  DispatchArtifact,
  DispatchRecord,
  DispatchStatus,
  DispatchStepEvent,
  DispatchStepKind,
  MemoryType,
  MemoryWriteHint,
  Message,
} from "./types.ts";
import {
  dispatchDurationMs,
  fallbackDispatchError,
} from "./first-success.ts";
import {
  dispatchStatusLabel,
  dispatchStatusTone,
  type OrderTone,
} from "./orders.ts";

/** 长期记忆五种分类在界面中的中文标签。 */
export const MEMORY_TYPE_LABELS: Readonly<Record<MemoryType, string>> = {
  fact: "事实",
  preference: "偏好",
  instruction: "指示",
  event: "事件",
  note: "笔记",
};

/** 派活中间步骤六种类型在步骤行中的标签（null 表示直接展示标题）。 */
export const STEP_KIND_BADGES: Readonly<Record<DispatchStepKind, string | null>> = {
  status: null,
  thinking: "思考",
  tool_call: "调用",
  tool_result: "回传",
  text: null,
  final: "结论",
};

/** 执行者五种连接状态的色阶变量映射。 */
export const EXECUTOR_STATUS_META: Readonly<
  Record<
    CapabilityExecutorStatus,
    { readonly dotColor: string; readonly badgeBg: string; readonly badgeFg: string }
  >
> = {
  available: {
    dotColor: "var(--k-ok)",
    badgeBg: "var(--k-ok-soft)",
    badgeFg: "var(--k-ok)",
  },
  needs_login: {
    dotColor: "var(--k-warn)",
    badgeBg: "var(--k-warn-soft)",
    badgeFg: "var(--k-warn)",
  },
  not_invokable: {
    dotColor: "var(--k-muted)",
    badgeBg: "var(--k-card-subtle)",
    badgeFg: "var(--k-muted)",
  },
  missing: {
    dotColor: "var(--k-border-strong)",
    badgeBg: "var(--k-card-subtle)",
    badgeFg: "var(--k-muted)",
  },
  error: {
    dotColor: "var(--k-bad)",
    badgeBg: "var(--k-bad-soft)",
    badgeFg: "var(--k-bad)",
  },
};

/** 对话流中的派活工单事件卡。 */
export interface DispatchChatEvent {
  readonly kind: "dispatch";
  readonly id: string;
  readonly createdAt: string;
  readonly dispatchId: string;
  readonly status: DispatchStatus;
  readonly statusLabel: string;
  readonly tone: OrderTone;
  readonly title: string;
  readonly body: string;
  readonly capabilityLabel?: string;
  readonly agentId?: string;
  readonly agentName?: string;
  readonly fallbackReason?: string;
  readonly steps: readonly DispatchStepEvent[];
  readonly durationMs?: number;
  readonly artifacts: readonly DispatchArtifact[];
  readonly memories: readonly MemoryWriteHint[];
  readonly error?: ActionableError;
}

/** 普通聊天写入长期记忆时的提示卡。 */
export interface MemoryChatEvent {
  readonly kind: "memory";
  readonly id: string;
  readonly createdAt: string;
  readonly memories: readonly MemoryWriteHint[];
}

/** 非聊天命令输出或发送异常卡。 */
export interface SystemChatEvent {
  readonly kind: "system";
  readonly id: string;
  readonly createdAt: string;
  readonly tone: "idle" | "failed";
  readonly title: string;
  readonly body: string;
  readonly error?: ActionableError;
}

/** 本地保留的用户消息（例如未落盘的系统命令、阻断或失败请求，防止原话消失）。 */
export interface UserChatEvent {
  readonly kind: "user";
  readonly id: string;
  readonly createdAt: string;
  readonly content: string;
}

/** 本地附加到会话时间线上的四类事件联合类型。 */
export type ChatTimelineEvent =
  | UserChatEvent
  | DispatchChatEvent
  | MemoryChatEvent
  | SystemChatEvent;

/** chat 页面时间线渲染项的完整五分支判别联合类型。 */
export type TimelineItem =
  | {
      readonly kind: "user-message";
      readonly key: string;
      readonly at: string;
      readonly message: Message;
    }
  | {
      readonly kind: "assistant-message";
      readonly key: string;
      readonly at: string;
      readonly message: Message;
    }
  | {
      readonly kind: "dispatch-card";
      readonly key: string;
      readonly at: string;
      readonly event: DispatchChatEvent;
    }
  | {
      readonly kind: "memory-card";
      readonly key: string;
      readonly at: string;
      readonly event: MemoryChatEvent;
    }
  | {
      readonly kind: "system-card";
      readonly key: string;
      readonly at: string;
      readonly event: SystemChatEvent;
    };

/** 用户消息的跨端来源展示文案。 */
export function messageOriginLabel(metadata: Message["metadata"]): string {
  const origin = metadata?.["origin"];
  if (origin === "cli") return "来自 CLI";
  if (origin === "qq") return "来自 QQ 私聊";
  if (origin === "web") return "来自 主界面";
  return "历史消息";
}

/** 待审批请求的来源渠道展示文案。 */
export function approvalOriginLabel(origin: ApprovalOrigin): string {
  if (origin === "cli") return "CLI";
  if (origin === "qq") return "QQ 私聊";
  return "主界面";
}

/** 合并持久化会话消息与本地事件，按时间正序生成判别时间线。 */
export function buildChatTimeline(
  messages: readonly Message[],
  events: readonly ChatTimelineEvent[],
): readonly TimelineItem[] {
  const mappedMessages: TimelineItem[] = messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) =>
      message.role === "user"
        ? {
            kind: "user-message",
            key: `m-${message.id}`,
            at: message.createdAt,
            message,
          }
        : {
            kind: "assistant-message",
            key: `m-${message.id}`,
            at: message.createdAt,
            message,
          },
    );

  const mappedEvents: TimelineItem[] = events.map((event) => {
    switch (event.kind) {
      case "user":
        return {
          kind: "user-message",
          key: `e-${event.id}`,
          at: event.createdAt,
          message: {
            id: event.id,
            role: "user",
            content: event.content,
            createdAt: event.createdAt,
            metadata: { origin: "web" },
          },
        };
      case "dispatch":
        return {
          kind: "dispatch-card",
          key: `e-${event.id}`,
          at: event.createdAt,
          event,
        };
      case "memory":
        return {
          kind: "memory-card",
          key: `e-${event.id}`,
          at: event.createdAt,
          event,
        };
      case "system":
        return {
          kind: "system-card",
          key: `e-${event.id}`,
          at: event.createdAt,
          event,
        };
    }
  });

  return [...mappedMessages, ...mappedEvents].sort((left, right) =>
    left.at.localeCompare(right.at),
  );
}

/** 将全局派活快照与详情同步合并回对话流内的派活卡。 */
export function syncDispatchEvents(
  events: readonly ChatTimelineEvent[],
  dispatches: readonly DispatchRecord[],
  details: Readonly<Record<string, DispatchRecord | null>>,
): readonly ChatTimelineEvent[] {
  if (events.length === 0) return events;
  const byId = new Map<string, DispatchRecord>();
  for (const item of dispatches) byId.set(item.id, item);

  return events.map((event) => {
    if (event.kind !== "dispatch") return event;
    const latest = details[event.dispatchId] ?? byId.get(event.dispatchId);
    if (!latest) return event;

    const tone = dispatchStatusTone(latest.status);
    const statusLabel = dispatchStatusLabel(latest.status);
    const durationMs = dispatchDurationMs(latest) ?? event.durationMs;
    const error = fallbackDispatchError(latest) ?? event.error;

    return {
      ...event,
      status: latest.status,
      tone,
      statusLabel,
      title: dispatchTitleForTone(tone, statusLabel),
      ...(latest.capabilityLabel
        ? { capabilityLabel: latest.capabilityLabel }
        : {}),
      ...(latest.agentId ? { agentId: latest.agentId } : {}),
      ...(latest.agentName ? { agentName: latest.agentName } : {}),
      ...(latest.fallbackReason
        ? { fallbackReason: latest.fallbackReason }
        : {}),
      steps:
        latest.steps && latest.steps.length > 0 ? latest.steps : event.steps,
      artifacts:
        latest.artifacts && latest.artifacts.length > 0
          ? latest.artifacts
          : event.artifacts,
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(error === undefined ? {} : { error }),
    };
  });
}

export function dispatchTitleForTone(
  tone: OrderTone,
  statusLabel: string,
): string {
  if (tone === "failed") return "派活没有完成";
  if (tone === "done") return "管家派活已完成";
  return `管家派活 · ${statusLabel}`;
}

export function createDispatchChatEvent(
  record: DispatchRecord,
  text: string,
  reply: string,
  memories: readonly MemoryWriteHint[] = [],
): DispatchChatEvent {
  const tone = dispatchStatusTone(record.status);
  const statusLabel = dispatchStatusLabel(record.status);
  const detail = record.message ?? record.conclusion ?? "";
  const output = reply.trim();
  const body = [text, output, output.includes(detail) ? "" : detail]
    .filter((part) => part !== "")
    .join("\n\n");
  const durationMs = dispatchDurationMs(record);
  const error = fallbackDispatchError(record);

  return {
    kind: "dispatch",
    id: `dispatch-${record.id}`,
    createdAt: record.updatedAt || new Date().toISOString(),
    dispatchId: record.id,
    status: record.status,
    statusLabel,
    tone,
    title: dispatchTitleForTone(tone, statusLabel),
    body,
    ...(record.capabilityLabel
      ? { capabilityLabel: record.capabilityLabel }
      : {}),
    ...(record.agentId ? { agentId: record.agentId } : {}),
    ...(record.agentName ? { agentName: record.agentName } : {}),
    ...(record.fallbackReason
      ? { fallbackReason: record.fallbackReason }
      : {}),
    steps: record.steps ?? [],
    artifacts: record.artifacts ?? [],
    memories,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(error === undefined ? {} : { error }),
  };
}

export function createUserChatEvent(
  content: string,
  nowIso = new Date().toISOString(),
): UserChatEvent {
  return {
    kind: "user",
    id: nextEventId("user"),
    createdAt: nowIso,
    content,
  };
}

export function createMemoryChatEvent(
  memories: readonly MemoryWriteHint[],
  nowIso = new Date().toISOString(),
): MemoryChatEvent {
  return {
    kind: "memory",
    id: nextEventId("memory"),
    createdAt: nowIso,
    memories,
  };
}

export function createOutputChatEvent(
  reply: string,
  nowIso = new Date().toISOString(),
): SystemChatEvent {
  const text = reply.trim();
  const failed = /^(?:错误|无法执行)|失败/u.test(text);
  return {
    kind: "system",
    id: nextEventId("output"),
    createdAt: nowIso,
    tone: failed ? "failed" : "idle",
    title: failed ? "执行失败" : "系统输出",
    body: text,
  };
}

export function createErrorChatEvent(
  message: string | ActionableError,
  error: ActionableError | null = null,
  nowIso = new Date().toISOString(),
): SystemChatEvent {
  return {
    kind: "system",
    id: nextEventId("error"),
    createdAt: nowIso,
    tone: "failed",
    title: "发送未完成",
    body: typeof message === "string" ? message : message.message,
    ...(error === null ? {} : { error }),
  };
}

function nextEventId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
