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
  localDateKey,
  normalizeUsageChannel,
  parseUsageRecord,
  type CreateDispatchUsageInput,
  type CreateModelCallUsageInput,
  type DispatchUsageRecord,
  type ModelCallUsageRecord,
  type ModelCallUsageStatus,
  type UsageChannel,
  type UsageRecord,
} from "./domain/usage.js";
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
export type { WriteQueue } from "./ports/write-queue.js";
export {
  DEFAULT_USAGE_RETENTION_DAYS,
  UsageService,
  type RecordDispatchUsageInput,
  type RecordModelCallInput,
  type UsageExportResult,
  type UsageServiceOptions,
} from "./application/usage-service.js";
