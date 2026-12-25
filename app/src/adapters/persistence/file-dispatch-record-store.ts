import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import type {
  DispatchArtifact,
  DispatchRecord,
  DispatchRecordEvent,
  DispatchRecordStatus,
  DispatchRecordStore,
  DispatchStepEvent,
  DispatchStepKind,
} from "../../ports/dispatch-record-store.js";
import type { ActionableError } from "../../domain/actionable-error.js";
import { isActionableError } from "../../domain/actionable-error.js";

/** 适配器选项。 */
export interface FileDispatchRecordStoreOptions {
  /** Kotana 数据根目录。 */
  readonly dataDir: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
}

/** 已经结束、不再接受状态推进的状态。 */
const TERMINAL_STATUSES = new Set<DispatchRecordStatus>([
  "completed",
  "failed",
  "timed-out",
  "cancelled",
]);

/** 每单最多保留的步骤数；超出后不再追加，避免单个 agent 刷爆磁盘。 */
const MAX_STEPS_PER_DISPATCH = 200;

/** 单条步骤 detail 的最大字符数。 */
const MAX_STEP_DETAIL_CHARS = 500;

/** 派活日志读取失败或损坏时抛出的稳定错误。 */
export class DispatchJournalError extends Error {
  readonly code: "READ_FAILED" | "CORRUPT";
  readonly filePath: string;
  readonly lineNumber?: number;

  constructor(
    code: "READ_FAILED" | "CORRUPT",
    message: string,
    filePath: string,
    lineNumber?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DispatchJournalError";
    this.code = code;
    this.filePath = filePath;
    if (lineNumber !== undefined) {
      this.lineNumber = lineNumber;
    }
  }
}

/**
 * 用 JSONL 保存派活生命周期与中间步骤。
 *
 * `<dataDir>/steward/dispatch-events.jsonl` 是状态事实来源；
 * `<dataDir>/steward/dispatch-steps.jsonl` 保存中间步骤；
 * `<dataDir>/steward/dispatches.jsonl` 保存完成后的验收报告，
 * 保持值班台既有的读取格式。
 */
export class FileDispatchRecordStore implements DispatchRecordStore {
  private readonly stewardDir: string;
  private readonly eventsPath: string;
  private readonly stepsPath: string;
  private readonly reportsPath: string;
  private readonly writeQueue: FileWriteQueue;
  /** 内存里的步骤计数；避免每写一条步骤都重读整个文件。 */
  private readonly stepCounts = new Map<string, number>();

