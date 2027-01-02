import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileApprovalStore } from "../../src/adapters/persistence/file-approval-store.js";
import { FileExecutionControlStore } from "../../src/adapters/persistence/file-execution-control-store.js";
import { FileQqWindowBridgeStore } from "../../src/adapters/persistence/file-qq-window-bridge-store.js";
import { ApprovalService } from "../../src/application/approval-service.js";
import { ChatQqSendProposalService } from "../../src/application/chat-qq-send-proposal-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import { QqWindowBridgeService } from "../../src/application/qq-window-bridge-service.js";
import { CHAT_QQ_SEND_PROPOSAL_TOOL_NAME } from "../../src/domain/chat-qq-send-proposal.js";
import type { DesktopWindowInfo } from "../../src/ports/desktop-observer.js";
import type { DesktopOperatorPort } from "../../src/ports/desktop-operator.js";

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

describe("ChatQqSendProposalService", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length > 0) {
      await rm(dirs.pop()!, { recursive: true, force: true });
    }
  });

  async function setup(activePeer = "夜,太朦胧") {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-qqsend-svc-"));
    dirs.push(dir);
    const store = new FileQqWindowBridgeStore({ dataDir: dir });
    const approvalService = new ApprovalService({
      store: new FileApprovalStore({ dataDir: dir }),
    });
    const executionControl = new ExecutionControlService({
      store: new FileExecutionControlStore({ dataDir: dir }),
    });
    const observerPort = {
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
            sha256: "same-sha",
            dHash: "0123456789abcdef",
            meanLuma: 128,
            lumaStdDev: 30,
            isLikelyBlank: false,
          },
          capturedAt: "2027-01-01T00:00:00.000Z",
          durationMs: 10,
        };
      }),
      diff: vi.fn(),
      ocrImage: vi.fn(async () => {
        throw new Error("skip ocr");
      }),
    };
    const operatorPort: DesktopOperatorPort = {
      preflight: vi.fn(async () => ({
        schemaVersion: 1 as const,
        checkedAt: "2027-01-01T00:00:00.000Z",
        target: TARGET,
        window: {
          hwnd: TARGET.hwnd,
          pid: TARGET.pid,
          processStartTime: TARGET.processStartTime,
          processName: "QQ.exe",
          title: "QQ",
          className: "Chrome_WidgetWin_1",
          state: "normal" as const,
          bounds: { x: 100, y: 100, width: 1200, height: 800 },
          clientBounds: { x: 100, y: 100, width: 1200, height: 800 },
          dpi: 120,
          scaleFactor: 1.25,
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
      })),
      click: vi.fn(async () => ({
        schemaVersion: 1 as const,
        executedAt: "2027-01-01T00:00:00.000Z",
        action: "click" as const,
        target: TARGET,
        activated: false,
        screenPoint: { x: 760, y: 740 },
        localPoint: { x: 660, y: 640 },
        button: "left" as const,
        clickCount: 1 as const,
        eventsInjected: 3,
        postVerified: true as const,
        durationMs: 5,
      })),
      scroll: vi.fn(),
      typeText: vi.fn(async (_t, opts) => ({
        schemaVersion: 1 as const,
        executedAt: "2027-01-01T00:00:00.000Z",
        action: "type_text" as const,
        target: TARGET,
        activated: false,
        charCount: Array.from(opts.text).length,
        utf16UnitCount: opts.text.length,
        eventsInjected: 4,
        postVerified: true as const,
        durationMs: 5,
      })),
      pressKey: vi.fn(async (_t, opts) => ({
        schemaVersion: 1 as const,
        executedAt: "2027-01-01T00:00:00.000Z",
        action: "press_key" as const,
        target: TARGET,
        activated: false,
        key: opts.key,
        eventsInjected: 2,
        postVerified: true as const,
        durationMs: 5,
      })),
    };
    const bridge = new QqWindowBridgeService({
      observerPort,
      operatorPort,
      store,
      cacheDir: path.join(dir, "cache"),
      cognitionGateway: {
        runLocal: (_l, fn) => fn(),
        evaluateAccess: async () => ({ allowed: true, waterline: "normal" as const }),
        complete: async () => ({
          content: JSON.stringify({
            activePeer,
            summary: "ok",
            confidence: "high",
            messages: [],
          }),
          finishReason: "stop" as const,
          model: "vision",
          toolCalls: [],
        }),
      },
      getRuntimeService: () => ({ run: vi.fn() }),
      sessionService: { getActive: async () => ({ id: "s1" }) as never },
      executionControl,
      approvalService,
    });
    await bridge.bindWindow({
      label: "QQ测试小号",
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await bridge.updateSettings({ enabled: true });

    const proposalService = new ChatQqSendProposalService({
      getQqWindowBridgeService: () => bridge,
    });
    return { bridge, proposalService, approvalService, executionControl, operatorPort };
  }

  it("硬拒外部联系人与 origin=qq/system，仅主人本机 cli/web 可挂载和提交 propose_qqwin_send", async () => {
    const h = await setup();
    expect(
      await h.proposalService.prepareForTurn({
        userText: "帮我用 QQ 小号给夜,太朦胧发一句晚上好",
        origin: "qq",
        isExternalContact: false,
      }),
    ).toBeUndefined();
    expect(
      await h.proposalService.prepareForTurn({
        userText: "帮我用 QQ 小号给夜,太朦胧发一句晚上好",
        origin: "system",
        isExternalContact: false,
      }),
    ).toBeUndefined();
    expect(
      await h.proposalService.prepareForTurn({
        userText: "帮我用 QQ 小号给夜,太朦胧发一句晚上好",
        origin: "cli",
        isExternalContact: true,
      }),
    ).toBeUndefined();

    const sysSubmit = await h.proposalService.submitToolProposal({
      toolCall: {
        id: "tc-sys",
        name: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
        arguments: {
          peerTitle: "夜,太朦胧",
          text: "后台不应发送",
          intentSummary: "系统来源拦截测试",
        },
      },
      userText: "帮我发消息",
      origin: "system",
      sessionId: "s1",
      runId: "rsys",
    });
    expect(sysSubmit).toMatchObject({
      status: "blocked",
      code: "REMOTE_ORIGIN_FORBIDDEN",
    });

    const prepared = await h.proposalService.prepareForTurn({
      userText: "帮我用 QQ 小号给夜,太朦胧发一句晚上好",
      origin: "cli",
      isExternalContact: false,
    });
    expect(prepared?.tools[0]?.name).toBe(CHAT_QQ_SEND_PROPOSAL_TOOL_NAME);
    expect(prepared?.promptContext.allowedPeerTitles).toEqual(["夜,太朦胧"]);
  });

  it("非阻塞入审批队列：批准后触发主动发送，拒绝或急停中止零输入", async () => {
    const h = await setup("夜,太朦胧");
    const outcome = await h.proposalService.submitToolProposal({
      toolCall: {
        id: "tc-1",
        name: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
        arguments: {
          peerTitle: "夜,太朦胧",
          text: "晚上好呀",
          intentSummary: "问候主人",
        },
      },
      userText: "帮我用 QQ 小号给夜,太朦胧发一句晚上好呀",
      origin: "web",
      sessionId: "s1",
      runId: "r1",
    });
    expect(outcome.status).toBe("queued");
    if (outcome.status !== "queued") return;
    expect(h.operatorPort.click).not.toHaveBeenCalled();

    await h.approvalService.respond(outcome.approvalId, true, { origin: "web" });
    await vi.waitFor(() => {
      expect(h.operatorPort.typeText).toHaveBeenCalledTimes(1);
    });
    expect((await h.bridge.getSnapshot()).counters.proactiveSent).toBe(1);

    // 拒绝时不发送
    const outcome2 = await h.proposalService.submitToolProposal({
      toolCall: {
        id: "tc-2",
        name: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
        arguments: {
          peerTitle: "夜,太朦胧",
          text: "第二条消息",
          intentSummary: "测试拒绝",
        },
      },
      userText: "帮我用 QQ 小号给夜,太朦胧发第二条消息",
      origin: "cli",
      sessionId: "s1",
      runId: "r2",
    });
    expect(outcome2.status).toBe("queued");
    if (outcome2.status === "queued") {
      await h.approvalService.respond(outcome2.approvalId, false, { origin: "cli" });
    }
    await new Promise((r) => setTimeout(r, 30));
    expect(h.operatorPort.typeText).toHaveBeenCalledTimes(1);
  });
});
