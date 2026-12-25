import type { WatchTriggerRecord } from "../domain/watch-record.js";

/** 触发记录存储端口。 */
export interface WatchRecordStore {
  /** 追加一条记录快照；同一 ID 后写覆盖先写。 */
  append(record: WatchTriggerRecord): Promise<void>;
  /** 读取最近记录，最新在前；按触发 ID 合并为最后一条。 */
  list(limit?: number): Promise<readonly WatchTriggerRecord[]>;
}
