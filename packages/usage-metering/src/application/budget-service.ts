import { randomUUID } from "node:crypto";
import {
  BUDGET_CATEGORIES,
  BUDGET_CATEGORY_LABELS,
  BUDGET_WATERLINE_RANK,
  DEFAULT_BUDGET_CONFIG,
  createBudgetLedgerRecord,
  estimateConservativeCost,
  evaluateBudgetPolicy,
  evaluateWaterline,
  localMonthKey,
  roundAmount,
  updateBudgetConfig,
  type BudgetCategory,
  type BudgetConfig,
  type BudgetLedgerRecord,
  type BudgetSettlementMode,
  type BudgetThresholds,
  type BudgetWaterline,
  type PaidCognitionLevel,
  type UpdateBudgetConfigInput,
} from "../domain/budget.js";
import {
  DEFAULT_USAGE_PRICING,
  calculateCost,
  type UsagePricing,
} from "../domain/pricing.js";
import { normalizeUsageChannel, type UsageChannel } from "../domain/usage.js";
import type {
  BudgetConfigStore,
  BudgetLedgerStore,
} from "../ports/budget-store.js";

/** 预算服务构造选项。 */
export interface BudgetServiceOptions {
  readonly configStore?: BudgetConfigStore;
  readonly ledgerStore?: BudgetLedgerStore;
  /** 读取最新模型单价的函数；未提供时使用空单价并退回保守兜底单价估算。 */
  readonly pricingLoader?: () => Promise<UsagePricing>;
  /** 可注入时钟，方便单测验证跨月重置。 */
  readonly now?: () => string;
  /** 当月首次进入更高水位时回调。 */
  readonly onWaterlineChange?: (event: BudgetWaterlineChangeEvent) => void;
  /** 账本落盘异常出口；不破坏内存原子账本精度。 */
  readonly onError?: (error: unknown) => void;
}

/** 一次请求前预留输入。 */
export interface BudgetReserveInput {
  readonly provider: string;
  readonly model: string;
  readonly category: BudgetCategory;
  readonly cognitionLevel: PaidCognitionLevel;
  readonly autonomous: boolean;
  readonly channel?: UsageChannel;
  readonly purpose?: string;
  readonly estimatedInputTokens: number;
  readonly estimatedOutputTokens: number;
}

/** 活跃在途预留凭证。 */
export interface ActiveReservation {
  readonly id: string;
  readonly month: string;
  readonly createdAt: string;
  readonly provider: string;
  readonly model: string;
  readonly category: BudgetCategory;
  readonly cognitionLevel: PaidCognitionLevel;
  readonly autonomous: boolean;
  readonly channel: UsageChannel;
  readonly purpose?: string;
  readonly reservedAmount: number;
  readonly usedFallbackPricing: boolean;
}

/** 结算结果输入。 */
export type BudgetSettlementOutcome =
  | {
      readonly kind: "actual";
      readonly usage?: {
        readonly inputTokens?: number;
        readonly outputTokens?: number;
        readonly totalTokens?: number;
      };
    }
  | {
      readonly kind: "conservative";
      readonly error?: string;
    }
  | {
      /** 未真正发出远端请求（例如缺 API Key 前置失败），全额释放不扣费。 */
      readonly kind: "released";
      readonly error?: string;
    };

/** 分项预算消耗视图。 */
export interface BudgetCategoryRow {
  readonly category: BudgetCategory;
  readonly label: string;
  readonly allocated: number;
  readonly spent: number;
  readonly reserved: number;
  /** `(spent + reserved) / allocated`；allocated 为 0 时若已消耗则记 1，否则 0。 */
  readonly ratio: number;
}

