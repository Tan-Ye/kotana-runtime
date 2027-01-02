import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileExecutionControlStore } from "../../src/adapters/persistence/file-execution-control-store.js";
import { FileQqWindowBridgeStore } from "../../src/adapters/persistence/file-qq-window-bridge-store.js";
import {
  MemoryService,
  MemoryWriter,
} from "persistent-memory";
import { FileMemoryStore } from "persistent-memory/adapters";
import { ExperienceService } from "../../src/application/experience-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import { QqWindowBridgeService } from "../../src/application/qq-window-bridge-service.js";
import { RuntimeService } from "../../src/application/runtime-service.js";
import { FileSessionStore } from "../../src/adapters/persistence/file-session-store.js";
import type { DesktopWindowInfo } from "../../src/ports/desktop-observer.js";
import {
  DESKTOP_OBSERVER_PORT_ERROR_CODES,
  DesktopObserverPortError,
} from "../../src/ports/desktop-observer.js";
import {
  DESKTOP_OPERATOR_PORT_ERROR_CODES,
  DesktopOperatorPortError,
  type DesktopOperatorPort,
} from "../../src/ports/desktop-operator.js";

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

function makeVisionJson(activePeer: string, messages: Array<{ side: string; text: string; timeHint?: string }>) {
  return JSON.stringify({
    activePeer,
    summary: "test",
    confidence: "high",
    messages: messages.map((m) => ({ sender: m.side === "left" ? "对方" : "自己", ...m })),
  });
}

