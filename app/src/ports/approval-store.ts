/**
 * 审批审计落盘端口。
 *
 * pending 的等待状态只存在于当前进程内；磁盘上保存的是「谁在什么时候
 * 请求/批准/拒绝/过期」的事实。Runtime 重启后无法恢复 Promise，因此启动时
 * 统一把上次遗留的 pending 标记过期，避免出现「幽灵审批」。
 */
import type { ApprovalAuditEvent } from "../domain/approval.js";

export interface ApprovalStore {
  /** 追加一条审计事件。 */
  append(event: ApprovalAuditEvent): Promise<void>;

  /** 读取全部审计事件；文件不存在时返回空数组。 */
  readAll(): Promise<readonly ApprovalAuditEvent[]>;
}
