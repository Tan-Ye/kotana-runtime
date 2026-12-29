/**
 * usage-metering 的公开库入口。
 *
 * 只导出领域模型、端口与应用服务；按天落盘的文件实现放在
 * `usage-metering/adapters`，供宿主装配时使用。
 */
export {
  createDispatchUsageRecord,
  createModelCallUsageRecord,
  isUsageChannel,
  isUsageCognitionLevel,
  localDateKey,
  normalizeUsageChannel,
  parseUsageRecord,
  type CreateDispatchUsageInput,
  type CreateModelCallUsageInput,
  type DispatchUsageRecord,
  type ModelCallUsageRecord,
  type ModelCallUsageStatus,
  type UsageChannel,
  type UsageCognitionLevel,
  type UsageRecord,
} from "./domain/usage.js";
export {
  BUDGET_CATEGORIES,
  BUDGET_CATEGORY_LABELS,
  BUDGET_WATERLINE_RANK,
  DEFAULT_BUDGET_ALLOCATIONS,
  DEFAULT_BUDGET_CONFIG,
  DEFAULT_BUDGET_THRESHOLDS,
  createBudgetLedgerRecord,
  estimateConservativeCost,
  evaluateBudgetPolicy,
  evaluateWaterline,
  isBudgetCategory,
  isBudgetConfig,
  isBudgetSettlementMode,
  isBudgetThresholds,
  isBudgetWaterline,
  isLocalMonthKey,
  isPaidCognitionLevel,
  localMonthKey,
  parseBudgetLedgerRecord,
  roundAmount,
  updateBudgetConfig,
  type BudgetCategory,
  type BudgetConfig,
  type BudgetLedgerRecord,
  type BudgetPolicyDecision,
  type BudgetPolicyInput,
  type BudgetSettlementMode,
  type BudgetThresholds,
  type BudgetWaterline,
  type CreateBudgetLedgerInput,
  type PaidCognitionLevel,
  type UpdateBudgetConfigInput,
} from "./domain/budget.js";
export {
  DEFAULT_USAGE_PRICING,
  calculateCost,
  findModelPrice,
  isUsagePricing,
  normalizeModelName,
  updateUsagePricing,
  type ModelPrice,
  type UpdateUsagePricingInput,
  type UsagePricing,
} from "./domain/pricing.js";
export {
  aggregateUsage,
  type UsageAgentRow,
  type UsageChannelRow,
  type UsageCostView,
  type UsageModelRow,
  type UsageSummary,
  type UsageTotals,
  type UsageWindow,
  type UsageWindowRange,
} from "./domain/aggregate.js";
export type { UsageStore, UsageRange } from "./ports/usage-store.js";
export { UsageStoreError } from "./ports/usage-store.js";
export type { PricingStore } from "./ports/pricing-store.js";
export type {
  BudgetConfigStore,
  BudgetLedgerStore,
} from "./ports/budget-store.js";
export type { WriteQueue } from "./ports/write-queue.js";
export {
  DEFAULT_USAGE_RETENTION_DAYS,
  UsageService,
  type RecordDispatchUsageInput,
  type RecordModelCallInput,
  type UsageExportResult,
  type UsageServiceOptions,
} from "./application/usage-service.js";
export {
  BudgetService,
  type ActiveReservation,
  type BudgetCategoryRow,
  type BudgetPreviewInput,
  type BudgetPreviewResult,
  type BudgetReserveInput,
  type BudgetReserveResult,
  type BudgetServiceOptions,
  type BudgetSettlementOutcome,
  type BudgetStatusSnapshot,
  type BudgetWaterlineChangeEvent,
} from "./application/budget-service.js";
