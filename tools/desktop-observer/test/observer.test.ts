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
import type {
  BackendCaptureRequest,
  BackendDiffRequest,
  BackendOcrImageRequest,
  BackendOcrWindowRequest,
  BackendUiaTreeRequest,
  DesktopBackend,
  WindowInfo,
  WindowTarget,
} from "../src/index.ts";

const TARGET: WindowTarget = {
  hwnd: "0x1234",
  pid: 9001,
  processStartTime: "134000000000000001",
};

const SAMPLE_WINDOW: WindowInfo = {
  hwnd: "0x00001234",
  pid: 9001,
  processStartTime: "134000000000000001",
  processStartTimeIso: "2026-08-20T00:00:00.000Z",
  processName: "SampleApp.exe",
  executablePath: "C:\\Sample\\SampleApp.exe",
  title: "Sample",
  className: "SampleClass",
  state: "normal",
  bounds: { x: 0, y: 0, width: 800, height: 600 },
  clientBounds: { x: 8, y: 32, width: 784, height: 560 },
  dpi: 96,
  scaleFactor: 1,
  isForeground: false,
  isMinimized: false,
  isVisible: true,
  isCloaked: false,
  zOrder: 2,
};

function createRecordingBackend() {
  const calls: {
    capture?: BackendCaptureRequest;
    diff?: BackendDiffRequest;
    ocrImage?: BackendOcrImageRequest;
    ocrWindow?: BackendOcrWindowRequest;
    uiaTree?: BackendUiaTreeRequest;
    target?: WindowTarget;
  } = {};

  const backend: DesktopBackend = {
    async listWindows() {
      return {
        schemaVersion: SCHEMA_VERSION,
        windows: [SAMPLE_WINDOW],
        total: 1,
        skippedInaccessible: 0,
      };
    },
    async inspectWindow(target) {
      calls.target = target;
      return { schemaVersion: SCHEMA_VERSION, window: SAMPLE_WINDOW, capturable: true };
    },
    async capture(request) {
      calls.capture = request;
      return {
        schemaVersion: SCHEMA_VERSION,
        target: request.target,
        windowSize: { width: 800, height: 600 },
        coordinateSpace: request.coordinateSpace,
        appliedCrop: { x: 264, y: 0, width: 536, height: 600 },
        imageSize: { width: 536, height: 600 },
        dpi: 96,
        scaleFactor: 1,
        outputPath: request.outputPath ?? null,
        imageBase64: request.includeBase64 ? "iVBORw0KGgo=" : undefined,
        byteLength: 128,
        fingerprint: {
          sha256: "a".repeat(64),
          dHash: "0123456789abcdef",
          meanLuma: 180.5,
          lumaStdDev: 42.1,
          isLikelyBlank: false,
        },
        capturedAt: "2026-12-31T08:00:00.000Z",
        durationMs: 39,
      };
    },
    async diff(request) {
      calls.diff = request;
      return {
        schemaVersion: SCHEMA_VERSION,
        changed: true,
        exactMatch: false,
        dimensionsMatch: true,
        reason: "both_exceeded",
        beforeSize: { width: 536, height: 600 },
        afterSize: { width: 536, height: 600 },
        changedPixelCount: 1500,
        totalPixelCount: 321600,
        changedPixelRatio: 0.004664,
        meanAbsDiff: 0.012,
        dHashDistance: 4,
        changedBounds: { x: 20, y: 400, width: 300, height: 40 },
        thresholds: {
          pixelDeltaThreshold: request.pixelDeltaThreshold,
          minChangedPixelRatio: request.minChangedPixelRatio,
          minDHashDistance: request.minDHashDistance,
        },
        durationMs: 8,
      };
    },
    async ocrImage(request) {
      calls.ocrImage = request;
      return {
        schemaVersion: SCHEMA_VERSION,
        engine: "winrt-ocr",
        language: request.language,
        scaleFactor: request.scaleFactor,
        imageSize: { width: 536, height: 600 },
        text: "你 好",
        normalizedText: "你 好",
        textSha256: "b".repeat(64),
        lines: [{ text: "你 好", bounds: { x: 10, y: 20, width: 40, height: 18 }, words: [] }],
        durationMs: 45,
      };
    },
    async ocrWindow(request) {
      calls.ocrWindow = request;
      return {
        schemaVersion: SCHEMA_VERSION,
        engine: "winrt-ocr",
        language: request.language,
        scaleFactor: request.scaleFactor,
        imageSize: { width: 536, height: 600 },
        text: "测 试",
        normalizedText: "测 试",
        textSha256: "c".repeat(64),
        lines: [],
        durationMs: 82,
      };
    },
    async uiaTree(request) {
      calls.uiaTree = request;
      return {
        schemaVersion: SCHEMA_VERSION,
        target: request.target,
        root: {
          controlType: "Window",
          name: "Sample",
          automationId: "",
          className: "SampleClass",
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          isEnabled: true,
          isOffscreen: false,
          children: [],
        },
        nodeCount: 1,
        truncated: false,
        maxDepthReached: false,
        durationMs: 12,
      };
    },
  };

  return { backend, calls };
}