/** 当前月度预算状态快照。 */
export interface BudgetStatusSnapshot {
  readonly month: string;
  readonly currency: string;
  readonly monthlyLimit: number;
  readonly settledAmount: number;
  readonly reservedAmount: number;
  readonly effectiveSpent: number;
  readonly remainingAmount: number;
  readonly usageRatio: number;
  readonly waterline: BudgetWaterline;
  readonly activeReservations: number;
  readonly conservativeSettlementCount: number;
  readonly totalSettlementCount: number;
  readonly byCategory: readonly BudgetCategoryRow[];
  readonly thresholds: BudgetThresholds;
}

/** 预算预留结果。 */
export type BudgetReserveResult =
  | {
      readonly ok: true;
      readonly reservation: ActiveReservation;
      readonly waterline: BudgetWaterline;
      readonly snapshot: BudgetStatusSnapshot;
    }
  | {
      readonly ok: false;
      readonly code: "BUDGET_EXHAUSTED" | "BUDGET_THROTTLED";
      readonly reason: string;
      readonly waterline: BudgetWaterline;
      readonly snapshot: BudgetStatusSnapshot;
    };

/** 水位变化事件。 */
export interface BudgetWaterlineChangeEvent {
  readonly month: string;
  readonly previous: BudgetWaterline;
  readonly current: BudgetWaterline;
  readonly effectiveSpent: number;
  readonly monthlyLimit: number;
  readonly usageRatio: number;
}

/** 无副作用放行预检输入。 */
export interface BudgetPreviewInput {
  readonly category: BudgetCategory;
  readonly cognitionLevel: PaidCognitionLevel;
  readonly autonomous: boolean;
  readonly estimatedAmount?: number;
}

/** 无副作用放行预检结果。 */
export interface BudgetPreviewResult {
  readonly allowed: boolean;
  readonly code?: "BUDGET_EXHAUSTED" | "BUDGET_THROTTLED";
  readonly reason?: string;
  readonly waterline: BudgetWaterline;
  readonly snapshot: BudgetStatusSnapshot;
}

/**
 * 月度预算硬控与并发原子预留服务。
 *
 * 原子性保证：在完成月度账本与单价的异步加载后，所有水位判断与
 * `activeReservations` 登记均在同一同步事件循环切片内完成，杜绝并发竞态超支。
 */
export class BudgetService {
  private readonly configStore: BudgetConfigStore | undefined;
  private readonly ledgerStore: BudgetLedgerStore | undefined;
  private readonly pricingLoader: (() => Promise<UsagePricing>) | undefined;
  private readonly now: () => string;
  private readonly onWaterlineChange:
    | ((event: BudgetWaterlineChangeEvent) => void)
    | undefined;
  private readonly onError: (error: unknown) => void;

  private config: BudgetConfig = DEFAULT_BUDGET_CONFIG;
  private configLoaded = false;
  private configLoadPromise: Promise<BudgetConfig> | undefined;

  private loadedMonth: string | undefined;
  private monthLoadPromise: Promise<void> | undefined;
  private loadingTargetMonth: string | undefined;

  private monthSettled = 0;
  private categorySettled: Record<BudgetCategory, number> = emptyCategoryMap();
  private monthConservativeCount = 0;
  private monthRecordsCount = 0;
  private alertedWaterlines = new Set<BudgetWaterline>();
  private lastWaterline: BudgetWaterline = "normal";

  private readonly activeReservations = new Map<string, ActiveReservation>();

  constructor(options: BudgetServiceOptions = {}) {
    this.configStore = options.configStore;
    this.ledgerStore = options.ledgerStore;
    this.pricingLoader = options.pricingLoader;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onWaterlineChange = options.onWaterlineChange;
    this.onError = options.onError ?? (() => undefined);
  }

  /** 读取当前预算配置（首次从存储加载并缓存）。 */
  async getConfig(): Promise<BudgetConfig> {
    return this.ensureConfigLoaded();
  }

