import { describe, expect, it } from "vitest";
import { LocalCommandApprover } from "../../../src/adapters/approvals/local-command-approver.js";
import type { RuntimeCommand } from "../../../src/domain/runtime-command.js";

const command: RuntimeCommand = {
  id: "command-local-001",
  kind: "mode.switch",
  mode: "work",
};

describe("LocalCommandApprover", () => {
  it("默认拒绝命令", async () => {
    const approver = new LocalCommandApprover();

    await expect(approver.approve(command)).resolves.toEqual({
      commandId: "command-local-001",
      status: "rejected",
      reason: "本地审批策略未批准该命令",
    });
  });

  it("显式配置 approve-all 时批准命令", async () => {
    const approver = new LocalCommandApprover({ mode: "approve-all" });

    await expect(approver.approve(command)).resolves.toEqual({
      commandId: "command-local-001",
      status: "approved",
    });
  });

  it("支持自定义拒绝原因", async () => {
    const approver = new LocalCommandApprover({
      rejectionReason: "当前模式不允许执行",
    });

    await expect(approver.approve(command)).resolves.toMatchObject({
      status: "rejected",
      reason: "当前模式不允许执行",
    });
  });
});
