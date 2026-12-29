/**
 * 用量记录领域模型。
 *
 * 记录只描述「真实发生过什么」：Provider 返回 usage 时才写 token 数字，
 * 没返回就明确标记 unknown，不做任何估算。
 */

/** 模型调用来源渠道；`system` 表示 Kotana 内部的辅助调用。 */
export type UsageChannel = "cli" | "qq" | "web" | "system";

/** token 统计的完整程度。 */
export type ModelCallUsageStatus = "known" | "partial" | "unknown";

/** 认知分级标识（与上层 CognitionGateway 对齐）。 */
export type UsageCognitionLevel = "L0" | "L1" | "L2" | "L3" | "L4";

/** 一次模型调用的用量记录。 */
export interface ModelCallUsageRecord {
  readonly schemaVersion: 1;
  readonly kind: "model.call";
  /** 记录 ID。 */
  readonly id: string;
  /** 调用完成或失败的时间。 */
  readonly at: string;
  /** 本地日期键，与落盘文件一一对应。 */
  readonly date: string;
  /** Provider 标识，例如 deepseek、openai。 */
  readonly provider: string;
  /** 实际模型名；无法确定时记为 unknown。 */
  readonly model: string;
  /** 来源渠道。 */
  readonly channel: UsageChannel;
  /** 关联会话；内部调用可能没有。 */
  readonly sessionId?: string;
  /** 调用用途，例如 chat、memory.extract。 */
  readonly purpose?: string;
  /** 认知分级（可选，兼容旧记录）。 */
  readonly cognitionLevel?: UsageCognitionLevel;
  /** 预算分项类别（可选，兼容旧记录）。 */
  readonly budgetCategory?: string;
  /** 本次调用耗时（毫秒）。 */
  readonly durationMs: number;
  /** 输入 token；Provider 未返回时不写。 */
  readonly promptTokens?: number;
  /** 输出 token；Provider 未返回时不写。 */
  readonly completionTokens?: number;
  /** 总 token；Provider 未返回但输入输出都已知时按两者之和记录。 */
  readonly totalTokens?: number;
  /** token 统计完整程度。 */
  readonly usageStatus: ModelCallUsageStatus;
  /** 调用失败原因；成功时不存在。 */
  readonly error?: string;
}

/** 一次派活的用量记录。 */
export interface DispatchUsageRecord {
  readonly schemaVersion: 1;
  readonly kind: "dispatch";
  /** 派活 ID。 */
  readonly id: string;
  /** 派活进入终态的时间。 */
  readonly at: string;
  /** 本地日期键。 */
  readonly date: string;
  /** 实际执行该任务的 agent。 */
  readonly agentId: string;
  /** agent 展示名。 */
  readonly agentName?: string;
  /** 任务能力。 */
  readonly capability?: string;
  /** 本次派活耗时（毫秒）。 */
  readonly durationMs: number;
  /** 是否发生过能力路由降级。 */
  readonly degraded: boolean;
  /** 路由首选 agent；没有降级时不写。 */
  readonly preferredAgentId?: string;
  /** 路由首选 agent 展示名。 */
  readonly preferredAgentName?: string;
  /** 降级原因。 */
  readonly fallbackReason?: string;
  /** 派活终态。 */
  readonly status: string;
}

/** 落盘的任意用量记录。 */
export type UsageRecord = ModelCallUsageRecord | DispatchUsageRecord;

/** 创建模型调用记录的输入。 */
export interface CreateModelCallUsageInput {
  readonly id: string;
  readonly at: string;
  readonly provider: string;
  readonly model?: string;
  readonly channel?: UsageChannel;
  readonly sessionId?: string;
  readonly purpose?: string;
  readonly cognitionLevel?: UsageCognitionLevel;
  readonly budgetCategory?: string;
  readonly durationMs: number;
  readonly usage?: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly totalTokens?: number;
  };
  readonly error?: string;
}

/** 创建派活用量记录的输入。 */
export interface CreateDispatchUsageInput {
  readonly id: string;
  readonly at: string;
  readonly agentId: string;
  readonly agentName?: string;
  readonly capability?: string;
  readonly durationMs: number;
  readonly degraded: boolean;
  readonly preferredAgentId?: string;
  readonly preferredAgentName?: string;
  readonly fallbackReason?: string;
  readonly status: string;
}

/** 判断一个值是否是合法渠道。 */
export function isUsageChannel(value: unknown): value is UsageChannel {
  return value === "cli" || value === "qq" || value === "web" || value === "system";
}

/** 把未知渠道收敛成 `system`，平台客户端永远不需要伪造来源。 */
export function normalizeUsageChannel(value: unknown): UsageChannel {
  return isUsageChannel(value) ? value : "system";
}

