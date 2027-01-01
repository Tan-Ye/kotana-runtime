import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DESKTOP_OPERATOR_ERROR_CODES, DesktopOperatorError } from "../src/errors.ts";
import { runCli } from "../src/main.ts";
import { SCHEMA_VERSION } from "../src/types.ts";
import type { DesktopOperatorBackend } from "../src/types.ts";

function makeBackend(): DesktopOperatorBackend {
  return {
    async preflight(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        checkedAt: "2026-12-31T12:00:00.000Z",
        target: req.target,
        window: {
          hwnd: req.target.hwnd,
          pid: req.target.pid,
          processStartTime: req.target.processStartTime,
          processName: "test.exe",
          title: "SafeTest",
          className: "TestClass",
          state: "normal",
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          clientBounds: { x: 0, y: 30, width: 800, height: 570 },
          dpi: 96,
          scaleFactor: 1,
          isForeground: false,
          isMinimized: false,
          isVisible: true,
          isCloaked: false,
        },
        operable: false,
        blockers: [DESKTOP_OPERATOR_ERROR_CODES.WINDOW_NOT_FOREGROUND],
        isForeground: false,
      };
    },
    async click(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        executedAt: "2026-12-31T12:00:00.000Z",
        action: "click",
        target: req.target,
        activated: false,
        screenPoint: { x: 400, y: 500 },
        localPoint: { x: 400, y: 470 },
        button: req.button,
        clickCount: req.clickCount,
        eventsInjected: 3,
        postVerified: true,
        durationMs: 3,
      };
    },
    async scroll(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        executedAt: "2026-12-31T12:00:00.000Z",
        action: "scroll",
        target: req.target,
        activated: false,
        screenPoint: { x: 400, y: 500 },
        localPoint: { x: 400, y: 470 },
        deltaX: req.deltaX,
        deltaY: req.deltaY,
        eventsInjected: 2,
        postVerified: true,
        durationMs: 3,
      };
    },
    async typeText(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        executedAt: "2026-12-31T12:00:00.000Z",
        action: "type_text",
        target: req.target,
        activated: false,
        charCount: Array.from(req.text).length,
        utf16UnitCount: req.text.length,
        eventsInjected: req.text.length * 2,
        postVerified: true,
        durationMs: 4,
      };
    },
    async pressKey(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        executedAt: "2026-12-31T12:00:00.000Z",
        action: "press_key",
        target: req.target,
        activated: false,
        key: req.key,
        eventsInjected: 2,
        postVerified: true,
        durationMs: 2,
      };
    },
    async restoreForeground(req) {
      return {
        schemaVersion: SCHEMA_VERSION,
        executedAt: "2026-12-31T12:00:00.000Z",
        action: "restore_foreground",
        hwnd: req.hwnd,
        restored: true,
        alreadyForeground: false,
        durationMs: 2,
      };
    },
  };
}

async function exec(argv: string[], backend?: DesktopOperatorBackend) {
  let out = "";
  let err = "";
  const code = await runCli(argv, {
    stdout: (chunk) => { out += chunk; },
    stderr: (chunk) => { err += chunk; },
    backend: backend ?? makeBackend(),
  });
  return { code, out, err };
}

test("CLI --help 返回 0", async () => {
  const res = await exec(["--help"]);
  assert.equal(res.code, 0);
  assert.match(res.out, /desktop-operator/u);
  assert.equal(res.err, "");
});