describe("desktop-observer 业务编排与错误透传", () => {
  it("规范化 hwnd 并完成 list/inspect/capture/diff/ocr/uiaTree 全链路委托", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-obs-flow-"));
    try {
      const { backend, calls } = createRecordingBackend();
      const obs = new DesktopObserver({ outputDir: tmpDir, backend });

      const listed = await obs.listWindows({ processName: "SampleApp" });
      assert.equal(listed.schemaVersion, 1);
      assert.equal(listed.total, 1);

      const inspected = await obs.inspectWindow(TARGET);
      assert.equal(inspected.capturable, true);
      assert.equal(calls.target?.hwnd, "0x00001234");

      // 自动生成 outputDir 内文件名
      const cap = await obs.capture(TARGET, {
        crop: { unit: "normalized", x: 0.33, y: 0, width: 0.67, height: 1 },
        includeBase64: true,
      });
      assert.equal(cap.schemaVersion, 1);
      assert.ok(cap.outputPath?.startsWith(tmpDir));
      assert.equal(calls.capture?.target.hwnd, "0x00001234");
      assert.equal(cap.imageBase64, "iVBORw0KGgo=");

      // 纯内存模式
      const memObs = new DesktopObserver({ backend });
      const memCap = await memObs.capture(TARGET, { includeBase64: true });
      assert.equal(memCap.outputPath, null);
      assert.ok(memCap.imageBase64);

      const diffRes = await obs.diff(
        path.join(tmpDir, "a.png"),
        path.join(tmpDir, "b.png"),
        { pixelDeltaThreshold: 16 },
      );
      assert.equal(diffRes.changed, true);
      assert.equal(calls.diff?.pixelDeltaThreshold, 16);

      const ocrImg = await obs.ocrImage(path.join(tmpDir, "a.png"));
      assert.equal(ocrImg.engine, "winrt-ocr");
      assert.equal(calls.ocrImage?.language, "zh-Hans-CN");
      assert.equal(calls.ocrImage?.scaleFactor, 2);

      const ocrWin = await obs.ocrWindow(TARGET, { language: "en-US", scaleFactor: 1.5 });
      assert.equal(ocrWin.language, "en-US");
      assert.equal(calls.ocrWindow?.scaleFactor, 1.5);

      const uia = await obs.uiaTree(TARGET, { maxDepth: 3, maxNodes: 80 });
      assert.equal(uia.nodeCount, 1);
      assert.equal(calls.uiaTree?.maxDepth, 3);
      assert.equal(calls.uiaTree?.maxNodes, 80);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("原样透传全部关键安全与状态错误码", async () => {
    const errorCodes = [
      DESKTOP_OBSERVER_ERROR_CODES.WINDOW_NOT_FOUND,
      DESKTOP_OBSERVER_ERROR_CODES.WINDOW_BINDING_MISMATCH,
      DESKTOP_OBSERVER_ERROR_CODES.WINDOW_MINIMIZED,
      DESKTOP_OBSERVER_ERROR_CODES.WINDOW_HIDDEN,
      DESKTOP_OBSERVER_ERROR_CODES.WINDOW_CLOAKED,
      DESKTOP_OBSERVER_ERROR_CODES.ACCESS_DENIED,
      DESKTOP_OBSERVER_ERROR_CODES.OCR_LANGUAGE_UNAVAILABLE,
      DESKTOP_OBSERVER_ERROR_CODES.TIMEOUT,
      DESKTOP_OBSERVER_ERROR_CODES.ABORTED,
    ] as const;

    for (const code of errorCodes) {
      const { backend } = createRecordingBackend();
      backend.inspectWindow = async () => {
        throw new DesktopObserverError(code, `simulated ${code}`);
      };
      const obs = new DesktopObserver({ backend });
      await assert.rejects(
        () => obs.inspectWindow(TARGET),
        (err: unknown) => err instanceof DesktopObserverError && err.code === code,
      );
    }
  });
});