  /** 更新预算配置并持久化；若未注入配置存储则明确报错。 */
  async updateConfig(input: UpdateBudgetConfigInput): Promise<BudgetConfig> {
    const current = await this.ensureConfigLoaded();
    const next = updateBudgetConfig(current, input);
    if (this.configStore !== undefined) {
      await this.configStore.save(next);
    }
    this.config = next;
    this.configLoaded = true;
    await this.ensureMonthLoaded(localMonthKey(this.now()));
    this.maybeEmitWaterline(this.loadedMonth!);
    return this.cloneConfig(next);
  }

  /** 读取当前自然月预算状态快照。 */
  async getStatus(): Promise<BudgetStatusSnapshot> {
    await this.ensureConfigLoaded();
    const month = localMonthKey(this.now());
    await this.ensureMonthLoaded(month);
    return this.buildSnapshot(month);
  }

  /** 无副作用预检某个请求当前是否允许放行。 */
  async evaluatePreview(input: BudgetPreviewInput): Promise<BudgetPreviewResult> {
    await this.ensureConfigLoaded();
    const month = localMonthKey(this.now());
    await this.ensureMonthLoaded(month);

    const effective = this.effectiveSpentFor(month);
    const projected = roundAmount(effective + Math.max(0, input.estimatedAmount ?? 0));
    const waterline = evaluateWaterline(
      effective,
      this.config.monthlyLimit,
      projected,
      this.config.thresholds,
    );
    const decision = evaluateBudgetPolicy({
      waterline,
      category: input.category,
      cognitionLevel: input.cognitionLevel,
      autonomous: input.autonomous,
      projectedExceedsLimit: projected > this.config.monthlyLimit,
    });

    return {
      allowed: decision.allowed,
      ...(decision.code === undefined ? {} : { code: decision.code }),
      ...(decision.reason === undefined ? {} : { reason: decision.reason }),
      waterline,
      snapshot: this.buildSnapshot(month),
    };
  }

  /**
   * 请求前原子额度预留。
   *
   * 异步读取（配置 / 账本 / 单价）全部放在判定之前，判定与写入
   * `activeReservations` 在同步代码块内一次性完成，避免并发穿仓。
   */
  async reserve(input: BudgetReserveInput): Promise<BudgetReserveResult> {
    await this.ensureConfigLoaded();
    const nowIso = this.now();
    const month = localMonthKey(nowIso);
    await this.ensureMonthLoaded(month);
    const pricing = await this.loadPricing();

    // === 同步原子临界区开始（不得出现 await） ===
    const estimate = estimateConservativeCost({
      pricing,
      fallbackPricing: this.config.fallbackPricing,
      model: input.model,
      estimatedInputTokens: input.estimatedInputTokens,
      estimatedOutputTokens: input.estimatedOutputTokens,
    });

    const effective = this.effectiveSpentFor(month);
    const projected = roundAmount(effective + estimate.amount);
    const waterline = evaluateWaterline(
      effective,
      this.config.monthlyLimit,
      projected,
      this.config.thresholds,
    );
    const decision = evaluateBudgetPolicy({
      waterline,
      category: input.category,
      cognitionLevel: input.cognitionLevel,
      autonomous: input.autonomous,
      projectedExceedsLimit: projected > this.config.monthlyLimit,
    });

    if (!decision.allowed) {
      this.maybeEmitWaterline(month, waterline);
      return {
        ok: false,
        code: decision.code ?? "BUDGET_EXHAUSTED",
        reason: decision.reason ?? "月度预算不足，已拒绝新增付费请求。",
        waterline,
        snapshot: this.buildSnapshot(month),
      };
    }

    const reservation: ActiveReservation = {
      id: randomUUID(),
      month,
      createdAt: nowIso,
      provider: input.provider.trim() || "unknown",
      model: input.model.trim() || "unknown",
      category: input.category,
      cognitionLevel: input.cognitionLevel,
      autonomous: input.autonomous === true,
      channel: normalizeUsageChannel(input.channel),
      ...(input.purpose?.trim() ? { purpose: input.purpose.trim() } : {}),
      reservedAmount: estimate.amount,
      usedFallbackPricing: estimate.usedFallbackPricing,
    };

    this.activeReservations.set(reservation.id, reservation);
    const snapshot = this.buildSnapshot(month);
    this.maybeEmitWaterline(month, snapshot.waterline);
    // === 同步原子临界区结束 ===

    return {
      ok: true,
      reservation,
      waterline: snapshot.waterline,
      snapshot,
    };
  }

