/**
 * 月度预算领域模型与纯策略规则。
 *
 * 负责定义 7 个预算分项、五段水位自动收紧、保守估算与月度账本记录格式；
 * 所有函数都是纯函数，不依赖文件系统或网络。
 */
import { findModelPrice, type ModelPrice, type UsagePricing } from "./pricing.js";
import {
  isUsageChannel,
  normalizeUsageChannel,
  type UsageChannel,
} from "./usage.js";

/** 预算分项类别。 */
export type BudgetCategory =
  | "chat"
  | "autonomous_decision"
  | "memory"
  | "learning"
  | "reflection"
  | "multimodal"
  | "reserve";

/** 全部预算分项顺序常量。 */
export const BUDGET_CATEGORIES: readonly BudgetCategory[] = Object.freeze([
  "chat",
  "autonomous_decision",
  "memory",
  "learning",
  "reflection",
  "multimodal",
  "reserve",
]);

/** 预算分项中文展示标签。 */
export const BUDGET_CATEGORY_LABELS: Readonly<Record<BudgetCategory, string>> =
  Object.freeze({
    chat: "日常交流",
    autonomous_decision: "自主决策",
    memory: "记忆处理",
    learning: "学习探索",
    reflection: "反思总结",
    multimodal: "多模态",
    reserve: "弹性预留",
  });

/** 付费认知分级（仅 L2–L4 会调用云端模型并进入月度账本）。 */
export type PaidCognitionLevel = "L2" | "L3" | "L4";

/** 五段预算水位。 */
export type BudgetWaterline =
  | "normal"
  | "warning"
  | "throttle"
  | "chat_only"
  | "exhausted";

/** 水位严重程度排序，用于比较是否升级告警。 */
export const BUDGET_WATERLINE_RANK: Readonly<Record<BudgetWaterline, number>> =
  Object.freeze({
    normal: 0,
    warning: 1,
    throttle: 2,
    chat_only: 3,
    exhausted: 4,
  });

/** 预算结算模式。 */
export type BudgetSettlementMode = "actual" | "conservative" | "released";

/** 五段水位阈值（占月度总上限比例）。 */
export interface BudgetThresholds {
  /** 趋势告警水位，默认 0.60。 */
  readonly warn: number;
  /** 收紧学习探索与多模态水位，默认 0.80。 */
  readonly throttle: number;
  /** 仅保实时对话与必要记录水位，默认 0.90。 */
  readonly chatOnly: number;
  /** 硬停拒绝新增付费请求水位，默认 0.95。 */
  readonly hardStop: number;
}

/** 月度预算配置。 */
export interface BudgetConfig {
  readonly schemaVersion: 1;
  /** 月度预算上限（默认 100）。 */
  readonly monthlyLimit: number;
  /** 金额币种（默认 CNY）。 */
  readonly currency: string;
  /** 各分项参考配比金额，总和不得超过 monthlyLimit。 */
  readonly allocations: Readonly<Record<BudgetCategory, number>>;
  /**
   * 兜底单价（每百万 token）。
   * 仅在未配置对应模型单价时用于预算硬控保守估算，不影响 UsageSummary.cost。
   */
  readonly fallbackPricing: ModelPrice;
  /** 五段水位阈值。 */
  readonly thresholds: BudgetThresholds;
}

/** 更新月度预算配置的输入。 */
export interface UpdateBudgetConfigInput {
  readonly monthlyLimit?: number;
  readonly currency?: string;
  readonly allocations?: Partial<Record<BudgetCategory, number>>;
  readonly fallbackPricing?: ModelPrice;
  readonly thresholds?: Partial<BudgetThresholds>;
}

