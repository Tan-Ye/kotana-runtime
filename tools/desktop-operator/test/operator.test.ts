import assert from "node:assert/strict";
import test from "node:test";
import {
  ALLOWED_KEYS,
  DESKTOP_OPERATOR_ERROR_CODES,
  DesktopOperator,
  DesktopOperatorError,
  SCHEMA_VERSION,
} from "../src/index.ts";
import type {
  BackendCallControl,
  BackendClickRequest,
  BackendPreflightRequest,
  BackendPressKeyRequest,
  BackendRestoreForegroundRequest,
  BackendScrollRequest,
  BackendTypeTextRequest,
  DesktopOperatorBackend,
  WindowTarget,
} from "../src/index.ts";

const TARGET: WindowTarget = {
  hwnd: "0x1234",
  pid: 4321,
  processStartTime: "133500000000000000",
};

const REGION = [{ unit: "normalized" as const, x: 0.33, y: 0.75, width: 0.65, height: 0.2 }];

interface MockRecorder {
  preflightReq?: BackendPreflightRequest;
  clickReq?: BackendClickRequest;
  scrollReq?: BackendScrollRequest;
  typeTextReq?: BackendTypeTextRequest;
  pressKeyReq?: BackendPressKeyRequest;
  restoreFgReq?: BackendRestoreForegroundRequest;
  lastControl?: BackendCallControl;
}

function createMockBackend(rec: MockRecorder): DesktopOperatorBackend {
  return {
    async preflight(req, control) {
      rec.preflightReq = req;
      rec.lastControl = control;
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
          isForeground: true,
          isMinimized: false,
          isVisible: true,
          isCloaked: false,
        },
        operable: true,
        blockers: [],
        isForeground: true,
      };
    },
    async click(req, control) {
      rec.clickReq = req;
      rec.lastControl = control;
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
        durationMs: 5,
      };
    },
    async scroll(req, control) {
      rec.scrollReq = req;
      rec.lastControl = control;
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
        durationMs: 4,
      };
    },
    async typeText(req, control) {
      rec.typeTextReq = req;
      rec.lastControl = control;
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
        durationMs: 8,
      };
    },
    async pressKey(req, control) {
      rec.pressKeyReq = req;
      rec.lastControl = control;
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
    async restoreForeground(req, control) {
      rec.restoreFgReq = req;
      rec.lastControl = control;
      return {
        schemaVersion: SCHEMA_VERSION,
        executedAt: "2026-12-31T12:00:00.000Z",
        action: "restore_foreground",
        hwnd: req.hwnd,
        restored: true,
        alreadyForeground: false,
        durationMs: 3,
      };
    },
  };
}

test("库入口零副作用导出且构造校验不依赖环境变量", () => {
  assert.equal(SCHEMA_VERSION, 1);
  assert.ok(ALLOWED_KEYS.includes("enter"));
  assert.ok(ALLOWED_KEYS.includes("ctrl+enter"));
  assert.throws(
    () => new DesktopOperator({ helperPath: "relative/path.exe" }),
    (err: unknown) =>
      err instanceof DesktopOperatorError && err.code === DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
  );
  assert.throws(
    () => new DesktopOperator({ backend: {} as DesktopOperatorBackend }),
    (err: unknown) =>
      err instanceof DesktopOperatorError && err.code === DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
  );
});

test("DesktopOperator 5 个原子方法规范化目标并传递安全默认值", async () => {
  const rec: MockRecorder = {};
  const operator = new DesktopOperator({ backend: createMockBackend(rec), timeoutMs: 5_000 });

  const pre = await operator.preflight(TARGET, {
    point: { unit: "normalized", x: 0.5, y: 0.85 },
    allowedRegions: REGION,
  });
  assert.equal(pre.schemaVersion, 1);
  assert.equal(pre.operable, true);
  assert.equal(rec.preflightReq?.target.hwnd, "0x00001234");
  assert.equal(rec.preflightReq?.coordinateSpace, "client");
  assert.equal(rec.lastControl?.timeoutMs, 5_000);

  const clickRes = await operator.click(TARGET, {
    point: { unit: "normalized", x: 0.5, y: 0.85 },
    allowedRegions: REGION,
  });
  assert.equal(clickRes.action, "click");
  assert.equal(clickRes.postVerified, true);
  assert.equal(rec.clickReq?.button, "left");
  assert.equal(rec.clickReq?.clickCount, 1);
  assert.equal(rec.clickReq?.focusPolicy, "require_foreground");

  const scrollRes = await operator.scroll(TARGET, {
    point: { unit: "normalized", x: 0.5, y: 0.85 },
    allowedRegions: REGION,
    deltaY: -240,
  });
  assert.equal(scrollRes.deltaY, -240);
  assert.equal(rec.scrollReq?.deltaX, 0);

  const typeRes = await operator.typeText(TARGET, { text: "测试输入" });
  assert.equal(typeRes.charCount, 4);
  assert.equal(rec.typeTextReq?.focusPolicy, "require_foreground");

  const keyRes = await operator.pressKey(TARGET, { key: "ctrl+enter" });
  assert.equal(keyRes.key, "ctrl+enter");
  assert.equal(rec.pressKeyReq?.focusPolicy, "require_foreground");
});

