/**
 * 一次自动派单触发的记录模型。
 *
 * 同一触发 ID 会写入多条快照（开始、结束），读取时按 ID 取最后一条；
 * 这样文件按行追加即可，不需要重写整份日志。
 */

/** 触发记录的终态或中间状态。 */
export type WatchTriggerStatus =
  /** 已命中规则并开始派活。 */
  | "triggered"
  /** 被风险策略阻断。 */
  | "blocked"
  /** 没有可用执行者或急停等原因被明确拒绝。 */
  | "rejected"
  | "completed"
  | "failed"
  | "timed-out"
  | "cancelled"
  | "needs-approval";

/** 一条触发记录。 */
export interface WatchTriggerRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  /** 首次触发时间。 */
  readonly at: string;
  /** 最近一次更新时间。 */
  readonly updatedAt: string;
  readonly status: WatchTriggerStatus;
  readonly ruleId: string;
  readonly ruleName: string;
  readonly directory: string;
  readonly fileName: string;
  readonly filePath: string;
  /** 文件内容指纹；用于去重。 */
  readonly fingerprint: string;
  /** 渲染后的任务原文。 */
  readonly taskText: string;
  /** 交给派活服务后产生的记录 ID。 */
  readonly dispatchId?: string;
  readonly agentId?: string;
  readonly agentName?: string;
  readonly capability?: string;
  readonly capabilityLabel?: string;
  /** 人类可读的附加说明，例如结论或拒绝原因。 */
  readonly message?: string;
  /** 结构化的失败原因（压缩成一行）。 */
  readonly error?: string;
}

/** 需要通知用户的触发状态；完成也通知，方便知道自动派单有结果。 */
const NOTIFIABLE_STATUSES = new Set<WatchTriggerStatus>([
  "blocked",
  "rejected",
  "completed",
  "failed",
  "timed-out",
  "cancelled",
  "needs-approval",
]);

/** 是否为需要通知的状态。 */
export function isNotifiableWatchStatus(status: WatchTriggerStatus): boolean {
  return NOTIFIABLE_STATUSES.has(status);
}

/** 判断值是否为可展示的触发记录。 */
export function isWatchTriggerRecord(value: unknown): value is WatchTriggerRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    record["schemaVersion"] === 1 &&
    typeof record["id"] === "string" &&
    record["id"].trim() !== "" &&
    typeof record["at"] === "string" &&
    !Number.isNaN(Date.parse(record["at"])) &&
    typeof record["updatedAt"] === "string" &&
    !Number.isNaN(Date.parse(record["updatedAt"])) &&
    isWatchTriggerStatus(record["status"]) &&
    typeof record["ruleId"] === "string" &&
    typeof record["ruleName"] === "string" &&
    typeof record["directory"] === "string" &&
    typeof record["fileName"] === "string" &&
    typeof record["filePath"] === "string" &&
    typeof record["fingerprint"] === "string" &&
    typeof record["taskText"] === "string" &&
    (record["dispatchId"] === undefined ||
      typeof record["dispatchId"] === "string") &&
    (record["agentId"] === undefined || typeof record["agentId"] === "string") &&
    (record["agentName"] === undefined ||
      typeof record["agentName"] === "string") &&
    (record["capability"] === undefined ||
      typeof record["capability"] === "string") &&
    (record["capabilityLabel"] === undefined ||
      typeof record["capabilityLabel"] === "string") &&
    (record["message"] === undefined || typeof record["message"] === "string") &&
    (record["error"] === undefined || typeof record["error"] === "string")
  );
}

/** 判断状态值是否合法。 */
export function isWatchTriggerStatus(
  value: unknown,
): value is WatchTriggerStatus {
  return (
    value === "triggered" ||
    value === "blocked" ||
    value === "rejected" ||
    value === "completed" ||
    value === "failed" ||
    value === "timed-out" ||
    value === "cancelled" ||
    value === "needs-approval"
  );
}

/**
 * 把触发记录格式化成一条适合聊天或系统通知的短消息。
 *
 * 阻断与拒绝必须让用户知道，因此文案直接说明规则、文件与原因。
 */
export function formatWatchNotification(record: WatchTriggerRecord): string {
  const prefix = statusPrefix(record.status);
  const file = compact(record.fileName, 80);
  const detail = compact(record.error ?? record.message ?? record.agentName, 160);
  const base = `${prefix}规则「${record.ruleName}」检测到「${file}」`;

  return detail === "" ? base : `${base}：${detail}`;
}

/** 状态前缀。 */
function statusPrefix(status: WatchTriggerStatus): string {
  switch (status) {
    case "blocked":
      return "【自动派单已阻断】";
    case "rejected":
      return "【自动派单被拒绝】";
    case "completed":
      return "【自动派单完成】";
    case "failed":
      return "【自动派单失败】";
    case "timed-out":
      return "【自动派单超时】";
    case "cancelled":
      return "【自动派单已取消】";
    case "needs-approval":
      return "【自动派单待审批】";
    case "triggered":
      return "【自动派单已触发】";
  }
}

/** 压成单行并限制长度。 */
function compact(text: string | undefined, limit: number): string {
  if (text === undefined) {
    return "";
  }

  const singleLine = text.replace(/\s+/gu, " ").trim();

  return singleLine.length <= limit
    ? singleLine
    : `${singleLine.slice(0, limit - 1)}…`;
}
