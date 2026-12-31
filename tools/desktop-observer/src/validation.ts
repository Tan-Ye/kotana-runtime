/**
 * 显式配置、路径沙盒、WindowTarget 强绑定与裁剪参数校验。
 * 所有校验均为纯函数或只读检查，不在失败前产生任何写盘或进程副作用。
 */
import fs from "node:fs";
import path from "node:path";
import { DESKTOP_OBSERVER_ERROR_CODES, DesktopObserverError } from "./errors.ts";
import type {
  CoordinateSpace,
  CropRect,
  DiffOptions,
  DiffThresholds,
  WindowTarget,
} from "./types.ts";

export const DEFAULT_TIMEOUT_MS = 10_000;
export const MAX_TIMEOUT_MS = 60_000;
export const DEFAULT_OCR_LANGUAGE = "zh-Hans-CN";
export const DEFAULT_OCR_SCALE_FACTOR = 2;
export const DEFAULT_DIFF_THRESHOLDS: DiffThresholds = {
  pixelDeltaThreshold: 12,
  minChangedPixelRatio: 0.002,
  minDHashDistance: 2,
};
export const DEFAULT_UIA_MAX_DEPTH = 4;
export const MAX_UIA_DEPTH = 12;
export const DEFAULT_UIA_MAX_NODES = 200;
export const MAX_UIA_NODES = 2000;

