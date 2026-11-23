import type { RuntimeCommand } from "../../domain/runtime-command.js";
import type {
  RuntimeCommandApproval,
  RuntimeCommandApprovalMode,
  RuntimeCommandApprover,
} from "../../ports/runtime-command-approver.js";

/** 本地策略审批器的配置。 */
export interface LocalCommandApproverOptions {
  /** 审批模式；默认拒绝所有命令。 */
  readonly mode?: RuntimeCommandApprovalMode;
  /** 拒绝命令时返回的原因。 */
  readonly rejectionReason?: string;
}

/**
 * 不依赖 CLI 或 UI 的本地命令审批器。
 *
 * 该实现只执行确定性的本地策略，不读取 stdin，因此不会阻塞 Runtime。
 * 交互式人工审批应在未来的 CLI 或 UI 适配器中实现。
 */
export class LocalCommandApprover implements RuntimeCommandApprover {
  /** 当前审批策略。 */
  readonly mode: RuntimeCommandApprovalMode;

  /** 拒绝时使用的说明。 */
  private readonly rejectionReason: string;

  /** 创建本地策略审批器。 */
  constructor(options: LocalCommandApproverOptions = {}) {
    this.mode = options.mode ?? "reject-all";
    this.rejectionReason =
      options.rejectionReason?.trim() || "本地审批策略未批准该命令";
  }

  /** 按本地策略返回审批结果，不执行命令本身。 */
  async approve(command: RuntimeCommand): Promise<RuntimeCommandApproval> {
    if (this.mode === "approve-all") {
      return {
        commandId: command.id,
        status: "approved",
      };
    }

    return {
      commandId: command.id,
      status: "rejected",
      reason: this.rejectionReason,
    };
  }
}
