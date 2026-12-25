import type { UsagePricing } from "../domain/pricing.js";

/** 单价配置存储端口。 */
export interface PricingStore {
  /** 读取单价；没有配置文件时返回默认的空配置。 */
  load(): Promise<UsagePricing>;
  /** 保存单价。 */
  save(pricing: UsagePricing): Promise<void>;
}
