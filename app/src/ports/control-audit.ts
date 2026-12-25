/**
 * 控制面审计存储端口。
 *
 * 审计是控制面的事实来源：只追加、可读回。读回损坏时由适配器报错，
 * 调用方不能静默跳过坏行。
 */
import type { ControlAuditEntry } from "../control-plane/audit.js";

/** 控制面审计存储。 */
export interface ControlAuditStore {
  /** 追加一条审计记录。 */
  append(entry: ControlAuditEntry): Promise<void>;
  /** 读取全部审计记录，按写入顺序返回。 */
  readAll(): Promise<readonly ControlAuditEntry[]>;
}
