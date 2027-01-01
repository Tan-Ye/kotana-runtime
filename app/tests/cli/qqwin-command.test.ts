import { describe, expect, it, vi } from "vitest";
import { handleMessage, type MessageHandlerRuntime } from "../../src/cli/message-handler.js";

function createFakeRuntime(qqWindowBridgeService?: Record<string, unknown>): MessageHandlerRuntime {
  return {
    runtimeService: { run: vi.fn(), runStream: vi.fn() },
    sessionService: { getActive: vi.fn(async () => ({ id: "s1" })) },
    memoryService: {},
    memoryWriter: {},
    memoryCapture: {},
    personaService: {},
    proactiveService: {},
    activityContext: {},
    facade: {},
    taskAnalyzer: {},
    messageIntentClassifier: {},
    agentScanner: {},
    agentRoleStore: {},
    softwareScanner: {},
    dispatchService: {},
    executionControlService: { isPaused: () => false },
    ...(qqWindowBridgeService ? { qqWindowBridgeService } : {}),
  } as unknown as MessageHandlerRuntime;
}

describe("/qqwin CLI command", () => {
  it("硬拒绝远程 QQ 与外部联系人会话", async () => {
    const bridge = { getSnapshot: vi.fn() };
    const chunks: string[] = [];
    await handleMessage({
      line: "/qqwin status",
      runtime: createFakeRuntime(bridge),
      sessionId: "person-chat:p1",
      origin: "cli",
      write: (t) => chunks.push(t),
    });
    expect(chunks.join("")).toContain("权限拒绝");
    expect(bridge.getSnapshot).not.toHaveBeenCalled();

    const qqChunks: string[] = [];
    await handleMessage({
      line: "/qqwin status",
      runtime: createFakeRuntime(bridge),
      sessionId: "s1",
      origin: "qq",
      write: (t) => qqChunks.push(t),
    });
    expect(qqChunks.join("")).toContain("安全限制");
    expect(bridge.getSnapshot).not.toHaveBeenCalled();
  });

  it("支持 status/bind/settings/poll 并透传 --confirm", async () => {
    const bindWindow = vi.fn(async () => ({
      label: "测试小号",
      target: { hwnd: "0x1", pid: 10, processStartTime: "100" },
      allowedPeerTitles: ["夜,太朦胧"],
    }));
    const updateSettings = vi.fn(async (patch) => ({
      enabled: true,
      pollingEnabled: false,
      pollIntervalMs: 4000,
      focusMode: patch.focusMode ?? "queue_wait",
      maxRepliesPerMinute: 6,
    }));
    const pollOnce = vi.fn(async () => ({
      status: "ignored_unchanged",
      diagnostic: "画面无变化",
    }));
    const runtime = createFakeRuntime({
      bindWindow,
      updateSettings,
      pollOnce,
      getSnapshot: vi.fn(async () => ({
        paused: false,
        pollingActive: false,
        settings: {
          enabled: false,
          pollingEnabled: false,
          pollIntervalMs: 4000,
          focusMode: "queue_wait",
          maxRepliesPerMinute: 6,
          maxReplyChars: 360,
          maxSegments: 3,
        },
        binding: null,
        state: { baselineSeeded: false, seenFingerprints: [] },
        pendingReply: null,
        counters: {
          polls: 0,
          captures: 0,
          visionCalls: 0,
          inboundDetected: 0,
          repliesSent: 0,
          repliesQueued: 0,
          blockedBySafety: 0,
          mismatchDisarmed: 0,
          circuitOpened: 0,
        },
      })),
    });

    const out: string[] = [];
    await handleMessage({
      line: "/qqwin status",
      runtime,
      sessionId: "s1",
      origin: "cli",
      write: (t) => out.push(t),
    });
    expect(out.join("")).toContain("QQ 窗口私聊状态");

    await handleMessage({
      line: '/qqwin bind --hwnd 0x1 --pid 10 --start 100 --peer "夜,太朦胧" --confirm',
      runtime,
      sessionId: "s1",
      origin: "cli",
      write: (t) => out.push(t),
    });
    expect(bindWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        confirm: true,
        allowedPeerTitles: ["夜,太朦胧"],
      }),
    );

    await handleMessage({
      line: "/qqwin settings --focus activate-restore --confirm",
      runtime,
      sessionId: "s1",
      origin: "cli",
      write: (t) => out.push(t),
    });
    expect(updateSettings).toHaveBeenCalledWith(
      { focusMode: "temporary_activate_restore" },
      { confirm: true },
    );

    await handleMessage({
      line: "/qqwin poll",
      runtime,
      sessionId: "s1",
      origin: "cli",
      write: (t) => out.push(t),
    });
    expect(pollOnce).toHaveBeenCalledWith({ forceVision: false });
  });

  it("支持 /qqwin send --peer --text --confirm 并透传参数", async () => {
    const sendMessage = vi.fn(async () => ({
      status: "proactive_sent",
      peerTitle: "夜,太朦胧",
      outboundPreview: "晚上好",
    }));
    const runtime = createFakeRuntime({ sendMessage });
    const out: string[] = [];

    await handleMessage({
      line: '/qqwin send --peer "夜,太朦胧" --text "晚上好" --confirm',
      runtime,
      sessionId: "s1",
      origin: "cli",
      write: (t) => out.push(t),
    });
    expect(sendMessage).toHaveBeenCalledWith({
      peerTitle: "夜,太朦胧",
      text: "晚上好",
      confirm: true,
      origin: "cli",
    });
    expect(out.join("")).toContain("proactive_sent");
  });
});
