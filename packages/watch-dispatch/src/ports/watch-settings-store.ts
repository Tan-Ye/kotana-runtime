import type { WatchSettings } from "../domain/watch.js";

/** 自动派单设置的持久化端口。 */
export interface WatchSettingsStore {
  /** 读取设置；文件不存在时返回默认关闭。 */
  load(): Promise<WatchSettings>;
  /** 保存完整设置。 */
  save(settings: WatchSettings): Promise<void>;
}
