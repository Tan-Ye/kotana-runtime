import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { DESKTOP_OBSERVER_ERROR_CODES, DesktopObserverError, SCHEMA_VERSION } from "../src/index.ts";
import { runCli } from "../src/main.ts";
import type { DesktopBackend } from "../src/index.ts";

const TOOL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY_FILE = path.join(TOOL_ROOT, "src", "main.ts");

function createMockBackend(): DesktopBackend {
  return {
    async listWindows() {
      return { schemaVersion: SCHEMA_VERSION, windows: [], total: 0, skippedInaccessible: 0 };
    },
    async inspectWindow(target) {
      if (target.processStartTime === "999") {
        throw new DesktopObserverError(
          DESKTOP_OBSERVER_ERROR_CODES.WINDOW_BINDING_MISMATCH,
          "mismatch",
        );
      }
      return {
        schemaVersion: SCHEMA_VERSION,
        window: {
          hwnd: target.hwnd,
          pid: target.pid,
          processStartTime: target.processStartTime,
          processStartTimeIso: "2026-08-20T00:00:00.000Z",
          processName: "Mock.exe",
          executablePath: "C:\\Mock.exe",
          title: "Mock",
          className: "MockClass",
          state: "normal",
          bounds: { x: 0, y: 0, width: 100, height: 100 },
          clientBounds: { x: 0, y: 0, width: 100, height: 100 },
          dpi: 96,
          scaleFactor: 1,
          isForeground: false,
          isMinimized: false,
          isVisible: true,
          isCloaked: false,
          zOrder: 0,
        },
        capturable: true,
      };
    },
    async capture(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        target: req.target,
        windowSize: { width: 100, height: 100 },
        coordinateSpace: req.coordinateSpace,
        appliedCrop: { x: 33, y: 0, width: 67, height: 100 },
        imageSize: { width: 67, height: 100 },
        dpi: 96,
        scaleFactor: 1,
        outputPath: req.outputPath ?? null,
        imageBase64: req.includeBase64 ? "AA==" : undefined,
        byteLength: 1,
        fingerprint: {
          sha256: "0".repeat(64),
          dHash: "0000000000000000",
          meanLuma: 0,
          lumaStdDev: 0,
          isLikelyBlank: true,
        },
        capturedAt: "2026-12-31T08:00:00.000Z",
        durationMs: 1,
      };
    },
    async diff(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        changed: false,
        exactMatch: true,
        dimensionsMatch: true,
        reason: "exact_match",
        beforeSize: { width: 10, height: 10 },
        afterSize: { width: 10, height: 10 },
        changedPixelCount: 0,
        totalPixelCount: 100,
        changedPixelRatio: 0,
        meanAbsDiff: 0,
        dHashDistance: 0,
        changedBounds: null,
        thresholds: {
          pixelDeltaThreshold: req.pixelDeltaThreshold,
          minChangedPixelRatio: req.minChangedPixelRatio,
          minDHashDistance: req.minDHashDistance,
        },
        durationMs: 1,
      };
    },
    async ocrImage(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        engine: "winrt-ocr",
        language: req.language,
        scaleFactor: req.scaleFactor,
        imageSize: { width: 10, height: 10 },
        text: "ok",
        normalizedText: "ok",
        textSha256: "1".repeat(64),
        lines: [],
        durationMs: 1,
      };
    },
    async ocrWindow(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        engine: "winrt-ocr",
        language: req.language,
        scaleFactor: req.scaleFactor,
        imageSize: { width: 10, height: 10 },
        text: "win",
        normalizedText: "win",
        textSha256: "2".repeat(64),
        lines: [],
        durationMs: 1,
      };
    },
    async uiaTree(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        target: req.target,
        root: {
          controlType: "Window",
          name: "Mock",
          automationId: "",
          className: "MockClass",
          bounds: { x: 0, y: 0, width: 10, height: 10 },
          isEnabled: true,
          isOffscreen: false,
          children: [],
        },
        nodeCount: 1,
        truncated: false,
        maxDepthReached: false,
        durationMs: 1,
      };
    },
  };
}

