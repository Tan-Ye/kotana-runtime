import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DESKTOP_OBSERVER_ERROR_CODES,
  DesktopObserver,
  DesktopObserverError,
  SCHEMA_VERSION,
} from "../src/index.ts";
import type { DesktopBackend, WindowTarget } from "../src/index.ts";

function createStubBackend(): DesktopBackend {
  return {
    async listWindows() {
      return { schemaVersion: SCHEMA_VERSION, windows: [], total: 0, skippedInaccessible: 0 };
    },
    async inspectWindow(target) {
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.WINDOW_NOT_FOUND,
        `missing ${target.hwnd}`,
      );
    },
    async capture() {
      throw new DesktopObserverError(DESKTOP_OBSERVER_ERROR_CODES.CAPTURE_FAILED, "stub");
    },
    async diff() {
      throw new DesktopObserverError(DESKTOP_OBSERVER_ERROR_CODES.IMAGE_READ_FAILED, "stub");
    },
    async ocrImage() {
      throw new DesktopObserverError(DESKTOP_OBSERVER_ERROR_CODES.OCR_FAILED, "stub");
    },
    async ocrWindow() {
      throw new DesktopObserverError(DESKTOP_OBSERVER_ERROR_CODES.OCR_FAILED, "stub");
    },
    async uiaTree() {
      throw new DesktopObserverError(DESKTOP_OBSERVER_ERROR_CODES.UIA_FAILED, "stub");
    },
  };
}

const VALID_TARGET: WindowTarget = {
  hwnd: "0x1a0b2c",
  pid: 4242,
  processStartTime: "134000000000000000",
};

describe("desktop-observer 零副作用与构造校验", () => {
  it("库入口导入不会读写文件或产生副作用，且仅导出约定符号", async () => {
    const mod = await import("../src/index.ts");
    const keys = Object.keys(mod).sort();
    assert.deepEqual(keys, [
      "DESKTOP_OBSERVER_ERROR_CODES",
      "DesktopObserver",
      "DesktopObserverError",
      "SCHEMA_VERSION",
    ]);
    assert.equal(mod.SCHEMA_VERSION, 1);
  });

  it("构造期拒绝相对路径 outputDir/helperPath 与非法 timeoutMs，且不创建目录", () => {
    const missingDir = path.join(os.tmpdir(), `desktop-obs-nonexist-${Date.now()}`);
    // 构造合法绝对路径时也不能提前建目录
    const obs = new DesktopObserver({ outputDir: missingDir, backend: createStubBackend() });
    assert.ok(obs instanceof DesktopObserver);
    assert.equal(fs.existsSync(missingDir), false);

    assert.throws(
      () => new DesktopObserver({ outputDir: "relative/dir" }),
      (err: unknown) =>
        err instanceof DesktopObserverError &&
        err.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
    );
    assert.throws(
      () => new DesktopObserver({ helperPath: "./helper.exe" }),
      (err: unknown) =>
        err instanceof DesktopObserverError &&
        err.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
    );
    assert.throws(
      () => new DesktopObserver({ timeoutMs: 0 }),
      (err: unknown) =>
        err instanceof DesktopObserverError &&
        err.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
    );
    assert.throws(
      () => new DesktopObserver({ timeoutMs: 120_000 }),
      (err: unknown) =>
        err instanceof DesktopObserverError &&
        err.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
    );
    assert.throws(
      () => new DesktopObserver({ backend: {} as DesktopBackend }),
      (err: unknown) =>
        err instanceof DesktopObserverError &&
        err.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
    );
  });

  it("严格校验强绑定 WindowTarget（防多实例串号）", async () => {
    const obs = new DesktopObserver({ backend: createStubBackend() });

    for (const bad of [
      { hwnd: "", pid: 10, processStartTime: "123" },
      { hwnd: "0x0", pid: 10, processStartTime: "123" },
      { hwnd: "0xZZ", pid: 10, processStartTime: "123" },
      { hwnd: "0x10", pid: 0, processStartTime: "123" },
      { hwnd: "0x10", pid: 1.5, processStartTime: "123" },
      { hwnd: "0x10", pid: 10, processStartTime: "" },
      { hwnd: "0x10", pid: 10, processStartTime: "0" },
      { hwnd: "0x10", pid: 10, processStartTime: "abc" },
    ]) {
      await assert.rejects(
        () => obs.inspectWindow(bad),
        (err: unknown) =>
          err instanceof DesktopObserverError &&
          err.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_TARGET,
      );
    }
  });

  it("严格校验裁剪矩形与输出目录防穿越边界", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-obs-sandbox-"));
    try {
      const obs = new DesktopObserver({ outputDir: tmpRoot, backend: createStubBackend() });

      // 归一化裁剪越界
      await assert.rejects(
        () =>
          obs.capture(VALID_TARGET, {
            crop: { unit: "normalized", x: 0.6, y: 0, width: 0.5, height: 1 },
          }),
        (err: unknown) =>
          err instanceof DesktopObserverError &&
          err.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT,
      );

      // 像素裁剪非法负值/小数
      await assert.rejects(
        () =>
          obs.capture(VALID_TARGET, {
            crop: { unit: "pixels", x: -1, y: 0, width: 10, height: 10 },
          }),
        (err: unknown) =>
          err instanceof DesktopObserverError &&
          err.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT,
      );
      await assert.rejects(
        () =>
          obs.capture(VALID_TARGET, {
            crop: { unit: "pixels", x: 0, y: 0, width: 10.5, height: 10 },
          }),
        (err: unknown) =>
          err instanceof DesktopObserverError &&
          err.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT,
      );

      // outputPath 逃逸 outputDir
      const outside = path.join(path.dirname(tmpRoot), "escape.png");
      await assert.rejects(
        () => obs.capture(VALID_TARGET, { outputPath: outside }),
        (err: unknown) =>
          err instanceof DesktopObserverError &&
          err.code === DESKTOP_OBSERVER_ERROR_CODES.PATH_OUTSIDE_OUTPUT_DIR,
      );
      const traversal = path.join(tmpRoot, "..", "escape2.png");
      await assert.rejects(
        () => obs.capture(VALID_TARGET, { outputPath: traversal }),
        (err: unknown) =>
          err instanceof DesktopObserverError &&
          err.code === DESKTOP_OBSERVER_ERROR_CODES.PATH_OUTSIDE_OUTPUT_DIR,
      );

      // 既无 outputDir/outputPath 又未设置 includeBase64 时报错
      const noOutObs = new DesktopObserver({ backend: createStubBackend() });
      await assert.rejects(
        () => noOutObs.capture(VALID_TARGET),
        (err: unknown) =>
          err instanceof DesktopObserverError &&
          err.code === DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
