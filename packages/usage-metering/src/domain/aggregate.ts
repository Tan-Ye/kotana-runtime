/**
 * 用量聚合。
 *
 * 输入是真实落盘记录；输出按渠道、模型与 agent 分组。缺失 usage 的调用
 * 单独计数，不进入 token 总量，也不参与费用金额。
 */
import {
  calculateCost,
  findModelPrice,
  type UsagePricing,
} from "./pricing.js";
import type {
  DispatchUsageRecord,
  ModelCallUsageRecord,
  UsageChannel,
  UsageRecord,
} from "./usage.js";

/** 一个统计窗口内的基础总量。 */
export interface UsageTotals {
  /** 模型调用次数。 */
  readonly modelCalls: number;
  /** 输入 token 总量；只累加真实返回的数字。 */
  readonly promptTokens: number;
  /** 输出 token 总量；只累加真实返回的数字。 */
  readonly completionTokens: number;
  /** 总 token 总量；只累加真实返回或可确定相加的数字。 */
  readonly totalTokens: number;
  /** 完全没有返回 usage 的调用次数。 */
  readonly unknownUsageCalls: number;
  /** 只返回部分 usage 的调用次数。 */
  readonly partialUsageCalls: number;
  /** 派活次数。 */
  readonly dispatches: number;
  /** 派活总耗时。 */
  readonly dispatchDurationMs: number;
  /** 发生降级的派活次数。 */
  readonly degradedDispatches: number;
}

/** 按渠道的模型调用分布。 */
export interface UsageChannelRow {
  readonly channel: UsageChannel;
  readonly calls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly unknownUsageCalls: number;
}

/** 按模型调用分布。 */
export interface UsageModelRow {
  readonly model: string;
  readonly calls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly unknownUsageCalls: number;
  /** 该模型费用；未配置单价或 usage 不完整时为 null。 */
  readonly cost: number | null;
}

/** 按 agent 的派活分布。 */
export interface UsageAgentRow {
  readonly agentId: string;
  readonly agentName?: string;
  readonly dispatches: number;
  readonly durationMs: number;
  readonly degradedDispatches: number;
  readonly completed: number;
  readonly failed: number;
}

/** 费用视图；任何不完整情况都必须给出原因。 */
export interface UsageCostView {
  readonly amount: number | null;
  readonly currency: string | null;
  readonly available: boolean;
  readonly incomplete: boolean;
  readonly unpricedModels: readonly string[];
  readonly reason?: string;
}

/** 一个统计窗口。 */
export interface UsageWindow {
  readonly from: string;
  readonly to: string;
  readonly totals: UsageTotals;
  readonly byChannel: readonly UsageChannelRow[];
  readonly byModel: readonly UsageModelRow[];
  readonly byAgent: readonly UsageAgentRow[];
  readonly cost: UsageCostView;
}

/** 主界面展示用的完整摘要。 */
export interface UsageSummary {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly today: UsageWindow;
  readonly last7Days: UsageWindow;
  readonly pricing: {
    readonly configured: boolean;
    readonly currency: string | null;
    readonly unpricedModels: readonly string[];
  };
}

/** 统计窗口的起止时间。 */
export interface UsageWindowRange {
  readonly from: Date;
  readonly to: Date;
}

/** 聚合给定记录；pricing 只影响费用，不影响 token 与次数。 */
export function aggregateUsage(
  records: readonly UsageRecord[],
  pricing: UsagePricing,
  ranges: {
    readonly today: UsageWindowRange;
    readonly last7Days: UsageWindowRange;
  },
  generatedAt: string,
): UsageSummary {
  const today = buildWindow(records, pricing, ranges.today);
  const last7Days = buildWindow(records, pricing, ranges.last7Days);

  return {
    schemaVersion: 1,
    generatedAt,
    today,
    last7Days,
    pricing: {
      configured: Object.keys(pricing.models).length > 0,
      currency:
        Object.keys(pricing.models).length > 0 ? pricing.currency : null,
      unpricedModels: last7Days.cost.unpricedModels,
    },
  };
}

