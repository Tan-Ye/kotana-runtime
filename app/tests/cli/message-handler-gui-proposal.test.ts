import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileApprovalStore } from "../../src/adapters/persistence/file-approval-store.js";
import { FileDesktopOperatorStore } from "../../src/adapters/persistence/file-desktop-operator-store.js";
import { FileExecutionControlStore } from "../../src/adapters/persistence/file-execution-control-store.js";
import { FileActiveSessionStore } from "../../src/adapters/persistence/file-active-session-store.js";
import { FileSessionStore } from "../../src/adapters/persistence/file-session-store.js";
import { ApprovalService } from "../../src/application/approval-service.js";
import { ChatGuiProposalService } from "../../src/application/chat-gui-proposal-service.js";
import { DesktopOperatorService } from "../../src/application/desktop-operator-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import { RuntimeService } from "../../src/application/runtime-service.js";
import { SessionService } from "../../src/application/session-service.js";
import { CHAT_GUI_PROPOSAL_TOOL_NAME } from "../../src/domain/chat-gui-proposal.js";
import {
  handleMessage,
  type MessageHandlerRuntime,
} from "../../src/cli/message-handler.js";
import type { GuiWindowTarget } from "../../src/domain/desktop-operator.js";
import { assessBlockedAction } from "../../src/domain/risk-policy.js";
import type { DesktopOperatorPort } from "../../src/ports/desktop-operator.js";

