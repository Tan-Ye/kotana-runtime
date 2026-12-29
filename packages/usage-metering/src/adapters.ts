/**
 * usage-metering 的适配器入口。
 *
 * 这些实现需要宿主提供 dataDir 与共享写入队列，不属于稳定的领域 API；
 * 只建议在应用装配层引用。
 */
export {
  FileUsageStore,
  type FileUsageStoreOptions,
} from "./adapters/persistence/file-usage-store.js";
export {
  FilePricingStore,
  type FilePricingStoreOptions,
} from "./adapters/persistence/file-pricing-store.js";
export {
  FileBudgetConfigStore,
  FileBudgetLedgerStore,
  type FileBudgetStoreOptions,
} from "./adapters/persistence/file-budget-store.js";
