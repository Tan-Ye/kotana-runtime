import { describe, expect, it, vi } from "vitest";
import path from "node:path";
import os from "node:os";
import { DesktopObserverAdapter } from "../../src/adapters/desktop/desktop-observer-adapter.js";
import {
  DESKTOP_OBSERVER_PORT_ERROR_CODES,
  DesktopObserverPortError,
} from "../../src/ports/desktop-observer.js";

describe("DesktopObserverAdapter", () => {
  it("工具缺失时返回 TOOL_NOT_FOUND 且不缓存失败 Promise", async () => {
    const adapter = new DesktopObserverAdapter({
      libPath: path.join(os.tmpdir(), "nonexistent-desktop-observer-index.ts"),
    });
    await expect(adapter.listWindows()).rejects.toMatchObject({
      name: "DesktopObserverPortError",
      code: DESKTOP_OBSERVER_PORT_ERROR_CODES.TOOL_NOT_FOUND,
    });
  });

  it("加载失败后允许重试，成功后缓存单个实例并规范化错误码", async () => {
    let attempts = 0;
    const listWindows = vi.fn(async () => ({
      schemaVersion: 1 as const,
      windows: [],
      total: 0,
      skippedInaccessible: 0,
    }));
    const inspectWindow = vi.fn(async () => {
      throw Object.assign(new Error("mismatch"), {
        code: "WINDOW_BINDING_MISMATCH",
      });
    });

    class FakeTool {
      listWindows = listWindows;
      inspectWindow = inspectWindow;
      capture = vi.fn();
      diff = vi.fn();
      ocrImage = vi.fn();
      ocrWindow = vi.fn();
      uiaTree = vi.fn();
    }

    const adapter = new DesktopObserverAdapter({
      libPath: path.join(os.tmpdir(), "fake-desktop-observer.ts"),
      loadModule: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("transient load failure");
        }
        return { DesktopObserver: FakeTool };
      },
    });

    await expect(adapter.listWindows()).rejects.toMatchObject({
      code: DESKTOP_OBSERVER_PORT_ERROR_CODES.TOOL_LOAD_FAILED,
    });

    const first = await adapter.listWindows();
    const second = await adapter.listWindows();
    expect(first.total).toBe(0);
    expect(second.total).toBe(0);
    expect(attempts).toBe(2);

    await expect(
      adapter.inspectWindow({
        hwnd: "0x10",
        pid: 1,
        processStartTime: "123",
      }),
    ).rejects.toBeInstanceOf(DesktopObserverPortError);
    await expect(
      adapter.inspectWindow({
        hwnd: "0x10",
        pid: 1,
        processStartTime: "123",
      }),
    ).rejects.toMatchObject({
      code: DESKTOP_OBSERVER_PORT_ERROR_CODES.WINDOW_BINDING_MISMATCH,
    });
  });

  it("已取消的 AbortSignal 直接返回 CANCELLED", async () => {
    const adapter = new DesktopObserverAdapter({
      libPath: path.join(os.tmpdir(), "unused.ts"),
    });
    const controller = new AbortController();
    controller.abort();
    await expect(
      adapter.listWindows({ signal: controller.signal }),
    ).rejects.toMatchObject({
      code: DESKTOP_OBSERVER_PORT_ERROR_CODES.CANCELLED,
    });
  });
});
