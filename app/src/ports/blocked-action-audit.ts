/**
 * 阻断审计端口。
 *
 * 被风险策略挡下的操作要能追溯「动作、判定原因、渠道、时间」，
 * 但这不是失败任务：不写派活记录，也不参与重试。
 */
import type { BlockedActionAuditEvent } from "../domain/risk-policy.js";

/** 阻断审计存储。 */
export interface BlockedActionAudit {
  /** 追加一条阻断事实。 */
  append(event: BlockedActionAuditEvent): Promise<void>;
  /** 读取全部阻断事实；供排查与主界面暴露使用。 */
  readAll(): Promise<readonly BlockedActionAuditEvent[]>;
}