/** 单条月度账本结算记录。 */
export interface BudgetLedgerRecord {
  readonly schemaVersion: 1;
  readonly kind: "budget.settlement";
  readonly id: string;
  readonly reservationId: string;
  /** 本地自然月键 `YYYY-MM`。 */
  readonly month: string;
  readonly at: string;
  readonly provider: string;
  readonly model: string;
  readonly category: BudgetCategory;
  readonly cognitionLevel: PaidCognitionLevel;
  readonly autonomous: boolean;
  readonly channel: UsageChannel;
  readonly purpose?: string;
  readonly reservedAmount: number;
  readonly settledAmount: number;
  readonly settlementMode: BudgetSettlementMode;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
  readonly error?: string;
}

/** 创建账本记录的输入。 */
export interface CreateBudgetLedgerInput {
  readonly id: string;
  readonly reservationId: string;
  readonly at: string;
  readonly provider: string;
  readonly model: string;
  readonly category: BudgetCategory;
  readonly cognitionLevel: PaidCognitionLevel;
  readonly autonomous: boolean;
  readonly channel?: UsageChannel;
  readonly purpose?: string;
  readonly reservedAmount: number;
  readonly settledAmount: number;
  readonly settlementMode: BudgetSettlementMode;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
  readonly error?: string;
}

/** 预算放行判定输入。 */
export interface BudgetPolicyInput {
  readonly waterline: BudgetWaterline;
  readonly category: BudgetCategory;
  readonly cognitionLevel: PaidCognitionLevel;
  readonly autonomous: boolean;
  readonly projectedExceedsLimit: boolean;
}

/** 预算放行判定结果。 */
export interface BudgetPolicyDecision {
  readonly allowed: boolean;
  readonly code?: "BUDGET_EXHAUSTED" | "BUDGET_THROTTLED";
  readonly reason?: string;
}

/** 默认水位阈值。 */
export const DEFAULT_BUDGET_THRESHOLDS: BudgetThresholds = Object.freeze({
  warn: 0.6,
  throttle: 0.8,
  chatOnly: 0.9,
  hardStop: 0.95,
});

/** 默认参考分项配比（合计 ¥100）。 */
export const DEFAULT_BUDGET_ALLOCATIONS: Readonly<Record<BudgetCategory, number>> =
  Object.freeze({
    chat: 35,
    autonomous_decision: 15,
    memory: 12,
    learning: 10,
    reflection: 8,
    multimodal: 10,
    reserve: 10,
  });

/** 默认月度预算配置（默认 ¥100，保守兜底单价按 DeepSeek 常规区间估算）。 */
export const DEFAULT_BUDGET_CONFIG: BudgetConfig = Object.freeze({
  schemaVersion: 1,
  monthlyLimit: 100,
  currency: "CNY",
  allocations: DEFAULT_BUDGET_ALLOCATIONS,
  fallbackPricing: Object.freeze({
    inputPerMillionTokens: 4,
    outputPerMillionTokens: 16,
  }),
  thresholds: DEFAULT_BUDGET_THRESHOLDS,
});

/** 单价 > 0 且计算结果 > 0 时的最小预留金额，防止极短请求算出 0 绕过预留。 */
const MIN_POSITIVE_RESERVATION = 0.0001;

/** 校验预算分项是否合法。 */
export function isBudgetCategory(value: unknown): value is BudgetCategory {
  return (
    typeof value === "string" &&
    (BUDGET_CATEGORIES as readonly string[]).includes(value)
  );
}

/** 校验付费认知分级是否合法。 */
export function isPaidCognitionLevel(value: unknown): value is PaidCognitionLevel {
  return value === "L2" || value === "L3" || value === "L4";
}

/** 校验水位是否合法。 */
export function isBudgetWaterline(value: unknown): value is BudgetWaterline {
  return (
    value === "normal" ||
    value === "warning" ||
    value === "throttle" ||
    value === "chat_only" ||
    value === "exhausted"
  );
}

/** 校验结算模式是否合法。 */
export function isBudgetSettlementMode(
  value: unknown,
): value is BudgetSettlementMode {
  return value === "actual" || value === "conservative" || value === "released";
}

