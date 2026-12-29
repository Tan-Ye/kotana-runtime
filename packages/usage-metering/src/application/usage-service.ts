import { randomUUID } from "node:crypto";
import {
  aggregateUsage,
  type UsageSummary,
  type UsageWindowRange,
} from "../domain/aggregate.js";
import {
  DEFAULT_USAGE_PRICING,
  updateUsagePricing,
  type UpdateUsagePricingInput,
  type UsagePricing,
} from "../domain/pricing.js";
import {
  createDispatchUsageRecord,
  createModelCallUsageRecord,
  localDateKey,
  type CreateDispatchUsageInput,
  type DispatchUsageRecord,
  type ModelCallUsageRecord,
  type UsageChannel,
  type UsageCognitionLevel,
  type UsageRecord,
} from "../domain/usage.js";
import type { PricingStore } from "../ports/pricing-store.js";
import type { UsageStore } from "../ports/usage-store.js";

/** 默认保留天数：含今天共 30 个日历日。 */
export const DEFAULT_USAGE_RETENTION_DAYS = 30;

/** 记录模型调用的输入。 */
export interface RecordModelCallInput {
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
  /** 调用发生时间；测试可注入固定时间。 */
  readonly at?: string;
}

/** 记录派活用量的输入。 */
export interface RecordDispatchUsageInput {
  readonly id: string;
  readonly agentId: string;
  readonly agentName?: string;
  readonly capability?: string;
  readonly durationMs: number;
  readonly degraded: boolean;
  readonly preferredAgentId?: string;
  readonly preferredAgentName?: string;
  readonly fallbackReason?: string;
  readonly status: string;
  readonly at?: string;
}

/** 导出结果；由调用方决定写文件或直接下载。 */
export interface UsageExportResult {
  readonly fileName: string;
  readonly content: string;
  readonly recordCount: number;
  readonly from: string;
  readonly to: string;
}

/** 用量服务依赖。 */
export interface UsageServiceOptions {
  readonly store: UsageStore;
  /** 未提供时只能读默认空单价，不能修改。 */
  readonly pricingStore?: PricingStore;
  /** 日文件保留天数；默认 30。 */
  readonly retentionDays?: number;
  /** 当前时间函数。 */
  readonly now?: () => string;
}

/**
 * 用量记录与聚合服务。
 *
 * 记录失败不会由这里伪造数据；调用方（Provider 包装层）负责决定是否
 * 吞掉计量故障，避免影响已经完成的模型调用。
 */
export class UsageService {
  private readonly store: UsageStore;
  private readonly pricingStore: PricingStore | undefined;
  private readonly retentionDays: number;
  private readonly now: () => string;
  /** 每个本地日期只清理一次，避免每次调用都扫目录。 */
  private lastCleanupDate: string | undefined;
  /** 同日并发清理去重。 */
  private cleanupInFlight: Promise<void> | undefined;

  constructor(options: UsageServiceOptions) {
    const retentionDays =
      options.retentionDays ?? DEFAULT_USAGE_RETENTION_DAYS;

    if (!Number.isInteger(retentionDays) || retentionDays < 1) {
      throw new Error("用量保留天数必须是正整数");
    }

    this.store = options.store;
    this.pricingStore = options.pricingStore;
    this.retentionDays = retentionDays;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 记录一次模型调用；usage 缺失时明确写 unknown。 */
  async recordModelCall(
    input: RecordModelCallInput,
  ): Promise<ModelCallUsageRecord> {
    const at = input.at ?? this.now();
    const record = createModelCallUsageRecord({
      id: randomUUID(),
      at,
      provider: input.provider,
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.channel === undefined ? {} : { channel: input.channel }),
      ...(input.sessionId === undefined
        ? {}
        : { sessionId: input.sessionId }),
      ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
      ...(input.cognitionLevel === undefined
        ? {}
        : { cognitionLevel: input.cognitionLevel }),
      ...(input.budgetCategory === undefined
        ? {}
        : { budgetCategory: input.budgetCategory }),
      durationMs: input.durationMs,
      ...(input.usage === undefined ? {} : { usage: input.usage }),
      ...(input.error === undefined ? {} : { error: input.error }),
    });

    await this.maybeCleanup();
    await this.store.append(record);
    return record;
  }

