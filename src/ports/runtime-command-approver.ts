import type { RuntimeCommand } from "../domain/runtime-command.js";

/** 本地命令审批器支持的确定性策略。 */
export type RuntimeCommandApprovalMode = "reject-all" | "approve-all";

/** 命令审批结果的状态。 */
export type RuntimeCommandApprovalStatus = "approved" | "rejected";

/** 针对某个具体命令的审批结果。 */
export interface RuntimeCommandApproval {
  /** 审批对应的命令 ID，执行器会强制校验它。 */
  readonly commandId: string;
  /** 是否批准执行。 */
  readonly status: RuntimeCommandApprovalStatus;
  /** 拒绝时可选的说明。 */
  readonly reason?: string;
}

/** Provider 命令审批端口；具体实现可以连接 CLI、UI 或人工确认流程。 */
export interface RuntimeCommandApprover {
  /** 对一个命令提案做出批准或拒绝决定。 */
  approve(command: RuntimeCommand): Promise<RuntimeCommandApproval>;
}