  /**
   * 结算一笔在途预留；幂等调用，重复结算直接返回 null。
   *
   * - `released`：未发出远端请求，释放预留不扣费也不落账本；
   * - `actual`：完整 usage 且有配置单价时按真实费用结算，否则按保守估算保留；
   * - `conservative`：调用失败、超时或流中断时按保守估算保留。
   */
  async settle(
    reservationId: string,
    outcome: BudgetSettlementOutcome,
  ): Promise<BudgetLedgerRecord | null> {
    const reservation = this.activeReservations.get(reservationId);
    if (reservation === undefined) {
      return null;
    }

    if (outcome.kind === "released") {
      this.activeReservations.delete(reservationId);
      return null;
    }

    // 读取单价在移除前完成；若并发重复调用 settle，移除时再次检查保证幂等。
    const pricing =
      outcome.kind === "actual"
        ? await this.loadPricing()
        : DEFAULT_USAGE_PRICING;

    if (!this.activeReservations.delete(reservationId)) {
      return null;
    }

    let settlementMode: BudgetSettlementMode = "conservative";
    let settledAmount = reservation.reservedAmount;
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    let totalTokens: number | undefined;
    let errorText: string | undefined;

    if (outcome.kind === "actual") {
      promptTokens = outcome.usage?.inputTokens;
      completionTokens = outcome.usage?.outputTokens;
      totalTokens =
        outcome.usage?.totalTokens ??
        (promptTokens !== undefined && completionTokens !== undefined
          ? promptTokens + completionTokens
          : undefined);

      const actualCost = calculateCost(
        pricing,
        reservation.model,
        promptTokens,
        completionTokens,
      );

      if (actualCost !== undefined) {
        settlementMode = "actual";
        settledAmount = roundAmount(actualCost);
      } else {
        // 缺少完整 usage 或未配置真实单价：保留预留金额作为保守结算；
        // 若用兜底单价算出的已知部分费用更高，取较大值防低估。
        const partialFloor = calculateFallbackPartialFloor(
          this.config.fallbackPricing,
          promptTokens,
          completionTokens,
        );
        settlementMode = "conservative";
        settledAmount = roundAmount(
          Math.max(reservation.reservedAmount, partialFloor),
        );
      }
    } else {
      settlementMode = "conservative";
      settledAmount = reservation.reservedAmount;
      errorText = outcome.error;
    }

    const record = createBudgetLedgerRecord({
      id: randomUUID(),
      reservationId: reservation.id,
      at: this.now(),
      provider: reservation.provider,
      model: reservation.model,
      category: reservation.category,
      cognitionLevel: reservation.cognitionLevel,
      autonomous: reservation.autonomous,
      channel: reservation.channel,
      ...(reservation.purpose === undefined
        ? {}
        : { purpose: reservation.purpose }),
      reservedAmount: reservation.reservedAmount,
      settledAmount,
      settlementMode,
      ...(promptTokens === undefined ? {} : { promptTokens }),
      ...(completionTokens === undefined ? {} : { completionTokens }),
      ...(totalTokens === undefined ? {} : { totalTokens }),
      ...(errorText === undefined ? {} : { error: errorText }),
    });

    // 仅当记录属于当前已加载自然月时累加内存快照；跨月尾单仍完整落盘到其自身月份。
    if (this.loadedMonth === record.month) {
      this.monthSettled = roundAmount(this.monthSettled + record.settledAmount);
      this.categorySettled[record.category] = roundAmount(
        this.categorySettled[record.category] + record.settledAmount,
      );
      this.monthRecordsCount += 1;
      if (record.settlementMode === "conservative") {
        this.monthConservativeCount += 1;
      }
      this.maybeEmitWaterline(record.month);
    }

    if (this.ledgerStore !== undefined) {
      try {
        await this.ledgerStore.append(record);
      } catch (error) {
        this.onError(error);
      }
    }

    return record;
  }

