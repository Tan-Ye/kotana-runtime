/**
 * 月度预算配置与账本存储端口。
 */
import type { BudgetConfig, BudgetLedgerRecord } from "../domain/budget.js";

/** 月度预算配置存储端口。 */
export interface BudgetConfigStore {
  /** 读取配置；不存在时返回默认配置，损坏时抛错。 */
  load(): Promise<BudgetConfig>;
  /** 原子保存配置。 */
  save(config: BudgetConfig): Promise<void>;
}

/** 月度预算账本存储端口（按自然月独立持久化）。 */
export interface BudgetLedgerStore {
  /** 追加一条结算记录。 */
  append(record: BudgetLedgerRecord): Promise<void>;
  /** 读取指定自然月 `YYYY-MM` 的全部结算记录；文件不存在时返回空数组。 */
  listMonth(month: string): Promise<readonly BudgetLedgerRecord[]>;
}
