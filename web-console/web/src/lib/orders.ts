import type { AgentOutcome, StewardRecord, Task, TaskStatus } from "./types";
import { formatDuration, isToday, readStringField } from "./format";

/** 值班台使用的状态色调。 */
export type OrderTone = "running" | "approval" | "done" | "failed" | "idle";

/** 一条工单：来自 Runtime 任务，或来自管家派发记录。 */
export interface DeskOrder {
  readonly id: string;
  readonly title: string;
  readonly source: "task" | "steward";
  readonly statusLabel: string;
  readonly tone: OrderTone;
  readonly at: string;
  readonly updatedAt: string;
  readonly role: string | null;
  readonly agent: string | null;
  /** 下属回传或任务描述，表格里的次要说明。 */
  readonly detail: string | null;
  /** 任务检查点。 */
  readonly checkpoint: string | null;
  readonly durationMs: number | null;
  /** 下属原话。 */
  readonly reportText: string | null;
  /** 给用户的汇报话术。 */
  readonly speech: string | null;
}

/** 今日统计。 */
export interface DayStats {
  readonly total: number;
  readonly active: number;
  readonly approval: number;
  readonly doneToday: number;
  readonly failedToday: number;
  readonly avgDoneMs: number | null;
}

/** 把任务与派发记录合并成按时间倒序的工单列表。 */
export function buildOrders(
  tasks: readonly Task[],
  steward: readonly StewardRecord[],
): readonly DeskOrder[] {
  const fromTasks = tasks.map(taskToOrder);
  const fromSteward = steward.map(stewardToOrder);
  return [...fromTasks, ...fromSteward].sort((left, right) =>
    right.at.localeCompare(left.at),
  );
}

/** 今日统计；只统计本地时间今天的工单。 */
export function summarizeDay(
  orders: readonly DeskOrder[],
  now = new Date(),
): DayStats {
  const today = orders.filter((order) => isToday(order.at, now));
  const done = today.filter((order) => order.tone === "done");
  const durations = done
    .map((order) => order.durationMs)
    .filter((value): value is number => value !== null);

  return {
    total: today.length,
    active: today.filter((order) => order.tone === "running").length,
    approval: today.filter((order) => order.tone === "approval").length,
    doneToday: done.length,
    failedToday: today.filter((order) => order.tone === "failed").length,
    avgDoneMs:
      durations.length === 0
        ? null
        : Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length),
  };
}

/** 单个任务的进度描述，用于运行详情。 */
export function describeOrderProgress(order: DeskOrder): string {
  if (order.checkpoint) return order.checkpoint;
  if (order.detail) return order.detail;
  if (order.speech) return order.speech;
  if (order.statusLabel) return `当前状态：${order.statusLabel}`;
  return "暂无进度说明。";
}

/** 工单耗时的展示文本。 */
export function orderDuration(order: DeskOrder): string {
  if (order.durationMs !== null) return formatDuration(order.durationMs);
  return "—";
}

/** 任务状态映射。 */
function taskToOrder(task: Task): DeskOrder {
  const metadata = task.metadata;
  const status = task.status;

  return {
    id: task.id,
    title: task.title,
    source: "task",
    statusLabel: TASK_STATUS_LABEL[status],
    tone: TASK_STATUS_TONE[status],
    at: task.createdAt,
    updatedAt: task.updatedAt,
    role: readStringField(metadata, "agentRole"),
    agent: readStringField(metadata, "agentId"),
    detail: task.description ?? null,
    checkpoint: task.checkpoint?.summary ?? null,
    durationMs: null,
    reportText: null,
    speech: null,
  };
}

/** 派发记录映射；report.task 是工单原文。 */
function stewardToOrder(record: StewardRecord): DeskOrder {
  const report = record.report;
  const context = report.task.context;

  return {
    id: report.task.id,
    title: report.task.text,
    source: "steward",
    statusLabel: OUTCOME_LABEL[report.outcome],
    tone: OUTCOME_TONE[report.outcome],
    at: record.at,
    updatedAt: record.at,
    role: readStringField(context, "agentRole"),
    agent: readStringField(context, "agentId"),
    detail: report.speech,
    checkpoint: null,
    durationMs: report.durationMs,
    reportText: report.text.trim() ? report.text : null,
    speech: report.speech,
  };
}

const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  pending: "待办",
  running: "进行中",
  paused: "已暂停",
  completed: "已验收",
  failed: "失败",
  cancelled: "已取消",
};

const TASK_STATUS_TONE: Record<TaskStatus, OrderTone> = {
  pending: "idle",
  running: "running",
  paused: "idle",
  completed: "done",
  failed: "failed",
  cancelled: "idle",
};

const OUTCOME_LABEL: Record<AgentOutcome, string> = {
  done: "已验收",
  failed: "失败",
  "needs-approval": "待批",
  "timed-out": "超时",
};

const OUTCOME_TONE: Record<AgentOutcome, OrderTone> = {
  done: "done",
  failed: "failed",
  "needs-approval": "approval",
  "timed-out": "failed",
};