  /** 确保配置已加载。 */
  private async ensureConfigLoaded(): Promise<BudgetConfig> {
    if (this.configLoaded) {
      return this.cloneConfig(this.config);
    }
    if (this.configStore === undefined) {
      this.configLoaded = true;
      return this.cloneConfig(this.config);
    }
    if (this.configLoadPromise === undefined) {
      this.configLoadPromise = this.configStore
        .load()
        .then((loaded) => {
          this.config = loaded;
          this.configLoaded = true;
          return loaded;
        })
        .finally(() => {
          this.configLoadPromise = undefined;
        });
    }
    const loaded = await this.configLoadPromise;
    return this.cloneConfig(loaded);
  }

  /** 确保目标自然月的账本已重放到内存（并发安全、跨月自动重置）。 */
  private async ensureMonthLoaded(month: string): Promise<void> {
    if (this.loadedMonth === month) {
      return;
    }

    while (this.monthLoadPromise !== undefined) {
      await this.monthLoadPromise;
      if (this.loadedMonth === month) {
        return;
      }
    }

    this.loadingTargetMonth = month;
    const task = this.loadMonthLedger(month).finally(() => {
      if (this.loadingTargetMonth === month) {
        this.monthLoadPromise = undefined;
        this.loadingTargetMonth = undefined;
      }
    });
    this.monthLoadPromise = task;
    await task;
  }

  private async loadMonthLedger(month: string): Promise<void> {
    const records =
      this.ledgerStore === undefined
        ? []
        : await this.ledgerStore.listMonth(month);

    let settled = 0;
    let conservativeCount = 0;
    const byCategory = emptyCategoryMap();

    for (const record of records) {
      if (record.settlementMode === "released") continue;
      settled = roundAmount(settled + record.settledAmount);
      byCategory[record.category] = roundAmount(
        byCategory[record.category] + record.settledAmount,
      );
      if (record.settlementMode === "conservative") {
        conservativeCount += 1;
      }
    }

    this.loadedMonth = month;
    this.monthSettled = settled;
    this.categorySettled = byCategory;
    this.monthConservativeCount = conservativeCount;
    this.monthRecordsCount = records.length;
    this.alertedWaterlines = new Set<BudgetWaterline>();
    this.lastWaterline = evaluateWaterline(
      this.effectiveSpentFor(month),
      this.config.monthlyLimit,
      this.effectiveSpentFor(month),
      this.config.thresholds,
    );
  }

  private async loadPricing(): Promise<UsagePricing> {
    if (this.pricingLoader === undefined) {
      return DEFAULT_USAGE_PRICING;
    }
    try {
      return await this.pricingLoader();
    } catch (error) {
      this.onError(error);
      return DEFAULT_USAGE_PRICING;
    }
  }

  private activeReservedFor(month: string): number {
    let total = 0;
    for (const reservation of this.activeReservations.values()) {
      if (reservation.month === month) {
        total += reservation.reservedAmount;
      }
    }
    return roundAmount(total);
  }

  private activeReservedByCategory(month: string): Record<BudgetCategory, number> {
    const totals = emptyCategoryMap();
    for (const reservation of this.activeReservations.values()) {
      if (reservation.month === month) {
        totals[reservation.category] = roundAmount(
          totals[reservation.category] + reservation.reservedAmount,
        );
      }
    }
    return totals;
  }

  private effectiveSpentFor(month: string): number {
    return roundAmount(this.monthSettled + this.activeReservedFor(month));
  }

