import { createDomainId } from "./identity.js";
import { normalizeIsoTimestamp } from "./time.js";

/** 第一阶段任务支持的生命周期状态。 */
export type TaskStatus =
  | "pending"
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

/** 创建任务时允许传入的字段。 */
export interface CreateTaskInput {
  /** 测试或数据迁移时可指定稳定 ID。 */
  id?: string;
  /** 任务标题，不能为空。 */
  title: string;
  /** 可选的任务说明。 */
  description?: string;
  /** 测试或数据恢复时可指定初始状态。 */
  status?: TaskStatus;
  /** 测试或数据迁移时可指定创建时间。 */
  createdAt?: string;
  /** 与模型无关的任务元数据。 */
  metadata?: Readonly<Record<string, unknown>>;
}

/** 任务暂停时记录「做到哪了」的恢复点。 */
export interface TaskCheckpoint {
  /** 上次停下来的位置或结论。 */
  readonly summary: string;
  /** 记录这个检查点的时间。 */
  readonly recordedAt: string;
}

/** Kotana 内部保存的任务领域模型。 */
export interface Task {
  /** 任务唯一标识。 */
  readonly id: string;
  /** 任务标题。 */
  readonly title: string;
  /** 任务说明。 */
  readonly description?: string;
  /** 当前任务状态。 */
  readonly status: TaskStatus;
  /** 最近一次记录的任务恢复点；未记录时为 undefined。 */
  readonly checkpoint?: TaskCheckpoint;
  /** 任务创建时间。 */
  readonly createdAt: string;
  /** 任务最近一次发生领域变化的时间。 */
  readonly updatedAt: string;
  /** 与模型无关的扩展元数据。 */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** 第一阶段允许的任务状态转移。 */
const ALLOWED_TRANSITIONS: Readonly<
  Record<TaskStatus, readonly TaskStatus[]>
> = {
  pending: ["running", "cancelled"],
  running: ["paused", "completed", "failed", "cancelled"],
  paused: ["running", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

/** 创建一个默认处于 pending 状态的任务。 */
export function createTask(input: CreateTaskInput): Task {
  const title = input.title.trim();

  if (!title) {
    throw new Error("任务标题不能为空");
  }

  const createdAt = normalizeIsoTimestamp(input.createdAt, "任务创建时间");
  const description = input.description?.trim();

  return {
    id: input.id?.trim() || createDomainId(),
    title,
    ...(description ? { description } : {}),
    status: input.status ?? "pending",
    createdAt,
    updatedAt: createdAt,
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };
}

/** 检查点正文的最大长度，避免一行备注撑满提示。 */
const MAX_CHECKPOINT_LENGTH = 500;

/**
 * 记录任务恢复点。
 *
 * 检查点只描述「做到哪了」，不改变任务状态；暂停、恢复都由
 * transitionTask 负责，这样调用方可以先写检查点再切状态。
 */
export function attachCheckpoint(
  task: Task,
  summary: string,
  recordedAt?: string,
): Task {
  const text = summary.trim();

  if (!text) {
    throw new Error("任务检查点内容不能为空");
  }

  if (text.length > MAX_CHECKPOINT_LENGTH) {
    throw new Error(`任务检查点不能超过 ${MAX_CHECKPOINT_LENGTH} 个字符：${task.id}`);
  }

  if (task.status !== "running" && task.status !== "paused") {
    throw new Error(
      `只有在进行中或已暂停的任务可以记录检查点：${task.status}`,
    );
  }

  const at = normalizeIsoTimestamp(recordedAt, "任务检查点时间");

  return {
    ...task,
    checkpoint: { summary: text, recordedAt: at },
    updatedAt: at,
  };
}

/**
 * 将任务切换到目标状态。
 * 状态转移不修改原任务，所有非法转移都会显式抛出错误。
 */
export function transitionTask(
  task: Task,
  targetStatus: TaskStatus,
  updatedAt?: string,
): Task {
  if (task.status === targetStatus) {
    return task;
  }

  const allowedTargets = ALLOWED_TRANSITIONS[task.status];

  if (!allowedTargets.includes(targetStatus)) {
    throw new Error(`不允许将任务从 ${task.status} 切换到 ${targetStatus}`);
  }

  return {
    ...task,
    status: targetStatus,
    updatedAt: normalizeIsoTimestamp(updatedAt, "任务更新时间"),
  };
}