const TARGET: GuiWindowTarget = {
  hwnd: "0x001A0B2C",
  pid: 4096,
  processStartTime: "134000000000000001",
};

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-cli-gui-prop-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function createRuntime(options?: {
  readonly returnToolCall?: boolean;
}) {
  const dataDir = await makeTempDir();
  const sessionStore = new FileSessionStore({ dataDir });
  const activeSessionStore = new FileActiveSessionStore({ dataDir });
  const sessionService = new SessionService({ sessionStore, activeSessionStore });
  const active = await sessionService.getActive();
  const operatorStore = new FileDesktopOperatorStore({ dataDir });
  const approvalService = new ApprovalService({
    store: new FileApprovalStore({ dataDir }),
  });
  const executionControlService = new ExecutionControlService({
    store: new FileExecutionControlStore({ dataDir }),
  });
  const port: DesktopOperatorPort = {
    preflight: vi.fn(async () => ({
      schemaVersion: 1 as const,
      checkedAt: "2027-01-01T00:00:00.000Z",
      target: TARGET,
      window: {
        hwnd: TARGET.hwnd,
        pid: TARGET.pid,
        processStartTime: TARGET.processStartTime,
        processName: "QQ.exe",
        title: "QQ测试小号",
        className: "Chrome_WidgetWin_1",
        state: "normal" as const,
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
    })),
    click: vi.fn(),
    scroll: vi.fn(),
    typeText: vi.fn(),
    pressKey: vi.fn(),
  };
  const desktopOperatorService = new DesktopOperatorService({
    port,
    store: operatorStore,
    approvalService,
    executionControl: executionControlService,
  });
  const chatGuiProposalService = new ChatGuiProposalService({
    getDesktopOperatorService: () => desktopOperatorService,
  });
  const providerComplete = vi.fn(async () => ({
    content: "已收到请求并进入对话层处理。",
    toolCalls: options?.returnToolCall
      ? [
          {
            id: "cli-tc-1",
            name: CHAT_GUI_PROPOSAL_TOOL_NAME,
            arguments: {
              grantId: (await desktopOperatorService.listGrants())[0]!.id,
              actionKind: "click",
              point: { unit: "normalized", x: 0.5, y: 0.8 },
              intentSummary: "点击输入框",
            },
          },
        ]
      : [],
    finishReason: options?.returnToolCall ? ("tool_call" as const) : ("stop" as const),
  }));
  const runtimeService = new RuntimeService({
    sessionStore,
    sessionService,
    guiProposalObserver: chatGuiProposalService,
    provider: {
      name: "fake",
      complete: providerComplete,
    },
  });
  const classifyMock = vi.fn(async () => ({
    kind: "task" as const,
    task: "点击窗口",
    memory: "",
    keywords: [],
  }));
  const dispatchRunMock = vi.fn();

  const runtime = {
    runtimeService,
    sessionService,
    desktopOperatorService,
    executionControlService,
    messageIntentClassifier: { classify: classifyMock },
    dispatchService: {
      assessRisk: async (text: string) => ({
        decision: assessBlockedAction(text),
        modelAttempted: false,
      }),
      run: dispatchRunMock,
    },
  } as unknown as MessageHandlerRuntime;

  return {
    runtime,
    sessionId: active.id,
    desktopOperatorService,
    executionControlService,
    approvalService,
    providerComplete,
    classifyMock,
    dispatchRunMock,
  };
}

describe("Module 5 CLI & message-handler routing", () => {
  it("supports /gui settings --chat-proposals on|off and displays it in /gui status", async () => {
    const h = await createRuntime();
    const out: string[] = [];

    await handleMessage({
      line: "/gui settings --enabled on --chat-proposals on",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "cli",
      write: (text) => out.push(text),
    });
    expect(out.join("")).toContain("allowChatProposals=true");

    out.length = 0;
    await handleMessage({
      line: "/gui status",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "cli",
      write: (text) => out.push(text),
    });
    expect(out.join("")).toContain("对话提案：开启");
    expect(out.join("")).toContain("对话提案：入队 0 / 拦截 0");
  });

  it("routes explicit owner GUI requests directly to chat turn when both switches are on, without bypassing risk-policy", async () => {
    const h = await createRuntime();
    await h.desktopOperatorService.updateSettings({
      enabled: true,
      allowChatProposals: true,
    });
    await h.desktopOperatorService.addGrant({
      label: "QQ测试小号",
      target: TARGET,
      allowedActions: ["click", "type_text"],
      allowedRegions: [
        { unit: "normalized", x: 0.3, y: 0.7, width: 0.65, height: 0.2 },
      ],
      confirm: true,
    });

    const out: string[] = [];
    await handleMessage({
      line: "帮我在 QQ测试小号 里点击输入框 (0.5, 0.8)",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "web",
      write: (text) => out.push(text),
    });
    expect(out.join("")).toContain("已收到请求并进入对话层处理。");
    expect(h.classifyMock).not.toHaveBeenCalled();
    expect(h.dispatchRunMock).not.toHaveBeenCalled();

    // 未注入 approvalService 时，可审批动作提示需审批后执行；底层死线直接硬拒绝
    out.length = 0;
    await handleMessage({
      line: "帮我给张三发一条 QQ 消息",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "web",
      write: (text) => out.push(text),
    });
    expect(out.join("")).toContain("需要你审批后才会执行");

    out.length = 0;
    await handleMessage({
      line: "帮我修改系统注册表",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "web",
      write: (text) => out.push(text),
    });
    expect(out.join("")).toContain("这个操作我不会代做");
  });

  it("wires full CLI flow with [待审批] hint, pauses before calling provider on e-stop, and ignores qq origin", async () => {
    const h = await createRuntime({ returnToolCall: true });
    await h.desktopOperatorService.updateSettings({
      enabled: true,
      allowChatProposals: true,
    });
    await h.desktopOperatorService.addGrant({
      label: "QQ测试小号",
      target: TARGET,
      allowedActions: ["click", "type_text"],
      allowedRegions: [
        { unit: "normalized", x: 0.3, y: 0.7, width: 0.65, height: 0.2 },
      ],
      confirm: true,
    });

    // 1. 完整端到端：正文未含 approvalId 时，runChatTurn 自动追加 [待审批] id=...
    const out: string[] = [];
    await handleMessage({
      line: "帮我在 QQ测试小号 里点击输入框 (0.5, 0.8)",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "cli",
      write: (text) => out.push(text),
    });
    expect(out.join("")).toContain("[待审批] id=");
    expect(h.approvalService.list()).toHaveLength(1);

    // 2. origin="qq" 不得进入对话提案分流
    h.classifyMock.mockClear();
    out.length = 0;
    await handleMessage({
      line: "帮我在 QQ测试小号 里点击输入框 (0.5, 0.8)",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "qq",
      write: (text) => out.push(text),
    });
    expect(h.classifyMock).toHaveBeenCalledTimes(1);

    // 3. 急停态直接拦截提示，不调用 classifyMock 也不调用 provider
    await h.executionControlService.pause("测试急停");
    h.classifyMock.mockClear();
    h.providerComplete.mockClear();
    out.length = 0;
    await handleMessage({
      line: "帮我在 QQ测试小号 里点击输入框 (0.5, 0.8)",
      runtime: h.runtime,
      sessionId: h.sessionId,
      origin: "cli",
      write: (text) => out.push(text),
    });
    expect(out.join("")).toContain("已急停");
    expect(h.classifyMock).not.toHaveBeenCalled();
    expect(h.providerComplete).not.toHaveBeenCalled();
  });
});