  /** 记录一次派活；降级事实必须显式传入。 */
  async recordDispatch(
    input: RecordDispatchUsageInput,
  ): Promise<DispatchUsageRecord> {
    const at = input.at ?? this.now();
    const record = createDispatchUsageRecord({
      id: input.id,
      at,
      agentId: input.agentId,
      ...(input.agentName === undefined ? {} : { agentName: input.agentName }),
      ...(input.capability === undefined
        ? {}
        : { capability: input.capability }),
      durationMs: input.durationMs,
      degraded: input.degraded,
      ...(input.preferredAgentId === undefined
        ? {}
        : { preferredAgentId: input.preferredAgentId }),
      ...(input.preferredAgentName === undefined
        ? {}
        : { preferredAgentName: input.preferredAgentName }),
      ...(input.fallbackReason === undefined
        ? {}
        : { fallbackReason: input.fallbackReason }),
      status: input.status,
    });

    await this.maybeCleanup();
    await this.store.append(record);
    return record;
  }

  /** 聚合今天与近 7 天；金额只来自已配置单价且 usage 完整的调用。 */
  async summary(options: { readonly now?: Date } = {}): Promise<UsageSummary> {
    const now = options.now ?? new Date(this.now());

    if (Number.isNaN(now.getTime())) {
      throw new Error("无法识别的当前时间");
    }

    const ranges = buildRanges(now);
    const [records, pricing] = await Promise.all([
      this.store.list({
        from: ranges.last7Days.from,
        to: ranges.last7Days.to,
      }),
      this.loadPricing(),
    ]);

    return aggregateUsage(records, pricing, ranges, now.toISOString());
  }

  /** 导出指定天数的原始记录（JSONL）；默认近 7 天。 */
  async export(
    options: { readonly days?: number; readonly now?: Date } = {},
  ): Promise<UsageExportResult> {
    const days = options.days ?? 7;

    if (!Number.isInteger(days) || days < 1 || days > 366) {
      throw new Error("导出天数必须是 1 到 366 之间的整数");
    }

    const now = options.now ?? new Date(this.now());

    if (Number.isNaN(now.getTime())) {
      throw new Error("无法识别的当前时间");
    }

    const from = startOfLocalDay(now);
    from.setDate(from.getDate() - (days - 1));
    const records = await this.store.list({ from, to: now });
    const sorted = [...records].sort(
      (left, right) => Date.parse(left.at) - Date.parse(right.at),
    );

    return {
      fileName: `kotana-usage-${localDateKey(now)}.jsonl`,
      content:
        sorted.length === 0
          ? ""
          : `${sorted.map((record) => JSON.stringify(record)).join("\n")}\n`,
      recordCount: sorted.length,
      from: from.toISOString(),
      to: now.toISOString(),
    };
  }

  /** 读取当前单价配置。 */
  async getPricing(): Promise<UsagePricing> {
    return this.loadPricing();
  }

  /** 整体替换单价配置；没有配置存储时明确拒绝。 */
  async updatePricing(
    input: UpdateUsagePricingInput,
  ): Promise<UsagePricing> {
    if (this.pricingStore === undefined) {
      throw new Error("当前用量服务没有接入单价配置存储");
    }

    const next = updateUsagePricing(await this.pricingStore.load(), input);
    await this.pricingStore.save(next);
    return next;
  }

  /** 读取单价；没有配置存储或文件时使用空配置。 */
  private async loadPricing(): Promise<UsagePricing> {
    return this.pricingStore === undefined
      ? DEFAULT_USAGE_PRICING
      : this.pricingStore.load();
  }

  /** 按系统当前时间每个本地日期最多清理一次旧日文件，并防止并发重复清理。 */
  private async maybeCleanup(): Promise<void> {
    const now = new Date(this.now());
    if (Number.isNaN(now.getTime())) {
      return;
    }

    const date = localDateKey(now);
    if (this.lastCleanupDate !== undefined && date <= this.lastCleanupDate) {
      return;
    }

    if (this.cleanupInFlight !== undefined) {
      await this.cleanupInFlight;
      return;
    }

    const task = this.store.cleanup(this.retentionDays, now).then(() => {
      this.lastCleanupDate = date;
    });
    this.cleanupInFlight = task;
    try {
      await task;
    } finally {
      if (this.cleanupInFlight === task) {
        this.cleanupInFlight = undefined;
      }
    }
  }
}

/** 计算今天与近 7 天的窗口；近 7 天包含今天。 */
function buildRanges(now: Date): {
  readonly today: UsageWindowRange;
  readonly last7Days: UsageWindowRange;
} {
  const todayStart = startOfLocalDay(now);
  const weekStart = new Date(todayStart);
  weekStart.setDate(weekStart.getDate() - 6);

  return {
    today: { from: todayStart, to: now },
    last7Days: { from: weekStart, to: now },
  };
}

/** 本地时间当天零点。 */
function startOfLocalDay(date: Date): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    0,
    0,
    0,
    0,
  );
}