/** 聚合一个时间窗口。 */
function buildWindow(
  records: readonly UsageRecord[],
  pricing: UsagePricing,
  range: UsageWindowRange,
): UsageWindow {
  const fromMs = range.from.getTime();
  const toMs = range.to.getTime();
  const inWindow = records.filter((record) => {
    const at = Date.parse(record.at);
    return !Number.isNaN(at) && at >= fromMs && at <= toMs;
  });
  const modelCalls = inWindow.filter(
    (record): record is ModelCallUsageRecord => record.kind === "model.call",
  );
  const dispatches = inWindow.filter(
    (record): record is DispatchUsageRecord => record.kind === "dispatch",
  );
  const totals = totalsOf(modelCalls, dispatches);

  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    totals,
    byChannel: byChannelOf(modelCalls),
    byModel: byModelOf(modelCalls, pricing),
    byAgent: byAgentOf(dispatches),
    cost: costOf(modelCalls, totals, pricing),
  };
}

function totalsOf(
  modelCalls: readonly ModelCallUsageRecord[],
  dispatches: readonly DispatchUsageRecord[],
): UsageTotals {
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let unknownUsageCalls = 0;
  let partialUsageCalls = 0;
  let dispatchDurationMs = 0;
  let degradedDispatches = 0;

  for (const call of modelCalls) {
    promptTokens += call.promptTokens ?? 0;
    completionTokens += call.completionTokens ?? 0;
    totalTokens += call.totalTokens ?? 0;

    if (call.usageStatus === "unknown") unknownUsageCalls += 1;
    if (call.usageStatus === "partial") partialUsageCalls += 1;
  }

  for (const dispatch of dispatches) {
    dispatchDurationMs += dispatch.durationMs;
    if (dispatch.degraded) degradedDispatches += 1;
  }

  return {
    modelCalls: modelCalls.length,
    promptTokens,
    completionTokens,
    totalTokens,
    unknownUsageCalls,
    partialUsageCalls,
    dispatches: dispatches.length,
    dispatchDurationMs,
    degradedDispatches,
  };
}

function byChannelOf(
  modelCalls: readonly ModelCallUsageRecord[],
): readonly UsageChannelRow[] {
  const rows = new Map<UsageChannel, UsageChannelRow>();

  for (const call of modelCalls) {
    const row = rows.get(call.channel) ?? {
      channel: call.channel,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      unknownUsageCalls: 0,
    };

    rows.set(call.channel, {
      ...row,
      calls: row.calls + 1,
      promptTokens: row.promptTokens + (call.promptTokens ?? 0),
      completionTokens: row.completionTokens + (call.completionTokens ?? 0),
      totalTokens: row.totalTokens + (call.totalTokens ?? 0),
      unknownUsageCalls:
        row.unknownUsageCalls + (call.usageStatus === "unknown" ? 1 : 0),
    });
  }

  return [...rows.values()].sort(
    (left, right) =>
      right.calls - left.calls || left.channel.localeCompare(right.channel),
  );
}

function byModelOf(
  modelCalls: readonly ModelCallUsageRecord[],
  pricing: UsagePricing,
): readonly UsageModelRow[] {
  const rows = new Map<
    string,
    {
      model: string;
      calls: number;
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      unknownUsageCalls: number;
      cost: number;
      costComplete: boolean;
    }
  >();

  for (const call of modelCalls) {
    const row = rows.get(call.model) ?? {
      model: call.model,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      unknownUsageCalls: 0,
      cost: 0,
      costComplete: true,
    };
    const cost = calculateCost(
      pricing,
      call.model,
      call.promptTokens,
      call.completionTokens,
    );

    rows.set(call.model, {
      ...row,
      calls: row.calls + 1,
      promptTokens: row.promptTokens + (call.promptTokens ?? 0),
      completionTokens: row.completionTokens + (call.completionTokens ?? 0),
      totalTokens: row.totalTokens + (call.totalTokens ?? 0),
      unknownUsageCalls:
        row.unknownUsageCalls + (call.usageStatus === "unknown" ? 1 : 0),
      cost: row.cost + (cost ?? 0),
      costComplete: row.costComplete && cost !== undefined,
    });
  }

  return [...rows.values()]
    .map((row): UsageModelRow => ({
      model: row.model,
      calls: row.calls,
      promptTokens: row.promptTokens,
      completionTokens: row.completionTokens,
      totalTokens: row.totalTokens,
      unknownUsageCalls: row.unknownUsageCalls,
      cost: row.costComplete ? roundAmount(row.cost) : null,
    }))
    .sort(
      (left, right) =>
        right.calls - left.calls || left.model.localeCompare(right.model),
    );
}

