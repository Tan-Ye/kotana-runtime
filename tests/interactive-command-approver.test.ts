import { describe, expect, it } from "vitest";
import { InteractiveCommandApprover } from "../src/adapters/approvals/interactive-command-approver.js";

describe("InteractiveCommandApprover", () => {
  it("接受 y 和 yes", async () => {
    const answers = ["y", "yes"];
    const approver = new InteractiveCommandApprover({
      prompt: async () => answers.shift() ?? "",
    });
    const command = { id: "command-001", kind: "mode.switch" as const, mode: "work" as const };

    await expect(approver.approve(command)).resolves.toMatchObject({
      commandId: "command-001",
      status: "approved",
    });
    await expect(approver.approve(command)).resolves.toMatchObject({
      commandId: "command-001",
      status: "approved",
    });
  });

  it("其他输入默认拒绝", async () => {
    const approver = new InteractiveCommandApprover({
      prompt: async () => "n",
    });

    await expect(
      approver.approve({ id: "command-002", kind: "memory.archive", memoryId: "memory-001" }),
    ).resolves.toMatchObject({
      commandId: "command-002",
      status: "rejected",
    });
  });
});
