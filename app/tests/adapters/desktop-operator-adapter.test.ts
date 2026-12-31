import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { DesktopOperatorAdapter } from "../../src/adapters/desktop/desktop-operator-adapter.js";
import {
  DESKTOP_OPERATOR_PORT_ERROR_CODES,
  DesktopOperatorPortError,
} from "../../src/ports/desktop-operator.js";

const TARGET = {
  hwnd: "0x001A0B2C",
  pid: 4096,
  processStartTime: "134000000000000001",
};

describe("DesktopOperatorAdapter", () => {
  it("构造零 I/O 并在首次调用时延迟加载，失败不缓存以便重试", async () => {
    let attempts = 0;
    const preflight = vi.fn(async () => ({
      schemaVersion: 1 as const,
      checkedAt: "2026-12-31T00:00:00.000Z",
      target: TARGET,
      window: {
        hwnd: TARGET.hwnd,
        pid: TARGET.pid,
        processStartTime: TARGET.processStartTime,
        processName: "QQ.exe",
        title: "QQ",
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
    }));

    const adapter = new DesktopOperatorAdapter({
      libPath: "virtual://desktop-operator",
      loadModule: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("首次加载失败");
        }
        return {
          DesktopOperator: class FakeDesktopOperator {
            preflight = preflight;
            click = vi.fn();
            scroll = vi.fn();
            typeText = vi.fn();
            pressKey = vi.fn();
          },
        };
      },
    });

    await expect(adapter.preflight(TARGET)).rejects.toMatchObject({
      code: DESKTOP_OPERATOR_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
    });
    expect(attempts).toBe(1);

    const res = await adapter.preflight(TARGET);
    expect(res.operable).toBe(true);
    expect(attempts).toBe(2);

    // 第三次复用已缓存实例
    await adapter.preflight(TARGET);
    expect(attempts).toBe(2);
    expect(preflight).toHaveBeenCalledTimes(2);
  });

  it("保留工具抛出的稳定错误码并支持 AbortSignal 取消", async () => {
    const adapter = new DesktopOperatorAdapter({
      libPath: "virtual://desktop-operator",
      loadModule: async () => ({
        DesktopOperator: class FakeDesktopOperator {
          preflight = vi.fn(async () => {
            throw Object.assign(new Error("三元组失配"), {
              code: "WINDOW_BINDING_MISMATCH",
              details: { expectedPid: 4096 },
            });
          });
          click = vi.fn();
          scroll = vi.fn();
          typeText = vi.fn();
          pressKey = vi.fn();
        },
      }),
    });

    const controller = new AbortController();
    controller.abort();
    await expect(
      adapter.preflight(TARGET, { signal: controller.signal }),
    ).rejects.toMatchObject({
      code: DESKTOP_OPERATOR_PORT_ERROR_CODES.CANCELLED,
    });

    try {
      await adapter.preflight(TARGET);
      expect.unreachable("应当抛出错误");
    } catch (error) {
      expect(error).toBeInstanceOf(DesktopOperatorPortError);
      expect((error as DesktopOperatorPortError).code).toBe(
        DESKTOP_OPERATOR_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH,
      );
      expect((error as DesktopOperatorPortError).details).toEqual({
        expectedPid: 4096,
      });
    }
  });

  it("透传 helperPath/timeoutMs/maxTextLength/backend 给 DesktopOperator", async () => {
    const received: Record<string, unknown>[] = [];
    const fakeBackend = { tag: "stub" };
    const adapter = new DesktopOperatorAdapter({
      libPath: "virtual://desktop-operator",
      helperPath: "C:\\tools\\desktop-operator-helper.exe",
      timeoutMs: 5000,
      maxTextLength: 200,
      backend: fakeBackend,
      loadModule: async () => ({
        DesktopOperator: class FakeDesktopOperator {
          constructor(opts: Record<string, unknown>) {
            received.push(opts);
          }
          preflight = vi.fn(async () => ({
            schemaVersion: 1 as const,
            checkedAt: "2026-12-31T00:00:00.000Z",
            target: TARGET,
            window: {
              hwnd: TARGET.hwnd,
              pid: TARGET.pid,
              processStartTime: TARGET.processStartTime,
              processName: "QQ.exe",
              title: "QQ",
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
          }));
          click = vi.fn();
          scroll = vi.fn();
          typeText = vi.fn();
          pressKey = vi.fn();
        },
      }),
    });

    await adapter.preflight(TARGET);
    expect(received[0]).toMatchObject({
      timeoutMs: 5000,
      maxTextLength: 200,
      backend: fakeBackend,
    });
    expect(String(received[0]!["helperPath"])).toContain("desktop-operator-helper.exe");
  });

  it("真实动态加载 tools/desktop-operator/src/index.ts（注入桩 backend，零 SendInput）", async () => {
    const libPath = fileURLToPath(
      new URL("../../../tools/desktop-operator/src/index.ts", import.meta.url),
    );
    const stubBackend = {
      preflight: vi.fn(async () => ({
        schemaVersion: 1 as const,
        checkedAt: "2026-12-31T00:00:00.000Z",
        target: TARGET,
        window: {
          hwnd: TARGET.hwnd,
          pid: TARGET.pid,
          processStartTime: TARGET.processStartTime,
          processName: "QQ.exe",
          title: "QQ",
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
      })),
      click: vi.fn(),
      scroll: vi.fn(),
      typeText: vi.fn(async (_req: { text: string }) => ({
        schemaVersion: 1 as const,
        executedAt: "2026-12-31T00:00:01.000Z",
        action: "type_text" as const,
        target: TARGET,
        activated: false,
        charCount: 600,
        utf16UnitCount: 600,
        eventsInjected: 1200,
        postVerified: true as const,
        durationMs: 5,
      })),
      pressKey: vi.fn(),
    };

    const adapter = new DesktopOperatorAdapter({
      libPath,
      maxTextLength: 2000,
      backend: stubBackend,
    });

    const pre = await adapter.preflight(TARGET);
    expect(pre.operable).toBe(true);
    expect(stubBackend.preflight).toHaveBeenCalledTimes(1);

    // 验证 maxTextLength: 2000 已透传，600 字可通过工具校验
    const typed = await adapter.typeText(TARGET, { text: "a".repeat(600) });
    expect(typed.charCount).toBe(600);
    expect(stubBackend.typeText).toHaveBeenCalledTimes(1);
  });
});
