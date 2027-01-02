import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileApprovalStore } from "../../src/adapters/persistence/file-approval-store.js";
import { FileDesktopOperatorStore } from "../../src/adapters/persistence/file-desktop-operator-store.js";
import { FileExecutionControlStore } from "../../src/adapters/persistence/file-execution-control-store.js";
import { ApprovalService } from "../../src/application/approval-service.js";
import { ChatGuiProposalService } from "../../src/application/chat-gui-proposal-service.js";
import { DesktopOperatorService } from "../../src/application/desktop-operator-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import type { GuiWindowTarget } from "../../src/domain/desktop-operator.js";
import {
  DESKTOP_OPERATOR_PORT_ERROR_CODES,
  DesktopOperatorPortError,
  type DesktopOperatorPort,
  type DesktopOperatorPreflightResult,
} from "../../src/ports/desktop-operator.js";

const TARGET: GuiWindowTarget = {
  hwnd: "0x001A0B2C",
  pid: 4096,
  processStartTime: "134000000000000001",
};

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-chat-gui-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function makePreflight(
  overrides?: Partial<DesktopOperatorPreflightResult>,
): DesktopOperatorPreflightResult {
  return {
    schemaVersion: 1,
    checkedAt: "2027-01-01T00:00:00.000Z",
    target: TARGET,
    window: {
      hwnd: TARGET.hwnd,
      pid: TARGET.pid,
      processStartTime: TARGET.processStartTime,
      processName: "QQ.exe",
      title: "QQ测试小号",
      className: "Chrome_WidgetWin_1",
      state: "normal",
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      clientBounds: { x: 0, y: 0, width: 800, height: 600 },
      dpi: 96,
      scaleFactor: 1,
      isForeground: true,
      isMinimized: false,
      isVisible: true,
      isCloaked: false,
    },
    operable: true,
    blockers: [],
    isForeground: true,
    inAllowedRegion: true,
    occluded: false,
    ...overrides,
  };
}

async function createHarness(portOverrides?: Partial<DesktopOperatorPort>) {
  const dataDir = await makeTempDir();
  const store = new FileDesktopOperatorStore({ dataDir });
  const approvalService = new ApprovalService({
    store: new FileApprovalStore({ dataDir }),
  });
  const executionControl = new ExecutionControlService({
    store: new FileExecutionControlStore({ dataDir }),
  });
  const port: DesktopOperatorPort = {
    preflight: vi.fn(async () => makePreflight()),
    click: vi.fn(async () => ({
      schemaVersion: 1 as const,
      executedAt: "2027-01-01T00:00:01.000Z",
      action: "click" as const,
      target: TARGET,
      activated: false,
      screenPoint: { x: 400, y: 480 },
      localPoint: { x: 400, y: 480 },
      button: "left" as const,
      clickCount: 1 as const,
      eventsInjected: 2,
      postVerified: true as const,
      durationMs: 12,
    })),
    scroll: vi.fn(async () => ({
      schemaVersion: 1 as const,
      executedAt: "2027-01-01T00:00:01.000Z",
      action: "scroll" as const,
      target: TARGET,
      activated: false,
      screenPoint: { x: 400, y: 480 },
      localPoint: { x: 400, y: 480 },
      deltaX: 0,
      deltaY: -120,
      eventsInjected: 1,
      postVerified: true as const,
      durationMs: 8,
    })),
    typeText: vi.fn(async (_target, req) => ({
      schemaVersion: 1 as const,
      executedAt: "2027-01-01T00:00:01.000Z",
      action: "type_text" as const,
      target: TARGET,
      activated: false,
      charCount: Array.from(req.text).length,
      utf16UnitCount: req.text.length,
      eventsInjected: req.text.length * 2,
      postVerified: true as const,
      durationMs: 20,
    })),
    pressKey: vi.fn(async (_target, req) => ({
      schemaVersion: 1 as const,
      executedAt: "2027-01-01T00:00:01.000Z",
      action: "press_key" as const,
      target: TARGET,
      activated: false,
      key: req.key,
      eventsInjected: 2,
      postVerified: true as const,
      durationMs: 6,
    })),
    ...portOverrides,
  };
  const operatorService = new DesktopOperatorService({
    port,
    store,
    approvalService,
    executionControl,
  });
  const proposalService = new ChatGuiProposalService({
    getDesktopOperatorService: () => operatorService,
  });
  const grant = await operatorService.addGrant({
    label: "QQ测试小号",
    target: TARGET,
    allowedActions: ["click", "scroll", "type_text", "hotkey", "submit_key"],
    allowedRegions: [
      { unit: "normalized", x: 0.3, y: 0.7, width: 0.65, height: 0.2 },
    ],
    confirm: true,
  });
  return { operatorService, proposalService, approvalService, executionControl, port, grant };
}

