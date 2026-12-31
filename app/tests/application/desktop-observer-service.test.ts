import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MemoryService, MemoryWriter } from "persistent-memory";
import { FileMemoryStore, FileWriteQueue } from "persistent-memory/adapters";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileDesktopObserverStore } from "../../src/adapters/persistence/file-desktop-observer-store.js";
import { DesktopObserverService } from "../../src/application/desktop-observer-service.js";
import { ExperienceService } from "../../src/application/experience-service.js";
import { handleMessage } from "../../src/cli/message-handler.js";
import { CognitionGatewayError } from "../../src/domain/cognition.js";
import {
  createExperienceTopicConflictResolver,
  getExperienceScopeKey,
} from "../../src/domain/experience.js";
import { ExecutionPausedError } from "../../src/domain/execution-control.js";
import {
  DESKTOP_OBSERVER_PORT_ERROR_CODES,
  DesktopObserverPortError,
  type DesktopObserverPort,
  type DesktopWindowTarget,
} from "../../src/ports/desktop-observer.js";
import type { ProviderRequest, ProviderResponse } from "../../src/ports/provider.js";

const TARGET: DesktopWindowTarget = {
  hwnd: "0x001A0B2C",
  pid: 2048,
  processStartTime: "134000000000000001",
};

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-desktop-obs-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function createHarness(options?: {
  readonly paused?: boolean;
  readonly budgetAllowed?: boolean;
  readonly captureImpl?: DesktopObserverPort["capture"];
  readonly diffImpl?: DesktopObserverPort["diff"];
  readonly ocrImpl?: DesktopObserverPort["ocrImage"];
  readonly completeImpl?: (request: ProviderRequest) => Promise<ProviderResponse>;
}) {
  const capturedRequests: ProviderRequest[] = [];
  let frameSeq = 0;

  const port: DesktopObserverPort = {
    listWindows: vi.fn(async () => ({
      schemaVersion: 1 as const,
      windows: [
        {
          hwnd: TARGET.hwnd,
          pid: TARGET.pid,
          processStartTime: TARGET.processStartTime,
          processStartTimeIso: "2026-08-20T00:00:00.000Z",
          processName: "TestApp.exe",
          executablePath: "C:\\TestApp.exe",
          title: "测试窗口",
          className: "Chrome_WidgetWin_1",
          state: "normal" as const,
          bounds: { x: 0, y: 0, width: 840, height: 560 },
          clientBounds: { x: 0, y: 0, width: 840, height: 560 },
          dpi: 96,
          scaleFactor: 1,
          isForeground: false,
          isMinimized: false,
          isVisible: true,
          isCloaked: false,
          zOrder: 3,
        },
      ],
      total: 1,
      skippedInaccessible: 0,
    })),
    inspectWindow: vi.fn(async (target) => ({
      schemaVersion: 1 as const,
      window: {
        hwnd: target.hwnd,
        pid: target.pid,
        processStartTime: target.processStartTime,
        processStartTimeIso: "2026-08-20T00:00:00.000Z",
        processName: "TestApp.exe",
        executablePath: "C:\\TestApp.exe",
        title: "测试窗口",
        className: "Chrome_WidgetWin_1",
        state: "normal" as const,
        bounds: { x: 0, y: 0, width: 840, height: 560 },
        clientBounds: { x: 0, y: 0, width: 840, height: 560 },
        dpi: 96,
        scaleFactor: 1,
        isForeground: false,
        isMinimized: false,
        isVisible: true,
        isCloaked: false,
        zOrder: 3,
      },
      capturable: true,
    })),
    capture:
      options?.captureImpl ??
      vi.fn(async (target, opts) => {
        frameSeq += 1;
        if (opts?.outputPath) {
          await writeFile(opts.outputPath, Buffer.from(`png-frame-${frameSeq}`));
        }
        return {
          schemaVersion: 1 as const,
          target,
          windowSize: { width: 840, height: 560 },
          coordinateSpace: opts?.coordinateSpace ?? "window",
          appliedCrop: { x: 277, y: 0, width: 563, height: 560 },
          imageSize: { width: 563, height: 560 },
          dpi: 96,
          scaleFactor: 1,
          outputPath: opts?.outputPath ?? null,
          byteLength: 16,
          fingerprint: {
            sha256: `sha-${frameSeq}`,
            dHash: "0123456789abcdef",
            meanLuma: 210,
            lumaStdDev: 38,
            isLikelyBlank: false,
          },
          capturedAt: "2026-12-31T09:00:00.000Z",
          durationMs: 39,
        };
      }),
    diff:
      options?.diffImpl ??
      vi.fn(async () => ({
        schemaVersion: 1 as const,
        changed: true,
        exactMatch: false,
        dimensionsMatch: true,
        reason: "both_exceeded",
        beforeSize: { width: 563, height: 560 },
        afterSize: { width: 563, height: 560 },
        changedPixelCount: 2400,
        totalPixelCount: 315280,
        changedPixelRatio: 0.0076,
        meanAbsDiff: 0.02,
        dHashDistance: 5,
        changedBounds: { x: 10, y: 400, width: 320, height: 50 },
        thresholds: {
          pixelDeltaThreshold: 12,
          minChangedPixelRatio: 0.002,
          minDHashDistance: 2,
        },
        durationMs: 6,
      })),
    ocrImage:
      options?.ocrImpl ??
      vi.fn(async () => ({
        schemaVersion: 1 as const,
        engine: "winrt-ocr" as const,
        language: "zh-Hans-CN",
        scaleFactor: 2,
        imageSize: { width: 563, height: 560 },
        text: "你 好",
        normalizedText: "你 好",
        textSha256: "ocr-sha-1",
        lines: [],
        durationMs: 45,
      })),
    ocrWindow: vi.fn(),
    uiaTree: vi.fn(async (target) => ({
      schemaVersion: 1 as const,
      target,
      root: {
        controlType: "Window",
        name: "测试窗口",
        automationId: "",
        className: "Chrome_WidgetWin_1",
        bounds: { x: 0, y: 0, width: 840, height: 560 },
        isEnabled: true,
        isOffscreen: false,
        children: [],
      },
      nodeCount: 1,
      truncated: false,
      maxDepthReached: false,
      durationMs: 8,
    })),
  };

  let isPaused = options?.paused ?? false;
  const budgetAllowed = options?.budgetAllowed ?? true;

  const cognitionGateway = {
    runLocal: <T,>(_level: "L0" | "L1", fn: () => T) => fn(),
    evaluateAccess: vi.fn(async () =>
      budgetAllowed
        ? { allowed: true, waterline: "normal" as const }
        : {
            allowed: false,
            waterline: "exhausted" as const,
            code: "BUDGET_EXHAUSTED" as const,
            reason: "月度预算已耗尽",
          },
    ),
    complete: vi.fn(async (req: ProviderRequest) => {
      capturedRequests.push(req);
      if (options?.completeImpl) {
        return options.completeImpl(req);
      }
      return {
        content: JSON.stringify({
          activePeer: "测试联系人",
          summary: "收到一条问候",
          confidence: "high",
          messages: [
            { sender: "测试联系人", side: "left", text: "你好呀", timeHint: "17:00" },
          ],
        }),
        toolCalls: [],
        finishReason: "stop" as const,
      };
    }),
  };

  const executionControl = {
    isPaused: () => isPaused,
    registerRun: (_controller: AbortController) => () => undefined,
  };

  return {
    port,
    cognitionGateway,
    executionControl,
    capturedRequests,
    setPaused: (value: boolean) => {
      isPaused = value;
    },
  };
}

