import type {
  RunLogEvent,
  RunLogEventType,
} from "../domain/run-log.js";

/** 查询运行日志的筛选条件。 */
export interface RunLogFilter {
  /** 只返回指定运行 ID 的事件。 */
  readonly runId?: string;
  /** 只返回指定会话 ID 的事件。 */
  readonly sessionId?: string;
  /** 只返回指定任务 ID 的事件。 */
  readonly taskId?: string;
  /** 只返回指定事件类型的事件。 */
  readonly eventType?: RunLogEventType;
}

/** 运行日志持久化端口。 */
export interface RunLogger {
  /** 追加一条结构化运行日志事件。 */
  append(event: RunLogEvent): Promise<void>;

  /** 按关联 ID 或事件类型查询日志。 */
  query(filter?: RunLogFilter): Promise<readonly RunLogEvent[]>;
}