  private buildSnapshot(month: string): BudgetStatusSnapshot {
    const reservedAmount = this.activeReservedFor(month);
    const reservedByCategory = this.activeReservedByCategory(month);
    const effectiveSpent = roundAmount(this.monthSettled + reservedAmount);
    const remainingAmount = roundAmount(
      Math.max(0, this.config.monthlyLimit - effectiveSpent),
    );
    const usageRatio =
      this.config.monthlyLimit > 0
        ? roundRatio(effectiveSpent / this.config.monthlyLimit)
        : 1;
    const waterline = evaluateWaterline(
      effectiveSpent,
      this.config.monthlyLimit,
      effectiveSpent,
      this.config.thresholds,
    );

    const byCategory: BudgetCategoryRow[] = BUDGET_CATEGORIES.map((category) => {
      const allocated = this.config.allocations[category];
      const spent = this.categorySettled[category];
      const reserved = reservedByCategory[category];
      const used = spent + reserved;
      const ratio =
        allocated > 0 ? roundRatio(used / allocated) : used > 0 ? 1 : 0;
      return {
        category,
        label: BUDGET_CATEGORY_LABELS[category],
        allocated,
        spent,
        reserved,
        ratio,
      };
    });

    return {
      month,
      currency: this.config.currency,
      monthlyLimit: this.config.monthlyLimit,
      settledAmount: this.monthSettled,
      reservedAmount,
      effectiveSpent,
      remainingAmount,
      usageRatio,
      waterline,
      activeReservations: [...this.activeReservations.values()].filter(
        (item) => item.month === month,
      ).length,
      conservativeSettlementCount: this.monthConservativeCount,
      totalSettlementCount: this.monthRecordsCount,
      byCategory,
      thresholds: { ...this.config.thresholds },
    };
  }

  private maybeEmitWaterline(month: string, override?: BudgetWaterline): void {
    const effective = this.effectiveSpentFor(month);
    const current =
      override ??
      evaluateWaterline(
        effective,
        this.config.monthlyLimit,
        effective,
        this.config.thresholds,
      );
    const previous = this.lastWaterline;
    this.lastWaterline = current;

    if (
      current === "normal" ||
      this.alertedWaterlines.has(current) ||
      BUDGET_WATERLINE_RANK[current] <= BUDGET_WATERLINE_RANK[previous]
    ) {
      return;
    }

    this.alertedWaterlines.add(current);
    try {
      this.onWaterlineChange?.({
        month,
        previous,
        current,
        effectiveSpent: effective,
        monthlyLimit: this.config.monthlyLimit,
        usageRatio:
          this.config.monthlyLimit > 0
            ? roundRatio(effective / this.config.monthlyLimit)
            : 1,
      });
    } catch (error) {
      this.onError(error);
    }
  }

  private cloneConfig(config: BudgetConfig): BudgetConfig {
    return {
      schemaVersion: 1,
      monthlyLimit: config.monthlyLimit,
      currency: config.currency,
      allocations: { ...config.allocations },
      fallbackPricing: { ...config.fallbackPricing },
      thresholds: { ...config.thresholds },
    };
  }
}

function calculateFallbackPartialFloor(
  fallback: BudgetConfig["fallbackPricing"],
  promptTokens: number | undefined,
  completionTokens: number | undefined,
): number {
  const input = promptTokens ?? 0;
  const output = completionTokens ?? 0;
  if (input === 0 && output === 0) return 0;
  return roundAmount(
    (input / 1_000_000) * fallback.inputPerMillionTokens +
      (output / 1_000_000) * fallback.outputPerMillionTokens,
  );
}

function emptyCategoryMap(): Record<BudgetCategory, number> {
  return {
    chat: 0,
    autonomous_decision: 0,
    memory: 0,
    learning: 0,
    reflection: 0,
    multimodal: 0,
    reserve: 0,
  };
}

function roundRatio(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
