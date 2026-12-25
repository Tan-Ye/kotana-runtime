import type { UsageRecord } from "../domain/usage.js";

/** 读取用量的时间范围。 */
export interface UsageRange {
  readonly from: Date;
  readonly to: Date;
}

/** 用量记录存储端口。 */
export interface UsageStore {
  /** 追加一条记录；按记录本地日期写入对应日文件。 */
  append(record: UsageRecord): Promise<void>;
  /** 读取给定时间范围内的记录，按时间升序。 */
  list(range: UsageRange): Promise<readonly UsageRecord[]>;
  /** 列出当前存在的日期文件键。 */
  availableDates(): Promise<readonly string[]>;
  /**
   * 删除保留期之外的日文件。
   *
   * `retentionDays` 包含今天；例如 30 表示保留最近 30 个日历日。
   * 返回删除的文件数。
   */
  cleanup(retentionDays: number, now: Date): Promise<number>;
}

/** 用量记录读取或损坏时抛出的稳定错误。 */
export class UsageStoreError extends Error {
  readonly code: "READ_FAILED" | "CORRUPT";
  readonly filePath: string;
  readonly lineNumber?: number;

  constructor(
    code: "READ_FAILED" | "CORRUPT",
    message: string,
    filePath: string,
    lineNumber?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "UsageStoreError";
    this.code = code;
    this.filePath = filePath;
    if (lineNumber !== undefined) {
      this.lineNumber = lineNumber;
    }
  }
}