  constructor(options: FileDispatchRecordStoreOptions) {
    this.stewardDir = resolve(options.dataDir, "steward");
    this.eventsPath = join(this.stewardDir, "dispatch-events.jsonl");
    this.stepsPath = join(this.stewardDir, "dispatch-steps.jsonl");
    this.reportsPath = join(this.stewardDir, "dispatches.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 追加一条生命周期事件。 */
  append(event: DispatchRecordEvent): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(this.stewardDir, { recursive: true });
      await appendFile(this.eventsPath, `${JSON.stringify(event)}\n`, "utf8");
    });
  }

  /**
   * 在同一个文件写入队列里竞争性追加终态事件。
   * 取消、完成、失败等终态只能有一个先落盘；后到者读取已生效状态。
   */
  async tryAppendTerminal(
    event: DispatchRecordEvent & {
      readonly status: "completed" | "failed" | "timed-out" | "cancelled";
    },
  ): Promise<{ readonly applied: boolean; readonly status: DispatchRecordStatus | null }> {
    return this.writeQueue.enqueue(async () => {
      const events = await this.readEvents();
      const current = mergeEvents(events.filter((item) => item.id === event.id));

      if (current !== null && TERMINAL_STATUSES.has(current.status)) {
        return { applied: false, status: current.status };
      }

      if (
        current?.status === "cancellation-requested" &&
        event.status !== "cancelled"
      ) {
        return { applied: false, status: current.status };
      }

      await mkdir(this.stewardDir, { recursive: true });
      await appendFile(this.eventsPath, `${JSON.stringify(event)}\n`, "utf8");
      return { applied: true, status: event.status };
    });
  }

  /**
   * 记录取消请求，并在写入队列内与终态事件竞争。
   * 已有终态时不再追加取消请求，调用方据此返回「已结束」。
   */
  async requestCancellation(
    event: DispatchRecordEvent & { readonly status: "cancellation-requested" },
  ): Promise<{ readonly accepted: boolean; readonly status: DispatchRecordStatus | null }> {
    return this.writeQueue.enqueue(async () => {
      const events = await this.readEvents();
      const current = mergeEvents(events.filter((item) => item.id === event.id));

      if (current !== null && TERMINAL_STATUSES.has(current.status)) {
        return { accepted: false, status: current.status };
      }

      if (current?.status === "cancellation-requested") {
        return { accepted: false, status: current.status };
      }

      await mkdir(this.stewardDir, { recursive: true });
      await appendFile(this.eventsPath, `${JSON.stringify(event)}\n`, "utf8");
      return { accepted: true, status: "cancellation-requested" as const };
    });
  }

  /** 读取一条派活的归并状态；同时带上步骤。 */
  async get(id: string): Promise<DispatchRecord | null> {
    await this.writeQueue.drain();
    const events = await this.readEvents();
    const record = mergeEvents(events.filter((event) => event.id === id));

    if (record === null) {
      return null;
    }

    const steps = await this.getSteps(id);

    return steps.length === 0 ? record : { ...record, steps };
  }

  /** 查找某次派活当前仍在执行的重试。 */
  async findActiveRetry(sourceId: string): Promise<DispatchRecord | null> {
    await this.writeQueue.drain();
    const events = await this.readEvents();
    const grouped = new Map<string, DispatchRecordEvent[]>();

    for (const event of events) {
      const list = grouped.get(event.id);
      if (list === undefined) grouped.set(event.id, [event]);
      else list.push(event);
    }

    const records = [...grouped.values()]
      .map(mergeEvents)
      .filter((record): record is DispatchRecord =>
        record !== null &&
        record.retryOf === sourceId &&
        !TERMINAL_STATUSES.has(record.status),
      );

    return records.at(-1) ?? null;
  }

  /** 读取最近的派活记录，最新在前；列表不读步骤，避免一次读太多。 */
  async list(limit = 30): Promise<readonly DispatchRecord[]> {
    await this.writeQueue.drain();
    if (!Number.isInteger(limit) || limit < 0) {
      throw new RangeError("派活列表 limit 必须是非负整数");
    }

    if (limit === 0) {
      return [];
    }

    const events = await this.readEvents();
    const grouped = new Map<string, DispatchRecordEvent[]>();

    for (const event of events) {
      const list = grouped.get(event.id);

      if (list === undefined) {
        grouped.set(event.id, [event]);
      } else {
        list.push(event);
      }
    }

    const records = [...grouped.values()]
      .map(mergeEvents)
      .filter((record): record is DispatchRecord => record !== null)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

    return records.slice(0, limit);
  }

  /** 读取所有未进入终态的派活；急停用它补齐终态，避免僵尸记录。 */
  async listActive(): Promise<readonly DispatchRecord[]> {
    await this.writeQueue.drain();
    const events = await this.readEvents();
    const grouped = new Map<string, DispatchRecordEvent[]>();

    for (const event of events) {
      const list = grouped.get(event.id);

      if (list === undefined) {
        grouped.set(event.id, [event]);
      } else {
        list.push(event);
      }
    }

    return [...grouped.values()]
      .map(mergeEvents)
      .filter(
        (record): record is DispatchRecord =>
          record !== null && !TERMINAL_STATUSES.has(record.status),
      )
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  /** 追加一条步骤事件；detail 在这里统一截断，计数跨重启且与写入原子绑定。 */
  appendStep(event: DispatchStepEvent): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      let count = this.stepCounts.get(event.dispatchId);

      if (count === undefined) {
        count = (await this.readSteps()).filter(
          (step) => step.dispatchId === event.dispatchId,
        ).length;
        this.stepCounts.set(event.dispatchId, count);
      }

      if (count >= MAX_STEPS_PER_DISPATCH) {
        return;
      }

      const sanitized: DispatchStepEvent = {
        ...event,
        ...(event.detail === undefined
          ? {}
          : { detail: truncate(event.detail, MAX_STEP_DETAIL_CHARS) }),
      };

      await mkdir(this.stewardDir, { recursive: true });
      await appendFile(this.stepsPath, `${JSON.stringify(sanitized)}\n`, "utf8");
      this.stepCounts.set(event.dispatchId, count + 1);
    });
  }

  /** 读取一条派活的全部步骤，按时间正序。 */
  async getSteps(dispatchId: string): Promise<readonly DispatchStepEvent[]> {
    await this.writeQueue.drain();
    const steps = await this.readSteps();
    return steps.filter((step) => step.dispatchId === dispatchId);
  }

  /** 批量读取步骤；只返回给定派活的事件。 */
  async listSteps(
    dispatchIds: readonly string[],
  ): Promise<readonly DispatchStepEvent[]> {
    await this.writeQueue.drain();
    const wanted = new Set(dispatchIds);
    const steps = await this.readSteps();
    return steps.filter((step) => wanted.has(step.dispatchId));
  }

  /** 追加一条验收报告，保持 `{ at, report }` 结构。 */
  appendReport(at: string, report: unknown): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(this.stewardDir, { recursive: true });
      await appendFile(
        this.reportsPath,
        `${JSON.stringify({ at, report })}\n`,
        "utf8",
      );
    });
  }

  /** 把上次进程遗留的未完成派活标记为失败。 */
  async recoverInterrupted(): Promise<number> {
    await this.writeQueue.drain();
    const events = await this.readEvents();
    const grouped = new Map<string, DispatchRecordEvent[]>();

    for (const event of events) {
      const list = grouped.get(event.id);

      if (list === undefined) {
        grouped.set(event.id, [event]);
      } else {
        list.push(event);
      }
    }

    let recovered = 0;
    const now = new Date().toISOString();

    for (const list of grouped.values()) {
      const record = mergeEvents(list);

      if (record === null || TERMINAL_STATUSES.has(record.status)) {
        continue;
      }

      await this.append({
        schemaVersion: 1,
        id: record.id,
        status:
          record.status === "cancellation-requested" ? "cancelled" : "failed",
        at: now,
        text: record.text,
        ...(record.plan === undefined ? {} : { plan: record.plan }),
        ...(record.agentId === undefined ? {} : { agentId: record.agentId }),
        ...(record.stewardTaskId === undefined
          ? {}
          : { stewardTaskId: record.stewardTaskId }),
        ...(record.cwd === undefined ? {} : { cwd: record.cwd }),
        message:
          record.status === "cancellation-requested"
            ? "Runtime 重启期间取消请求已生效；下游可能已经产生部分副作用"
            : "Runtime 已重启，上次未完成的派活被中断",
      });
      recovered += 1;
    }

    return recovered;
  }

  /** 读取全部事件；非空坏行必须显式报错，不能伪装成空日志。 */
  private async readEvents(): Promise<readonly DispatchRecordEvent[]> {
    const content = await readJournalFile(this.eventsPath);
    const events: DispatchRecordEvent[] = [];

    for (const [index, line] of content.split(/\r?\n/u).entries()) {
      if (line.trim() === "") {
        continue;
      }

      events.push(parseEvent(line, this.eventsPath, index + 1));
    }

    return events;
  }

  /** 读取全部步骤；非空坏行必须显式报错，不能丢步骤。 */
  private async readSteps(): Promise<readonly DispatchStepEvent[]> {
    const content = await readJournalFile(this.stepsPath);
    const steps: DispatchStepEvent[] = [];

    for (const [index, line] of content.split(/\r?\n/u).entries()) {
      if (line.trim() === "") {
        continue;
      }

      steps.push(parseStep(line, this.stepsPath, index + 1));
    }

    return steps;
  }
}

