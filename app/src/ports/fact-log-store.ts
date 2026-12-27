/**
 * JSONL 事实日志探测清理与告警冷却状态端口。
 */
import type { StorageAlertState } from "../domain/storage-health.js";

/** 单份 JSONL 事实日志探测结果。 */
export interface RawFactLogStat {
  readonly exists: boolean;
  readonly bytes: number;
  readonly lines: number;
}

/** 单份 JSONL 事实日志清理结果。 */
export interface FactLogClearFileResult {
  readonly cleared: boolean;
  readonly freedBytes: number;
  readonly clearedLines: number;
}

/** 事实日志探测与选择性清理端口。 */
export interface FactLogProbe {
  /** 统计指定相对路径 JSONL 文件的字节数与非空行数。 */
  inspect(relativePath: string): Promise<RawFactLogStat>;
  /** 删除指定相对路径的 JSONL 文件，不影响其它目录或数据。 */
  clear(relativePath: string): Promise<FactLogClearFileResult>;
}

/** 告警防打扰冷却状态存储端口。 */
export interface StorageAlertStateStore {
  /** 读取上次告警状态；文件不存在时返回 null。 */
  load(): Promise<StorageAlertState | null>;
  /** 原子写入告警状态。 */
  save(state: StorageAlertState): Promise<void>;
  /** 清除告警冷却状态。 */
  clear(): Promise<void>;
}
