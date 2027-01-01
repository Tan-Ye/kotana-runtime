/**
 * 显式配置、WindowTarget 强绑定、点/区域边界、Unicode 文本与白名单热键校验。
 * 所有校验均为纯函数，在任何原生子进程或输入注入副作用之前完成。
 */
import path from "node:path";
import { DESKTOP_OPERATOR_ERROR_CODES, DesktopOperatorError } from "./errors.ts";
import { ALLOWED_KEYS } from "./types.ts";
import type {
  AllowedKeyName,
  ClickCount,
  CoordinateSpace,
  FocusPolicy,
  MouseButton,
  PointInput,
  RegionRect,
  WindowTarget,
} from "./types.ts";

export const DEFAULT_TIMEOUT_MS = 10_000;
export const MIN_TIMEOUT_MS = 100;
export const MAX_TIMEOUT_MS = 120_000;

export const DEFAULT_MAX_TEXT_LENGTH = 500;
export const HARD_MAX_TEXT_LENGTH = 2_000;

export const MIN_SCROLL_DELTA = -2_400;
export const MAX_SCROLL_DELTA = 2_400;

const ALLOWED_KEY_SET: ReadonlySet<string> = new Set(ALLOWED_KEYS);
const MAX_U64 = (1n << 64n) - 1n;