async function execCli(argv: readonly string[], backend = createMockBackend()) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(argv, {
    stdout: (s) => { stdout += s; },
    stderr: (s) => { stderr += s; },
    backend,
  });
  return { code, stdout, stderr };
}

describe("desktop-observer CLI 契约", () => {
  it("支持全部 6 个子命令并输出含 schemaVersion: 1 的严格 JSON", async () => {
    const baseTarget = ["--hwnd", "0x20", "--pid", "123", "--process-start-time", "134000000000000000"];

    const listRes = await execCli(["list-windows", "--exclude-minimized"]);
    assert.equal(listRes.code, 0);
    assert.equal(JSON.parse(listRes.stdout).schemaVersion, 1);

    const inspectRes = await execCli(["inspect-window", ...baseTarget]);
    assert.equal(inspectRes.code, 0);
    assert.equal(JSON.parse(inspectRes.stdout).capturable, true);

    const capRes = await execCli([
      "capture",
      ...baseTarget,
      "--crop-norm",
      "0.33,0,0.67,1",
      "--include-base64",
    ]);
    assert.equal(capRes.code, 0);
    assert.equal(JSON.parse(capRes.stdout).imageBase64, "AA==");

    const diffRes = await execCli([
      "diff",
      "--before",
      path.join(os.tmpdir(), "a.png"),
      "--after",
      path.join(os.tmpdir(), "b.png"),
    ]);
    assert.equal(diffRes.code, 0);
    assert.equal(JSON.parse(diffRes.stdout).exactMatch, true);

    const ocrImgRes = await execCli(["ocr", "--image", path.join(os.tmpdir(), "a.png")]);
    assert.equal(ocrImgRes.code, 0);
    assert.equal(JSON.parse(ocrImgRes.stdout).text, "ok");

    const ocrWinRes = await execCli(["ocr", ...baseTarget]);
    assert.equal(ocrWinRes.code, 0);
    assert.equal(JSON.parse(ocrWinRes.stdout).text, "win");

    const uiaRes = await execCli(["uia-tree", ...baseTarget, "--max-depth", "2", "--max-nodes", "50"]);
    assert.equal(uiaRes.code, 0);
    assert.equal(JSON.parse(uiaRes.stdout).nodeCount, 1);
  });

  it("参数缺失或越界返回退出码 2，窗口绑定不匹配返回退出码 1", async () => {
    const missingTarget = await execCli(["inspect-window", "--hwnd", "0x20"]);
    assert.equal(missingTarget.code, 2);
    assert.equal(JSON.parse(missingTarget.stderr).error.code, "INVALID_TARGET");

    const badCmd = await execCli(["fullscreen-capture"]);
    assert.equal(badCmd.code, 2);
    assert.equal(JSON.parse(badCmd.stderr).error.code, "INVALID_CONFIG");

    const conflictOcr = await execCli([
      "ocr",
      "--image",
      path.join(os.tmpdir(), "a.png"),
      "--hwnd",
      "0x20",
    ]);
    assert.equal(conflictOcr.code, 2);
    assert.equal(JSON.parse(conflictOcr.stderr).error.code, "INVALID_CONFIG");

    const mismatch = await execCli([
      "inspect-window",
      "--hwnd",
      "0x20",
      "--pid",
      "123",
      "--process-start-time",
      "999",
    ]);
    assert.equal(mismatch.code, 1);
    assert.equal(JSON.parse(mismatch.stderr).error.code, "WINDOW_BINDING_MISMATCH");
  });

  it("支持在任意工作目录下作为独立子进程运行 --help 与错误路径", () => {
    const help = spawnSync(process.execPath, [ENTRY_FILE, "--help"], {
      cwd: os.tmpdir(),
      encoding: "utf8",
    });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /desktop-observer/);

    const bad = spawnSync(process.execPath, [ENTRY_FILE, "capture", "--hwnd", "0x10"], {
      cwd: os.tmpdir(),
      encoding: "utf8",
    });
    assert.equal(bad.status, 2);
    assert.equal(JSON.parse(bad.stderr).error.code, "INVALID_TARGET");
  });
});
