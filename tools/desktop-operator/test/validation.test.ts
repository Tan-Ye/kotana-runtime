import assert from "node:assert/strict";
import test from "node:test";
import { DESKTOP_OPERATOR_ERROR_CODES, DesktopOperatorError } from "../src/errors.ts";
import {
  assertAbsolutePath,
  normalizeWindowTarget,
  validateAllowedKey,
  validateAllowedRegions,
  validateClickCount,
  validateCoordinateSpace,
  validateFocusPolicy,
  validateMaxTextLength,
  validateMouseButton,
  validatePoint,
  validateRegionRect,
  validateScrollDeltas,
  validateTimeoutMs,
  validateTypeText,
} from "../src/validation.ts";

function assertErrorCode(fn: () => unknown, expected: string): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof DesktopOperatorError, `期望 DesktopOperatorError，收到 ${String(err)}`);
    assert.equal(err.code, expected);
    return true;
  });
}

test("assertAbsolutePath 接受绝对路径并拒绝相对路径/空串/NUL", () => {
  const abs = process.platform === "win32" ? "C:\\Temp\\helper.exe" : "/tmp/helper";
  assert.ok(assertAbsolutePath(abs, "helperPath").length > 0);
  assertErrorCode(() => assertAbsolutePath("", "helperPath"), DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG);
  assertErrorCode(() => assertAbsolutePath("relative/helper.exe", "helperPath"), DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG);
  assertErrorCode(() => assertAbsolutePath(`${abs}\0bad`, "helperPath"), DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG);
});

test("normalizeWindowTarget 严格校验并规范化三元组", () => {
  const ok = normalizeWindowTarget({
    hwnd: "0x1a2b",
    pid: 1234,
    processStartTime: "133500000000000000",
  });
  assert.deepEqual(ok, {
    hwnd: "0x00001A2B",
    pid: 1234,
    processStartTime: "133500000000000000",
  });

  const dec = normalizeWindowTarget({
    hwnd: "255",
    pid: 42,
    processStartTime: "1",
  });
  assert.equal(dec.hwnd, "0x000000FF");

  assertErrorCode(
    () => normalizeWindowTarget({ hwnd: "0x0", pid: 10, processStartTime: "1" }),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
  );
  assertErrorCode(
    () => normalizeWindowTarget({ hwnd: "0x10", pid: 0, processStartTime: "1" }),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
  );
  assertErrorCode(
    () => normalizeWindowTarget({ hwnd: "0x10", pid: 10, processStartTime: "abc" }),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
  );
  assertErrorCode(
    () => normalizeWindowTarget({ hwnd: "bad", pid: 10, processStartTime: "1" }),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
  );
});

test("validatePoint 校验归一化与像素坐标", () => {
  assert.deepEqual(validatePoint({ unit: "normalized", x: 0.5, y: 0.9 }), {
    unit: "normalized",
    x: 0.5,
    y: 0.9,
  });
  assert.deepEqual(validatePoint({ unit: "pixels", x: 100, y: 200 }), {
    unit: "pixels",
    x: 100,
    y: 200,
  });

  assertErrorCode(
    () => validatePoint({ unit: "normalized", x: 1.1, y: 0.5 }),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
  );
  assertErrorCode(
    () => validatePoint({ unit: "normalized", x: -0.1, y: 0.5 }),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
  );
  assertErrorCode(
    () => validatePoint({ unit: "pixels", x: 12.5, y: 10 }),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
  );
  assertErrorCode(
    () => validatePoint({ unit: "pixels", x: -1, y: 10 }),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
  );
});

test("validateRegionRect 与 validateAllowedRegions 拒绝空区域与越界区域", () => {
  assert.deepEqual(
    validateRegionRect({ unit: "normalized", x: 0.3, y: 0.7, width: 0.6, height: 0.25 }),
    { unit: "normalized", x: 0.3, y: 0.7, width: 0.6, height: 0.25 },
  );
  assert.deepEqual(
    validateRegionRect({ unit: "pixels", x: 10, y: 20, width: 300, height: 100 }),
    { unit: "pixels", x: 10, y: 20, width: 300, height: 100 },
  );

  assertErrorCode(
    () => validateRegionRect({ unit: "normalized", x: 0.6, y: 0.1, width: 0.5, height: 0.2 }),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
  );
  assertErrorCode(
    () => validateRegionRect({ unit: "pixels", x: 0, y: 0, width: 0, height: 10 }),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
  );
  assertErrorCode(
    () => validateAllowedRegions(undefined, true),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
  );
  assertErrorCode(
    () => validateAllowedRegions([], true),
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
  );
  assert.equal(validateAllowedRegions(undefined, false), undefined);
});

test("validateAllowedKey 放行白名单并硬拦截危险热键", () => {
  for (const okKey of [
    "ctrl+a",
    "CTRL+A",
    "backspace",
    "escape",
    "tab",
    "up",
    "down",
    "left",
    "right",
    "home",
    "end",
    "enter",
    "ctrl+enter",
  ]) {
    assert.equal(validateAllowedKey(okKey), okKey.trim().toLowerCase());
  }

  for (const badKey of [
    "",
    "alt+f4",
    "alt+tab",
    "win+r",
    "win+d",
    "ctrl+v",
    "ctrl+c",
    "ctrl+w",
    "ctrl+q",
    "delete",
    "shift+delete",
    "f5",
  ]) {
    assertErrorCode(() => validateAllowedKey(badKey), DESKTOP_OPERATOR_ERROR_CODES.DISALLOWED_KEY);
  }
});

test("validateTypeText 支持中文/Emoji 并硬拒绝换行、NUL、控制字符与超长文本", () => {
  assert.equal(validateTypeText("你好 Kotana! 😊", 500), "你好 Kotana! 😊");
  assert.equal(validateTypeText("a b c", 5), "a b c");

  assertErrorCode(() => validateTypeText("", 500), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateTypeText("hello\nworld", 500), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateTypeText("hello\rworld", 500), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateTypeText("hello\tworld", 500), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateTypeText("hello\0world", 500), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateTypeText("hello\u0085world", 500), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateTypeText("hello\u009Bworld", 500), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateTypeText("hello\u2028world", 500), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateTypeText("hello\u2029world", 500), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateTypeText("abcdef", 5), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateTypeText("\uD83D", 500), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
});

test("默认值与范围校验覆盖超时、文本上限、坐标系、焦点策略、按键与滚轮", () => {
  assert.equal(validateTimeoutMs(undefined), 10_000);
  assertErrorCode(() => validateTimeoutMs(50), DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG);
  assertErrorCode(() => validateTimeoutMs(200_000), DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG);

  assert.equal(validateMaxTextLength(undefined), 500);
  assertErrorCode(() => validateMaxTextLength(0), DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG);
  assertErrorCode(() => validateMaxTextLength(2001), DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG);

  assert.equal(validateCoordinateSpace(undefined), "client");
  assertErrorCode(() => validateCoordinateSpace("screen" as never), DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG);

  assert.equal(validateFocusPolicy(undefined), "require_foreground");
  assertErrorCode(() => validateFocusPolicy("force" as never), DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG);

  assert.equal(validateMouseButton(undefined), "left");
  assertErrorCode(() => validateMouseButton("middle" as never), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);

  assert.equal(validateClickCount(undefined), 1);
  assertErrorCode(() => validateClickCount(3 as never), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);

  assert.deepEqual(validateScrollDeltas(-120), { deltaX: 0, deltaY: -120 });
  assertErrorCode(() => validateScrollDeltas(0, 0), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
  assertErrorCode(() => validateScrollDeltas(3000), DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT);
});