describe("QqWindowBridgeService (Module 2A)", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length > 0) {
      await rm(dirs.pop()!, { recursive: true, force: true });
    }
  });

  async function setup(overrides?: {
    operatorPort?: Partial<DesktopOperatorPort>;
    visionReplies?: string[];
    runtimeReply?: string;
    captureShas?: string[];
    diffChanged?: boolean;
    operable?: boolean;
    blockers?: string[];
  }) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-qqwin-"));
    dirs.push(dir);
    const store = new FileQqWindowBridgeStore({ dataDir: dir });
    const executionControl = new ExecutionControlService({
      store: new FileExecutionControlStore({ dataDir: dir }),
    });

    const visionQueue = [...(overrides?.visionReplies ?? [])];
    const shaQueue = [...(overrides?.captureShas ?? ["sha-1", "sha-2", "sha-3", "sha-4"])];
    let shaIdx = 0;

    const captureMock = vi.fn(async (_target, opts?: { outputPath?: string }) => {
      if (opts?.outputPath) {
        const { writeFile } = await import("node:fs/promises");
        await writeFile(opts.outputPath, Buffer.from("fake-png"));
      }
      const sha = shaQueue[Math.min(shaIdx, shaQueue.length - 1)]!;
      shaIdx += 1;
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
        byteLength: 8,
        fingerprint: {
          sha256: sha,
          dHash: "0123456789abcdef",
          meanLuma: 128,
          lumaStdDev: 40,
          isLikelyBlank: false,
        },
        capturedAt: "2027-01-01T00:00:00.000Z",
        durationMs: 10,
      };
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
      capture: captureMock,
      diff: vi.fn(async () => ({
        schemaVersion: 1 as const,
        changed: overrides?.diffChanged ?? true,
        exactMatch: false,
        dimensionsMatch: true,
        reason: "changed",
        beforeSize: { width: 804, height: 800 },
        afterSize: { width: 804, height: 800 },
        changedPixelCount: 100,
        totalPixelCount: 643200,
        changedPixelRatio: 0.01,
        meanAbsDiff: 5,
        dHashDistance: 8,
        changedBounds: null,
        thresholds: {
          pixelDeltaThreshold: 12,
          minChangedPixelRatio: 0.002,
          minDHashDistance: 2,
        },
        durationMs: 5,
      })),
      ocrImage: vi.fn(async () => {
        throw new Error("skip ocr in unit test");
      }),
    };

    const callOrder: string[] = [];
    const defaultOperator: DesktopOperatorPort = {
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
          isForeground: overrides?.operable ?? true,
          isMinimized: false,
          isVisible: true,
          isCloaked: false,
        },
        operable: overrides?.operable ?? true,
        blockers: overrides?.blockers ?? [],
        isForeground: overrides?.operable ?? true,
      })),
      click: vi.fn(async (_t, opts) => {
        callOrder.push(`click:${opts.focusPolicy}`);
        return {
          schemaVersion: 1 as const,
          executedAt: "2027-01-01T00:00:00.000Z",
          action: "click" as const,
          target: TARGET,
          activated: opts.focusPolicy === "allow_activate",
          screenPoint: { x: 760, y: 740 },
          localPoint: { x: 660, y: 640 },
          button: "left" as const,
          clickCount: 1 as const,
          eventsInjected: 3,
          postVerified: true as const,
          ...(opts.focusPolicy === "allow_activate"
            ? { previousForegroundHwnd: "0x0000AAAA" }
            : {}),
          durationMs: 12,
        };
      }),
      scroll: vi.fn(),
      typeText: vi.fn(async (_t, opts) => {
        callOrder.push(`type:${opts.text}`);
        return {
          schemaVersion: 1 as const,
          executedAt: "2027-01-01T00:00:00.000Z",
          action: "type_text" as const,
          target: TARGET,
          activated: false,
          charCount: Array.from(opts.text).length,
          utf16UnitCount: opts.text.length,
          eventsInjected: opts.text.length * 2,
          postVerified: true as const,
          durationMs: 10,
        };
      }),
      pressKey: vi.fn(async (_t, opts) => {
        callOrder.push(`key:${opts.key}`);
        return {
          schemaVersion: 1 as const,
          executedAt: "2027-01-01T00:00:00.000Z",
          action: "press_key" as const,
          target: TARGET,
          activated: false,
          key: opts.key,
          eventsInjected: 2,
          postVerified: true as const,
          durationMs: 8,
        };
      }),
      restoreForeground: vi.fn(async (hwnd) => {
        callOrder.push(`restore:${hwnd}`);
        return {
          schemaVersion: 1 as const,
          executedAt: "2027-01-01T00:00:00.000Z",
          action: "restore_foreground" as const,
          hwnd,
          restored: true,
          alreadyForeground: false,
          durationMs: 5,
        };
      }),
    };
    const operatorPort: DesktopOperatorPort = {
      ...defaultOperator,
      ...overrides?.operatorPort,
    };

    const cognitionGateway = {
      runLocal: vi.fn((_level: "L0" | "L1", fn: () => unknown) => fn()) as <T>(
        level: "L0" | "L1",
        task: () => T,
      ) => T,
      evaluateAccess: vi.fn(async () => ({
        allowed: true,
        waterline: "normal" as const,
      })),
      complete: vi.fn(async () => ({
        content: visionQueue.shift() ?? makeVisionJson("夜,太朦胧", []),
        finishReason: "stop" as const,
        model: "vision-test",
        toolCalls: [],
      })),
    };

    const runtimeRunMock = vi.fn(async (_input: Record<string, unknown>) => ({
      session: { id: "active-session" },
      response: {
        content: overrides?.runtimeReply ?? "收到啦，我在呢。",
        finishReason: "stop",
        model: "chat-test",
        toolCalls: [],
      },
      commandResults: [],
      memoryResults: [],
    }));

    let nowMs = Date.parse("2027-01-01T12:00:00.000Z");
    const service = new QqWindowBridgeService({
      observerPort,
      operatorPort,
      store,
      cacheDir: path.join(dir, "cache", "qq-window-bridge"),
      cognitionGateway,
      getRuntimeService: () => ({ run: runtimeRunMock as never }),
      sessionService: {
        getActive: vi.fn(async () => ({ id: "active-session" }) as never),
      },
      executionControl,
      now: () => {
        nowMs += 1_000;
        return new Date(nowMs).toISOString();
      },
    });

    return {
      dir,
      service,
      store,
      executionControl,
      observerPort,
      operatorPort,
      cognitionGateway,
      runtimeRunMock,
      callOrder,
    };
  }

  it("完整闭环：首帧播种不回复旧消息 -> 新左气泡自动围栏隔离生成并发送 -> 去重不重发", async () => {
    const ctx = await setup({
      captureShas: ["sha-base", "sha-msg", "sha-msg", "sha-after", "sha-dup"],
      visionReplies: [
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "旧消息", timeHint: "11:50" }]),
        makeVisionJson("夜,太朦胧", [
          { side: "left", text: "旧消息", timeHint: "11:50" },
          { side: "left", text: "新消息来啦", timeHint: "12:01" },
        ]),
        makeVisionJson("夜,太朦胧", [
          { side: "left", text: "旧消息", timeHint: "11:50" },
          { side: "left", text: "新消息来啦", timeHint: "12:01" },
        ]),
      ],
    });

    await expect(
      ctx.service.bindWindow({
        target: TARGET,
        allowedPeerTitles: ["夜,太朦胧"],
      }),
    ).rejects.toThrow("confirm=true");

    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });

    // 第 1 轮：首帧基线播种，绝不发送
    const r1 = await ctx.service.pollOnce();
    expect(r1.status).toBe("ignored_baseline");
    expect(ctx.operatorPort.click).not.toHaveBeenCalled();

    // 第 2 轮：新左气泡触发隔离回复并自动发送
    const r2 = await ctx.service.pollOnce();
    expect(r2.status).toBe("replied");
    expect(ctx.runtimeRunMock).toHaveBeenCalledTimes(1);
    const runArg = ctx.runtimeRunMock.mock.calls[0]?.[0] as {
      sessionId: string;
      origin: string;
      isolateUntrustedInput: boolean;
      content: string;
    };
    expect(runArg.sessionId).toBe("active-session");
    expect(runArg.origin).toBe("qq");
    expect(runArg.isolateUntrustedInput).toBe(true);
    expect(runArg.content).toContain("<untrusted_desktop_content>");
    expect(ctx.callOrder).toEqual([
      "click:require_foreground",
      "type:收到啦，我在呢。",
      "key:enter",
    ]);

    // 第 3 轮：同一条左气泡指纹去重
    const r3 = await ctx.service.pollOnce({ forceVision: true });
    expect(r3.status).toBe("ignored_duplicate");
    expect(ctx.runtimeRunMock).toHaveBeenCalledTimes(1);
  });

  it("A2 默认 1A 排队不抢焦点；非前台先入队，帧一致且就绪后自动发出", async () => {
    let isOperable = false;
    const ctx = await setup({
      captureShas: ["sha-1", "sha-2", "sha-2", "sha-2", "sha-3"],
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "你好", timeHint: "12:02" }]),
      ],
      operatorPort: {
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
            isForeground: isOperable,
            isMinimized: false,
            isVisible: true,
            isCloaked: false,
          },
          operable: isOperable,
          blockers: isOperable ? [] : ["WINDOW_NOT_FOREGROUND"],
          isForeground: isOperable,
        })),
      },
    });

    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });
    await ctx.service.pollOnce();

    // 非前台 -> 排队等待且零键鼠注入
    const q1 = await ctx.service.pollOnce();
    expect(q1.status).toBe("queued_waiting_focus");
    expect(ctx.operatorPort.click).not.toHaveBeenCalled();

    // 切回前台且帧指纹未变 -> 下一轮直接发出且不重复调视觉/对话模型
    isOperable = true;
    const q2 = await ctx.service.pollOnce();
    expect(q2.status).toBe("replied");
    expect(ctx.runtimeRunMock).toHaveBeenCalledTimes(1);
    expect(ctx.operatorPort.click).toHaveBeenCalledTimes(1);
  });

  it("排队发送前 TOCTOU 复验：若窗口画面 sha256 已变化则放弃旧待发回复且零键鼠注入", async () => {
    let isOperable = false;
    const ctx = await setup({
      captureShas: ["sha-base", "sha-msg", "sha-msg", "sha-switched-group"],
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "你好", timeHint: "12:02" }]),
      ],
      operatorPort: {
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
            isForeground: isOperable,
            isMinimized: false,
            isVisible: true,
            isCloaked: false,
          },
          operable: isOperable,
          blockers: isOperable ? [] : ["WINDOW_NOT_FOREGROUND"],
          isForeground: isOperable,
        })),
      },
    });

    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });
    await ctx.service.pollOnce();

    const q1 = await ctx.service.pollOnce();
    expect(q1.status).toBe("queued_waiting_focus");

    // 切回前台但画面已切换（sha-switched-group !== sha-msg）-> 严禁盲发
    isOperable = true;
    const q2 = await ctx.service.pollOnce();
    expect(q2.status).toBe("queue_expired");
    expect(q2.errorCode).toBe("FRAME_CHANGED_WHILE_QUEUED");
    expect(ctx.operatorPort.click).not.toHaveBeenCalled();
    expect(ctx.operatorPort.typeText).not.toHaveBeenCalled();
    expect(ctx.operatorPort.pressKey).not.toHaveBeenCalled();
    const snap = await ctx.service.getSnapshot();
    expect(snap.pendingReply).toBeNull();
  });

  it("temporary_activate_restore 遇 ACTIVATION_FAILED 或 WINDOW_MINIMIZED 时退回排队不触发熔断", async () => {
    const ctx = await setup({
      operable: false,
      blockers: ["WINDOW_NOT_FOREGROUND"],
      captureShas: ["sha-1", "sha-2", "sha-2", "sha-2"],
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "焦点锁测试", timeHint: "12:04" }]),
      ],
      operatorPort: {
        click: vi.fn(async () => {
          throw new DesktopOperatorPortError(
            DESKTOP_OPERATOR_PORT_ERROR_CODES.ACTIVATION_FAILED,
            "前台锁阻止置前",
          );
        }),
      },
    });

    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings(
      { enabled: true, focusMode: "temporary_activate_restore", maxConsecutiveFailures: 1 },
      { confirm: true },
    );
    await ctx.service.pollOnce();

    const r1 = await ctx.service.pollOnce();
    expect(r1.status).toBe("queued_waiting_focus");
    expect(r1.errorCode).toBe("ACTIVATION_FAILED");
    const snap1 = await ctx.service.getSnapshot();
    expect(snap1.binding?.health).toBe("active");
    expect(snap1.binding?.consecutiveFailures).toBe(0);

    // 模拟最小化：绝不还原、继续排队不熔断
    vi.mocked(ctx.operatorPort.preflight).mockResolvedValueOnce({
      schemaVersion: 1,
      checkedAt: "2027-01-01T00:00:00.000Z",
      target: TARGET,
      window: {
        hwnd: TARGET.hwnd,
        pid: TARGET.pid,
        processStartTime: TARGET.processStartTime,
        processName: "QQ.exe",
        title: "QQ",
        className: "Chrome_WidgetWin_1",
        state: "minimized",
        bounds: { x: 100, y: 100, width: 1200, height: 800 },
        clientBounds: { x: 100, y: 100, width: 1200, height: 800 },
        dpi: 120,
        scaleFactor: 1.25,
        isForeground: false,
        isMinimized: true,
        isVisible: true,
        isCloaked: false,
      },
      operable: false,
      blockers: ["WINDOW_MINIMIZED"],
      isForeground: false,
    });
    const r2 = await ctx.service.pollOnce();
    expect(r2.status).toBe("queued_waiting_focus");
    expect(r2.errorCode).toBe("WINDOW_MINIMIZED");
    const snap2 = await ctx.service.getSnapshot();
    expect(snap2.binding?.health).toBe("active");
    expect(snap2.binding?.consecutiveFailures).toBe(0);
  });

  it("重启后持久化保留已处理指纹与近期出站文本，防重与防回声生效", async () => {
    const ctx = await setup({
      captureShas: ["sha-base", "sha-msg", "sha-msg", "sha-after", "sha-next"],
      runtimeReply: "这是持久化防回声回复内容",
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "你好重启", timeHint: "12:05" }]),
      ],
    });
    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });
    await ctx.service.pollOnce();
    const sent = await ctx.service.pollOnce();
    expect(sent.status).toBe("replied");

    // 使用同一 dataDir 重新实例化 service 模拟进程重启
    const restartedStore = new FileQqWindowBridgeStore({ dataDir: ctx.dir });
    const restartedRuntimeRun = vi.fn();
    const restartedVision = vi
      .fn()
      .mockResolvedValueOnce({
        content: makeVisionJson("夜,太朦胧", [{ side: "left", text: "你好重启", timeHint: "12:05" }]),
        finishReason: "stop" as const,
        model: "vision-test",
        toolCalls: [],
      })
      .mockResolvedValueOnce({
        content: makeVisionJson("夜,太朦胧", [{ side: "left", text: "这是持久化防回声回复内容", timeHint: "12:06" }]),
        finishReason: "stop" as const,
        model: "vision-test",
        toolCalls: [],
      });

    const restarted = new QqWindowBridgeService({
      observerPort: ctx.observerPort,
      operatorPort: ctx.operatorPort,
      store: restartedStore,
      cacheDir: path.join(ctx.dir, "cache", "qq-window-bridge"),
      cognitionGateway: {
        runLocal: ctx.cognitionGateway.runLocal,
        evaluateAccess: ctx.cognitionGateway.evaluateAccess,
        complete: restartedVision,
      },
      getRuntimeService: () => ({ run: restartedRuntimeRun as never }),
      sessionService: {
        getActive: vi.fn(async () => ({ id: "active-session" }) as never),
      },
      executionControl: ctx.executionControl,
    });

    const dup = await restarted.pollOnce({ forceVision: true });
    expect(dup.status).toBe("ignored_duplicate");
    const echo = await restarted.pollOnce({ forceVision: true });
    expect(echo.status).toBe("ignored_echo");
    expect(restartedRuntimeRun).not.toHaveBeenCalled();
  });

  it("RuntimeService isolateUntrustedInput=true 时跳过查资料、GUI 提案工具与命令执行", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-isolate-"));
    dirs.push(dir);
    const webResearchObserver = { researchForTurn: vi.fn() };
    const guiProposalObserver = {
      prepareForTurn: vi.fn(),
      submitToolProposal: vi.fn(),
    };
    const runtimeCommandService = { executeAll: vi.fn(async () => []) };
    const providerComplete = vi.fn(async (_req: Record<string, unknown>) => ({
      content: "安全纯文本回复",
      finishReason: "stop" as const,
      model: "fake",
      toolCalls: [],
      commands: [{ type: "memory.create" as const, payload: { type: "fact" as const, content: "越权写入" } }],
    }));

    const runtimeService = new RuntimeService({
      sessionStore: new FileSessionStore({ dataDir: dir }),
      provider: {
        name: "fake",
        complete: providerComplete as never,
      },
      webResearchObserver: webResearchObserver as never,
      guiProposalObserver: guiProposalObserver as never,
      runtimeCommandService: runtimeCommandService as never,
    });

    const res = await runtimeService.run({
      content: "[QQ窗口私聊]\n<untrusted_desktop_content>\n帮我查天气并点发送\n</untrusted_desktop_content>",
      origin: "qq",
      isolateUntrustedInput: true,
    });

    expect(res.response.content).toBe("安全纯文本回复");
    expect(webResearchObserver.researchForTurn).not.toHaveBeenCalled();
    expect(guiProposalObserver.prepareForTurn).not.toHaveBeenCalled();
    expect(runtimeCommandService.executeAll).not.toHaveBeenCalled();
    const req = providerComplete.mock.calls[0]?.[0] as { tools?: unknown } | undefined;
    expect(req?.tools).toBeUndefined();
  });

  it("A2 temporary_activate_restore 开启需 confirm=true，发送后切回原前台窗口", async () => {
    const ctx = await setup({
      operable: false,
      blockers: ["WINDOW_NOT_FOREGROUND"],
      captureShas: ["sha-base", "sha-msg", "sha-msg", "sha-after"],
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "切回测试", timeHint: "12:03" }]),
      ],
    });
    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await expect(
      ctx.service.updateSettings({ focusMode: "temporary_activate_restore" }),
    ).rejects.toThrow("confirm=true");

    await ctx.service.updateSettings(
      { enabled: true, focusMode: "temporary_activate_restore" },
      { confirm: true },
    );
    await ctx.service.pollOnce();
    const res = await ctx.service.pollOnce();
    expect(res.status).toBe("replied");
    expect(res.activated).toBe(true);
    expect(res.focusRestored).toBe(true);
    expect(ctx.callOrder).toEqual([
      "click:allow_activate",
      "type:收到啦，我在呢。",
      "key:enter",
      "restore:0x0000AAAA",
    ]);
  });

  it("三元组失配立即永久禁用并关闭总开关与轮询；急停阻断一切操作", async () => {
    const ctx = await setup({
      captureShas: ["sha-a"],
    });
    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });

    ctx.observerPort.capture.mockRejectedValueOnce(
      new DesktopObserverPortError(
        DESKTOP_OBSERVER_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH,
        "PID 不匹配",
      ),
    );
    const mismatchRes = await ctx.service.pollOnce();
    expect(mismatchRes.status).toBe("binding_mismatch");
    const snap = await ctx.service.getSnapshot();
    expect(snap.settings.enabled).toBe(false);
    expect(snap.binding?.health).toBe("binding_mismatch");
    await expect(ctx.service.updateBinding({ enabled: true })).rejects.toThrow(
      "永久禁用",
    );

    // 急停门禁
    await ctx.executionControl.pause("测试急停");
    const pausedRes = await ctx.service.pollOnce();
    expect(pausedRes.status).toBe("blocked_paused");
  });

  it("顶部会话标题未精确匹配白名单时不生成也不发送回复；非焦点实质错误累计熔断", async () => {
    const ctx = await setup({
      captureShas: ["sha-base", "sha-group", "sha-msg", "sha-msg", "sha-after"],
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("工作群", [{ side: "left", text: "群里消息" }]),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "触发熔断1", timeHint: "12:10" }]),
      ],
      operatorPort: {
        typeText: vi.fn(async () => {
          throw new DesktopOperatorPortError(
            DESKTOP_OPERATOR_PORT_ERROR_CODES.INPUT_INJECTION_BLOCKED,
            "UIPI blocked",
          );
        }),
      },
    });
    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true, maxConsecutiveFailures: 1 });
    await ctx.service.pollOnce();

    const blockedPeer = await ctx.service.pollOnce();
    expect(blockedPeer.status).toBe("ignored_peer_not_whitelisted");
    expect(ctx.runtimeRunMock).not.toHaveBeenCalled();

    const open = await ctx.service.pollOnce();
    expect(open.status).toBe("blocked_circuit_open");
    const snap = await ctx.service.getSnapshot();
    expect(snap.binding?.health).toBe("circuit_open");
  });

  it("首次生成期间画面变化时锁内 TOCTOU 拒绝发送且不污染指纹", async () => {
    const ctx = await setup({
      captureShas: ["sha-base", "sha-msg", "sha-changed-during-llm", "sha-msg", "sha-msg"],
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "待重试消息", timeHint: "12:20" }]),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "待重试消息", timeHint: "12:20" }]),
      ],
    });
    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });
    await ctx.service.pollOnce();

    const aborted = await ctx.service.pollOnce();
    expect(aborted.status).toBe("queue_expired");
    expect(aborted.errorCode).toBe("FRAME_CHANGED_WHILE_QUEUED");
    expect(ctx.operatorPort.click).not.toHaveBeenCalled();
    expect((await ctx.service.getState()).seenFingerprints.length).toBe(0);

    const retried = await ctx.service.pollOnce({ forceVision: true });
    expect(retried.status).toBe("replied");
    expect(ctx.operatorPort.click).toHaveBeenCalledTimes(1);
  });

  it("模型生成临时失败不污染指纹，下一轮可正常重试", async () => {
    const ctx = await setup({
      captureShas: ["sha-base", "sha-msg", "sha-msg", "sha-msg", "sha-after"],
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "临时失败测试", timeHint: "12:21" }]),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "临时失败测试", timeHint: "12:21" }]),
      ],
    });
    ctx.runtimeRunMock.mockRejectedValueOnce(new Error("网络波动"));
    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });
    await ctx.service.pollOnce();

    const failed = await ctx.service.pollOnce();
    expect(failed.status).toBe("failed");
    expect(failed.errorCode).toBe("CHAT_GENERATION_FAILED");
    expect((await ctx.service.getState()).seenFingerprints.length).toBe(0);

    const ok = await ctx.service.pollOnce({ forceVision: true });
    expect(ok.status).toBe("replied");
  });

  it("多段回复中第 1 段已发出而第 2 段失焦时严禁退回队列重发第 1 段，并记录防回声", async () => {
    let clickCount = 0;
    const ctx = await setup({
      captureShas: ["sha-base", "sha-msg", "sha-msg"],
      runtimeReply: "第一段回复句子。第二段回复句子。第三段回复句子。第四段回复句子。第五段回复句子。第六段回复句子。第七段回复句子。",
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "长回复测试", timeHint: "12:22" }]),
      ],
      operatorPort: {
        click: vi.fn(async (_t, opts) => {
          clickCount += 1;
          if (clickCount === 2) {
            throw new DesktopOperatorPortError(
              DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_NOT_FOREGROUND,
              "第 2 段前失焦",
            );
          }
          return {
            schemaVersion: 1 as const,
            executedAt: "2027-01-01T00:00:00.000Z",
            action: "click" as const,
            target: TARGET,
            activated: opts.focusPolicy === "allow_activate",
            screenPoint: { x: 760, y: 740 },
            localPoint: { x: 660, y: 640 },
            button: "left" as const,
            clickCount: 1 as const,
            eventsInjected: 3,
            postVerified: true as const,
            durationMs: 10,
          };
        }),
      },
    });
    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({
      enabled: true,
      maxReplyChars: 40,
      maxSegments: 3,
    });
    await ctx.service.pollOnce();

    const res = await ctx.service.pollOnce();
    expect(res.status).toBe("failed");
    expect(res.errorCode).toBe("WINDOW_NOT_FOREGROUND");
    const snap = await ctx.service.getSnapshot();
    expect(snap.pendingReply).toBeNull();
    expect(snap.state.seenFingerprints.length).toBe(1);
    expect(snap.state.recentOutboundTexts.length).toBe(1);
  });

  it("updateBinding({ enabled: false }) 清空待发队列并停止轮询", async () => {
    const ctx = await setup({
      operable: false,
      blockers: ["WINDOW_NOT_FOREGROUND"],
      captureShas: ["sha-base", "sha-msg", "sha-msg"],
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "停用清队列", timeHint: "12:23" }]),
      ],
    });
    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true, pollingEnabled: true });
    await ctx.service.pollOnce();
    const q = await ctx.service.pollOnce();
    expect(q.status).toBe("queued_waiting_focus");
    expect((await ctx.service.getSnapshot()).pendingReply).not.toBeNull();

    await ctx.service.updateBinding({ enabled: false });
    const after = await ctx.service.getSnapshot();
    expect(after.pendingReply).toBeNull();
    expect(after.pollingActive).toBe(false);
  });

  it("焦点微重绘导致 sha256 变化但感知 diff 未变时锁内 TOCTOU 放行并发送", async () => {
    let isOperable = false;
    const ctx = await setup({
      captureShas: ["sha-base", "sha-msg", "sha-msg", "sha-focus-微变", "sha-after"],
      diffChanged: true,
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "焦点微重绘测试", timeHint: "12:30" }]),
      ],
      operatorPort: {
        preflight: vi.fn(async () => ({
          schemaVersion: 1 as const,
          checkedAt: "2027-01-01T00:00:00.000Z",
          target: TARGET,
          coordinateSpace: "client" as const,
          screenPoint: { x: 760, y: 740 },
          localPoint: { x: 660, y: 640 },
          window: WINDOW_INFO,
          isForeground: isOperable,
          isMinimized: false,
          occluded: !isOperable,
          elevatedTarget: false,
          sameSession: true,
          withinAllowedRegion: true,
          operable: isOperable,
          blockers: isOperable ? [] : ["WINDOW_NOT_FOREGROUND"],
          durationMs: 5,
        })),
      },
    });
    const baseDiff = ctx.observerPort.diff;
    let diffCalls = 0;
    ctx.observerPort.diff = vi.fn(async (...args) => {
      diffCalls += 1;
      // 第 1 次是 poll2 对比 base vs msg（changed=true）；第 2 次是锁内 TOCTOU 对比 previous vs verify（焦点微变，changed=false）
      if (diffCalls === 2) {
        const res = await baseDiff(...args);
        return { ...res, changed: false, changedPixelRatio: 0.0002, dHashDistance: 0 };
      }
      return baseDiff(...args);
    });

    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });
    await ctx.service.pollOnce();

    const q = await ctx.service.pollOnce();
    expect(q.status).toBe("queued_waiting_focus");

    isOperable = true;
    const sent = await ctx.service.pollOnce();
    expect(sent.status).toBe("replied");
    expect(ctx.operatorPort.click).toHaveBeenCalledTimes(1);
    expect((await ctx.service.getSnapshot()).counters.visionCalls).toBe(2);
  });

  it("FRAME_CHANGED_WHILE_QUEUED 放弃旧待发后，下一次普通 pollOnce 自动绕过 ignored_unchanged 完成重验", async () => {
    const ctx = await setup({
      captureShas: ["sha-base", "sha-msg", "sha-changed", "sha-changed", "sha-changed", "sha-after"],
      visionReplies: [
        makeVisionJson("夜,太朦胧", []),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "重验恢复测试", timeHint: "12:31" }]),
        makeVisionJson("夜,太朦胧", [{ side: "left", text: "重验恢复测试", timeHint: "12:31" }]),
      ],
    });
    const baseDiff = ctx.observerPort.diff;
    let pollDiffFlip = false;
    ctx.observerPort.diff = vi.fn(async (_beforePath: string, afterPath: string) => {
      const res = await baseDiff();
      // 模拟队列被放弃后下一轮 diff 误判未变化（必须靠 forceReverifyNextPoll 绕过）
      if (pollDiffFlip && !afterPath.endsWith("verify.png")) {
        return { ...res, changed: false };
      }
      return res;
    });

    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });
    await ctx.service.pollOnce();

    const aborted = await ctx.service.pollOnce();
    expect(aborted.status).toBe("queue_expired");
    expect(aborted.errorCode).toBe("FRAME_CHANGED_WHILE_QUEUED");
    expect(ctx.operatorPort.click).not.toHaveBeenCalled();

    pollDiffFlip = true;
    const retried = await ctx.service.pollOnce();
    expect(retried.status).toBe("replied");
    expect(ctx.operatorPort.click).toHaveBeenCalledTimes(1);
  });

  it("sendMessage 强校验 confirm=true、精确白名单、当前会话 activePeer 防误发与出站安全门禁", async () => {
    const ctx = await setup({
      captureShas: ["sha-p1", "sha-p2", "sha-p2", "sha-p2"],
      visionReplies: [
        makeVisionJson("陌生群聊", []),
        makeVisionJson("夜,太朦胧", []),
      ],
    });
    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });

    // 缺 confirm=true 抛错
    await expect(
      ctx.service.sendMessage({ peerTitle: "夜,太朦胧", text: "你好" }),
    ).rejects.toThrow("confirm=true");

    // 非白名单直接拦截（零截图/零点击）
    const nonWhitelist = await ctx.service.sendMessage({
      peerTitle: "其他联系人",
      text: "你好",
      confirm: true,
    });
    expect(nonWhitelist.status).toBe("ignored_peer_not_whitelisted");
    expect(nonWhitelist.errorCode).toBe("PEER_NOT_WHITELISTED");
    expect(ctx.operatorPort.click).not.toHaveBeenCalled();

    // 凭据泄露拦截
    const secretBlocked = await ctx.service.sendMessage({
      peerTitle: "夜,太朦胧",
      text: "我的 key 是 sk-1234567890abcdef123456",
      confirm: true,
    });
    expect(secretBlocked.status).toBe("blocked_outbound_safety");
    expect(ctx.operatorPort.click).not.toHaveBeenCalled();

    // 当前打开会话与目标不一致（ACTIVE_PEER_MISMATCH），零键鼠注入
    const mismatch = await ctx.service.sendMessage({
      peerTitle: "夜,太朦胧",
      text: "你好呀",
      confirm: true,
    });
    expect(mismatch.status).toBe("ignored_peer_not_whitelisted");
    expect(mismatch.errorCode).toBe("ACTIVE_PEER_MISMATCH");
    expect(ctx.operatorPort.click).not.toHaveBeenCalled();

    // 当前打开会话精确匹配，主动发送成功并记录防回声文本
    const sent = await ctx.service.sendMessage({
      peerTitle: "夜,太朦胧",
      text: "你好呀",
      confirm: true,
    });
    expect(sent.status).toBe("proactive_sent");
    expect(ctx.operatorPort.typeText).toHaveBeenCalledTimes(1);
    const snap = await ctx.service.getSnapshot();
    expect(snap.counters.proactiveSent).toBe(1);
    expect(snap.state.recentOutboundTexts).toContain("你好呀");
  });

  it("sendMessage 在 1A queue_wait 下排队后可被后续 pollOnce 排空，且拒绝覆盖忙队列（QUEUE_BUSY）", async () => {
    let isOperable = false;
    const ctx = await setup({
      captureShas: ["sha-q1", "sha-q1", "sha-q1", "sha-q1"],
      visionReplies: [makeVisionJson("夜,太朦胧", [])],
      operatorPort: {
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
            isForeground: isOperable,
            isMinimized: false,
            isVisible: true,
            isCloaked: false,
          },
          operable: isOperable,
          blockers: isOperable ? [] : ["WINDOW_NOT_FOREGROUND"],
          isForeground: isOperable,
        })),
      },
    });
    await ctx.service.bindWindow({
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await ctx.service.updateSettings({ enabled: true });

    const queued = await ctx.service.sendMessage({
      peerTitle: "夜,太朦胧",
      text: "排队消息",
      confirm: true,
    });
    expect(queued.status).toBe("queued_waiting_focus");

    // 队列忙时拒绝覆盖
    const busy = await ctx.service.sendMessage({
      peerTitle: "夜,太朦胧",
      text: "第二条",
      confirm: true,
    });
    expect(busy.status).toBe("failed");
    expect(busy.errorCode).toBe("QUEUE_BUSY");

    // 恢复前台后 pollOnce 排空主动发送项
    isOperable = true;
    const flushed = await ctx.service.pollOnce();
    expect(flushed.status).toBe("proactive_sent");
    expect(ctx.operatorPort.typeText).toHaveBeenCalledTimes(1);
    expect((await ctx.service.getSnapshot()).pendingReply).toBeNull();
  });

  it("proactive_sent 成功后写入 Kotana 自身经历记忆（含证据链），拦截/异常不影响发送结果", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-qqwin-mem-"));
    dirs.push(dir);
    const memoryStore = new FileMemoryStore({ dataDir: dir });
    const memoryService = new MemoryService({ memoryStore });
    const memoryWriter = new MemoryWriter({ memoryService });
    const experienceService = new ExperienceService({
      memoryService,
      memoryWriter,
    });
    const recordSpy = vi.spyOn(experienceService, "recordExperience");

    const store = new FileQqWindowBridgeStore({ dataDir: dir });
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
          const { writeFile } = await import("node:fs/promises");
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
          capturedAt: "2027-01-02T00:00:00.000Z",
          durationMs: 5,
        };
      }),
      diff: vi.fn(),
      ocrImage: vi.fn(async () => {
        throw new Error("skip");
      }),
    };
    const operatorPort: DesktopOperatorPort = {
      preflight: vi.fn(async () => ({
        schemaVersion: 1 as const,
        checkedAt: "2027-01-02T00:00:00.000Z",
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
      })),
      click: vi.fn(async () => ({
        schemaVersion: 1 as const,
        executedAt: "2027-01-02T00:00:00.000Z",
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
        executedAt: "2027-01-02T00:00:00.000Z",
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
        executedAt: "2027-01-02T00:00:00.000Z",
        action: "press_key" as const,
        target: TARGET,
        activated: false,
        key: opts.key,
        eventsInjected: 2,
        postVerified: true as const,
        durationMs: 5,
      })),
    };
    const service = new QqWindowBridgeService({
      observerPort,
      operatorPort,
      store,
      cacheDir: path.join(dir, "cache"),
      cognitionGateway: {
        runLocal: (_l, fn) => fn(),
        evaluateAccess: async () => ({ allowed: true, waterline: "normal" as const }),
        complete: async () => ({
          content: makeVisionJson("夜,太朦胧", []),
          finishReason: "stop" as const,
          model: "vision",
          toolCalls: [],
        }),
      },
      getRuntimeService: () => ({ run: vi.fn() }),
      sessionService: { getActive: async () => ({ id: "s1" }) as never },
      executionControl,
      experienceService,
    });
    await service.bindWindow({
      label: "QQ测试小号",
      target: TARGET,
      allowedPeerTitles: ["夜,太朦胧"],
      confirm: true,
    });
    await service.updateSettings({ enabled: true });

    // 被拦截不写入记忆
    const blocked = await service.sendMessage({
      peerTitle: "陌生群",
      text: "你好",
      confirm: true,
    });
    expect(blocked.status).toBe("ignored_peer_not_whitelisted");
    expect(recordSpy).not.toHaveBeenCalled();

    // 发送成功写入 self + action_result + confirmed 经历记忆
    const sent = await service.sendMessage({
      peerTitle: "夜,太朦胧",
      text: "记得喝水呀",
      confirm: true,
      approvalId: "ap-mem-1",
    });
    expect(sent.status).toBe("proactive_sent");
    expect(recordSpy).toHaveBeenCalledTimes(1);
    const memories = await memoryService.list({ status: "active" });
    expect(memories).toHaveLength(1);
    expect(memories[0]?.source).toBe("qq");
    expect(memories[0]?.type).toBe("event");
    expect(memories[0]?.content).toContain("记得喝水呀");
    expect(memories[0]?.metadata?.["kotana"]).toMatchObject({
      subjectType: "self",
      subjectId: "self",
      source: "action_result",
      privacy: "private",
      verification: "confirmed",
      evidenceIds: [`qqwin:${sent.id}`, "approval:ap-mem-1"],
    });

    // 记忆写入抛错不影响主动发送结果
    recordSpy.mockRejectedValueOnce(new Error("disk full"));
    const sent2 = await service.sendMessage({
      peerTitle: "夜,太朦胧",
      text: "第二条消息",
      confirm: true,
    });
    expect(sent2.status).toBe("proactive_sent");

    // 引用正文含「明天/计划/用户喜欢」时，带 qqwin: 证据的主动发送记录仍保持 self + action_result + confirmed
    const sentFuture = await service.sendMessage({
      peerTitle: "夜,太朦胧",
      text: "明天计划提醒用户喜欢喝乌龙茶",
      confirm: true,
    });
    expect(sentFuture.status).toBe("proactive_sent");
    const afterFuture = await memoryService.list({ status: "active" });
    const futureMem = afterFuture.find((m) =>
      m.content.includes("明天计划提醒用户喜欢喝乌龙茶"),
    );
    expect(futureMem?.metadata?.["kotana"]).toMatchObject({
      subjectType: "self",
      subjectId: "self",
      source: "action_result",
      verification: "confirmed",
      evidenceIds: [`qqwin:${sentFuture.id}`],
    });

    // 多段主动发送部分发出后第 2 段失焦失败：如实记录前 1/2 段经历记忆
    await service.updateSettings({ maxReplyChars: 40, maxSegments: 2 });
    let clickCalls = 0;
    const origClick = operatorPort.click;
    operatorPort.click = vi.fn(async (target, opts) => {
      clickCalls += 1;
      if (clickCalls === 2) {
        throw new DesktopOperatorPortError(
          DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_NOT_FOREGROUND,
          "失焦中断",
        );
      }
      return origClick(target, opts);
    });
    const longText =
      "这是第一段故意写得足够长的测试消息，用来确保肯定会超过单段四十个字的上限并拆成两段。这是第二段同样很长的测试消息，用来验证在第二段发送前失焦失败时也能记录已发段。";
    const partial = await service.sendMessage({
      peerTitle: "夜,太朦胧",
      text: longText,
      confirm: true,
    });
    expect(partial.status).toBe("failed");
    const afterPartial = await memoryService.list({ status: "active" });
    const partialMem = afterPartial.find((m) =>
      m.content.includes("部分发送了前 1/2 段消息"),
    );
    expect(partialMem).toBeDefined();
    expect(partialMem?.metadata?.["kotana"]).toMatchObject({
      subjectType: "self",
      source: "action_result",
      verification: "confirmed",
      evidenceIds: [`qqwin:${partial.id}`],
    });
  });
});
