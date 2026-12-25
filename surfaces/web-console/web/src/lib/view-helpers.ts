import { describePayload } from "./format.ts";
import type { RunLogEvent } from "./types";

/** 主动关心间隔允许范围（分钟）。 */
export const PROACTIVE_MIN_MINUTES = 5;
export const PROACTIVE_MAX_MINUTES = 1440;

/**
 * 校验主动关心间隔输入。
 *
 * 只接受 5 ~ 1440 之间的整数分钟；空串、0、负数、小数、NaN 或非纯数字返回 null。
 */
export function parseProactiveIntervalMinutes(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/u.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < PROACTIVE_MIN_MINUTES ||
    parsed > PROACTIVE_MAX_MINUTES
  ) {
    return null;
  }
  return parsed;
}

/** 运行日志级别筛选。 */
export type LogLevelFilter = "all" | "warn" | "error";

/** 按级别和关键词筛选运行日志，并限制最大展示条数。 */
export function filterRunLogs(
  logs: readonly RunLogEvent[],
  filter: LogLevelFilter,
  query = "",
  limit = 300,
): readonly RunLogEvent[] {
  const keyword = query.trim().toLowerCase();
  return logs
    .filter((event) => {
      if (filter !== "all" && event.level !== filter) return false;
      if (!keyword) return true;
      const haystack = [
        event.eventType,
        event.runId,
        event.level,
        describePayload(event.payload),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    })
    .slice(0, limit);
}

/** 模型服务表单字段。 */
export interface SettingsFormSnapshot {
  readonly provider: string;
  readonly model: string;
  readonly baseUrl: string;
  readonly apiKey: string;
}

/**
 * 刷新启动器状态时合并表单值：
 * - `forceForm: true`（首次加载或保存成功后）：以服务端配置为准并清空 API Key 输入；
 * - `dirty: true`：保留用户未保存的编辑，不被后台刷新覆盖；
 * - `dirty: false`：同步服务端非敏感字段，保留已键入的 API Key。
 */
export function mergeSettingsFormOnRefresh(
  current: SettingsFormSnapshot,
  serverSettings: {
    readonly provider: string;
    readonly model: string;
    readonly baseUrl: string;
  },
  options: { readonly dirty: boolean; readonly forceForm?: boolean },
): SettingsFormSnapshot {
  if (!options.forceForm && options.dirty) {
    return current;
  }

  return {
    provider: serverSettings.provider,
    model: serverSettings.model,
    baseUrl: serverSettings.baseUrl,
    apiKey: options.forceForm ? "" : current.apiKey,
  };
}

/**
 * 审批收件箱是否应该渲染：
 * 队列为空但仍有待展示的提示反馈时继续挂载，避免最后一条审批答复后提示立刻消失。
 */
export function shouldRenderApprovalInbox(
  approvalsCount: number,
  notice: string | null,
): boolean {
  return approvalsCount > 0 || notice !== null;
}