/** 把时间转换为本地自然月键 `YYYY-MM`。 */
export function localMonthKey(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) {
    throw new Error(`无法识别的预算时间：${String(value)}`);
  }
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/** 校验是否为合法的 `YYYY-MM` 自然月键。 */
export function isLocalMonthKey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})$/u.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  return year >= 1970 && year <= 9999 && month >= 1 && month <= 12;
}

/** 校验阈值对象合法性。 */
export function isBudgetThresholds(value: unknown): value is BudgetThresholds {
  if (!isPlainObject(value)) return false;
  const { warn, throttle, chatOnly, hardStop } = value;
  return (
    isPositiveFinite(warn) &&
    isPositiveFinite(throttle) &&
    isPositiveFinite(chatOnly) &&
    isPositiveFinite(hardStop) &&
    warn < throttle &&
    throttle < chatOnly &&
    chatOnly < hardStop &&
    hardStop <= 1
  );
}

/** 校验单价对象合法性。 */
function isValidModelPrice(value: unknown): value is ModelPrice {
  if (!isPlainObject(value)) return false;
  return (
    isNonNegativeFinite(value["inputPerMillionTokens"]) &&
    isNonNegativeFinite(value["outputPerMillionTokens"])
  );
}

/** 校验完整预算配置合法性。 */
export function isBudgetConfig(value: unknown): value is BudgetConfig {
  if (!isPlainObject(value)) return false;
  if (value["schemaVersion"] !== 1) return false;
  if (!isPositiveFinite(value["monthlyLimit"])) return false;
  if (typeof value["currency"] !== "string" || !value["currency"].trim()) {
    return false;
  }
  if (!isValidModelPrice(value["fallbackPricing"])) return false;
  if (!isBudgetThresholds(value["thresholds"])) return false;

  const allocations = value["allocations"];
  if (!isPlainObject(allocations)) return false;

  let total = 0;
  for (const category of BUDGET_CATEGORIES) {
    if (!Object.hasOwn(allocations, category)) return false;
    const amount = allocations[category];
    if (!isNonNegativeFinite(amount)) return false;
    total += amount;
  }

  return roundAmount(total) <= roundAmount(value["monthlyLimit"] as number);
}

/** 合并并校验预算配置更新。 */
export function updateBudgetConfig(
  current: BudgetConfig,
  input: UpdateBudgetConfigInput,
): BudgetConfig {
  const monthlyLimit =
    input.monthlyLimit === undefined
      ? current.monthlyLimit
      : input.monthlyLimit;
  if (!isPositiveFinite(monthlyLimit)) {
    throw new Error("月度预算上限必须是大于 0 的数字");
  }
  const normalizedLimit = roundMoney(monthlyLimit);

  const currency = (input.currency ?? current.currency).trim().toUpperCase();
  if (!currency) {
    throw new Error("币种不能为空");
  }

  const fallbackPricing =
    input.fallbackPricing === undefined
      ? current.fallbackPricing
      : input.fallbackPricing;
  if (!isValidModelPrice(fallbackPricing)) {
    throw new Error("兜底单价必须是非负数字");
  }

  const thresholds: BudgetThresholds =
    input.thresholds === undefined
      ? current.thresholds
      : {
          warn: input.thresholds.warn ?? current.thresholds.warn,
          throttle: input.thresholds.throttle ?? current.thresholds.throttle,
          chatOnly: input.thresholds.chatOnly ?? current.thresholds.chatOnly,
          hardStop: input.thresholds.hardStop ?? current.thresholds.hardStop,
        };
  if (!isBudgetThresholds(thresholds)) {
    throw new Error("水位阈值必须满足 0 < 告警 < 收紧 < 仅对话 < 硬停 ≤ 1");
  }

  let allocations: Record<BudgetCategory, number>;
  if (input.allocations !== undefined) {
    allocations = {} as Record<BudgetCategory, number>;
    for (const category of BUDGET_CATEGORIES) {
      const hasOverride = Object.hasOwn(input.allocations, category);
      const raw = hasOverride
        ? input.allocations[category]
        : current.allocations[category];
      const next = raw === undefined ? current.allocations[category] : raw;
      if (!isNonNegativeFinite(next)) {
        throw new Error(`分项「${BUDGET_CATEGORY_LABELS[category]}」金额必须是非负数字`);
      }
      allocations[category] = roundMoney(next);
    }
  } else if (normalizedLimit !== current.monthlyLimit) {
    allocations = scaleAllocations(current.allocations, normalizedLimit);
  } else {
    allocations = { ...current.allocations };
  }

  const allocationSum = roundMoney(
    BUDGET_CATEGORIES.reduce((sum, key) => sum + allocations[key], 0),
  );
  if (allocationSum > normalizedLimit) {
    throw new Error(
      `分项参考配比总和（${allocationSum}）不能超过月度上限（${normalizedLimit}）`,
    );
  }

  return {
    schemaVersion: 1,
    monthlyLimit: normalizedLimit,
    currency,
    allocations,
    fallbackPricing: {
      inputPerMillionTokens: fallbackPricing.inputPerMillionTokens,
      outputPerMillionTokens: fallbackPricing.outputPerMillionTokens,
    },
    thresholds: { ...thresholds },
  };
}