test("DesktopOperator 拒绝无边界点击、换行输入和黑名单按键且不调用后端", async () => {
  const rec: MockRecorder = {};
  const operator = new DesktopOperator({ backend: createMockBackend(rec) });

  await assert.rejects(
    () =>
      operator.click(TARGET, {
        point: { unit: "normalized", x: 0.5, y: 0.5 },
        allowedRegions: [],
      }),
    (err: unknown) =>
      err instanceof DesktopOperatorError && err.code === DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
  );
  assert.equal(rec.clickReq, undefined);

  await assert.rejects(
    () => operator.typeText(TARGET, { text: "第一行\n第二行" }),
    (err: unknown) =>
      err instanceof DesktopOperatorError && err.code === DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
  );
  assert.equal(rec.typeTextReq, undefined);

  await assert.rejects(
    () => operator.pressKey(TARGET, { key: "alt+f4" as never }),
    (err: unknown) =>
      err instanceof DesktopOperatorError && err.code === DESKTOP_OPERATOR_ERROR_CODES.DISALLOWED_KEY,
  );
  assert.equal(rec.pressKeyReq, undefined);
});

test("DesktopOperator 透传 AbortSignal", async () => {
  let receivedAborted = false;
  const controller = new AbortController();
  controller.abort();
  const operator = new DesktopOperator({
    backend: {
      ...createMockBackend({}),
      async preflight(req, control) {
        receivedAborted = Boolean(control.signal?.aborted);
        throw new DesktopOperatorError(DESKTOP_OPERATOR_ERROR_CODES.ABORTED, "aborted");
      },
    },
  });

  await assert.rejects(
    () => operator.preflight(TARGET, { signal: controller.signal }),
    (err: unknown) =>
      err instanceof DesktopOperatorError && err.code === DESKTOP_OPERATOR_ERROR_CODES.ABORTED,
  );
  assert.equal(receivedAborted, true);
});

test("DesktopOperator restoreForeground 规范化句柄并透传 previousForegroundHwnd", async () => {
  const rec: MockRecorder = {};
  const operator = new DesktopOperator({
    backend: {
      ...createMockBackend(rec),
      async click(req, control) {
        rec.clickReq = req;
        rec.lastControl = control;
        return {
          schemaVersion: SCHEMA_VERSION,
          executedAt: "2026-12-31T12:00:00.000Z",
          action: "click",
          target: req.target,
          activated: true,
          screenPoint: { x: 400, y: 500 },
          localPoint: { x: 400, y: 470 },
          button: req.button,
          clickCount: req.clickCount,
          eventsInjected: 3,
          postVerified: true,
          previousForegroundHwnd: "0x0000ABCD",
          durationMs: 5,
        };
      },
    },
  });

  const clickRes = await operator.click(TARGET, {
    point: { unit: "normalized", x: 0.5, y: 0.8 },
    allowedRegions: REGION,
    focusPolicy: "allow_activate",
  });
  assert.equal(clickRes.previousForegroundHwnd, "0x0000ABCD");

  const restored = await operator.restoreForeground("0xabcd");
  assert.equal(restored.restored, true);
  assert.equal(restored.hwnd, "0x0000ABCD");
  assert.equal(rec.restoreFgReq?.hwnd, "0x0000ABCD");

  await assert.rejects(
    () => operator.restoreForeground("0x0"),
    (err: unknown) =>
      err instanceof DesktopOperatorError && err.code === DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
  );
});