/** 校验非空且不含 NUL 字节的绝对路径。 */
export function assertAbsolutePath(rawPath: string, fieldName: string): string {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 必须是非空绝对路径`,
      { details: { fieldName } },
    );
  }
  if (rawPath.includes("\0")) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 包含非法空字符`,
      { details: { fieldName } },
    );
  }
  if (!path.isAbsolute(rawPath)) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 必须是绝对路径，禁止相对路径: ${rawPath}`,
      { details: { fieldName, value: rawPath } },
    );
  }
  return path.resolve(rawPath);
}

/** 格式化 64 位无符号整数 HWND 为 "0x" + 至少 8 位大写十六进制。 */
function formatHwnd(value: bigint): string {
  const hex = value.toString(16).toUpperCase().padStart(8, "0");
  return `0x${hex}`;
}

/** 严格校验并规范化窗口句柄 HWND 字符串（十六进制 "0x..." 或十进制正整数）。 */
export function normalizeHwnd(raw: string): string {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
      "hwnd 必须是非空十六进制或十进制字符串",
    );
  }

  const rawHwnd = raw.trim();
  let hwndVal: bigint;
  if (/^0[xX][0-9a-fA-F]+$/u.test(rawHwnd)) {
    hwndVal = BigInt(rawHwnd);
  } else if (/^\d+$/u.test(rawHwnd)) {
    hwndVal = BigInt(rawHwnd);
  } else {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
      `hwnd 格式非法: ${raw}`,
      { details: { hwnd: raw } },
    );
  }
  if (hwndVal <= 0n || hwndVal > MAX_U64) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
      `hwnd 必须是大于 0 的 64 位无符号整数: ${raw}`,
      { details: { hwnd: raw } },
    );
  }
  return formatHwnd(hwndVal);
}

/** 严格校验并规范化强绑定窗口目标三元组（hwnd + pid + processStartTime）。 */
export function normalizeWindowTarget(target: WindowTarget): WindowTarget {
  if (typeof target !== "object" || target === null) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
      "target 必须是包含 hwnd、pid、processStartTime 的对象",
    );
  }

  const hwnd = normalizeHwnd(target.hwnd);

  if (
    typeof target.pid !== "number" ||
    !Number.isInteger(target.pid) ||
    target.pid <= 0 ||
    target.pid > 0xFFFF_FFFF
  ) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
      `target.pid 必须是正整数: ${String(target.pid)}`,
      { details: { pid: target.pid } },
    );
  }

  if (
    typeof target.processStartTime !== "string" ||
    !/^\d+$/u.test(target.processStartTime.trim())
  ) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
      "target.processStartTime 必须是无符号 FILETIME 整数字符串",
      { details: { processStartTime: target.processStartTime } },
    );
  }
  const startVal = BigInt(target.processStartTime.trim());
  if (startVal <= 0n || startVal > MAX_U64) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_TARGET,
      "target.processStartTime 必须是大于 0 的 64 位无符号整数字符串",
      { details: { processStartTime: target.processStartTime } },
    );
  }

  return {
    hwnd,
    pid: target.pid,
    processStartTime: startVal.toString(10),
  };
}

/** 校验超时时间（毫秒，100..120000）。 */
export function validateTimeoutMs(
  timeoutMs?: number,
  fallback: number = DEFAULT_TIMEOUT_MS,
): number {
  const value = timeoutMs ?? fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < MIN_TIMEOUT_MS ||
    value > MAX_TIMEOUT_MS
  ) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
      `timeoutMs 必须是 ${MIN_TIMEOUT_MS}..${MAX_TIMEOUT_MS} 之间的整数，收到: ${String(value)}`,
      { details: { timeoutMs: value } },
    );
  }
  return value;
}

/** 校验单次文本输入长度上限（1..2000）。 */
export function validateMaxTextLength(maxTextLength?: number): number {
  const value = maxTextLength ?? DEFAULT_MAX_TEXT_LENGTH;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > HARD_MAX_TEXT_LENGTH
  ) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
      `maxTextLength 必须是 1..${HARD_MAX_TEXT_LENGTH} 之间的整数，收到: ${String(value)}`,
      { details: { maxTextLength: value } },
    );
  }
  return value;
}

/** 校验坐标系取值（默认 client）。 */
export function validateCoordinateSpace(space?: CoordinateSpace): CoordinateSpace {
  if (space === undefined) {
    return "client";
  }
  if (space === "client" || space === "window") {
    return space;
  }
  throw new DesktopOperatorError(
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
    `coordinateSpace 必须是 "client" 或 "window"，收到: ${String(space)}`,
  );
}

/** 校验焦点策略取值（默认 require_foreground）。 */
export function validateFocusPolicy(policy?: FocusPolicy): FocusPolicy {
  if (policy === undefined) {
    return "require_foreground";
  }
  if (policy === "require_foreground" || policy === "allow_activate") {
    return policy;
  }
  throw new DesktopOperatorError(
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
    `focusPolicy 必须是 "require_foreground" 或 "allow_activate"，收到: ${String(policy)}`,
  );
}

/** 校验鼠标按键（默认 left）。 */
export function validateMouseButton(button?: MouseButton): MouseButton {
  if (button === undefined) {
    return "left";
  }
  if (button === "left" || button === "right") {
    return button;
  }
  throw new DesktopOperatorError(
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
    `button 必须是 "left" 或 "right"，收到: ${String(button)}`,
  );
}

/** 校验点击次数（默认 1，仅允许 1 或 2）。 */
export function validateClickCount(clickCount?: ClickCount): ClickCount {
  if (clickCount === undefined) {
    return 1;
  }
  if (clickCount === 1 || clickCount === 2) {
    return clickCount;
  }
  throw new DesktopOperatorError(
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
    `clickCount 必须是 1 或 2，收到: ${String(clickCount)}`,
  );
}

/** 校验目标点坐标。 */
export function validatePoint(point: PointInput): PointInput {
  if (typeof point !== "object" || point === null) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
      "point 必须是包含 unit、x、y 的对象",
    );
  }

  if (point.unit === "normalized") {
    const { x, y } = point;
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x < 0 ||
      x > 1 ||
      y < 0 ||
      y > 1
    ) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
        "归一化坐标 point 必须满足 0<=x<=1 且 0<=y<=1",
        { details: { x, y } },
      );
    }
    return { unit: "normalized", x, y };
  }

  if (point.unit === "pixels") {
    const { x, y } = point;
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      !Number.isSafeInteger(x) ||
      !Number.isSafeInteger(y) ||
      x < 0 ||
      y < 0
    ) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
        "像素坐标 point 必须为非负整数",
        { details: { x, y } },
      );
    }
    return { unit: "pixels", x, y };
  }

  throw new DesktopOperatorError(
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_POINT,
    'point.unit 必须是 "normalized" 或 "pixels"',
  );
}

/** 校验单个允许区域矩形。 */
export function validateRegionRect(region: RegionRect): RegionRect {
  if (typeof region !== "object" || region === null) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
      "allowedRegions 元素必须是包含 unit、x、y、width、height 的对象",
    );
  }

  if (region.unit === "normalized") {
    const { x, y, width, height } = region;
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof width !== "number" ||
      typeof height !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      x < 0 ||
      y < 0 ||
      width <= 0 ||
      height <= 0 ||
      x + width > 1.000_001 ||
      y + height > 1.000_001
    ) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
        "归一化允许区域必须满足 0<=x,y 且 w,h>0 且 x+w<=1, y+h<=1",
        { details: { x, y, width, height } },
      );
    }
    return { unit: "normalized", x, y, width, height };
  }

  if (region.unit === "pixels") {
    const { x, y, width, height } = region;
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof width !== "number" ||
      typeof height !== "number" ||
      !Number.isSafeInteger(x) ||
      !Number.isSafeInteger(y) ||
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      x < 0 ||
      y < 0 ||
      width <= 0 ||
      height <= 0
    ) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
        "像素允许区域必须为非负整数坐标且宽高为正整数",
        { details: { x, y, width, height } },
      );
    }
    return { unit: "pixels", x, y, width, height };
  }

  throw new DesktopOperatorError(
    DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
    'region.unit 必须是 "normalized" 或 "pixels"',
  );
}

/** 校验允许区域列表；当 required=true 时强制至少包含一个区域（禁止无边界点击/滚动）。 */
export function validateAllowedRegions(
  regions: readonly RegionRect[] | undefined,
  required: boolean,
): readonly RegionRect[] | undefined {
  if (regions === undefined) {
    if (required) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
        "必须显式提供非空的 allowedRegions（禁止无边界坐标操作）",
      );
    }
    return undefined;
  }
  if (!Array.isArray(regions)) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
      "allowedRegions 必须是数组",
    );
  }
  if (required && regions.length === 0) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_REGION,
      "allowedRegions 不能为空（禁止无边界坐标操作）",
    );
  }
  return regions.map((r) => validateRegionRect(r));
}

/** 校验滚轮增量（deltaY 必传，deltaX 可选，范围 [-2400, 2400]，不可同时为 0）。 */
export function validateScrollDeltas(
  deltaY: number,
  deltaX?: number,
): { readonly deltaX: number; readonly deltaY: number } {
  const dx = deltaX ?? 0;
  if (
    typeof deltaY !== "number" ||
    !Number.isInteger(deltaY) ||
    deltaY < MIN_SCROLL_DELTA ||
    deltaY > MAX_SCROLL_DELTA
  ) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
      `deltaY 必须是 ${MIN_SCROLL_DELTA}..${MAX_SCROLL_DELTA} 之间的整数，收到: ${String(deltaY)}`,
      { details: { deltaY } },
    );
  }
  if (
    typeof dx !== "number" ||
    !Number.isInteger(dx) ||
    dx < MIN_SCROLL_DELTA ||
    dx > MAX_SCROLL_DELTA
  ) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
      `deltaX 必须是 ${MIN_SCROLL_DELTA}..${MAX_SCROLL_DELTA} 之间的整数，收到: ${String(dx)}`,
      { details: { deltaX: dx } },
    );
  }
  if (dx === 0 && deltaY === 0) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
      "scroll 的 deltaX 与 deltaY 不能同时为 0",
    );
  }
  return { deltaX: dx, deltaY };
}

/**
 * 校验 Unicode 键入文本：
 * - 非空字符串，按 Unicode 码点计长度不得超过 maxTextLength；
 * - 硬拒绝 \r、\n、\0 与所有 C0 控制字符（0x00..0x1F）及 DEL（0x7F），避免意外触发发送；
 * - 硬拒绝未配对的孤立 UTF-16 代理项（确保 SendInput KEYEVENTF_UNICODE 行为确定）。
 */
export function validateTypeText(text: string, maxTextLength: number): string {
  if (typeof text !== "string" || text.length === 0) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
      "text 必须是非空字符串",
    );
  }

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1F ||
      code === 0x7F ||
      (code >= 0x80 && code <= 0x9F) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
        `text 包含被禁止的控制或换行字符（U+${code.toString(16).toUpperCase().padStart(4, "0")}），禁止换行或控制序列`,
        { details: { index: i, charCode: code } },
      );
    }
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xDC00 || next > 0xDFFF) {
        throw new DesktopOperatorError(
          DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
          "text 包含未配对的 UTF-16 高代理项",
          { details: { index: i } },
        );
      }
      i += 1;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
        "text 包含未配对的 UTF-16 低代理项",
        { details: { index: i } },
      );
    }
  }

  const charCount = Array.from(text).length;
  if (charCount > maxTextLength) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.INVALID_INPUT,
      `text 长度（${charCount}）超过上限（${maxTextLength}）`,
      { details: { charCount, maxTextLength } },
    );
  }

  return text;
}

/** 校验按键名称是否在严格白名单中（归一化小写与去空白）。 */
export function validateAllowedKey(key: string): AllowedKeyName {
  if (typeof key !== "string" || key.trim().length === 0) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.DISALLOWED_KEY,
      "key 必须是非空字符串且位于白名单内",
    );
  }
  const normalized = key.trim().toLowerCase();
  if (!ALLOWED_KEY_SET.has(normalized)) {
    throw new DesktopOperatorError(
      DESKTOP_OPERATOR_ERROR_CODES.DISALLOWED_KEY,
      `按键 "${key}" 不在允许白名单内（允许: ${ALLOWED_KEYS.join(", ")}）`,
      { details: { key } },
    );
  }
  return normalized as AllowedKeyName;
}
