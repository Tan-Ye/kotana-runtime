import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileApprovalStore } from "../../src/adapters/persistence/file-approval-store.js";
import { FileDesktopOperatorStore } from "../../src/adapters/persistence/file-desktop-operator-store.js";
import { ApprovalService } from "../../src/application/approval-service.js";
import { DesktopOperatorService } from "../../src/application/desktop-operator-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import { FileExecutionControlStore } from "../../src/adapters/persistence/file-execution-control-store.js";
import { handleMessage, type MessageHandlerRuntime } from "../../src/cli/message-handler.js";
import type { GuiWindowTarget } from "../../src/domain/desktop-operator.js";
import {
  DESKTOP_OPERATOR_PORT_ERROR_CODES,
  DesktopOperatorPortError,
  type DesktopOperatorPort,
  type DesktopOperatorPreflightResult,
} from "../../src/ports/desktop-operator.js";
import type { DesktopObserverPort } from "../../src/ports/desktop-observer.js";

const TARGET: GuiWindowTarget = {
  hwnd: "0x001A0B2C",
  pid: 4096,
  processStartTime: "134000000000000001",
};

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-desktop-op-"));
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

function makePreflight(
  overrides?: Partial<DesktopOperatorPreflightResult>,
): DesktopOperatorPreflightResult {
  return {
    schemaVersion: 1,
    checkedAt: "2026-12-31T00:00:00.000Z",
    target: TARGET,
    window: {
      hwnd: TARGET.hwnd,
      pid: TARGET.pid,
      processStartTime: TARGET.processStartTime,
      processName: "TestQQ.exe",
      title: "QQ",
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

async function createHarness(options?: {
  readonly portOverrides?: Partial<DesktopOperatorPort>;
  readonly observerPort?: Pick<DesktopObserverPort, "capture">;
  readonly now?: () => string;
}) {
  const dataDir = await makeTempDir();
  const store = new FileDesktopOperatorStore({ dataDir });
  const approvalService = new ApprovalService({
    store: new FileApprovalStore({ dataDir }),
    ...(options?.now ? { now: options.now } : {}),
  });
  const executionControl = new ExecutionControlService({
    store: new FileExecutionControlStore({ dataDir }),
    ...(options?.now ? { now: options.now } : {}),
  });

  const port: DesktopOperatorPort = {
    preflight: vi.fn(async () => makePreflight()),
    click: vi.fn(async () => ({
      schemaVersion: 1 as const,
      executedAt: "2026-12-31T00:00:01.000Z",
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
      executedAt: "2026-12-31T00:00:01.000Z",
      action: "scroll" as const,
      target: TARGET,
      activated: false,
      screenPoint: { x: 400, y: 400 },
      localPoint: { x: 400, y: 400 },
      deltaX: 0,
      deltaY: -120,
      eventsInjected: 1,
      postVerified: true as const,
      durationMs: 8,
    })),
    typeText: vi.fn(async (_target, req) => ({
      schemaVersion: 1 as const,
      executedAt: "2026-12-31T00:00:01.000Z",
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
      executedAt: "2026-12-31T00:00:01.000Z",
      action: "press_key" as const,
      target: TARGET,
      activated: false,
      key: req.key,
      eventsInjected: 2,
      postVerified: true as const,
      durationMs: 6,
    })),
    ...(options?.portOverrides ?? {}),
  };

  const service = new DesktopOperatorService({
    port,
    store,
    approvalService,
    executionControl,
    ...(options?.observerPort === undefined ? {} : { observerPort: options.observerPort }),
    ...(options?.now ? { now: options.now } : {}),
  });

  return { dataDir, store, approvalService, executionControl, port, service };
}

async function addDefaultGrant(
  service: DesktopOperatorService,
  overrides?: Partial<Parameters<DesktopOperatorService["addGrant"]>[0]>,
) {
  return service.addGrant({
    label: "测试QQ小号",
    target: TARGET,
    allowedActions: ["click", "scroll", "type_text", "hotkey", "submit_key", "submit_click"],
    allowedRegions: [{ unit: "normalized", x: 0.1, y: 0.6, width: 0.8, height: 0.35 }],
    confirm: true,
    ...overrides,
  });
}

describe("DesktopOperatorService & FileDesktopOperatorStore", () => {
  it("默认全局关闭、新增授权强制 confirm=true 且 allowActivate 默认 false（开启需 confirm=true）", async () => {
    const { service, port } = await createHarness();
    const snap = await service.getSnapshot();
    expect(snap.settings.enabled).toBe(false);
    expect(snap.grants).toHaveLength(0);

    await expect(
      service.addGrant({
        label: "无确认",
        target: TARGET,
        allowedActions: ["click"],
        allowedRegions: [{ unit: "normalized", x: 0, y: 0, width: 1, height: 1 }],
      }),
    ).rejects.toThrow("confirm=true");

    const grant = await addDefaultGrant(service);
    expect(grant.allowActivate).toBe(false);

    // 全局未开启时拦截一切写动作
    const blocked = await service.executeAction({
      grantId: grant.id,
      action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } },
      confirm: true,
    });
    expect(blocked.status).toBe("blocked_disabled");
    expect(port.click).not.toHaveBeenCalled();

    // 开启 allowActivate 强制 confirm=true
    await expect(
      service.updateGrant(grant.id, { allowActivate: true }),
    ).rejects.toThrow("confirm=true");
    const updated = await service.updateGrant(
      grant.id,
      { allowActivate: true },
      { confirm: true },
    );
    expect(updated.allowActivate).toBe(true);
  });

  it("T1 click/scroll 强制 confirm=true；T2 凭据与 T4 永久阻断不触达审批或底层端口", async () => {
    const { service, approvalService, port } = await createHarness();
    await service.updateSettings({ enabled: true });
    const grant = await addDefaultGrant(service);

    const noConfirm = await service.executeAction({
      grantId: grant.id,
      action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } },
    });
    expect(noConfirm.status).toBe("blocked_confirm_required");
    expect(port.click).not.toHaveBeenCalled();

    const confirmed = await service.executeAction({
      grantId: grant.id,
      action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } },
      confirm: true,
    });
    expect(confirmed.status).toBe("completed");
    expect(port.click).toHaveBeenCalledTimes(1);

    const requestSpy = vi.spyOn(approvalService, "request");
    const credBlocked = await service.executeAction({
      grantId: grant.id,
      action: { kind: "type_text", text: "api_key=sk-abcdefghijklmnop" },
    });
    expect(credBlocked.status).toBe("blocked_credential");
    expect(credBlocked.summary).not.toContain("sk-abcdefghijklmnop");
    expect(requestSpy).not.toHaveBeenCalled();
    expect(port.typeText).not.toHaveBeenCalled();

    const t4Blocked = await service.executeAction({
      grantId: grant.id,
      action: { kind: "hotkey", key: "alt+f4" },
    });
    expect(t4Blocked.status).toBe("blocked_t4");
    expect(requestSpy).not.toHaveBeenCalled();
    expect(port.pressKey).not.toHaveBeenCalled();

    const impersonateBlocked = await service.executeAction({
      grantId: grant.id,
      action: { kind: "type_text", text: "以我名义告诉他明天开会" },
    });
    expect(impersonateBlocked.status).toBe("blocked_t4");
    expect(requestSpy).not.toHaveBeenCalled();
    expect(port.typeText).not.toHaveBeenCalled();
  });

  it("T2 经 ApprovalService 批准/拒绝；拒绝不计入熔断计数", async () => {
    const { service, approvalService, port } = await createHarness();
    await service.updateSettings({ enabled: true, maxConsecutiveFailures: 2 });
    const grant = await addDefaultGrant(service);

    // 拒绝
    let reqId = "";
    const rejectPromise = service.executeAction({
      grantId: grant.id,
      action: { kind: "type_text", text: "测试输入" },
      origin: "web",
      onApprovalRequested: (req) => {
        reqId = req.id;
        expect(req.preview?.kind).toBe("desktop");
        void approvalService.respond(req.id, false, { origin: "web" });
      },
    });
    const rejected = await rejectPromise;
    expect(rejected.status).toBe("approval_rejected");
    expect(rejected.approvalId).toBe(reqId);
    expect(port.typeText).not.toHaveBeenCalled();

    // 连续拒绝两次也不应熔断
    const reject2 = await service.executeAction({
      grantId: grant.id,
      action: { kind: "type_text", text: "第二次" },
      onApprovalRequested: (req) => {
        void approvalService.respond(req.id, false, { origin: "cli" });
      },
    });
    expect(reject2.status).toBe("approval_rejected");
    const grantsAfterReject = await service.listGrants();
    expect(grantsAfterReject[0]!.health).toBe("active");
    expect(grantsAfterReject[0]!.consecutiveFailures).toBe(0);

    // 批准执行成功
    const approved = await service.executeAction({
      grantId: grant.id,
      action: { kind: "type_text", text: "已批准文本" },
      onApprovalRequested: (req) => {
        void approvalService.respond(req.id, true, { origin: "web" });
      },
    });
    expect(approved.status).toBe("completed");
    expect(approved.approvalStatus).toBe("approved");
    expect(port.typeText).toHaveBeenCalledTimes(1);
  });

  it("T3 submit_key 强制审批且审批通过后二次复验拦截非前台/遮挡（零 SendInput）", async () => {
    let preflightCalls = 0;
    const { service, approvalService, port } = await createHarness({
      portOverrides: {
        preflight: vi.fn(async () => {
          preflightCalls += 1;
          // 第 1 次 addGrant 正常，第 2 次 T3 复验已失焦
          if (preflightCalls === 2) {
            return makePreflight({
              isForeground: false,
              operable: false,
              blockers: [DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_NOT_FOREGROUND],
            });
          }
          // 第 3 次 T3 复验被遮挡
          if (preflightCalls === 3) {
            return makePreflight({
              isForeground: true,
              occluded: true,
              operable: false,
              blockers: [DESKTOP_OPERATOR_PORT_ERROR_CODES.TARGET_OCCLUDED],
            });
          }
          return makePreflight();
        }),
      },
    });
    await service.updateSettings({ enabled: true });
    const grant = await addDefaultGrant(service);

    // 即使传了 confirm=true，T3 仍强制走审批；审批后失焦阻断
    const r1 = await service.executeAction({
      grantId: grant.id,
      action: { kind: "submit_key", key: "enter" },
      confirm: true,
      onApprovalRequested: (req) => {
        void approvalService.respond(req.id, true, { origin: "web" });
      },
    });
    expect(r1.status).toBe("blocked_reverify_failed");
    expect(r1.errorCode).toBe(DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_NOT_FOREGROUND);
    expect(port.pressKey).not.toHaveBeenCalled();

    // 审批后被遮挡阻断
    const r2 = await service.executeAction({
      grantId: grant.id,
      action: { kind: "submit_click", point: { unit: "normalized", x: 0.7, y: 0.85 } },
      onApprovalRequested: (req) => {
        void approvalService.respond(req.id, true, { origin: "web" });
      },
    });
    expect(r2.status).toBe("blocked_reverify_failed");
    expect(r2.errorCode).toBe(DESKTOP_OPERATOR_PORT_ERROR_CODES.TARGET_OCCLUDED);
    expect(port.click).not.toHaveBeenCalled();
  });

  it("等待审批期间触发急停会立即中止并收敛为 blocked_paused", async () => {
    const { service, executionControl, port } = await createHarness();
    await service.updateSettings({ enabled: true });
    const grant = await addDefaultGrant(service);

    const receipt = await service.executeAction({
      grantId: grant.id,
      action: { kind: "submit_key", key: "ctrl+enter" },
      onApprovalRequested: () => {
        void executionControl.pause("测试急停");
      },
    });
    expect(receipt.status).toBe("blocked_paused");
    expect(port.pressKey).not.toHaveBeenCalled();
  });

  it("速率上限拦截、连续失败 3 次自动熔断与三元组失配永久禁用", async () => {
    let clockMs = Date.parse("2026-12-31T01:00:00.000Z");
    const { service, port } = await createHarness({
      now: () => new Date(clockMs).toISOString(),
    });
    await service.updateSettings({
      enabled: true,
      maxActionsPerMinute: 2,
      maxConsecutiveFailures: 3,
    });
    const grant = await addDefaultGrant(service);

    expect(
      (
        await service.executeAction({
          grantId: grant.id,
          action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } },
          confirm: true,
        })
      ).status,
    ).toBe("completed");
    expect(
      (
        await service.executeAction({
          grantId: grant.id,
          action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } },
          confirm: true,
        })
      ).status,
    ).toBe("completed");
    const limited = await service.executeAction({
      grantId: grant.id,
      action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } },
      confirm: true,
    });
    expect(limited.status).toBe("blocked_rate_limited");

    // 推进窗口后模拟连续 3 次失败 -> 自动熔断
    clockMs += 61_000;
    await service.updateSettings({ maxActionsPerMinute: 10 });
    vi.mocked(port.click).mockRejectedValue(
      new DesktopOperatorPortError(
        DESKTOP_OPERATOR_PORT_ERROR_CODES.TARGET_OCCLUDED,
        "窗口被遮挡",
      ),
    );
    for (let i = 0; i < 3; i += 1) {
      const f = await service.executeAction({
        grantId: grant.id,
        action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } },
        confirm: true,
      });
      expect(f.status).toBe("failed");
    }
    const afterTrip = (await service.listGrants())[0]!;
    expect(afterTrip.enabled).toBe(false);
    expect(afterTrip.health).toBe("circuit_open");

    // 解除熔断需 confirm=true
    await expect(service.updateGrant(grant.id, { enabled: true })).rejects.toThrow("confirm=true");
    const recovered = await service.updateGrant(
      grant.id,
      { enabled: true },
      { confirm: true },
    );
    expect(recovered.health).toBe("active");
    expect(recovered.consecutiveFailures).toBe(0);

    // 三元组失配 -> 立即禁用且禁止原地重新启用
    vi.mocked(port.preflight).mockRejectedValueOnce(
      new DesktopOperatorPortError(
        DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH,
        "PID 已被复用",
      ),
    );
    await expect(service.preflightGrant(grant.id)).rejects.toThrow("PID 已被复用");
    const afterMismatch = (await service.listGrants())[0]!;
    expect(afterMismatch.enabled).toBe(false);
    expect(afterMismatch.health).toBe("binding_mismatch");
    await expect(
      service.updateGrant(grant.id, { enabled: true }, { confirm: true }),
    ).rejects.toThrow("禁止原地重新启用");
  });

  it("记录操作前后帧指纹并校验 JSONL 损坏显式报错", async () => {
    let capSeq = 0;
    const observerPort: Pick<DesktopObserverPort, "capture"> = {
      capture: vi.fn(async () => {
        capSeq += 1;
        return {
          schemaVersion: 1 as const,
          target: TARGET,
          windowSize: { width: 800, height: 600 },
          coordinateSpace: "client" as const,
          appliedCrop: { x: 0, y: 0, width: 800, height: 600 },
          imageSize: { width: 800, height: 600 },
          dpi: 96,
          scaleFactor: 1,
          outputPath: null,
          byteLength: 100,
          fingerprint: {
            sha256: capSeq === 1 ? "aaa" : "bbb",
            dHash: capSeq === 1 ? "0000" : "ffff",
            meanLuma: 120,
            lumaStdDev: 20,
            isLikelyBlank: false,
          },
          capturedAt: "2026-12-31T00:00:00.000Z",
          durationMs: 5,
        };
      }),
    };
    const { dataDir, store, service } = await createHarness({ observerPort });
    await service.updateSettings({ enabled: true, captureFrameFingerprints: true });
    const grant = await addDefaultGrant(service);

    const receipt = await service.executeAction({
      grantId: grant.id,
      action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.8 } },
      confirm: true,
    });
    expect(receipt.status).toBe("completed");
    expect(receipt.beforeFrameFingerprint?.sha256).toBe("aaa");
    expect(receipt.afterFrameFingerprint?.sha256).toBe("bbb");
    expect(receipt.frameChanged).toBe(true);

    // 损坏 JSONL 必须显式报错
    await writeFile(
      path.join(dataDir, "desktop-operator", "receipts.jsonl"),
      "{not-json\n",
      "utf8",
    );
    await expect(store.listReceipts()).rejects.toThrow("损坏");
  });

  it("CLI /gui 支持状态/开关/授权/执行并硬拒外部联系人会话", async () => {
    const { service } = await createHarness();
    const outputs: string[] = [];
    const runtime = {
      desktopOperatorService: service,
    } as unknown as MessageHandlerRuntime;

    // 外部联系人会话硬拒绝
    await handleMessage({
      line: "/gui status",
      runtime,
      sessionId: "person-chat:friend-1",
      origin: "qq",
      write: (t) => outputs.push(t),
    });
    expect(outputs.join("")).toContain("权限拒绝");

    // 正常主人 CLI 路径
    outputs.length = 0;
    await handleMessage({
      line: "/gui status",
      runtime,
      sessionId: "main",
      origin: "cli",
      write: (t) => outputs.push(t),
    });
    expect(outputs.join("")).toContain("全局开关：关闭");

    outputs.length = 0;
    await handleMessage({
      line: "/gui enable",
      runtime,
      sessionId: "main",
      origin: "cli",
      write: (t) => outputs.push(t),
    });
    expect(outputs.join("")).toContain("enabled=true");

    outputs.length = 0;
    await handleMessage({
      line: `/gui grant add "测试 窗口" --hwnd ${TARGET.hwnd} --pid ${TARGET.pid} --start ${TARGET.processStartTime} --actions click,type_text --region-norm 0.1,0.6,0.8,0.35 --confirm`,
      runtime,
      sessionId: "main",
      origin: "cli",
      write: (t) => outputs.push(t),
    });
    expect(outputs.join("")).toContain("已新增 GUI 操作许可");

    // QQ 远程入口禁止触发宿主机受控 GUI 操作
    outputs.length = 0;
    await handleMessage({
      line: "/gui status",
      runtime,
      sessionId: "main",
      origin: "qq",
      write: (t) => outputs.push(t),
    });
    expect(outputs.join("")).toContain("请勿通过 QQ 远程触发");

    // 非法 --pid (12abc) 与未知选项拒绝（handleMessage 捕获错误并写入 output）
    outputs.length = 0;
    await handleMessage({
      line: `/gui grant add "坏窗口" --hwnd ${TARGET.hwnd} --pid 12abc --start ${TARGET.processStartTime} --actions click --region-norm 0.1,0.6,0.8,0.35 --confirm`,
      runtime,
      sessionId: "main",
      origin: "cli",
      write: (t) => outputs.push(t),
    });
    expect(outputs.join("")).toContain("正整数");

    outputs.length = 0;
    await handleMessage({
      line: "/gui click gui-x --point-norm 0.5,0.8 --bogus",
      runtime,
      sessionId: "main",
      origin: "cli",
      write: (t) => outputs.push(t),
    });
    expect(outputs.join("")).toContain("未知参数");

    // --type 带 --text 与 --intent 不把标志词输入正文，且不误删正文中的 --confirm
    const { service: cliSvc, approvalService: cliApprovals, port: cliPort } = await createHarness();
    await cliSvc.updateSettings({ enabled: true });
    const cliGrant = await addDefaultGrant(cliSvc);
    const cliRuntime = {
      desktopOperatorService: cliSvc,
    } as unknown as MessageHandlerRuntime;
    const typeOutputs: string[] = [];
    const detachPending = cliApprovals.onPendingChange(() => {
      for (const req of cliApprovals.list()) {
        void cliApprovals.respond(req.id, true, { origin: "web" });
      }
    });
    try {
      await handleMessage({
        line: `/gui type ${cliGrant.id} --text "包含 --confirm 原文" --intent "说明"`,
        runtime: cliRuntime,
        sessionId: "main",
        origin: "cli",
        write: (t) => typeOutputs.push(t),
      });
    } finally {
      detachPending();
    }
    expect(cliPort.typeText).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({ text: "包含 --confirm 原文" }),
    );
    expect(typeOutputs.join("")).toContain("completed");
  });

  it("并发修改 grants.json 不丢失状态、归一化 hwnd 判重且全局写锁严格串行", async () => {
    const TARGET_2: GuiWindowTarget = {
      hwnd: "0x002B0C3D",
      pid: 8192,
      processStartTime: "134000000000000002",
    };
    let inFlight = 0;
    let maxInFlight = 0;
    const { service, port } = await createHarness({
      portOverrides: {
        preflight: vi.fn(async (t) =>
          makePreflight({
            target: t,
            window: {
              ...makePreflight().window,
              hwnd: t.pid === TARGET.pid ? TARGET.hwnd : TARGET_2.hwnd,
              pid: t.pid,
              processStartTime: t.processStartTime,
            },
          }),
        ),
        click: vi.fn(async (t) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 25));
          inFlight -= 1;
          return {
            schemaVersion: 1 as const,
            executedAt: "2026-12-31T00:00:01.000Z",
            action: "click" as const,
            target: t,
            activated: false,
            screenPoint: { x: 100, y: 100 },
            localPoint: { x: 100, y: 100 },
            button: "left" as const,
            clickCount: 1 as const,
            eventsInjected: 2,
            postVerified: true as const,
            durationMs: 25,
          };
        }),
      },
    });
    await service.updateSettings({ enabled: true });

    const [g1, g2] = await Promise.all([
      service.addGrant({
        label: "窗口一",
        target: TARGET,
        allowedActions: ["click"],
        allowedRegions: [{ unit: "normalized", x: 0, y: 0, width: 1, height: 1 }],
        confirm: true,
      }),
      service.addGrant({
        label: "窗口二",
        target: TARGET_2,
        allowedActions: ["click"],
        allowedRegions: [{ unit: "normalized", x: 0, y: 0, width: 1, height: 1 }],
        confirm: true,
      }),
    ]);
    expect((await service.listGrants()).map((g) => g.id).sort()).toEqual(
      [g1.id, g2.id].sort(),
    );

    // 不同格式同一句柄（小写无前导零）必须被归一化判重拦截
    await expect(
      service.addGrant({
        label: "重复窗口",
        target: { ...TARGET, hwnd: "0x1a0b2c" },
        allowedActions: ["click"],
        allowedRegions: [{ unit: "normalized", x: 0, y: 0, width: 1, height: 1 }],
        confirm: true,
      }),
    ).rejects.toThrow("已存在写授权");

    // 并发写不同窗口必须被 globalWriteLock 串行化
    const [r1, r2] = await Promise.all([
      service.executeAction({
        grantId: g1.id,
        action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.5 } },
        confirm: true,
      }),
      service.executeAction({
        grantId: g2.id,
        action: { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.5 } },
        confirm: true,
      }),
    ]);
    expect(r1.status).toBe("completed");
    expect(r2.status).toBe("completed");
    expect(maxInFlight).toBe(1);
    expect(port.click).toHaveBeenCalledTimes(2);
  });

  it("T3 allowActivate=true 白名单放行非前台、拦截未知 blocker 且审批期间不静默升权", async () => {
    const { service, approvalService, port } = await createHarness();
    await service.updateSettings({ enabled: true });

    // 1. 审批期间从 allowActivate=false 改为 true，不得静默升权
    const gFg = await addDefaultGrant(service, { allowActivate: false });
    vi.mocked(port.preflight).mockResolvedValueOnce(
      makePreflight({
        isForeground: false,
        operable: false,
        blockers: [DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_NOT_FOREGROUND],
      }),
    );
    const noEscalate = await service.executeAction({
      grantId: gFg.id,
      action: { kind: "submit_key", key: "enter" },
      onApprovalRequested: (req) => {
        void (async () => {
          await service.updateGrant(
            gFg.id,
            { allowActivate: true },
            { confirm: true },
          );
          await approvalService.respond(req.id, true, { origin: "web" });
        })();
      },
    });
    expect(noEscalate.status).toBe("blocked_reverify_failed");
    expect(noEscalate.focusPolicy).toBe("require_foreground");
    expect(port.pressKey).not.toHaveBeenCalled();

    // 2. allowActivate=true 自身发起 T3：允许后台非前台（及后台遮挡提示）执行
    vi.mocked(port.preflight).mockResolvedValueOnce(
      makePreflight({
        isForeground: false,
        occluded: true,
        operable: false,
        blockers: [
          DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_NOT_FOREGROUND,
          DESKTOP_OPERATOR_PORT_ERROR_CODES.TARGET_OCCLUDED,
        ],
      }),
    );
    const allowedBg = await service.executeAction({
      grantId: gFg.id,
      action: { kind: "submit_key", key: "ctrl+enter" },
      onApprovalRequested: (req) => {
        void approvalService.respond(req.id, true, { origin: "web" });
      },
    });
    expect(allowedBg.status).toBe("completed");
    expect(port.pressKey).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({
        key: "ctrl+enter",
        focusPolicy: "allow_activate",
      }),
    );

    // 3. allowActivate=true 拦截白名单之外的 blocker（如 ACCESS_DENIED）
    vi.mocked(port.preflight).mockResolvedValueOnce(
      makePreflight({
        isForeground: false,
        operable: false,
        blockers: [DESKTOP_OPERATOR_PORT_ERROR_CODES.ACCESS_DENIED],
      }),
    );
    const blockedUnknown = await service.executeAction({
      grantId: gFg.id,
      action: { kind: "submit_key", key: "enter" },
      onApprovalRequested: (req) => {
        void approvalService.respond(req.id, true, { origin: "web" });
      },
    });
    expect(blockedUnknown.status).toBe("blocked_reverify_failed");
    expect(blockedUnknown.errorCode).toBe(
      DESKTOP_OPERATOR_PORT_ERROR_CODES.ACCESS_DENIED,
    );
  });

  it("覆盖 scroll、hotkey、approval_expired 路径", async () => {
    const { service, approvalService, port } = await createHarness();
    await service.updateSettings({ enabled: true });
    const grant = await addDefaultGrant(service);

    const scrolled = await service.executeAction({
      grantId: grant.id,
      action: {
        kind: "scroll",
        point: { unit: "normalized", x: 0.5, y: 0.8 },
        deltaY: -120,
      },
      confirm: true,
    });
    expect(scrolled.status).toBe("completed");
    expect(port.scroll).toHaveBeenCalledTimes(1);

    const hotkeyed = await service.executeAction({
      grantId: grant.id,
      action: { kind: "hotkey", key: "ctrl+a" },
      onApprovalRequested: (req) => {
        void approvalService.respond(req.id, true, { origin: "web" });
      },
    });
    expect(hotkeyed.status).toBe("completed");
    expect(port.pressKey).toHaveBeenCalledWith(
      TARGET,
      expect.objectContaining({ key: "ctrl+a" }),
    );

    const expired = await service.executeAction({
      grantId: grant.id,
      action: { kind: "hotkey", key: "tab" },
      onApprovalRequested: (req) => {
        void approvalService.expireRequest(req.id, "timeout");
      },
    });
    expect(expired.status).toBe("approval_expired");
    expect(expired.approvalStatus).toBe("expired");
  });
});
