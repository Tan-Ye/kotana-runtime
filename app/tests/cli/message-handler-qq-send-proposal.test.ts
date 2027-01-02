import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileActiveSessionStore } from "../../src/adapters/persistence/file-active-session-store.js";
import { FileApprovalStore } from "../../src/adapters/persistence/file-approval-store.js";
import { FileExecutionControlStore } from "../../src/adapters/persistence/file-execution-control-store.js";
import { FileQqWindowBridgeStore } from "../../src/adapters/persistence/file-qq-window-bridge-store.js";
import { FileSessionStore } from "../../src/adapters/persistence/file-session-store.js";
import { ApprovalService } from "../../src/application/approval-service.js";
import { ChatQqSendProposalService } from "../../src/application/chat-qq-send-proposal-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import { QqWindowBridgeService } from "../../src/application/qq-window-bridge-service.js";
import { RuntimeService } from "../../src/application/runtime-service.js";
import { SessionService } from "../../src/application/session-service.js";
import {
  handleMessage,
  type MessageHandlerRuntime,
} from "../../src/cli/message-handler.js";
import { CHAT_QQ_SEND_PROPOSAL_TOOL_NAME } from "../../src/domain/chat-qq-send-proposal.js";
import { assessBlockedAction } from "../../src/domain/risk-policy.js";
import type { DesktopWindowInfo } from "../../src/ports/desktop-observer.js";

const TARGET = {
  hwnd: "0x1BC2126C",
  pid: 45304,
  processStartTime: "134431788520097157",
};

const WINDOW_INFO: DesktopWindowInfo = {
  hwnd: TARGET.hwnd,
  pid: TARGET.pid,
  processStartTime: TARGET.processStartTime,
  processStartTimeIso: "2027-01-01T00:00:00.000Z",
  processName: "QQ.exe",
  executablePath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
  title: "QQ",
  className: "Chrome_WidgetWin_1",
  state: "normal",
  bounds: { x: 100, y: 100, width: 1200, height: 800 },
  clientBounds: { x: 100, y: 100, width: 1200, height: 800 },
  dpi: 120,
  scaleFactor: 1.25,
  isForeground: true,
  isMinimized: false,
  isVisible: true,
  isCloaked: false,
  zOrder: 0,
};

