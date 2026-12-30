import type {
  ActionableError,
  AgentOutcome,
  DispatchArtifact,
  DispatchRecord,
  DispatchRecordEvent,
  DispatchStatus,
  DispatchStepEvent,
  StewardRecord,
  Task,
  TaskStatus,
} from "./types";
import { formatDuration, isToday, readStringField } from "./format.ts";

/** 主界面使用的状态色调。 */
export type OrderTone = "running" | "approval" | "done" | "failed" | "idle";

/** 一条工单：来自 Kotana 任务、管家结论或派活记录。 */
export interface DeskOrder {
  readonly id: string;
  readonly title: string;
  readonly source: "task" | "steward" | "dispatch";
  readonly statusLabel: string;
  readonly tone: OrderTone;
  readonly at: string;
  readonly updatedAt: string;
  readonly role: string | null;
  readonly agent: string | null;
  /** 执行者回传或任务描述，表格里的次要说明。 */
  readonly detail: string | null;
  /** 任务检查点。 */
  readonly checkpoint: string | null;
  readonly durationMs: number | null;
  /** 执行者原话。 */
  readonly reportText: string | null;
  /** 给用户的汇报话术。 */
  readonly speech: string | null;
  /** 关联的派活 ID；直接动作与派生任务用于取消/重试。 */
  readonly dispatchId: string | null;
  /** 派活状态；非派活来源为 null。 */
  readonly status: DispatchStatus | null;
  /** 中间步骤；用于时间线与「执行中」详情。 */
  readonly steps: readonly DispatchStepEvent[];
  /** 生命周期事件；用于需求四的时间线。 */
  readonly events: readonly DispatchRecordEvent[];
  /** agent 回传的产物。 */
  readonly artifacts: readonly DispatchArtifact[];
  /** 结构化失败原因。 */
  readonly error: ActionableError | null;
  /** 重试自哪一单。 */
  readonly retryOf: string | null;
  /** 能力展示名，例如「代码开发」。 */
  readonly capabilityLabel: string | null;
  /** 首选执行者不可用时的降级原因。 */
  readonly fallbackReason: string | null;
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

/**
 * 把任务、验收报告与派活记录合并成按时间倒序的工单列表。
 *
 * agent 工单在派活记录里带 `stewardTaskId`；有结论时以结论为主、
 * 派活补充步骤与错误，避免同一单出现两行；还没有报告时直接展示运行中的派活。
 * 直接动作、软件启动、桌面任务和能力拒绝没有结论，只能靠派活记录展示。
 */
export function buildOrders(
  tasks: readonly Task[],
  steward: readonly StewardRecord[],
  dispatches: readonly DispatchRecord[] = [],
): readonly DeskOrder[] {
  const dispatchBySteward = new Map<string, DispatchRecord>();

  for (const record of dispatches) {
    if (
      record.stewardTaskId !== undefined &&
      !dispatchBySteward.has(record.stewardTaskId)
    ) {
      dispatchBySteward.set(record.stewardTaskId, record);
    }
  }

  const usedDispatches = new Set<string>();
  const fromSteward = steward.map((record) => {
    const dispatch = dispatchBySteward.get(record.report.task.id) ?? null;

    if (dispatch !== null) {
      usedDispatches.add(dispatch.id);
    }

    return stewardToOrder(record, dispatch);
  });
  // 旧版派活记录没有 stewardTaskId，用「任务原文 + 执行者」兜底识别重复。
  const reported = new Set(
    steward.map(
      (record) =>
        `${record.report.task.text}\u0000${
          readStringField(record.report.task.context, "agentId") ?? ""
        }`,
    ),
  );
  const fromDispatches = dispatches
    .filter((record) => !usedDispatches.has(record.id))
    .filter((record) => {
      if (record.stewardTaskId !== undefined) {
        // 报告还没写回来时仍展示运行中的派活；报告出现后会被 used 过滤。
        return dispatchBySteward.get(record.stewardTaskId)?.id !== record.id;
      }
      if (record.agentId === undefined) return true;
      return !reported.has(`${record.text}\u0000${record.agentId}`);
    })
    .map(dispatchToOrder);
  const fromTasks = tasks.map(taskToOrder);
  return [...fromTasks, ...fromSteward, ...fromDispatches].sort((left, right) =>
    right.at.localeCompare(left.at),
  );
}

/**
 * 用单条详情覆盖列表里的摘要。
 *
 * 列表接口为了性能不会读取步骤；用户打开某一单后，详情接口返回的完整
 * 记录必须覆盖旧摘要，但不能丢掉验收报告里已经合并出的 speech/role。
 */
export function mergeDispatchOrder(
  order: DeskOrder,
  detail: DispatchRecord,
): DeskOrder {
  if (order.dispatchId !== detail.id) {
    return order;
  }

  const projected = dispatchToOrder(detail);

  return {
    ...order,
    statusLabel: projected.statusLabel,
    tone: projected.tone,
    updatedAt: detail.updatedAt,
    agent: detail.agentId ?? order.agent,
    detail: detail.message ?? detail.conclusion ?? order.detail,
    durationMs: projected.durationMs ?? order.durationMs,
    reportText: detail.conclusion ?? detail.stdout ?? order.reportText,
    speech: detail.message ?? order.speech,
    status: detail.status,
    steps: detail.steps ?? order.steps,
    events: detail.events ?? order.events,
    artifacts: detail.artifacts ?? order.artifacts,
    error: detail.error ?? order.error,
    retryOf: detail.retryOf ?? order.retryOf,
    capabilityLabel: detail.capabilityLabel ?? order.capabilityLabel,
    fallbackReason: detail.fallbackReason ?? order.fallbackReason,
  };
}

/** 派活状态对应的展示文案。 */
export function dispatchStatusLabel(status: DispatchStatus): string {
  return DISPATCH_STATUS_LABEL[status];
}

/** 派活状态对应的色调。 */
export function dispatchStatusTone(status: DispatchStatus): OrderTone {
  return DISPATCH_STATUS_TONE[status];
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
  return "还没有进度说明。";
}

/** 工单列表的状态筛选。 */
export type OrderFilter = "all" | "active" | "approval" | "done" | "failed";

/** 按状态和关键词筛选工单。 */
export function filterOrders(
  orders: readonly DeskOrder[],
  filter: OrderFilter,
  query = "",
): readonly DeskOrder[] {
  const byStatus =
    filter === "all"
      ? orders
      : orders.filter(
          (order) => order.tone === (filter === "active" ? "running" : filter),
        );

  const keyword = query.trim().toLowerCase();
  if (!keyword) return byStatus;

  return byStatus.filter((order) => {
    const haystack = [
      order.title,
      order.agent ?? "",
      order.role ?? "",
      order.capabilityLabel ?? "",
      order.dispatchId ?? "",
      order.id,
      order.detail ?? "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(keyword);
  });
}

/** 从筛选结果中解析当前应展示的工单；不在筛选结果内时回退到第一条或 null。 */
export function resolveSelectedOrder(
  filtered: readonly DeskOrder[],
  selectedId: string | null,
): DeskOrder | null {
  return filtered.find((order) => order.id === selectedId) ?? filtered[0] ?? null;
}

/** 只有非终态且未处于取消中的派活可以取消。 */
export function canCancelOrder(order: DeskOrder): boolean {
  return (
    order.status !== null &&
    order.status !== "completed" &&
    order.status !== "failed" &&
    order.status !== "timed-out" &&
    order.status !== "cancelled" &&
    order.status !== "cancellation-requested"
  );
}

/** 只有失败、超时或已取消的派活可以重试。 */
export function canRetryOrder(order: DeskOrder): boolean {
  return (
    order.status === "failed" ||
    order.status === "timed-out" ||
    order.status === "cancelled"
  );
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
    dispatchId: null,
    status: null,
    steps: [],
    events: [],
    artifacts: [],
    error: null,
    retryOf: null,
    capabilityLabel: null,
    fallbackReason: null,
  };
}

/** 派活记录映射；report.task 是工单原文。 */
function stewardToOrder(
  record: StewardRecord,
  dispatch: DispatchRecord | null,
): DeskOrder {
  const report = record.report;
  const context = report.task.context;
  const durationMs =
    report.durationMs ??
    dispatch?.durationMs ??
    elapsedBetween(dispatch?.createdAt ?? record.at, record.at);

  return {
    // 有关联派活时用派活 ID，取消/重试/详情都落在同一条记录上。
    id: dispatch?.id ?? report.task.id,
    title: dispatch?.text || report.task.text,
    source: "steward",
    statusLabel:
      dispatch === null
        ? OUTCOME_LABEL[report.outcome]
        : DISPATCH_STATUS_LABEL[dispatch.status],
    tone:
      dispatch === null
        ? OUTCOME_TONE[report.outcome]
        : DISPATCH_STATUS_TONE[dispatch.status],
    at: dispatch?.createdAt ?? record.at,
    updatedAt: dispatch?.updatedAt ?? record.at,
    role: readStringField(context, "agentRole"),
    agent: dispatch?.agentId ?? readStringField(context, "agentId"),
    detail: dispatch?.message ?? report.speech,
    checkpoint: null,
    durationMs,
    reportText: report.text.trim() ? report.text : null,
    speech: report.speech,
    dispatchId: dispatch?.id ?? null,
    status: dispatch?.status ?? null,
    steps: dispatch?.steps ?? [],
    events: dispatch?.events ?? [],
    artifacts: dispatch?.artifacts ?? [],
    error: dispatch?.error ?? null,
    retryOf: dispatch?.retryOf ?? null,
    capabilityLabel: dispatch?.capabilityLabel ?? null,
    fallbackReason: dispatch?.fallbackReason ?? null,
  };
}

/** 派活记录映射；直接动作与拒绝也在这里展示。 */
export function dispatchToOrder(record: DispatchRecord): DeskOrder {
  const terminal = DISPATCH_TERMINAL_STATUSES.has(record.status);
  const started = Date.parse(record.createdAt);
  const ended = Date.parse(record.updatedAt);
  const detail = record.message ?? record.conclusion ?? null;

  return {
    id: record.id,
    title: record.text,
    source: "dispatch",
    statusLabel: DISPATCH_STATUS_LABEL[record.status],
    tone: DISPATCH_STATUS_TONE[record.status],
    at: record.createdAt,
    updatedAt: record.updatedAt,
    role: null,
    agent: record.agentId ?? planOwner(record.plan),
    detail,
    checkpoint: null,
    durationMs:
      record.durationMs ??
      (terminal && Number.isFinite(started) && Number.isFinite(ended)
        ? Math.max(0, ended - started)
        : null),
    reportText: record.conclusion ?? record.stdout ?? null,
    speech: record.message ?? null,
    dispatchId: record.id,
    status: record.status,
    steps: record.steps ?? [],
    events: record.events ?? [],
    artifacts: record.artifacts ?? [],
    error: record.error ?? null,
    retryOf: record.retryOf ?? null,
    capabilityLabel: record.capabilityLabel ?? null,
    fallbackReason: record.fallbackReason ?? null,
  };
}

/** 两个时间点之间的毫秒数；无法解析时返回 null。 */
function elapsedBetween(start: string, end: string): number | null {
  const from = Date.parse(start);
  const to = Date.parse(end);

  return Number.isFinite(from) && Number.isFinite(to)
    ? Math.max(0, to - from)
    : null;
}

/** 派活计划的执行者展示名。 */
function planOwner(plan: Readonly<Record<string, unknown>> | undefined): string | null {
  const kind = readStringField(plan, "kind");

  switch (kind) {
    case "direct-action":
      return "Kotana · 直接动作";
    case "app-launch":
      return "Kotana · 启动软件";
    case "desktop-task":
      return "Kotana · 桌面";
    case "agent-job":
      return "执行者";
    default:
      return null;
  }
}

/** 已结束的派活状态。 */
const DISPATCH_TERMINAL_STATUSES = new Set<DispatchStatus>([
  "completed",
  "failed",
  "timed-out",
  "cancelled",
]);

const DISPATCH_STATUS_LABEL: Record<DispatchStatus, string> = {
  submitted: "已提交",
  planned: "已规划",
  dispatched: "已派活",
  running: "进行中",
  "cancellation-requested": "取消中",
  "needs-approval": "等待审批",
  completed: "已完成",
  failed: "失败",
  "timed-out": "超时",
  cancelled: "已取消",
};

const DISPATCH_STATUS_TONE: Record<DispatchStatus, OrderTone> = {
  submitted: "idle",
  planned: "idle",
  dispatched: "running",
  running: "running",
  "cancellation-requested": "running",
  "needs-approval": "approval",
  completed: "done",
  failed: "failed",
  "timed-out": "failed",
  cancelled: "idle",
};

const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  pending: "待办",
  running: "进行中",
  paused: "已暂停",
  completed: "已完成",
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
  done: "已完成",
  failed: "失败",
  "needs-approval": "等待审批",
  "timed-out": "超时",
};

const OUTCOME_TONE: Record<AgentOutcome, OrderTone> = {
  done: "done",
  failed: "failed",
  "needs-approval": "approval",
  "timed-out": "failed",
};
