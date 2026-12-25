import type { ProactiveSettings } from "../domain/proactive.js";

/** 主动关心设置的持久化端口。 */
export interface ProactiveSettingsStore {
  /** 读取设置；没有保存过时返回默认（关闭）。 */
  load(): Promise<ProactiveSettings>;

  /** 保存设置。 */
  save(settings: ProactiveSettings): Promise<void>;
}