describe("message-handler QQ send single-approval routing", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length > 0) {
      await rm(dirs.pop()!, { recursive: true, force: true });
    }
  });

  async function createHarness() {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-mh-qqsend-"));
    dirs.push(dir);
    const sessionStore = new FileSessionStore({ dataDir: dir });
    const sessionService = new SessionService({
      sessionStore,
      activeSessionStore: new FileActiveSessionStore({ dataDir: dir }),
    });
    const session = await sessionService.getActive();
    const approvalService = new ApprovalService({
      store: new FileApprovalStore({ dataDir: dir }),
    });
    const executionControlService = new ExecutionControlService({
      store: new FileExecutionControlStore({ dataDir: dir }),
    });
    const bridge = new QqWindowBridgeService({
      observerPort: {
        listWindows: vi.fn(async () => ({
          schemaVersion: 1 as const,
          windows: [WINDOW_INFO],
          total: 1,
          skippedInaccessible: 0,
        })),
        inspectWindow: vi.fn(async () => ({
          schemaVersion: 1 as const,
          window: WINDOW_INFO,
          capturable: true,
        })),
        capture: vi.fn(async (_t, opts?: { outputPath?: string }) => {
          if (opts?.outputPath) {
            await writeFile(opts.outputPath, Buffer.from("png"));
          }
          return {
            schemaVersion: 1 as const,
            target: TARGET,
            windowSize: { width: 1200, height: 800 },
            coordinateSpace: "client" as const,
            appliedCrop: { x: 396, y: 0, width: 804, height: 800 },
            imageSize: { width: 804, height: 800 },
            dpi: 120,
            scaleFactor: 1.25,
            outputPath: opts?.outputPath ?? null,
            byteLength: 3,
            fingerprint: {
              sha256: "sha",
              dHash: "0123456789abcdef",
              meanLuma: 128,
              lumaStdDev: 30,
              isLikelyBlank: false,
            },
            capturedAt: "2027-01-01T00:00:00.000Z",
            durationMs: 5,
          };
        }),
        diff: vi.fn(),
        ocrImage: vi.fn(async () => {
          throw new Error("skip");
        }),
      },
      operatorPort: {
        preflight: vi.fn(),
        click: vi.fn(),
        scroll: vi.fn(),
        typeText: vi.fn(),
        pressKey: vi.fn(),
      },
      store: new FileQqWindowBridgeStore({ dataDir: dir }),
      cacheDir: path.join(dir, "cache"),
      cognitionGateway: {
        runLocal: (_l, fn) => fn(),
        evaluateAccess: async () => ({ allowed: true, waterline: "normal" as const }),
        complete: async () => ({
          content: JSON.stringify({ activePeer: "夜,太朦胧", confidence: "high", messages: [] }),
          finishReason: "stop" as const,
          model: "vision",
          toolCalls: [],
        }),
      },
      getRuntimeService: () => ({ run: vi.fn() }),
      sessionService,
      executionControl: executionControlService,
      approvalService,
    });
    await bridge.bindWindow({
      label: "QQ测试小号",
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await bridge.updateSettings({ enabled: true });

    const qqSendProposalService = new ChatQqSendProposalService({
      getQqWindowBridgeService: () => bridge,
    });
    const providerComplete = vi.fn(async () => ({
      content: "好的，已为你提交审批。",
      toolCalls: [
        {
          id: "tc-1",
          name: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
          arguments: {
            peerTitle: "夜,太朦胧",
            text: "晚上好",
            intentSummary: "问候",
          },
        },
      ],
      finishReason: "tool_call" as const,
    }));
    const runtimeService = new RuntimeService({
      sessionStore,
      sessionService,
      qqSendProposalObserver: qqSendProposalService,
      provider: { name: "fake", complete: providerComplete },
    });
    const recordRiskApprovalOutcome = vi.fn(async () => undefined);
    const runtime = {
      runtimeService,
      sessionService,
      qqWindowBridgeService: bridge,
      approvalService,
      executionControlService,
      messageIntentClassifier: {
        classify: vi.fn(async () => ({ kind: "chat" as const, task: "", memory: "", keywords: [] })),
      },
      dispatchService: {
        assessRisk: async (text: string) => {
          const decision = assessBlockedAction(text);
          return {
            action: decision === null ? "allow" : decision.action,
            decision,
            source: decision === null ? "none" : "rule",
            modelAttempted: false,
            modelFailed: false,
          };
        },
        recordRiskApprovalOutcome,
      },
    } as unknown as MessageHandlerRuntime;

    return {
      runtime,
      sessionId: session.id,
      approvalService,
      executionControlService,
      recordRiskApprovalOutcome,
      providerComplete,
    };
  }

  it("单一 third-party-message 且命中已启用小号时直通对话层，仅创建 1 张审批卡片", async () => {
    const h = await createHarness();
    const out: string[] = [];

    await handleMessage({
      line: "帮我用 QQ 小号给夜,太朦胧发一条消息",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "cli",
      write: (t) => out.push(t),
    });

    expect(h.approvalService.list()).toHaveLength(1);
    expect(h.approvalService.list()[0]?.toolName).toBe("qqwin.send");
    expect(out.join("")).toContain("[待审批] id=");
    expect(out.join("")).toContain("还没有发出");
  });

  it("复合高风险（删除 + 发消息）绝不绕过通用风控审批，外部联系人与急停均硬阻断", async () => {
    const h = await createHarness();
    const out: string[] = [];

    // 复合高风险：delete + third-party-message（使用「旧照片」避开「报告」开发文档豁免）
    const detach = h.approvalService.onPendingChange((count) => {
      if (count > 0) {
        const pending = h.approvalService.list()[0];
        if (pending) {
          void h.approvalService.respond(pending.id, false, { origin: "cli" });
        }
      }
    });
    try {
      await handleMessage({
        line: "删除本地旧照片并给夜,太朦胧用 QQ 发消息",
        runtime: h.runtime,
        sessionId: h.sessionId,
        origin: "cli",
        write: (t) => out.push(t),
      });
    } finally {
      detach();
    }
    expect(h.providerComplete).not.toHaveBeenCalled();
    expect(h.recordRiskApprovalOutcome).toHaveBeenCalled();

    // origin=qq 绝不直通主动发送提案
    out.length = 0;
    await handleMessage({
      line: "帮我用 QQ 小号给夜,太朦胧发一条消息",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "qq",
      write: (t) => out.push(t),
    });
    expect(h.providerComplete).not.toHaveBeenCalled();
    expect(out.join("")).toContain("外部或不可信");

    // 急停态直接拦截
    await h.executionControlService.pause("测试急停");
    out.length = 0;
    await handleMessage({
      line: "帮我用 QQ 小号给夜,太朦胧发一条消息",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "cli",
      write: (t) => out.push(t),
    });
    expect(out.join("")).toContain("已急停");
    expect(h.providerComplete).not.toHaveBeenCalled();
  });

  it("复合高风险（delete + third-party-message）全部批准后不被 QQ 提案分流截胡", async () => {
    const h = await createHarness();
    const out: string[] = [];
    const approvedIds: string[] = [];
    const detach = h.approvalService.onPendingChange((count) => {
      if (count > 0) {
        const pending = h.approvalService.list()[0];
        if (pending && !approvedIds.includes(pending.id)) {
          approvedIds.push(pending.id);
          void h.approvalService.respond(pending.id, true, { origin: "cli" });
        }
      }
    });
    try {
      await handleMessage({
        line: "删除本地旧照片并给夜,太朦胧用 QQ 发消息",
        runtime: h.runtime,
        sessionId: h.sessionId,
        origin: "cli",
        write: (t) => out.push(t),
      });
    } finally {
      detach();
    }

    // 仅走完 delete 与 third-party-message 两次通用审批，未被 shouldRouteToChatQqSendProposal 截胡进入对话层
    expect(approvedIds.length).toBeGreaterThanOrEqual(2);
    expect(h.providerComplete).not.toHaveBeenCalled();
  });
});
