import type { RuntimeCommand } from "../../domain/runtime-command.js";
import type {
  RuntimeCommandApproval,
  RuntimeCommandApprover,
} from "../../ports/runtime-command-approver.js";

/** 交互式审批器需要的异步提问函数。 */
export type ApprovalPrompt = (message: string) => Promise<string>;

/** 交互式命令审批器配置。 */
export interface InteractiveCommandApproverOptions {
  /** 向用户提问并返回输入内容。 */
  readonly prompt: ApprovalPrompt;
}

/**
 * 通过当前入口向用户确认命令。
 *
 * 该适配器只负责收集批准结果，不执行命令；真正的状态修改仍由
 * RuntimeCommandService 在审批通过后完成。
 */
export class InteractiveCommandApprover implements RuntimeCommandApprover {
  /** 向用户提问的函数。 */
  private readonly prompt: ApprovalPrompt;

  /** 创建交互式命令审批器。 */
  constructor(options: InteractiveCommandApproverOptions) {
    this.prompt = options.prompt;
  }

  /** 展示命令摘要并等待用户输入。 */
  async approve(command: RuntimeCommand): Promise<RuntimeCommandApproval> {
    const answer = await this.prompt(
      `\n是否批准命令 ${JSON.stringify(command)}？[y/N] `,
    );
    const normalizedAnswer = answer.trim().toLocaleLowerCase();

    if (normalizedAnswer === "y" || normalizedAnswer === "yes") {
      return {
        commandId: command.id,
        status: "approved",
      };
    }

    return {
      commandId: command.id,
      status: "rejected",
      reason: "用户未确认该命令",
    };
  }
}