/** 校验非空且不含 NUL 字节的绝对路径（兼容 Windows 盘符与 POSIX 绝对路径）。 */
export function assertAbsolutePath(rawPath: string, fieldName: string): string {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 必须是非空绝对路径`,
      { details: { fieldName } },
    );
  }
  if (rawPath.includes("\0")) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 包含非法空字符`,
      { details: { fieldName } },
    );
  }
  if (!path.isAbsolute(rawPath)) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 必须是绝对路径，禁止相对路径: ${rawPath}`,
      { details: { fieldName, value: rawPath } },
    );
  }
  return path.resolve(rawPath);
}

/** 归一化路径字符串以便在 Windows 下做大小写不敏感边界比对。 */
function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** 查找目标路径最深层的已存在祖先目录，用于 realpath 防符号链接逃逸。 */
function resolveRealWithMissingSuffix(inputPath: string): string {
  const abs = path.resolve(inputPath);
  const missingSegments: string[] = [];
  let current = abs;

  while (true) {
    if (fs.existsSync(current)) {
      const realBase = fs.realpathSync(current);
      return missingSegments.length === 0
        ? realBase
        : path.join(realBase, ...missingSegments.reverse());
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return abs;
    }
    missingSegments.push(path.basename(current));
    current = parent;
  }
}

/** 判断 child 是否严格位于 root 之内（不允许等于 root 或穿越到父目录）。 */
function isStrictlyInside(root: string, child: string): boolean {
  const normRoot = normalizeForCompare(root);
  const normChild = normalizeForCompare(child);
  const rel = path.relative(normRoot, normChild);
  return (
    rel.length > 0 &&
    !rel.startsWith("..") &&
    !path.isAbsolute(rel)
  );
}

/** 校验目标文件路径严格处于受控 outputDir 内（防 ".." 穿越与符号链接逃逸）。 */
export function assertPathInsideOutputDir(targetPath: string, outputDir: string): string {
  const absTarget = assertAbsolutePath(targetPath, "outputPath");
  const absRoot = assertAbsolutePath(outputDir, "outputDir");

  if (!isStrictlyInside(absRoot, absTarget)) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.PATH_OUTSIDE_OUTPUT_DIR,
      `输出路径超出受控 outputDir 范围: ${absTarget}`,
      { details: { outputPath: absTarget, outputDir: absRoot } },
    );
  }

  let realTarget: string;
  let realRoot: string;
  try {
    realRoot = resolveRealWithMissingSuffix(absRoot);
    realTarget = resolveRealWithMissingSuffix(absTarget);
  } catch (err) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.PATH_OUTSIDE_OUTPUT_DIR,
      `无法解析输出路径真实位置: ${absTarget}`,
      { details: { outputPath: absTarget, outputDir: absRoot }, cause: err },
    );
  }

  if (!isStrictlyInside(realRoot, realTarget)) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.PATH_OUTSIDE_OUTPUT_DIR,
      `输出路径经符号链接解析后超出受控 outputDir 范围: ${absTarget}`,
      { details: { outputPath: absTarget, outputDir: absRoot } },
    );
  }

  return absTarget;
}

/** 格式化 64 位无符号整数 HWND 为 "0x" + 至少 8 位大写十六进制。 */
function formatHwnd(value: bigint): string {
  const hex = value.toString(16).toUpperCase().padStart(8, "0");
  return `0x${hex}`;
}

/** 严格校验并规范化强绑定窗口目标三元组（hwnd + pid + processStartTime）。 */
export function normalizeWindowTarget(target: WindowTarget): WindowTarget {
  if (typeof target !== "object" || target === null) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_TARGET,
      "target 必须是包含 hwnd、pid、processStartTime 的对象",
    );
  }

  if (typeof target.hwnd !== "string" || target.hwnd.trim().length === 0) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_TARGET,
      "target.hwnd 必须是非空十六进制或十进制字符串",
    );
  }

  const rawHwnd = target.hwnd.trim();
  let hwndVal: bigint;
  if (/^0[xX][0-9a-fA-F]+$/u.test(rawHwnd)) {
    hwndVal = BigInt(rawHwnd);
  } else if (/^\d+$/u.test(rawHwnd)) {
    hwndVal = BigInt(rawHwnd);
  } else {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_TARGET,
      `target.hwnd 格式非法: ${target.hwnd}`,
      { details: { hwnd: target.hwnd } },
    );
  }
  const MAX_U64 = (1n << 64n) - 1n;
  if (hwndVal <= 0n || hwndVal > MAX_U64) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_TARGET,
      `target.hwnd 必须是大于 0 的 64 位无符号整数: ${target.hwnd}`,
      { details: { hwnd: target.hwnd } },
    );
  }

  if (
    typeof target.pid !== "number" ||
    !Number.isInteger(target.pid) ||
    target.pid <= 0 ||
    target.pid > 0xFFFF_FFFF
  ) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_TARGET,
      `target.pid 必须是正整数: ${String(target.pid)}`,
      { details: { pid: target.pid } },
    );
  }

  if (
    typeof target.processStartTime !== "string" ||
    !/^\d+$/u.test(target.processStartTime.trim())
  ) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_TARGET,
      "target.processStartTime 必须是无符号 FILETIME 整数字符串",
      { details: { processStartTime: target.processStartTime } },
    );
  }
  const startVal = BigInt(target.processStartTime.trim());
  if (startVal <= 0n || startVal > MAX_U64) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_TARGET,
      "target.processStartTime 必须是大于 0 的 64 位无符号整数字符串",
      { details: { processStartTime: target.processStartTime } },
    );
  }

  return {
    hwnd: formatHwnd(hwndVal),
    pid: target.pid,
    processStartTime: startVal.toString(10),
  };
}

/** 校验裁剪矩形参数。 */
export function validateCropRect(crop: CropRect): CropRect {
  if (typeof crop !== "object" || crop === null) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT,
      "crop 必须是包含 unit、x、y、width、height 的对象",
    );
  }

  if (crop.unit === "normalized") {
    const { x, y, width, height } = crop;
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
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT,
        "归一化裁剪矩形必须满足 0<=x,y 且 w,h>0 且 x+w<=1, y+h<=1",
        { details: { x, y, width, height } },
      );
    }
    return { unit: "normalized", x, y, width, height };
  }

  if (crop.unit === "pixels") {
    const { x, y, width, height } = crop;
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
      throw new DesktopObserverError(
        DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT,
        "像素裁剪矩形必须为非负整数坐标且宽高为正整数",
        { details: { x, y, width, height } },
      );
    }
    return { unit: "pixels", x, y, width, height };
  }

  throw new DesktopObserverError(
    DESKTOP_OBSERVER_ERROR_CODES.INVALID_CROP_RECT,
    `crop.unit 必须是 "normalized" 或 "pixels"`,
  );
}

/** 校验坐标系取值。 */
export function validateCoordinateSpace(space?: CoordinateSpace): CoordinateSpace {
  if (space === undefined) {
    return "window";
  }
  if (space === "window" || space === "client") {
    return space;
  }
  throw new DesktopObserverError(
    DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
    `coordinateSpace 必须是 "window" 或 "client"，收到: ${String(space)}`,
  );
}

/** 校验超时时间（毫秒）。 */
export function validateTimeoutMs(timeoutMs?: number, fallback: number = DEFAULT_TIMEOUT_MS): number {
  const value = timeoutMs ?? fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value <= 0 ||
    value > MAX_TIMEOUT_MS
  ) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `timeoutMs 必须是 1..${MAX_TIMEOUT_MS} 之间的整数，收到: ${String(value)}`,
      { details: { timeoutMs: value } },
    );
  }
  return value;
}

/** 校验 OCR 语言标签。 */
export function validateOcrLanguage(language?: string): string {
  const value = language ?? DEFAULT_OCR_LANGUAGE;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      "OCR language 必须是非空字符串",
    );
  }
  return value.trim();
}

/** 校验 OCR 放大倍率（1..4）。 */
export function validateOcrScaleFactor(scaleFactor?: number): number {
  const value = scaleFactor ?? DEFAULT_OCR_SCALE_FACTOR;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 1 ||
    value > 4
  ) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `OCR scaleFactor 必须在 [1, 4] 范围内，收到: ${String(value)}`,
      { details: { scaleFactor: value } },
    );
  }
  return value;
}

/** 校验差异比较阈值。 */
export function validateDiffThresholds(options?: DiffOptions): DiffThresholds {
  const pixelDeltaThreshold =
    options?.pixelDeltaThreshold ?? DEFAULT_DIFF_THRESHOLDS.pixelDeltaThreshold;
  const minChangedPixelRatio =
    options?.minChangedPixelRatio ?? DEFAULT_DIFF_THRESHOLDS.minChangedPixelRatio;
  const minDHashDistance =
    options?.minDHashDistance ?? DEFAULT_DIFF_THRESHOLDS.minDHashDistance;

  if (
    typeof pixelDeltaThreshold !== "number" ||
    !Number.isInteger(pixelDeltaThreshold) ||
    pixelDeltaThreshold < 0 ||
    pixelDeltaThreshold > 255
  ) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      "pixelDeltaThreshold 必须是 0..255 之间的整数",
      { details: { pixelDeltaThreshold } },
    );
  }
  if (
    typeof minChangedPixelRatio !== "number" ||
    !Number.isFinite(minChangedPixelRatio) ||
    minChangedPixelRatio < 0 ||
    minChangedPixelRatio > 1
  ) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      "minChangedPixelRatio 必须在 [0, 1] 范围内",
      { details: { minChangedPixelRatio } },
    );
  }
  if (
    typeof minDHashDistance !== "number" ||
    !Number.isInteger(minDHashDistance) ||
    minDHashDistance < 0 ||
    minDHashDistance > 64
  ) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      "minDHashDistance 必须是 0..64 之间的整数",
      { details: { minDHashDistance } },
    );
  }

  return { pixelDeltaThreshold, minChangedPixelRatio, minDHashDistance };
}

/** 校验 UIA 深度与节点上限。 */
export function validateUiaLimits(
  maxDepth?: number,
  maxNodes?: number,
): { readonly maxDepth: number; readonly maxNodes: number } {
  const depth = maxDepth ?? DEFAULT_UIA_MAX_DEPTH;
  const nodes = maxNodes ?? DEFAULT_UIA_MAX_NODES;
  if (
    typeof depth !== "number" ||
    !Number.isInteger(depth) ||
    depth < 0 ||
    depth > MAX_UIA_DEPTH
  ) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `maxDepth 必须是 0..${MAX_UIA_DEPTH} 之间的整数`,
      { details: { maxDepth: depth } },
    );
  }
  if (
    typeof nodes !== "number" ||
    !Number.isInteger(nodes) ||
    nodes <= 0 ||
    nodes > MAX_UIA_NODES
  ) {
    throw new DesktopObserverError(
      DESKTOP_OBSERVER_ERROR_CODES.INVALID_CONFIG,
      `maxNodes 必须是 1..${MAX_UIA_NODES} 之间的整数`,
      { details: { maxNodes: nodes } },
    );
  }
  return { maxDepth: depth, maxNodes: nodes };
}
