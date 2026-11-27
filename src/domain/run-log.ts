import { createDomainId } from "./identity.js";
import { normalizeIsoTimestamp } from "./time.js";

/** 运行日志的严重级别。 */
export type RunLogLevel = "debug" | "info" | "warn" | "error";

/** 第一阶段支持的运行日志事件类型。 */
export type RunLogEventType =
  | "run.started"
  | "run.completed"
  | "run.failed"
  | "run.cancelled"
  | "session.created"
  | "message.appended"
  | "provider.requested"
  | "provider.responded"
  | "tool.completed"
  | "tool.failed"
  | "command.approval_requested"
  | "command.approved"
  | "command.rejected"
  | "command.executed"
  | "command.failed"
  | "memory.rank.degraded"
  | "mcp.server.connected"
  | "mcp.server.failed"
  | "mcp.server.disconnected"
  | "mcp.tools.discovered"
  | "mcp.tool.failed";

/** 创建运行日志事件时允许传入的字段。 */
export interface CreateRunLogEventInput {
  /** 事件类型。 */
  eventType: RunLogEventType;
  /** 日志级别，默认是 info。 */
  level?: RunLogLevel;
  /** 运行 ID。一次 RuntimeService.run 对应一个 ID。 */
  runId: string;
  /** 关联的会话 ID。 */
  sessionId?: string;
  /** 关联的任务 ID，当前应用服务暂未使用。 */
  taskId?: string;
  /** 事件发生时间。 */
  occurredAt?: string;
  /** 事件关联的结构化数据。 */
  payload?: Readonly<Record<string, unknown>>;
  /** 测试或数据迁移时可指定稳定事件 ID。 */
  eventId?: string;
}

/** 模型无关的结构化运行日志事件。 */
export interface RunLogEvent {
  /** 日志文件格式版本。 */
  readonly schemaVersion: 1;
  /** 事件唯一标识。 */
  readonly eventId: string;
  /** 事件类型。 */
  readonly eventType: RunLogEventType;
  /** 日志严重级别。 */
  readonly level: RunLogLevel;
  /** 事件发生时间，统一保存为 ISO 8601 UTC。 */
  readonly occurredAt: string;
  /** 一次交互运行的关联 ID。 */
  readonly runId: string;
  /** 关联会话 ID。 */
  readonly sessionId?: string;
  /** 关联任务 ID。 */
  readonly taskId?: string;
  /** 结构化事件内容。 */
  readonly payload: Readonly<Record<string, unknown>>;
}

/** 创建一个经过基础校验的运行日志事件。 */
export function createRunLogEvent(
  input: CreateRunLogEventInput,
): RunLogEvent {
  const runId = input.runId.trim();

  if (!runId) {
    throw new Error("运行日志的 runId 不能为空");
  }

  return {
    schemaVersion: 1,
    eventId: input.eventId?.trim() || createDomainId(),
    eventType: input.eventType,
    level: input.level ?? "info",
    occurredAt: normalizeIsoTimestamp(input.occurredAt, "运行日志时间"),
    runId,
    ...(input.sessionId?.trim()
      ? { sessionId: input.sessionId.trim() }
      : {}),
    ...(input.taskId?.trim() ? { taskId: input.taskId.trim() } : {}),
    payload: input.payload ?? {},
  };
}