/** 把时间转换为本地日期键 `YYYY-MM-DD`。 */
export function localDateKey(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;

  if (Number.isNaN(date.getTime())) {
    throw new Error(`无法识别的用量时间：${String(value)}`);
  }

  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 创建一条模型调用记录；usage 缺失时明确写 unknown。 */
export function createModelCallUsageRecord(
  input: CreateModelCallUsageInput,
): ModelCallUsageRecord {
  const promptTokens = input.usage?.inputTokens;
  const completionTokens = input.usage?.outputTokens;
  const rawTotalTokens = input.usage?.totalTokens;
  assertOptionalToken(promptTokens, "promptTokens");
  assertOptionalToken(completionTokens, "completionTokens");
  assertOptionalToken(rawTotalTokens, "totalTokens");

  const usageStatus: ModelCallUsageStatus =
    promptTokens !== undefined && completionTokens !== undefined
      ? "known"
      : promptTokens !== undefined ||
          completionTokens !== undefined ||
          rawTotalTokens !== undefined
        ? "partial"
        : "unknown";
  const totalTokens =
    rawTotalTokens ??
    (usageStatus === "known"
      ? (promptTokens ?? 0) + (completionTokens ?? 0)
      : undefined);

  if (
    input.cognitionLevel !== undefined &&
    !isUsageCognitionLevel(input.cognitionLevel)
  ) {
    throw new Error(`cognitionLevel 非法：${String(input.cognitionLevel)}`);
  }

  return {
    schemaVersion: 1,
    kind: "model.call",
    id: requireText(input.id, "id"),
    at: requireTimestamp(input.at),
    date: localDateKey(input.at),
    provider: requireText(input.provider, "provider"),
    model: requireText(input.model ?? "unknown", "model"),
    channel: normalizeUsageChannel(input.channel),
    ...(input.sessionId?.trim()
      ? { sessionId: input.sessionId.trim() }
      : {}),
    ...(input.purpose?.trim() ? { purpose: input.purpose.trim() } : {}),
    ...(input.cognitionLevel === undefined
      ? {}
      : { cognitionLevel: input.cognitionLevel }),
    ...(input.budgetCategory?.trim()
      ? { budgetCategory: input.budgetCategory.trim() }
      : {}),
    durationMs: requireDuration(input.durationMs, "durationMs"),
    ...(promptTokens === undefined ? {} : { promptTokens }),
    ...(completionTokens === undefined ? {} : { completionTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
    usageStatus,
    ...(input.error?.trim() ? { error: clip(input.error.trim(), 300) } : {}),
  };
}

/** 创建一条派活用量记录。 */
export function createDispatchUsageRecord(
  input: CreateDispatchUsageInput,
): DispatchUsageRecord {
  return {
    schemaVersion: 1,
    kind: "dispatch",
    id: requireText(input.id, "id"),
    at: requireTimestamp(input.at),
    date: localDateKey(input.at),
    agentId: requireText(input.agentId, "agentId"),
    ...(input.agentName?.trim() ? { agentName: input.agentName.trim() } : {}),
    ...(input.capability?.trim() ? { capability: input.capability.trim() } : {}),
    durationMs: requireDuration(input.durationMs, "durationMs"),
    degraded: input.degraded === true,
    ...(input.preferredAgentId?.trim()
      ? { preferredAgentId: input.preferredAgentId.trim() }
      : {}),
    ...(input.preferredAgentName?.trim()
      ? { preferredAgentName: input.preferredAgentName.trim() }
      : {}),
    ...(input.fallbackReason?.trim()
      ? { fallbackReason: clip(input.fallbackReason.trim(), 200) }
      : {}),
    status: requireText(input.status, "status"),
  };
}

/** 解析一行用量记录；结构不合法时返回 null。 */
export function parseUsageRecord(value: unknown): UsageRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;

  if (record["schemaVersion"] !== 1) return null;

  if (record["kind"] === "model.call") {
    return parseModelCallRecord(record);
  }

  if (record["kind"] === "dispatch") {
    return parseDispatchRecord(record);
  }

  return null;
}

/** 解析模型调用记录。 */
function parseModelCallRecord(
  record: Record<string, unknown>,
): ModelCallUsageRecord | null {
  const at = optionalText(record["at"]);
  const usageStatus = record["usageStatus"];

  if (
    at === undefined ||
    !isIsoTimestamp(at) ||
    !isLocalDateKey(record["date"]) ||
    !isModelCallUsageStatus(usageStatus) ||
    !isNonNegativeNumber(record["durationMs"])
  ) {
    return null;
  }

  const promptTokens = optionalToken(record["promptTokens"]);
  const completionTokens = optionalToken(record["completionTokens"]);
  const totalTokens = optionalToken(record["totalTokens"]);

  if (
    record["promptTokens"] !== undefined &&
    promptTokens === undefined
  ) {
    return null;
  }
  if (
    record["completionTokens"] !== undefined &&
    completionTokens === undefined
  ) {
    return null;
  }
  if (record["totalTokens"] !== undefined && totalTokens === undefined) {
    return null;
  }

  const id = optionalText(record["id"]);
  const provider = optionalText(record["provider"]);
  const model = optionalText(record["model"]);
  const channel = record["channel"];

  if (
    id === undefined ||
    provider === undefined ||
    model === undefined ||
    !isUsageChannel(channel)
  ) {
    return null;
  }

  const sessionId = parseStrictOptionalText(record["sessionId"]);
  const purpose = parseStrictOptionalText(record["purpose"]);
  const budgetCategory = parseStrictOptionalText(record["budgetCategory"]);
  const errorText = parseStrictOptionalText(record["error"]);
  const rawLevel = record["cognitionLevel"];
  if (
    sessionId === null ||
    purpose === null ||
    budgetCategory === null ||
    errorText === null
  ) {
    return null;
  }
  if (rawLevel !== undefined && !isUsageCognitionLevel(rawLevel)) {
    return null;
  }

  return {
    schemaVersion: 1,
    kind: "model.call",
    id,
    at,
    date: record["date"] as string,
    provider,
    model,
    channel,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(purpose === undefined ? {} : { purpose }),
    ...(rawLevel === undefined ? {} : { cognitionLevel: rawLevel }),
    ...(budgetCategory === undefined ? {} : { budgetCategory }),
    durationMs: record["durationMs"] as number,
    ...(promptTokens === undefined ? {} : { promptTokens }),
    ...(completionTokens === undefined ? {} : { completionTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
    usageStatus,
    ...(errorText === undefined ? {} : { error: errorText }),
  };
}

/** 解析派活记录。 */
function parseDispatchRecord(
  record: Record<string, unknown>,
): DispatchUsageRecord | null {
  const at = optionalText(record["at"]);
  const id = optionalText(record["id"]);
  const agentId = optionalText(record["agentId"]);
  const status = optionalText(record["status"]);

  if (
    at === undefined ||
    !isIsoTimestamp(at) ||
    !isLocalDateKey(record["date"]) ||
    id === undefined ||
    agentId === undefined ||
    status === undefined ||
    !isNonNegativeNumber(record["durationMs"]) ||
    typeof record["degraded"] !== "boolean"
  ) {
    return null;
  }

  const agentName = parseStrictOptionalText(record["agentName"]);
  const capability = parseStrictOptionalText(record["capability"]);
  const preferredAgentId = parseStrictOptionalText(record["preferredAgentId"]);
  const preferredAgentName = parseStrictOptionalText(record["preferredAgentName"]);
  const fallbackReason = parseStrictOptionalText(record["fallbackReason"]);

  if (
    agentName === null ||
    capability === null ||
    preferredAgentId === null ||
    preferredAgentName === null ||
    fallbackReason === null
  ) {
    return null;
  }

  return {
    schemaVersion: 1,
    kind: "dispatch",
    id,
    at,
    date: record["date"] as string,
    agentId,
    ...(agentName === undefined ? {} : { agentName }),
    ...(capability === undefined ? {} : { capability }),
    durationMs: record["durationMs"] as number,
    degraded: record["degraded"],
    ...(preferredAgentId === undefined ? {} : { preferredAgentId }),
    ...(preferredAgentName === undefined ? {} : { preferredAgentName }),
    ...(fallbackReason === undefined ? {} : { fallbackReason }),
    status,
  };
}

function isModelCallUsageStatus(value: unknown): value is ModelCallUsageStatus {
  return value === "known" || value === "partial" || value === "unknown";
}

/** 校验认知分级标识是否合法。 */
export function isUsageCognitionLevel(
  value: unknown,
): value is UsageCognitionLevel {
  return (
    value === "L0" ||
    value === "L1" ||
    value === "L2" ||
    value === "L3" ||
    value === "L4"
  );
}

/** 校验是否为合法的 `YYYY-MM-DD` 日历日期键（拒绝 `2026-02-31` 等无效日期）。 */
export function isLocalDateKey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() + 1 === month &&
    check.getUTCDate() === day
  );
}

/** 严格解析可选文本字段：`undefined` 返回 `undefined`，非字符串或空串返回 `null` 触发损坏报错。 */
function parseStrictOptionalText(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") return null;
  return value.trim();
}

function isIsoTimestamp(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function optionalToken(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0
    ? value
    : undefined;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

function requireText(value: string, field: string): string {
  if (!value.trim()) {
    throw new Error(`${field} 不能为空`);
  }
  return value.trim();
}

function requireTimestamp(value: string): string {
  if (Number.isNaN(Date.parse(value))) {
    throw new Error(`无法识别的时间：${value}`);
  }
  return value;
}

function requireDuration(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${field} 必须是非负数`);
  }
  return Math.round(value);
}

function assertOptionalToken(value: number | undefined, field: string): void {
  if (
    value !== undefined &&
    (!Number.isInteger(value) || value < 0)
  ) {
    throw new Error(`${field} 必须是非负整数`);
  }
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