/** 按目标总上限等比缩放分项金额，保证总和不超过上限。 */
function scaleAllocations(
  current: Readonly<Record<BudgetCategory, number>>,
  targetLimit: number,
): Record<BudgetCategory, number> {
  const total = BUDGET_CATEGORIES.reduce((sum, key) => sum + current[key], 0);
  const next = {} as Record<BudgetCategory, number>;

  if (total <= 0) {
    for (const key of BUDGET_CATEGORIES) next[key] = 0;
    next.reserve = roundMoney(targetLimit);
    return next;
  }

  const factor = targetLimit / total;
  let running = 0;
  for (let i = 0; i < BUDGET_CATEGORIES.length; i += 1) {
    const key = BUDGET_CATEGORIES[i]!;
    if (i === BUDGET_CATEGORIES.length - 1) {
      next[key] = Math.max(0, roundMoney(targetLimit - running));
    } else {
      const scaled = roundMoney(current[key] * factor);
      next[key] = scaled;
      running = roundMoney(running + scaled);
    }
  }
  return next;
}

/** 评估当前五段预算水位。 */
export function evaluateWaterline(
  effectiveSpent: number,
  monthlyLimit: number,
  projectedSpent = effectiveSpent,
  thresholds: BudgetThresholds = DEFAULT_BUDGET_THRESHOLDS,
): BudgetWaterline {
  if (!Number.isFinite(monthlyLimit) || monthlyLimit <= 0) {
    return "exhausted";
  }

  const ratio = effectiveSpent / monthlyLimit;
  if (ratio >= thresholds.hardStop || projectedSpent > monthlyLimit) {
    return "exhausted";
  }
  if (ratio >= thresholds.chatOnly) {
    return "chat_only";
  }
  if (ratio >= thresholds.throttle) {
    return "throttle";
  }
  if (ratio >= thresholds.warn) {
    return "warning";
  }
  return "normal";
}

