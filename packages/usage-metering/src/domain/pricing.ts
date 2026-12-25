/**
 * 模型单价与费用估算。
 *
 * 单价是用户显式配置的数据；没有配置时不允许用默认价格或估算值代替。
 */

/** 单个模型的单价，按每百万 token 计价。 */
export interface ModelPrice {
  /** 输入（prompt）每百万 token 单价。 */
  readonly inputPerMillionTokens: number;
  /** 输出（completion）每百万 token 单价。 */
  readonly outputPerMillionTokens: number;
}

/** 单价配置。 */
export interface UsagePricing {
  /** 金额币种；例如 CNY、USD。 */
  readonly currency: string;
  /** 模型名到单价的映射。 */
  readonly models: Readonly<Record<string, ModelPrice>>;
}

/** 修改单价的输入；模型映射整体替换为本次给出的内容。 */
export interface UpdateUsagePricingInput {
  readonly currency?: string;
  readonly models: Readonly<Record<string, ModelPrice>>;
}

/** 禁止作为模型键名的原型链危险属性。 */
const FORBIDDEN_MODEL_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** 默认配置：不预设任何模型价格（已冻结防误改）。 */
export const DEFAULT_USAGE_PRICING: UsagePricing = Object.freeze({
  currency: "CNY",
  models: Object.freeze({}),
});

/** 校验未知值是否是合法单价配置。 */
export function isUsagePricing(value: unknown): value is UsagePricing {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  if (typeof record["currency"] !== "string" || !record["currency"].trim()) {
    return false;
  }

  const models = record["models"];

  if (typeof models !== "object" || models === null || Array.isArray(models)) {
    return false;
  }

  return Object.entries(models as Record<string, unknown>).every(
    ([name, price]) => {
      const key = normalizeModelName(name);
      return key !== "" && !FORBIDDEN_MODEL_KEYS.has(key) && isModelPrice(price);
    },
  );
}

/** 合并并校验单价配置。 */
export function updateUsagePricing(
  current: UsagePricing,
  input: UpdateUsagePricingInput,
): UsagePricing {
  const currency = (input.currency ?? current.currency).trim().toUpperCase();

  if (!currency) {
    throw new Error("币种不能为空");
  }

  const models: Record<string, ModelPrice> = Object.create(null);

  for (const [name, price] of Object.entries(input.models)) {
    const key = normalizeModelName(name);

    if (!key || FORBIDDEN_MODEL_KEYS.has(key)) {
      throw new Error(`非法模型名：${name}`);
    }

    if (!isModelPrice(price)) {
      throw new Error(`模型「${name}」的单价必须是非负数字`);
    }

    models[key] = {
      inputPerMillionTokens: price.inputPerMillionTokens,
      outputPerMillionTokens: price.outputPerMillionTokens,
    };
  }

  return { currency, models: { ...models } };
}

/** 精确查找模型单价；键统一小写去空格，并仅检查自有属性防止原型链污染。 */
export function findModelPrice(
  pricing: UsagePricing,
  model: string,
): ModelPrice | undefined {
  const key = normalizeModelName(model);
  if (!key || !Object.hasOwn(pricing.models, key)) {
    return undefined;
  }
  return pricing.models[key];
}

/** 计算一次调用的费用；缺少单价或 token 不合法/不完整时返回 undefined。 */
export function calculateCost(
  pricing: UsagePricing,
  model: string,
  promptTokens: number | undefined,
  completionTokens: number | undefined,
): number | undefined {
  if (
    !isNonNegativeNumber(promptTokens) ||
    !isNonNegativeNumber(completionTokens)
  ) {
    return undefined;
  }

  const price = findModelPrice(pricing, model);

  if (price === undefined) {
    return undefined;
  }

  return (
    (promptTokens / 1_000_000) * price.inputPerMillionTokens +
    (completionTokens / 1_000_000) * price.outputPerMillionTokens
  );
}

/** 模型名单一化。 */
export function normalizeModelName(name: string): string {
  return name.trim().toLowerCase();
}

/** 校验单个模型单价。 */
function isModelPrice(value: unknown): value is ModelPrice {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;
  return (
    isNonNegativeNumber(record["inputPerMillionTokens"]) &&
    isNonNegativeNumber(record["outputPerMillionTokens"])
  );
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