test("CLI 支持全部 5 个子命令并输出 schemaVersion=1 JSON", async () => {
  const baseTarget = ["--hwnd", "0x100", "--pid", "123", "--process-start-time", "133500000000000000"];

  const pre = await exec(["preflight", ...baseTarget]);
  assert.equal(pre.code, 0);
  assert.equal(JSON.parse(pre.out).schemaVersion, 1);

  const click = await exec([
    "click",
    ...baseTarget,
    "--point-norm",
    "0.5,0.85",
    "--allow-region-norm",
    "0.33,0.75,0.6,0.2",
    "--allow-region-px",
    "10,10,200,200",
  ]);
  assert.equal(click.code, 0);
  assert.equal(JSON.parse(click.out).action, "click");

  const scroll = await exec([
    "scroll",
    ...baseTarget,
    "--point-px",
    "100,100",
    "--allow-region-px",
    "0,0,500,500",
    "--delta-y",
    "-120",
  ]);
  assert.equal(scroll.code, 0);
  assert.equal(JSON.parse(scroll.out).deltaY, -120);

  const type = await exec(["type-text", ...baseTarget, "--text", "你好"]);
  assert.equal(type.code, 0);
  assert.equal(JSON.parse(type.out).charCount, 2);

  const key = await exec(["press-key", ...baseTarget, "--key", "enter"]);
  assert.equal(key.code, 0);
  assert.equal(JSON.parse(key.out).key, "enter");

  const restore = await exec(["restore-foreground", "--hwnd", "0xabcd"]);
  assert.equal(restore.code, 0);
  assert.equal(JSON.parse(restore.out).action, "restore_foreground");
  assert.equal(JSON.parse(restore.out).hwnd, "0x0000ABCD");
});

test("CLI 参数/校验错误返回退出码 2", async () => {
  const badSub = await exec(["unknown"]);
  assert.equal(badSub.code, 2);
  assert.equal(JSON.parse(badSub.err).error.code, DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG);

  const missingRegion = await exec([
    "click",
    "--hwnd", "0x100",
    "--pid", "123",
    "--process-start-time", "1",
    "--point-norm", "0.5,0.5",
  ]);
  assert.equal(missingRegion.code, 2);
  assert.equal(JSON.parse(missingRegion.err).error.code, DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION);

  const badKey = await exec([
    "press-key",
    "--hwnd", "0x100",
    "--pid", "123",
    "--process-start-time", "1",
    "--key", "alt+f4",
  ]);
  assert.equal(badKey.code, 2);
  assert.equal(JSON.parse(badKey.err).error.code, DESKTOP_OPERATOR_ERROR_CODES.DISALLOWED_KEY);

  const emptyPoint = await exec([
    "click",
    "--hwnd", "0x100",
    "--pid", "123",
    "--process-start-time", "1",
    "--point-norm", ",",
    "--allow-region-norm", "0,0,1,1",
  ]);
  assert.equal(emptyPoint.code, 2);
  assert.equal(JSON.parse(emptyPoint.err).error.code, DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT);

  const emptyRegion = await exec([
    "click",
    "--hwnd", "0x100",
    "--pid", "123",
    "--process-start-time", "1",
    "--point-norm", "0.5,0.5",
    "--allow-region-norm", ",0,1,1",
  ]);
  assert.equal(emptyRegion.code, 2);
  assert.equal(JSON.parse(emptyRegion.err).error.code, DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION);
});

test("支持在任意工作目录下作为独立子进程运行 --help 与错误路径", () => {
  const entryPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "main.ts");
  const cwd = os.tmpdir();

  const helpRes = spawnSync(process.execPath, [entryPath, "--help"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /desktop-operator/u);
  assert.equal(helpRes.stderr, "");

  const errRes = spawnSync(process.execPath, [entryPath, "click", "--hwnd", "0x1"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(errRes.status, 2);
  assert.equal(JSON.parse(errRes.stderr).error.code, DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT);
});

test("CLI 运行时/安全阻断错误返回退出码 1", async () => {
  const failing: DesktopOperatorBackend = {
    ...makeBackend(),
    async click() {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.TARGET_OCCLUDED,
        "目标坐标被其他窗口遮挡",
      );
    },
  };
  const res = await exec(
    [
      "click",
      "--hwnd", "0x100",
      "--pid", "123",
      "--process-start-time", "1",
      "--point-norm", "0.5,0.5",
      "--allow-region-norm", "0,0,1,1",
    ],
    failing,
  );
  assert.equal(res.code, 1);
  assert.equal(JSON.parse(res.err).error.code, DESKTOP_OPERATOR_ERROR_CODES.TARGET_OCCLUDED);
});