/** 按五段水位与请求特征决定是否放行本次付费调用。 */
export function evaluateBudgetPolicy(
  input: BudgetPolicyInput,
): BudgetPolicyDecision {
  if (input.projectedExceedsLimit || input.waterline === "exhausted") {
    return {
      allowed: false,
      code: "BUDGET_EXHAUSTED",
      reason: "月度预算已达到硬上限或本次预计超过 100%，已停止新增付费模型请求并保持纯本地维护。",
    };
  }

  if (input.waterline === "chat_only") {
    const blockedCategory =
      input.category === "autonomous_decision" ||
      input.category === "learning" ||
      input.category === "reflection" ||
      input.category === "multimodal";
    if (input.autonomous || input.cognitionLevel === "L4" || blockedCategory) {
      return {
        allowed: false,
        code: "BUDGET_THROTTLED",
        reason: "月度预算已进入 90%~95% 保护区间，已暂停后台自主推理与高消耗分析，仅保留实时对话与必要记录。",
      };
    }
  }

  if (input.waterline === "throttle") {
    const shouldThrottle =
      input.category === "learning" ||
      input.category === "multimodal" ||
      (input.autonomous && input.cognitionLevel === "L4");
    if (shouldThrottle) {
      return {
        allowed: false,
        code: "BUDGET_THROTTLED",
        reason: "月度预算已进入 80%~90% 收紧区间，已暂缓非必要学习探索、多模态与自主深度推理。",
      };
    }
  }

  return { allowed: true };
}

/**
 * 保守估算一次请求的预留金额。
 *
 * 优先使用用户配置的模型单价；未配置时使用预算配置中的兜底单价以保障硬控生效。
 */
export function estimateConservativeCost(input: {
  readonly pricing: UsagePricing;
  readonly fallbackPricing: ModelPrice;
  readonly model: string;
  readonly estimatedInputTokens: number;
  readonly estimatedOutputTokens: number;
}): { readonly amount: number; readonly usedFallbackPricing: boolean } {
  const configured = findModelPrice(input.pricing, input.model);
  const price = configured ?? input.fallbackPricing;
  const inTokens = Math.max(0, input.estimatedInputTokens);
  const outTokens = Math.max(0, input.estimatedOutputTokens);
  const raw =
    (inTokens / 1_000_000) * price.inputPerMillionTokens +
    (outTokens / 1_000_000) * price.outputPerMillionTokens;
  const hasPositivePrice =
    price.inputPerMillionTokens > 0 || price.outputPerMillionTokens > 0;
  const amount =
    hasPositivePrice && raw > 0
      ? Math.max(MIN_POSITIVE_RESERVATION, roundAmount(raw))
      : roundAmount(Math.max(0, raw));

  return {
    amount,
    usedFallbackPricing: configured === undefined,
  };
}