describe("Module 5 application: ChatGuiProposalService & non-blocking queue", () => {
  it("stays disabled unless both enabled and allowChatProposals are true and origin is local owner", async () => {
    const h = await createHarness();
    // 默认双关
    expect(
      await h.proposalService.prepareForTurn({
        userText: "帮我在 QQ测试小号 点击 (0.5, 0.8)",
        origin: "web",
      }),
    ).toBeUndefined();

    // 仅开 enabled
    await h.operatorService.updateSettings({ enabled: true, allowChatProposals: false });
    expect(
      await h.proposalService.prepareForTurn({
        userText: "帮我在 QQ测试小号 点击 (0.5, 0.8)",
        origin: "web",
      }),
    ).toBeUndefined();

    // 双开但来自 QQ 或外部联系人
    await h.operatorService.updateSettings({ enabled: true, allowChatProposals: true });
    expect(
      await h.proposalService.prepareForTurn({
        userText: "帮我在 QQ测试小号 点击 (0.5, 0.8)",
        origin: "qq",
      }),
    ).toBeUndefined();
    expect(
      await h.proposalService.prepareForTurn({
        userText: "帮我在 QQ测试小号 点击 (0.5, 0.8)",
        origin: "web",
        isExternalContact: true,
      }),
    ).toBeUndefined();

    // 主人本机 + 明确意图才挂载工具（枚举仅包含该许可显式允许的动作）
    const prepared = await h.proposalService.prepareForTurn({
      userText: "帮我在 QQ测试小号 点击输入框 (0.5, 0.8)",
      origin: "web",
    });
    expect(prepared).toBeDefined();
    expect(prepared!.tools).toHaveLength(1);
    const props = prepared!.tools[0]!.inputSchema["properties"] as Record<string, { enum?: string[] }>;
    expect(props["actionKind"]?.enum).toContain("submit_key");
    expect(props["actionKind"]?.enum).not.toContain("submit_click");
  });

  it("queues T1 click non-blockingly for mandatory approval and executes only after approve + lock reverify", async () => {
    const h = await createHarness();
    await h.operatorService.updateSettings({ enabled: true, allowChatProposals: true });

    const queued = await h.operatorService.queueChatProposal({
      grantId: h.grant.id,
      action: {
        kind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        intentSummary: "点击输入框",
      },
      origin: "web",
      taskText: "帮我在 QQ测试小号 点击输入框",
    });

    expect(queued.status).toBe("queued");
    if (queued.status !== "queued") return;
    // 关键不变量：未批准前绝不调用底层 click！
    expect(h.port.click).not.toHaveBeenCalled();

    const preflightCallsBeforeApprove = (h.port.preflight as ReturnType<typeof vi.fn>).mock.calls.length;
    const respond = await h.approvalService.respond(queued.approvalRequest.id, true, {
      origin: "web",
    });
    expect(respond.ok).toBe(true);

    const receipt = await queued.whenSettled;
    expect(receipt.status).toBe("completed");
    expect(receipt.tier).toBe("T1");
    expect(receipt.approvalStatus).toBe("approved");
    // 审批通过后必须在锁内再次执行 preflight 二次复验并传递精确点位
    const preflightCalls = (h.port.preflight as ReturnType<typeof vi.fn>).mock.calls;
    expect(preflightCalls.length).toBeGreaterThan(preflightCallsBeforeApprove);
    const reverifyCall = preflightCalls[preflightCalls.length - 1];
    expect(reverifyCall?.[1]).toMatchObject({
      point: { unit: "normalized", x: 0.5, y: 0.8 },
    });
    expect(h.port.click).toHaveBeenCalledTimes(1);

    const snap = await h.operatorService.getSnapshot();
    expect(snap.counters.chatProposalsQueued).toBe(1);
    expect(snap.recentAudits.some((a) => a.kind === "chat_proposal.queued")).toBe(true);
  });

  it("blocks T1 proposal on lock reverify failure (not foreground / occluded) and disarms on binding mismatch", async () => {
    const h = await createHarness();
    await h.operatorService.updateSettings({ enabled: true, allowChatProposals: true });

    const queued = await h.operatorService.queueChatProposal({
      grantId: h.grant.id,
      action: {
        kind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        intentSummary: "点击输入框",
      },
      origin: "web",
      taskText: "点击输入框",
    });
    expect(queued.status).toBe("queued");
    if (queued.status !== "queued") return;

    // 审批前窗口退到后台并被遮挡
    (h.port.preflight as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makePreflight({
        operable: false,
        isForeground: false,
        occluded: true,
        blockers: ["WINDOW_NOT_FOREGROUND", "TARGET_OCCLUDED"],
      }),
    );
    await h.approvalService.respond(queued.approvalRequest.id, true, { origin: "web" });
    const blockedReceipt = await queued.whenSettled;
    expect(blockedReceipt.status).toBe("blocked_reverify_failed");
    expect(blockedReceipt.errorCode).toBe("WINDOW_NOT_FOREGROUND");
    expect(h.port.click).not.toHaveBeenCalled();

    // 第二次：审批后发现三元组失配 -> 立即自动禁用许可
    const queued2 = await h.operatorService.queueChatProposal({
      grantId: h.grant.id,
      action: {
        kind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        intentSummary: "再次点击输入框",
      },
      origin: "web",
      taskText: "再次点击输入框",
    });
    expect(queued2.status).toBe("queued");
    if (queued2.status !== "queued") return;

    (h.port.preflight as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new DesktopOperatorPortError(
        DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH,
        "processStartTime changed",
      ),
    );
    await h.approvalService.respond(queued2.approvalRequest.id, true, { origin: "web" });
    const mismatchReceipt = await queued2.whenSettled;
    expect(mismatchReceipt.status).toBe("binding_mismatch");
    expect(h.port.click).not.toHaveBeenCalled();

    const grants = await h.operatorService.listGrants();
    expect(grants[0]?.enabled).toBe(false);
    expect(grants[0]?.health).toBe("binding_mismatch");
  });

  it("does not trip circuit_open on repeated WINDOW_NOT_FOREGROUND reverify blocks", async () => {
    const h = await createHarness();
    await h.operatorService.updateSettings({
      enabled: true,
      allowChatProposals: true,
      maxConsecutiveFailures: 3,
      maxActionsPerMinute: 10,
    });

    (h.port.preflight as ReturnType<typeof vi.fn>).mockResolvedValue(
      makePreflight({
        operable: false,
        isForeground: false,
        occluded: true,
        blockers: ["WINDOW_NOT_FOREGROUND", "TARGET_OCCLUDED"],
      }),
    );

    for (let i = 0; i < 3; i += 1) {
      const queued = await h.operatorService.queueChatProposal({
        grantId: h.grant.id,
        action: {
          kind: "click",
          point: { unit: "normalized", x: 0.5, y: 0.8 },
          intentSummary: `点击输入框 ${i + 1}`,
        },
        origin: "web",
        taskText: "点击输入框",
      });
      expect(queued.status).toBe("queued");
      if (queued.status !== "queued") return;

      await h.approvalService.respond(queued.approvalRequest.id, true, { origin: "web" });
      const receipt = await queued.whenSettled;
      expect(receipt.status).toBe("blocked_reverify_failed");
      expect(receipt.errorCode).toBe("WINDOW_NOT_FOREGROUND");
    }

    expect(h.port.click).not.toHaveBeenCalled();
    const grants = await h.operatorService.listGrants();
    expect(grants[0]?.enabled).toBe(true);
    expect(grants[0]?.health).toBe("active");
    expect(grants[0]?.consecutiveFailures).toBe(0);
  });

  it("records approval_rejected and never invokes port when owner rejects proposal", async () => {
    const h = await createHarness();
    await h.operatorService.updateSettings({ enabled: true, allowChatProposals: true });

    const queued = await h.operatorService.queueChatProposal({
      grantId: h.grant.id,
      action: {
        kind: "type_text",
        text: "测试拒绝",
        intentSummary: "输入草稿",
      },
      origin: "web",
      taskText: "输入测试拒绝",
    });
    expect(queued.status).toBe("queued");
    if (queued.status !== "queued") return;

    await h.approvalService.respond(queued.approvalRequest.id, false, { origin: "web" });
    const receipt = await queued.whenSettled;
    expect(receipt.status).toBe("approval_rejected");
    expect(receipt.approvalStatus).toBe("rejected");
    expect(h.port.typeText).not.toHaveBeenCalled();
  });

  it("blocks queued proposal in lock if allowChatProposals is turned off before approval", async () => {
    const h = await createHarness();
    await h.operatorService.updateSettings({ enabled: true, allowChatProposals: true });

    const queued = await h.operatorService.queueChatProposal({
      grantId: h.grant.id,
      action: {
        kind: "type_text",
        text: "你好世界",
        intentSummary: "输入测试文字",
      },
      origin: "web",
      taskText: "输入你好世界",
    });
    expect(queued.status).toBe("queued");
    if (queued.status !== "queued") return;

    await h.operatorService.updateSettings({ allowChatProposals: false });
    await h.approvalService.respond(queued.approvalRequest.id, true, { origin: "web" });

    const receipt = await queued.whenSettled;
    expect(receipt.status).toBe("blocked_disabled");
    expect(receipt.errorCode).toBe("CHAT_PROPOSALS_DISABLED");
    expect(h.port.typeText).not.toHaveBeenCalled();
  });

  it("expires pending proposal as blocked_paused when emergency stop triggers", async () => {
    const h = await createHarness();
    await h.operatorService.updateSettings({ enabled: true, allowChatProposals: true });

    const queued = await h.operatorService.queueChatProposal({
      grantId: h.grant.id,
      action: {
        kind: "click",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        intentSummary: "点击输入框",
      },
      origin: "web",
      taskText: "点击输入框",
    });
    expect(queued.status).toBe("queued");
    if (queued.status !== "queued") return;

    await h.executionControl.pause("测试急停");
    const receipt = await queued.whenSettled;
    expect(receipt.status).toBe("blocked_paused");
    expect(h.port.click).not.toHaveBeenCalled();
  });

  it("queues allowed T3 submit_key for mandatory approval, executes only after approve, and rejects out-of-region/credentials/QQ origin", async () => {
    const h = await createHarness();
    await h.operatorService.updateSettings({ enabled: true, allowChatProposals: true });

    const t3 = await h.proposalService.submitToolProposal({
      toolCall: {
        id: "tc-t3",
        name: "propose_gui_action",
        arguments: {
          grantId: h.grant.id,
          actionKind: "submit_key",
          key: "enter",
          intentSummary: "回车发送",
        },
      },
      userText: "按回车",
      origin: "web",
      sessionId: "s1",
      runId: "r1",
    });
    expect(t3).toMatchObject({
      status: "queued",
      tier: "T3",
      actionKind: "submit_key",
    });
    expect(h.port.pressKey).not.toHaveBeenCalled();
    if (t3.status === "queued") {
      await h.approvalService.respond(t3.approvalId, false, { origin: "web" });
    }
    expect(h.port.pressKey).not.toHaveBeenCalled();

    const outClick = await h.proposalService.submitToolProposal({
      toolCall: {
        id: "tc-out",
        name: "propose_gui_action",
        arguments: {
          grantId: h.grant.id,
          actionKind: "click",
          point: { unit: "normalized", x: 0.05, y: 0.05 },
          intentSummary: "点击角落",
        },
      },
      userText: "点击左上角",
      origin: "web",
      sessionId: "s1",
      runId: "r2",
    });
    expect(outClick).toMatchObject({ status: "blocked", code: "OUT_OF_ALLOWED_REGION" });

    const cred = await h.proposalService.submitToolProposal({
      toolCall: {
        id: "tc-cred",
        name: "propose_gui_action",
        arguments: {
          grantId: h.grant.id,
          actionKind: "type_text",
          text: "api_key=sk-1234567890abcdef123456",
          intentSummary: "输入密钥",
        },
      },
      userText: "帮我输入",
      origin: "web",
      sessionId: "s1",
      runId: "r3",
    });
    expect(cred).toMatchObject({ status: "blocked", code: "CREDENTIAL_BLOCKED" });

    const qq = await h.proposalService.submitToolProposal({
      toolCall: {
        id: "tc-qq",
        name: "propose_gui_action",
        arguments: {
          grantId: h.grant.id,
          actionKind: "click",
          point: { unit: "normalized", x: 0.5, y: 0.8 },
          intentSummary: "远程点击",
        },
      },
      userText: "点击",
      origin: "qq",
      sessionId: "s1",
      runId: "r4",
    });
    expect(qq).toMatchObject({ status: "blocked", code: "REMOTE_ORIGIN_FORBIDDEN" });

    expect(
      await h.proposalService.prepareForTurn({
        userText: "帮我在 QQ测试小号 里点击输入框 (0.5, 0.8)",
        origin: "system",
        isExternalContact: false,
      }),
    ).toBeUndefined();

    const sys = await h.proposalService.submitToolProposal({
      toolCall: {
        id: "tc-sys",
        name: "propose_gui_action",
        arguments: {
          grantId: h.grant.id,
          actionKind: "click",
          point: { unit: "normalized", x: 0.5, y: 0.8 },
          intentSummary: "系统来源点击",
        },
      },
      userText: "点击",
      origin: "system",
      sessionId: "s1",
      runId: "r5",
    });
    expect(sys).toMatchObject({ status: "blocked", code: "REMOTE_ORIGIN_FORBIDDEN" });
  });
});