/** 读取日志文件；只有文件不存在时才视为空日志。 */
async function readJournalFile(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      return "";
    }

    throw new DispatchJournalError(
      "READ_FAILED",
      `无法读取派活日志：${filePath}`,
      filePath,
      undefined,
      { cause: error },
    );
  }
}

/** 把同一派活的事件归并成一条记录；缺少 id 的事件被忽略。 */
function mergeEvents(
  events: readonly DispatchRecordEvent[],
): DispatchRecord | null {
  if (events.length === 0) {
    return null;
  }

  const first = events[0];
  const last = events[events.length - 1];

  if (first === undefined || last === undefined) {
    return null;
  }

  let plan: unknown;
  let agentId: string | undefined;
  let capability: string | undefined;
  let capabilityLabel: string | undefined;
  let agentName: string | undefined;
  let preferredAgentId: string | undefined;
  let preferredAgentName: string | undefined;
  let fallbackReason: string | undefined;
  let stewardTaskId: string | undefined;
  let cwd: string | undefined;
  let message: string | undefined;
  let error: ActionableError | undefined;
  let durationMs: number | undefined;
  let retryOf: string | undefined;
  let artifacts: readonly DispatchArtifact[] | undefined;
  let exitCode: number | null | undefined;
  let stdout: string | undefined;
  let stderr: string | undefined;
  let toolCalls: readonly unknown[] | undefined;
  let conclusion: string | undefined;

  for (const event of events) {
    if (event.plan !== undefined) plan = event.plan;
    if (event.agentId !== undefined) agentId = event.agentId;
    if (event.capability !== undefined) capability = event.capability;
    if (event.capabilityLabel !== undefined) {
      capabilityLabel = event.capabilityLabel;
    }
    if (event.agentName !== undefined) agentName = event.agentName;
    if (event.preferredAgentId !== undefined) {
      preferredAgentId = event.preferredAgentId;
    }
    if (event.preferredAgentName !== undefined) {
      preferredAgentName = event.preferredAgentName;
    }
    if (event.fallbackReason !== undefined) fallbackReason = event.fallbackReason;
    if (event.stewardTaskId !== undefined) stewardTaskId = event.stewardTaskId;
    if (event.cwd !== undefined) cwd = event.cwd;
    if (event.message !== undefined) message = event.message;
    if (event.error !== undefined) error = event.error;
    if (event.durationMs !== undefined) durationMs = event.durationMs;
    if (event.retryOf !== undefined) retryOf = event.retryOf;
    if (event.artifacts !== undefined) artifacts = event.artifacts;
    if (event.exitCode !== undefined) exitCode = event.exitCode;
    if (event.stdout !== undefined) stdout = event.stdout;
    if (event.stderr !== undefined) stderr = event.stderr;
    if (event.toolCalls !== undefined) toolCalls = event.toolCalls;
    if (event.conclusion !== undefined) conclusion = event.conclusion;
  }

  return {
    id: last.id,
    status: last.status,
    text: last.text || first.text,
    createdAt: first.at,
    updatedAt: last.at,
    ...(plan === undefined ? {} : { plan }),
    ...(agentId === undefined ? {} : { agentId }),
    ...(capability === undefined ? {} : { capability }),
    ...(capabilityLabel === undefined ? {} : { capabilityLabel }),
    ...(agentName === undefined ? {} : { agentName }),
    ...(preferredAgentId === undefined ? {} : { preferredAgentId }),
    ...(preferredAgentName === undefined ? {} : { preferredAgentName }),
    ...(fallbackReason === undefined ? {} : { fallbackReason }),
    ...(stewardTaskId === undefined ? {} : { stewardTaskId }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(message === undefined ? {} : { message }),
    ...(error === undefined ? {} : { error }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(retryOf === undefined ? {} : { retryOf }),
    ...(artifacts === undefined ? {} : { artifacts }),
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(stdout === undefined ? {} : { stdout }),
    ...(stderr === undefined ? {} : { stderr }),
    ...(toolCalls === undefined ? {} : { toolCalls }),
    ...(conclusion === undefined ? {} : { conclusion }),
    events,
  };
}

/** 解析一行事件；结构不符时返回 null。 */
function parseEvent(
  line: string,
  filePath: string,
  lineNumber: number,
): DispatchRecordEvent {
  const record = parseJsonObject(line, filePath, lineNumber);

  const id = record["id"];
  const status = record["status"];
  const at = record["at"];
  const text = record["text"];

  if (
    typeof id !== "string" ||
    id.trim() === "" ||
    !isStatus(status) ||
    typeof at !== "string" ||
    Number.isNaN(Date.parse(at)) ||
    typeof text !== "string"
  ) {
    throw corruptEvent(filePath, lineNumber, "派活事件字段无效");
  }

  if (record["schemaVersion"] !== undefined && record["schemaVersion"] !== 1) {
    throw corruptEvent(filePath, lineNumber, "派活事件 schemaVersion 不受支持");
  }

  return {
    schemaVersion: 1,
    id,
    status,
    at,
    text,
    ...(record["plan"] === undefined ? {} : { plan: record["plan"] }),
    ...(typeof record["agentId"] === "string" ? { agentId: record["agentId"] } : {}),
    ...(typeof record["capability"] === "string"
      ? { capability: record["capability"] }
      : {}),
    ...(typeof record["capabilityLabel"] === "string"
      ? { capabilityLabel: record["capabilityLabel"] }
      : {}),
    ...(typeof record["agentName"] === "string"
      ? { agentName: record["agentName"] }
      : {}),
    ...(typeof record["preferredAgentId"] === "string"
      ? { preferredAgentId: record["preferredAgentId"] }
      : {}),
    ...(typeof record["preferredAgentName"] === "string"
      ? { preferredAgentName: record["preferredAgentName"] }
      : {}),
    ...(typeof record["fallbackReason"] === "string"
      ? { fallbackReason: record["fallbackReason"] }
      : {}),
    ...(typeof record["stewardTaskId"] === "string"
      ? { stewardTaskId: record["stewardTaskId"] }
      : {}),
    ...(typeof record["cwd"] === "string" ? { cwd: record["cwd"] } : {}),
    ...(typeof record["message"] === "string" ? { message: record["message"] } : {}),
    ...(isActionableError(record["error"]) ? { error: record["error"] } : {}),
    ...(typeof record["durationMs"] === "number"
      ? { durationMs: record["durationMs"] }
      : {}),
    ...(typeof record["retryOf"] === "string"
      ? { retryOf: record["retryOf"] }
      : {}),
    ...(Array.isArray(record["artifacts"])
      ? { artifacts: record["artifacts"] as DispatchArtifact[] }
      : {}),
    ...(record["exitCode"] === null || typeof record["exitCode"] === "number"
      ? { exitCode: record["exitCode"] as number | null }
      : {}),
    ...(typeof record["stdout"] === "string" ? { stdout: record["stdout"] } : {}),
    ...(typeof record["stderr"] === "string" ? { stderr: record["stderr"] } : {}),
    ...(Array.isArray(record["toolCalls"])
      ? { toolCalls: record["toolCalls"] }
      : {}),
    ...(typeof record["conclusion"] === "string"
      ? { conclusion: record["conclusion"] }
      : {}),
  };
}

/** 解析一行步骤；结构不符时返回 null。 */
function parseStep(
  line: string,
  filePath: string,
  lineNumber: number,
): DispatchStepEvent {
  const record = parseJsonObject(line, filePath, lineNumber);

  const dispatchId = record["dispatchId"];
  const at = record["at"];
  const kind = record["kind"];
  const title = record["title"];

  if (
    typeof dispatchId !== "string" ||
    dispatchId.trim() === "" ||
    typeof at !== "string" ||
    Number.isNaN(Date.parse(at)) ||
    !isStepKind(kind) ||
    typeof title !== "string" ||
    title.trim() === ""
  ) {
    throw corruptEvent(filePath, lineNumber, "派活步骤字段无效");
  }

  if (record["schemaVersion"] !== undefined && record["schemaVersion"] !== 1) {
    throw corruptEvent(filePath, lineNumber, "派活步骤 schemaVersion 不受支持");
  }

  return {
    schemaVersion: 1,
    dispatchId,
    at,
    kind,
    title,
    ...(typeof record["detail"] === "string"
      ? { detail: record["detail"] }
      : {}),
    ...(typeof record["toolName"] === "string"
      ? { toolName: record["toolName"] }
      : {}),
    ...(typeof record["toolCallId"] === "string"
      ? { toolCallId: record["toolCallId"] }
      : {}),
    ...(typeof record["durationMs"] === "number"
      ? { durationMs: record["durationMs"] }
      : {}),
  };
}

/** 解析 JSON 对象；数组、原始值或坏行返回 null。 */
function parseJsonObject(
  line: string,
  filePath: string,
  lineNumber: number,
): Record<string, unknown> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(line);
  } catch (error) {
    throw new DispatchJournalError(
      "CORRUPT",
      `派活日志 JSON 无效：${filePath}:${lineNumber}`,
      filePath,
      lineNumber,
      { cause: error },
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw corruptEvent(filePath, lineNumber, "日志行必须是 JSON 对象");
  }

  return parsed as Record<string, unknown>;
}

function corruptEvent(
  filePath: string,
  lineNumber: number,
  reason: string,
): DispatchJournalError {
  return new DispatchJournalError(
    "CORRUPT",
    `派活日志损坏：${filePath}:${lineNumber}：${reason}`,
    filePath,
    lineNumber,
  );
}

function isNodeError(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

function isStatus(value: unknown): value is DispatchRecordStatus {
  return (
    value === "submitted" ||
    value === "planned" ||
    value === "dispatched" ||
    value === "running" ||
    value === "cancellation-requested" ||
    value === "needs-approval" ||
    value === "completed" ||
    value === "failed" ||
    value === "timed-out" ||
    value === "cancelled"
  );
}

function isStepKind(value: unknown): value is DispatchStepKind {
  return (
    value === "status" ||
    value === "thinking" ||
    value === "tool_call" ||
    value === "tool_result" ||
    value === "text" ||
    value === "final"
  );
}

/** 截断文本。 */
function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