describe("DesktopObserverService", () => {
  it("新增绑定强制 confirm=true，并落盘验证窗口三元组", async () => {
    const dataDir = await makeTempDir();
    const store = new FileDesktopObserverStore({ dataDir });
    const harness = createHarness();
    const service = new DesktopObserverService({
      port: harness.port,
      store,
      cacheDir: path.join(dataDir, "cache", "desktop-observer"),
      cognitionGateway: harness.cognitionGateway,
      executionControl: harness.executionControl,
    });

    await expect(
      service.bindWindow({ label: "测试小号", target: TARGET }),
    ).rejects.toThrow(/confirm=true/);

    const binding = await service.bindWindow({
      label: "测试小号",
      target: TARGET,
      crop: { unit: "normalized", x: 0.33, y: 0, width: 0.67, height: 1 },
      confirm: true,
    });
    expect(binding.id).toMatch(/^bind-/);
    expect(binding.target).toEqual(TARGET);

    await expect(
      service.bindWindow({ label: "重复绑定", target: TARGET, confirm: true }),
    ).rejects.toThrow(/已绑定/);
  });

  it("默认关闭视觉外发与 local_only 绑定严禁外发 API，开启后以 maxTokens=4096 精读", async () => {
    const dataDir = await makeTempDir();
    const store = new FileDesktopObserverStore({ dataDir });
    const harness = createHarness();
    const service = new DesktopObserverService({
      port: harness.port,
      store,
      cacheDir: path.join(dataDir, "cache", "desktop-observer"),
      cognitionGateway: harness.cognitionGateway,
      executionControl: harness.executionControl,
    });

    const localOnly = await service.bindWindow({
      label: "仅本地窗口",
      target: TARGET,
      privacy: "local_only",
      confirm: true,
    });
    const recDisabled = await service.observeBinding(localOnly.id);
    expect(recDisabled.status).toBe("local_only_skipped");
    expect(recDisabled.usedCloudApi).toBe(false);
    expect(harness.cognitionGateway.complete).toHaveBeenCalledTimes(0);

    // 切换为 private，但宿主级 visionOutboundEnabled 默认仍为 false
    await service.updateBinding(localOnly.id, { privacy: "private" });
    const recSwitchOff = await service.observeBinding(localOnly.id);
    expect(recSwitchOff.status).toBe("vision_disabled");
    expect(harness.cognitionGateway.complete).toHaveBeenCalledTimes(0);

    // 开启宿主级视觉外发后，变化帧走 vision 角色精读且 maxTokens=4096
    await service.updateSettings({ visionOutboundEnabled: true });
    const recObserved = await service.observeBinding(localOnly.id);
    expect(recObserved.status).toBe("observed");
    expect(recObserved.usedCloudApi).toBe(true);
    expect(recObserved.visionAnalysis?.activePeer).toBe("测试联系人");
    expect(recObserved.visionAnalysis?.messages).toHaveLength(1);
    expect(harness.cognitionGateway.complete).toHaveBeenCalledTimes(1);

    const req = harness.capturedRequests[0]!;
    expect(req.maxTokens).toBe(4096);
    expect(req.attachments?.[0]?.mimeType).toBe("image/png");
    expect((req.metadata?.cognition as { role?: string })?.role).toBe("vision");
  });

  it("相同帧（SHA-256 短路 / diff=false）与 OCR 文本未变时 0 API 调用", async () => {
    const dataDir = await makeTempDir();
    const store = new FileDesktopObserverStore({ dataDir });
    let sha = "same-sha";
    let ocrSha = "ocr-1";
    const harness = createHarness({
      captureImpl: async (target, opts) => {
        if (opts?.outputPath) {
          await writeFile(opts.outputPath, Buffer.from(sha));
        }
        return {
          schemaVersion: 1 as const,
          target,
          windowSize: { width: 840, height: 560 },
          coordinateSpace: "window",
          appliedCrop: { x: 0, y: 0, width: 840, height: 560 },
          imageSize: { width: 840, height: 560 },
          dpi: 96,
          scaleFactor: 1,
          outputPath: opts?.outputPath ?? null,
          byteLength: 8,
          fingerprint: {
            sha256: sha,
            dHash: "0123456789abcdef",
            meanLuma: 200,
            lumaStdDev: 30,
            isLikelyBlank: false,
          },
          capturedAt: "2026-12-31T09:00:00.000Z",
          durationMs: 20,
        };
      },
      ocrImpl: async () => ({
        schemaVersion: 1 as const,
        engine: "winrt-ocr" as const,
        language: "zh-Hans-CN",
        scaleFactor: 2,
        imageSize: { width: 840, height: 560 },
        text: "固定文案",
        normalizedText: "固定文案",
        textSha256: ocrSha,
        lines: [],
        durationMs: 30,
      }),
    });

    const service = new DesktopObserverService({
      port: harness.port,
      store,
      cacheDir: path.join(dataDir, "cache", "desktop-observer"),
      cognitionGateway: harness.cognitionGateway,
      executionControl: harness.executionControl,
    });
    await service.updateSettings({ visionOutboundEnabled: true });
    const binding = await service.bindWindow({
      label: "省钱模式",
      target: TARGET,
      requireOcrTextChange: true,
      confirm: true,
    });

    const first = await service.observeBinding(binding.id);
    expect(first.status).toBe("observed");
    expect(harness.cognitionGateway.complete).toHaveBeenCalledTimes(1);

    // 完全相同帧 -> unchanged, 0 API
    const second = await service.observeBinding(binding.id);
    expect(second.status).toBe("unchanged");
    expect(second.usedCloudApi).toBe(false);
    expect(harness.cognitionGateway.complete).toHaveBeenCalledTimes(1);

    // 像素变化但 OCR 文本指纹未变 -> ocr_unchanged, 0 API
    sha = "different-pixel-sha";
    const third = await service.observeBinding(binding.id);
    expect(third.status).toBe("ocr_unchanged");
    expect(third.usedCloudApi).toBe(false);
    expect(harness.cognitionGateway.complete).toHaveBeenCalledTimes(1);

    // OCR 文本也变化 -> 触发第 2 次精读
    sha = "different-pixel-sha-2";
    ocrSha = "ocr-2";
    const fourth = await service.observeBinding(binding.id);
    expect(fourth.status).toBe("observed");
    expect(harness.cognitionGateway.complete).toHaveBeenCalledTimes(2);
  });

  it("处理 vision_truncated、WINDOW_BINDING_MISMATCH 自动解防、WINDOW_MINIMIZED、预算拦截与急停", async () => {
    const dataDir = await makeTempDir();
    const store = new FileDesktopObserverStore({ dataDir });
    const harness = createHarness({
      completeImpl: async () => ({
        content: "",
        toolCalls: [],
        finishReason: "length",
      }),
    });
    const service = new DesktopObserverService({
      port: harness.port,
      store,
      cacheDir: path.join(dataDir, "cache", "desktop-observer"),
      cognitionGateway: harness.cognitionGateway,
      executionControl: harness.executionControl,
    });
    await service.updateSettings({ visionOutboundEnabled: true });
    const binding = await service.bindWindow({
      label: "异常边界测试",
      target: TARGET,
      confirm: true,
    });

    // 1. finishReason=length 且正文为空 -> vision_truncated（绝不伪造消息）
    const truncated = await service.observeBinding(binding.id);
    expect(truncated.status).toBe("vision_truncated");
    expect(truncated.visionAnalysis).toBeUndefined();
    expect(truncated.diagnostic).toContain("4096");

    // 2. WINDOW_MINIMIZED -> 记录 minimized，不自动还原
    (harness.port.capture as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new DesktopObserverPortError(
        DESKTOP_OBSERVER_PORT_ERROR_CODES.WINDOW_MINIMIZED,
        "minimized",
      ),
    );
    const minRec = await service.observeBinding(binding.id);
    expect(minRec.status).toBe("window_minimized");
    expect(minRec.usedCloudApi).toBe(false);

    // 3. WINDOW_BINDING_MISMATCH -> 自动解防（enabled=false, health=binding_mismatch）
    (harness.port.capture as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new DesktopObserverPortError(
        DESKTOP_OBSERVER_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH,
        "pid reused",
      ),
    );
    const mismatchRec = await service.observeBinding(binding.id);
    expect(mismatchRec.status).toBe("binding_mismatch");
    const bindingsAfter = await service.listBindings();
    expect(bindingsAfter[0]?.enabled).toBe(false);
    expect(bindingsAfter[0]?.health).toBe("binding_mismatch");

    // 4. 急停状态下抛 ExecutionPausedError，轮询返回 paused=true 且 0 API 调用
    harness.setPaused(true);
    await expect(service.observeBinding(binding.id)).rejects.toBeInstanceOf(
      ExecutionPausedError,
    );
    const poll = await service.pollEnabledBindings();
    expect(poll.paused).toBe(true);
    expect(poll.results).toEqual([]);
  });

  it("CLI /desktop 硬拒绝外部联系人会话，并允许主人查看状态", async () => {
    const dataDir = await makeTempDir();
    const store = new FileDesktopObserverStore({ dataDir });
    const harness = createHarness();
    const service = new DesktopObserverService({
      port: harness.port,
      store,
      cacheDir: path.join(dataDir, "cache", "desktop-observer"),
      cognitionGateway: harness.cognitionGateway,
      executionControl: harness.executionControl,
    });

    const outputs: string[] = [];
    const runtime = {
      desktopObserverService: service,
    } as never;

    await handleMessage({
      line: "/desktop status",
      runtime,
      sessionId: "person-chat:friend-1",
      personId: "friend-1",
      origin: "qq",
      write: (text) => outputs.push(text),
    });
    expect(outputs.join("")).toContain("权限拒绝");
    expect(harness.port.listWindows).not.toHaveBeenCalled();

    const ownerOutputs: string[] = [];
    await handleMessage({
      line: "/desktop status",
      runtime,
      sessionId: "companion",
      origin: "cli",
      write: (text) => ownerOutputs.push(text),
    });
    expect(ownerOutputs.join("")).toContain("桌面感知状态");
    expect(ownerOutputs.join("")).toContain("visionMaxTokens：4096");
  });

  it("回归：绑定主人动态 personId 经 QQ 可访问 /desktop，外部联系人被拒绝，CLI 非法开关报错", async () => {
    const dataDir = await makeTempDir();
    const store = new FileDesktopObserverStore({ dataDir });
    const harness = createHarness();
    const service = new DesktopObserverService({
      port: harness.port,
      store,
      cacheDir: path.join(dataDir, "cache", "desktop-observer"),
      cognitionGateway: harness.cognitionGateway,
      executionControl: harness.executionControl,
    });

    const relationshipService = {
      getProfile: async (personId: string) =>
        personId === "person-owner-dyn"
          ? { id: personId, role: "owner" }
          : { id: personId, role: "contact" },
    };
    const runtime = {
      desktopObserverService: service,
      relationshipService,
    } as never;

    const ownerQqOut: string[] = [];
    await handleMessage({
      line: "/desktop status",
      runtime,
      sessionId: "kotana-companion",
      personId: "person-owner-dyn",
      origin: "qq",
      write: (text) => ownerQqOut.push(text),
    });
    expect(ownerQqOut.join("")).toContain("桌面感知状态");

    const contactQqOut: string[] = [];
    await handleMessage({
      line: "/desktop status",
      runtime,
      sessionId: "kotana-companion",
      personId: "person-ext-1",
      origin: "qq",
      write: (text) => contactQqOut.push(text),
    });
    expect(contactQqOut.join("")).toContain("权限拒绝");

    const badToggleOut: string[] = [];
    await handleMessage({
      line: "/desktop settings --vision-outbound typo",
      runtime,
      sessionId: "kotana-companion",
      origin: "cli",
      write: (text) => badToggleOut.push(text),
    });
    expect(badToggleOut.join("")).toContain("on|off|true|false");
  });

  it("回归：轮询开关热生效、同绑定并发观测串行去重、并发预算异常记 budget_blocked", async () => {
    const dataDir = await makeTempDir();
    const store = new FileDesktopObserverStore({ dataDir });
    const harness = createHarness({
      captureImpl: async (target, opts) => {
        if (opts?.outputPath) {
          await writeFile(opts.outputPath, Buffer.from("same-frame"));
        }
        return {
          schemaVersion: 1 as const,
          target,
          windowSize: { width: 840, height: 560 },
          coordinateSpace: "window",
          appliedCrop: { x: 0, y: 0, width: 840, height: 560 },
          imageSize: { width: 840, height: 560 },
          dpi: 96,
          scaleFactor: 1,
          outputPath: opts?.outputPath ?? null,
          byteLength: 10,
          fingerprint: {
            sha256: "concurrent-sha",
            dHash: "0123456789abcdef",
            meanLuma: 190,
            lumaStdDev: 32,
            isLikelyBlank: false,
          },
          capturedAt: "2026-12-31T09:00:00.000Z",
          durationMs: 12,
        };
      },
    });
    const service = new DesktopObserverService({
      port: harness.port,
      store,
      cacheDir: path.join(dataDir, "cache", "desktop-observer"),
      cognitionGateway: harness.cognitionGateway,
      executionControl: harness.executionControl,
    });

    // 1. 轮询开关热启停
    await service.updateSettings({
      visionOutboundEnabled: true,
      pollingEnabled: true,
      pollIntervalMs: 60_000,
    });
    expect((await service.getSnapshot()).pollingActive).toBe(true);
    await service.updateSettings({ pollingEnabled: false });
    expect((await service.getSnapshot()).pollingActive).toBe(false);

    // 2. 并发两次 observeBinding 严格串行，仅调用 1 次云端 vision
    const binding = await service.bindWindow({
      label: "并发去重",
      target: TARGET,
      confirm: true,
    });
    const [r1, r2] = await Promise.all([
      service.observeBinding(binding.id),
      service.observeBinding(binding.id),
    ]);
    expect(harness.cognitionGateway.complete).toHaveBeenCalledTimes(1);
    expect([r1.status, r2.status].sort()).toEqual(["observed", "unchanged"]);

    // 3. complete 并发阶段抛 CognitionGatewayError -> budget_blocked
    (harness.cognitionGateway.complete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new CognitionGatewayError("BUDGET_EXHAUSTED", "并发预留超限"),
    );
    const blocked = await service.observeBinding(binding.id, {
      forceVision: true,
    });
    expect(blocked.status).toBe("budget_blocked");
    expect(blocked.usedCloudApi).toBe(false);
    expect(blocked.diagnostic).toContain("并发预留超限");
  });

  it("业务接入：getPromptContext 24h/local_only 隔离、经历沉淀去重与主动轻通知冷却", async () => {
    const dataDir = await makeTempDir();
    const store = new FileDesktopObserverStore({ dataDir });
    let clockMs = Date.parse("2026-12-31T10:00:00.000Z");
    const now = () => new Date(clockMs).toISOString();
    let frameCounter = 0;
    const harness = createHarness({
      captureImpl: async (target, opts) => {
        frameCounter += 1;
        if (opts?.outputPath) {
          await writeFile(opts.outputPath, Buffer.from(`frame-${frameCounter}`));
        }
        return {
          schemaVersion: 1 as const,
          target,
          windowSize: { width: 840, height: 560 },
          coordinateSpace: "window",
          appliedCrop: { x: 0, y: 0, width: 840, height: 560 },
          imageSize: { width: 840, height: 560 },
          dpi: 96,
          scaleFactor: 1,
          outputPath: opts?.outputPath ?? null,
          byteLength: 16,
          fingerprint: {
            sha256: `sha-${frameCounter}`,
            dHash: `0123456789abcde${frameCounter % 10}`,
            meanLuma: 190,
            lumaStdDev: 32,
            isLikelyBlank: false,
          },
          capturedAt: now(),
          durationMs: 10,
        };
      },
      ocrImpl: async () => ({
        schemaVersion: 1 as const,
        engine: "winrt-ocr",
        language: "zh-Hans-CN",
        scaleFactor: 2,
        imageSize: { width: 840, height: 560 },
        text: "绝密本地正文",
        normalizedText: "绝密本地正文",
        textSha256: `ocr-${frameCounter}`,
        lines: [],
        durationMs: 20,
      }),
    });

    const recordedExperiences: Array<Record<string, unknown>> = [];
    const notices: Array<{ text: string; summary: string; nowIso: string }> = [];
    const service = new DesktopObserverService({
      port: harness.port,
      store,
      cacheDir: path.join(dataDir, "cache", "desktop-observer"),
      cognitionGateway: harness.cognitionGateway,
      executionControl: harness.executionControl,
      experienceService: {
        recordExperience: async (input) => {
          recordedExperiences.push(input as unknown as Record<string, unknown>);
          return {
            writeResult: { action: "created", memory: {} as never },
            experience: {} as never,
            guardReasons: [],
          };
        },
      },
      onAmbientNotice: async (input) => {
        notices.push(input);
        return { delivered: true };
      },
      now,
    });

    // 1. 0 绑定返回 undefined
    expect(await service.getPromptContext()).toBeUndefined();

    // 2. 新增一个 private 绑定和一个 local_only 绑定
    const priv = await service.bindWindow({
      label: "测试小号",
      target: TARGET,
      privacy: "private",
      confirm: true,
    });
    const localOnly = await service.bindWindow({
      label: "本地私密",
      target: { hwnd: "0x002B0C3D", pid: 3048, processStartTime: "134000000000000002" },
      privacy: "local_only",
      confirm: true,
    });

    await service.updateSettings({
      visionOutboundEnabled: true,
      notifyOnChange: false,
      notifyCooldownMs: 60_000,
    });

    // 默认 notifyOnChange=false 不发通知，但沉淀 environment 经历
    await service.observeBinding(priv.id, { initiator: "autonomous" });
    await service.observeBinding(localOnly.id, { initiator: "autonomous" });
    expect(notices).toHaveLength(0);
    expect(recordedExperiences).toHaveLength(2);
    expect(recordedExperiences[0]?.["subjectType"]).toBe("environment");
    expect(recordedExperiences[0]?.["privacy"]).toBe("private");
    expect(recordedExperiences[1]?.["subjectType"]).toBe("environment");
    expect(recordedExperiences[1]?.["privacy"]).toBe("local_only");
    expect(recordedExperiences[1]?.["verification"]).toBe("unverified");

    // 3. getPromptContext：local_only 严禁包含 OCR 正文，injectToPrompt=false 返回 undefined
    const ctx = await service.getPromptContext();
    expect(ctx?.bindings).toHaveLength(2);
    const localItem = ctx?.bindings.find((b) => b.bindingId === localOnly.id);
    expect(localItem?.localOnlyRedacted).toBe(true);
    expect(localItem?.recentObservation).toBeUndefined();
    expect(JSON.stringify(ctx)).not.toContain("绝密本地正文");

    await service.updateSettings({ injectToPrompt: false });
    expect(await service.getPromptContext()).toBeUndefined();
    await service.updateSettings({ injectToPrompt: true });

    // 4. 开启 notifyOnChange：首次发通知（local_only 文案不含绝密正文），冷却期内抑制
    await service.updateSettings({ notifyOnChange: true });
    await service.observeBinding(priv.id, { initiator: "autonomous" });
    await service.observeBinding(localOnly.id, { initiator: "autonomous" });
    expect(notices).toHaveLength(2);
    expect(notices[1]?.text).not.toContain("绝密本地正文");
    expect((await service.getSnapshot()).counters.notificationsDelivered).toBe(2);

    // 冷却期内再次变化被跳过
    clockMs += 10_000;
    await service.observeBinding(priv.id, { initiator: "autonomous" });
    expect(notices).toHaveLength(2);

    // 超过冷却期后恢复投递
    clockMs += 60_000;
    await service.observeBinding(priv.id, { initiator: "autonomous" });
    expect(notices).toHaveLength(3);

    // 超过 24 小时后不再返回过期 recentObservation
    clockMs += 25 * 3_600_000;
    const staleCtx = await service.getPromptContext();
    const stalePriv = staleCtx?.bindings.find((b) => b.bindingId === priv.id);
    expect(stalePriv?.recentObservation).toBeUndefined();
  });

  it("回归：80 条 unchanged 不冲刷 24h 摘要、真实 ExperienceService 不误报假冲突、按需分支遵守隔离与去重", async () => {
    const dataDir = await makeTempDir();
    const store = new FileDesktopObserverStore({ dataDir });
    const nowIso = "2026-12-31T10:00:00.000Z";
    const now = () => nowIso;

    const writeQueue = new FileWriteQueue();
    const memoryService = new MemoryService({
      memoryStore: new FileMemoryStore({ dataDir, writeQueue }),
      now,
    });
    const memoryWriter = new MemoryWriter({
      memoryService,
      scopeKey: getExperienceScopeKey,
      resolveTopicConflict: createExperienceTopicConflictResolver(now),
      now,
    });
    const experienceService = new ExperienceService({
      memoryService,
      memoryWriter,
      now,
    });

    let frameSeq = 0;
    const summaries = [
      "Alice 发来一条项目进度同步。",
      "Alice 说：明天可能晚点开会。",
    ];
    const harness = createHarness({
      captureImpl: async (target, opts) => {
        frameSeq += 1;
        if (opts?.outputPath) {
          await writeFile(opts.outputPath, Buffer.from(`obs-${frameSeq}`));
        }
        return {
          schemaVersion: 1 as const,
          target,
          windowSize: { width: 840, height: 560 },
          coordinateSpace: "window",
          appliedCrop: { x: 0, y: 0, width: 840, height: 560 },
          imageSize: { width: 840, height: 560 },
          dpi: 96,
          scaleFactor: 1,
          outputPath: opts?.outputPath ?? null,
          byteLength: 16,
          fingerprint: {
            sha256: `sha-exp-${frameSeq}`,
            dHash: `fedcba987654321${frameSeq % 10}`,
            meanLuma: 190,
            lumaStdDev: 32,
            isLikelyBlank: false,
          },
          capturedAt: nowIso,
          durationMs: 10,
        };
      },
      completeImpl: async () => {
        const summary = summaries[Math.min(frameSeq - 1, summaries.length - 1)]!;
        return {
          content: JSON.stringify({
            activePeer: "Alice",
            summary,
            confidence: "high",
            messages: [{ sender: "Alice", side: "left", text: summary }],
          }),
          toolCalls: [],
          finishReason: "stop",
        };
      },
    });

    const service = new DesktopObserverService({
      port: harness.port,
      store,
      cacheDir: path.join(dataDir, "cache", "desktop-observer"),
      cognitionGateway: harness.cognitionGateway,
      executionControl: harness.executionControl,
      experienceService,
      now,
    });
    await service.updateSettings({ visionOutboundEnabled: true });

    const binding = await service.bindWindow({
      label: "测试小号",
      target: TARGET,
      privacy: "private",
      confirm: true,
    });

    // 1. 连续两次真实观测（第 2 条含“明天/可能”），不得互相触发假 disputed 冲突
    const first = await service.observeBinding(binding.id);
    const second = await service.observeBinding(binding.id);
    expect(first.status).toBe("observed");
    expect(second.status).toBe("observed");
    expect(await experienceService.listConflicts()).toHaveLength(0);

    // 2. 在 2 条 observed 之后追加 80 条 unchanged，getPromptContext 仍能命中最新 observed
    for (let i = 0; i < 80; i += 1) {
      await store.appendObservation({
        schemaVersion: 1,
        id: `dobs-unchanged-${i}`,
        bindingId: binding.id,
        bindingLabel: binding.label,
        status: "unchanged",
        changed: false,
        usedCloudApi: false,
        capturedAt: nowIso,
        durationMs: 5,
      });
    }
    const ctxAfterFlood = await service.getPromptContext();
    const item = ctxAfterFlood?.bindings.find((b) => b.bindingId === binding.id);
    expect(item?.recentObservation?.source).toBe("vision");
    expect(item?.recentObservation?.summary).toContain("明天可能晚点开会");

    // 3. handleMessage 按需分支：person-chat: 会话（未传 personId）硬屏蔽，不调 observeBinding
    const observeSpy = vi.spyOn(service, "observeBinding");
    const streamCalls: Array<{ liveObservations?: readonly string[] }> = [];
    const mockRuntime = {
      desktopObserverService: service,
      sessionService: {
        get: async () => ({ id: "person-chat:p1", messages: [], status: "active" }),
      },
      dispatchService: { assessRisk: async () => ({ decision: null, modelAttempted: false }) },
      messageIntentClassifier: { classify: async () => ({ kind: "chat" }) },
      runtimeService: {
        runStream: async function* (input: { liveObservations?: readonly string[] }) {
          streamCalls.push(input);
          yield {
            type: "completed",
            result: {
              session: { id: "person-chat:p1", messages: [] },
              response: { content: "ok", toolCalls: [], finishReason: "stop" },
              commandResults: [],
              memoryResults: [],
            },
          };
        },
      },
    } as unknown as Parameters<typeof handleMessage>[0]["runtime"];

    await handleMessage({
      runtime: mockRuntime,
      line: "帮我看看测试小号有没有人回复我",
      sessionId: "person-chat:p1",
      origin: "qq",
      write: () => undefined,
    });
    expect(observeSpy).not.toHaveBeenCalled();

    // 4. injectToPrompt=false 时跳过按需注入
    await service.updateSettings({ injectToPrompt: false });
    await handleMessage({
      runtime: mockRuntime,
      line: "帮我看看测试小号有没有人回复我",
      sessionId: "owner-session",
      origin: "cli",
      write: () => undefined,
    });
    expect(observeSpy).not.toHaveBeenCalled();

    // 5. injectToPrompt=true 时，observed 只注入简洁回执，不重复粘贴聊天正文
    await service.updateSettings({ injectToPrompt: true });
    await handleMessage({
      runtime: mockRuntime,
      line: "帮我看看测试小号有没有人回复我",
      sessionId: "owner-session",
      origin: "cli",
      write: () => undefined,
    });
    expect(observeSpy).toHaveBeenCalledTimes(1);
    const liveObs = streamCalls.at(-1)?.liveObservations ?? [];
    expect(liveObs.length).toBe(1);
    expect(liveObs[0]).toContain("已在本轮实时刷新视觉精读");
    expect(liveObs[0]).not.toContain("明天可能晚点开会");
  });
});