function byAgentOf(
  dispatches: readonly DispatchUsageRecord[],
): readonly UsageAgentRow[] {
  const rows = new Map<string, UsageAgentRow>();

  for (const dispatch of dispatches) {
    const row = rows.get(dispatch.agentId) ?? {
      agentId: dispatch.agentId,
      ...(dispatch.agentName === undefined
        ? {}
        : { agentName: dispatch.agentName }),
      dispatches: 0,
      durationMs: 0,
      degradedDispatches: 0,
      completed: 0,
      failed: 0,
    };

    rows.set(dispatch.agentId, {
      ...row,
      dispatches: row.dispatches + 1,
      durationMs: row.durationMs + dispatch.durationMs,
      degradedDispatches:
        row.degradedDispatches + (dispatch.degraded ? 1 : 0),
      completed: row.completed + (dispatch.status === "completed" ? 1 : 0),
      failed:
        row.failed +
        (dispatch.status === "failed" ||
        dispatch.status === "timed-out" ||
        dispatch.status === "cancelled"
          ? 1
          : 0),
    });
  }

  return [...rows.values()].sort(
    (left, right) =>
      right.dispatches - left.dispatches ||
      left.agentId.localeCompare(right.agentId),
  );
}

function costOf(
  modelCalls: readonly ModelCallUsageRecord[],
  totals: UsageTotals,
  pricing: UsagePricing,
): UsageCostView {
  const configured = Object.keys(pricing.models).length > 0;
  const unpricedModels = collectUnpricedModels(modelCalls, pricing);

  if (!configured) {
    return {
      amount: null,
      currency: null,
      available: false,
      incomplete: false,
      unpricedModels,
      reason: "未配置模型单价，只展示调用次数与 token；配置单价后才会换算金额。",
    };
  }

  if (totals.unknownUsageCalls > 0 || totals.partialUsageCalls > 0) {
    return {
      amount: null,
      currency: pricing.currency,
      available: false,
      incomplete: true,
      unpricedModels,
      reason: `有 ${totals.unknownUsageCalls + totals.partialUsageCalls} 次调用没有返回完整 usage，金额不完整，暂不展示。`,
    };
  }

  if (unpricedModels.length > 0) {
    return {
      amount: null,
      currency: pricing.currency,
      available: false,
      incomplete: true,
      unpricedModels,
      reason: `以下模型没有配置单价：${unpricedModels.join("、")}；金额暂不展示。`,
    };
  }

  let amount = 0;

  for (const call of modelCalls) {
    const cost = calculateCost(
      pricing,
      call.model,
      call.promptTokens,
      call.completionTokens,
    );

    if (cost === undefined) {
      return {
        amount: null,
        currency: pricing.currency,
        available: false,
        incomplete: true,
        unpricedModels,
        reason: "部分调用的 token 或单价不完整，金额无法计算。",
      };
    }

    amount += cost;
  }

  return {
    amount: roundAmount(amount),
    currency: pricing.currency,
    available: true,
    incomplete: false,
    unpricedModels,
  };
}

function collectUnpricedModels(
  modelCalls: readonly ModelCallUsageRecord[],
  pricing: UsagePricing,
): readonly string[] {
  const models = new Set<string>();

  for (const call of modelCalls) {
    if (
      findModelPrice(pricing, call.model) === undefined &&
      (call.promptTokens !== undefined || call.completionTokens !== undefined)
    ) {
      models.add(call.model);
    }
  }

  return [...models].sort((left, right) => left.localeCompare(right));
}

/** 金额保留 6 位小数，避免浮点误差堆到展示层。 */
function roundAmount(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
