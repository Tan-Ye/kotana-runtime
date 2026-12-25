import type { DispatchRecordStatus } from "../ports/dispatch-record-store.js";

/** 需要送达用户的终态；blocked 不算任务，不通知。 */
const NOTIFIABLE_STATUSES = new Set<DispatchRecordStatus>([
  "completed",
  "failed",
  "timed-out",
  "cancelled",
]);

/** 一条任务结果通知。 */
export interface TaskResultNotification {
  readonly id: string;
  readonly status: DispatchRecordStatus;
  /** 任务原文，用于让用户知道是哪件事。 */
  readonly text: string;
  readonly speech?: string;
  readonly conclusion?: string;
  readonly error?: string;
}

/** 通知投递端口；由 companion-presence 的投递链路实现。 */
export interface TaskNotificationDelivery {
  deliver(text: string): Promise<unknown>;
}

/** 通知器依赖。 */
export interface TaskResultNotifierOptions {
  readonly delivery: TaskNotificationDelivery;
  readonly onError?: (error: unknown) => void;
  /** 最多记住多少条已通知任务；默认 500，避免长期运行无界增长。 */
  readonly maxRemembered?: number;
}

/**
 * 把派活终态通过陪伴投递链路送达用户。
 *
 * `deliver()` 自身按「最近活跃渠道优先，只投一个渠道」执行；
 * 这里再按派活 ID 去重，保证同一条任务不会因为重入而重复通知。
 */
export class TaskResultNotifier {
  private readonly delivery: TaskNotificationDelivery;
  private readonly onError: (error: unknown) => void;
  private readonly maxRemembered: number;
  /** 已通知过的派活 ID；Map 同时保留插入顺序，用于淘汰旧记录。 */
  private readonly notified = new Map<string, true>();

  constructor(options: TaskResultNotifierOptions) {
    this.delivery = options.delivery;
    this.onError = options.onError ?? (() => undefined);
    this.maxRemembered = Math.max(1, options.maxRemembered ?? 500);
  }

  /**
   * 通知一次终态；非终态或已经通知过时直接跳过。
   *
   * @returns 是否真的发起了投递。
   */
  async notify(input: TaskResultNotification): Promise<boolean> {
    if (!NOTIFIABLE_STATUSES.has(input.status)) {
      return false;
    }

    if (this.notified.has(input.id)) {
      return false;
    }

    this.remember(input.id);

    try {
      await this.delivery.deliver(formatTaskResultNotification(input));
      return true;
    } catch (error) {
      this.onError(error);
      return false;
    }
  }

  /** 记录已通知 ID，并淘汰最旧的记录。 */
  private remember(id: string): void {
    this.notified.set(id, true);

    while (this.notified.size > this.maxRemembered) {
      const oldest = this.notified.keys().next();

      if (oldest.done === true) {
        return;
      }

      this.notified.delete(oldest.value);
    }
  }
}

/** 把终态格式化成一条适合聊天/系统通知的短消息。 */
export function formatTaskResultNotification(
  input: TaskResultNotification,
): string {
  const summary = compact(input.text, 80);
  const detail = compact(input.error ?? input.speech ?? input.conclusion, 160);
  const prefix = statusPrefix(input.status);

  if (input.status === "cancelled") {
    return `${prefix}${summary}`;
  }

  return detail === ""
    ? `${prefix}${summary}`
    : `${prefix}${summary}：${detail}`;
}

/** 状态前缀。 */
function statusPrefix(status: DispatchRecordStatus): string {
  switch (status) {
    case "completed":
      return "【工单完成】";
    case "failed":
      return "【工单失败】";
    case "timed-out":
      return "【工单超时】";
    case "cancelled":
      return "【工单已取消】";
    default:
      return "【工单状态更新】";
  }
}

/** 压成单行并限制长度。 */
function compact(text: string | undefined, limit: number): string {
  if (text === undefined) {
    return "";
  }

  const singleLine = text.replace(/\s+/gu, " ").trim();

  if (singleLine.length <= limit) {
    return singleLine;
  }

  return `${singleLine.slice(0, limit - 1)}…`;
}