/** 创建一条月度账本结算记录。 */
export function createBudgetLedgerRecord(
  input: CreateBudgetLedgerInput,
): BudgetLedgerRecord {
  if (!isBudgetCategory(input.category)) {
    throw new Error(`非法预算分项：${String(input.category)}`);
  }
  if (!isPaidCognitionLevel(input.cognitionLevel)) {
    throw new Error(`非法付费认知分级：${String(input.cognitionLevel)}`);
  }
  if (!isBudgetSettlementMode(input.settlementMode)) {
    throw new Error(`非法结算模式：${String(input.settlementMode)}`);
  }
  if (!isNonNegativeFinite(input.reservedAmount)) {
    throw new Error("reservedAmount 必须是非负数字");
  }
  if (!isNonNegativeFinite(input.settledAmount)) {
    throw new Error("settledAmount 必须是非负数字");
  }

  const promptTokens = input.promptTokens;
  const completionTokens = input.completionTokens;
  const totalTokens = input.totalTokens;
  if (promptTokens !== undefined && (!Number.isInteger(promptTokens) || promptTokens < 0)) {
    throw new Error("promptTokens 必须是非负整数");
  }
  if (completionTokens !== undefined && (!Number.isInteger(completionTokens) || completionTokens < 0)) {
    throw new Error("completionTokens 必须是非负整数");
  }
  if (totalTokens !== undefined && (!Number.isInteger(totalTokens) || totalTokens < 0)) {
    throw new Error("totalTokens 必须是非负整数");
  }

  const at = requireIso(input.at);
  return {
    schemaVersion: 1,
    kind: "budget.settlement",
    id: requireNonEmpty(input.id, "id"),
    reservationId: requireNonEmpty(input.reservationId, "reservationId"),
    month: localMonthKey(at),
    at,
    provider: requireNonEmpty(input.provider, "provider"),
    model: requireNonEmpty(input.model, "model"),
    category: input.category,
    cognitionLevel: input.cognitionLevel,
    autonomous: input.autonomous === true,
    channel: normalizeUsageChannel(input.channel),
    ...(input.purpose?.trim() ? { purpose: input.purpose.trim() } : {}),
    reservedAmount: roundAmount(input.reservedAmount),
    settledAmount: roundAmount(input.settledAmount),
    settlementMode: input.settlementMode,
    ...(promptTokens === undefined ? {} : { promptTokens }),
    ...(completionTokens === undefined ? {} : { completionTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(input.error?.trim() ? { error: clip(input.error.trim(), 300) } : {}),
  };
}

/** 严格解析一条月度账本记录；格式非法返回 null。 */
export function parseBudgetLedgerRecord(
  value: unknown,
): BudgetLedgerRecord | null {
  if (!isPlainObject(value)) return null;
  if (value["schemaVersion"] !== 1 || value["kind"] !== "budget.settlement") {
    return null;
  }

  const id = optionalNonEmpty(value["id"]);
  const reservationId = optionalNonEmpty(value["reservationId"]);
  const month = value["month"];
  const at = optionalNonEmpty(value["at"]);
  const provider = optionalNonEmpty(value["provider"]);
  const model = optionalNonEmpty(value["model"]);
  const category = value["category"];
  const cognitionLevel = value["cognitionLevel"];
  const autonomous = value["autonomous"];
  const channel = value["channel"];
  const reservedAmount = value["reservedAmount"];
  const settledAmount = value["settledAmount"];
  const settlementMode = value["settlementMode"];

  if (
    id === undefined ||
    reservationId === undefined ||
    !isLocalMonthKey(month) ||
    at === undefined ||
    Number.isNaN(Date.parse(at)) ||
    provider === undefined ||
    model === undefined ||
    !isBudgetCategory(category) ||
    !isPaidCognitionLevel(cognitionLevel) ||
    typeof autonomous !== "boolean" ||
    !isUsageChannel(channel) ||
    !isNonNegativeFinite(reservedAmount) ||
    !isNonNegativeFinite(settledAmount) ||
    !isBudgetSettlementMode(settlementMode)
  ) {
    return null;
  }

  const purpose = strictOptionalText(value["purpose"]);
  const errorText = strictOptionalText(value["error"]);
  if (purpose === null || errorText === null) return null;

  const promptTokens = strictOptionalToken(value["promptTokens"]);
  const completionTokens = strictOptionalToken(value["completionTokens"]);
  const totalTokens = strictOptionalToken(value["totalTokens"]);
  if (
    promptTokens === null ||
    completionTokens === null ||
    totalTokens === null
  ) {
    return null;
  }

  return {
    schemaVersion: 1,
    kind: "budget.settlement",
    id,
    reservationId,
    month,
    at,
    provider,
    model,
    category,
    cognitionLevel,
    autonomous,
    channel,
    ...(purpose === undefined ? {} : { purpose }),
    reservedAmount,
    settledAmount,
    settlementMode,
    ...(promptTokens === undefined ? {} : { promptTokens }),
    ...(completionTokens === undefined ? {} : { completionTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(errorText === undefined ? {} : { error: errorText }),
  };
}

/** 金额保留 6 位小数，消除浮点误差。 */
export function roundAmount(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isPositiveFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function optionalNonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

function strictOptionalText(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") return null;
  return value.trim();
}

function strictOptionalToken(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    return null;
  }
  return value;
}

function requireNonEmpty(value: string, field: string): string {
  if (!value.trim()) throw new Error(`${field} 不能为空`);
  return value.trim();
}

function requireIso(value: string): string {
  if (Number.isNaN(Date.parse(value))) {
    throw new Error(`无法识别的时间：${value}`);
  }
  return value;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
