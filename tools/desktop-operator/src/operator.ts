/**
 * DesktopOperator 主类：受控、强绑定（hwnd + pid + processStartTime）的 Windows GUI 原子操作工具。
 * 与只读 desktop-observer 物理隔离；遵守 TOOLS_API.md：
 * - 构造即完成全部配置校验，不读环境变量，不建目录，不启后台守护；
 * - 所有写操作强校验三元组、非空允许区域或严格白名单按键，且默认要求目标窗口已在前台。
 */
import { NativeDesktopOperatorBackend } from "./backend/native-backend.ts";
import { DESKTOP_OPERATOR_ERROR_CODES, DesktopOperatorError } from "./errors.ts";
import { SCHEMA_VERSION } from "./types.ts";
import type {
  ClickOptions,
  ClickResult,
  DesktopOperatorBackend,
  DesktopOperatorOptions,
  PreflightOptions,
  PreflightResult,
  PressKeyOptions,
  PressKeyResult,
  RestoreForegroundOptions,
  RestoreForegroundResult,
  ScrollOptions,
  ScrollResult,
  TypeTextOptions,
  TypeTextResult,
  WindowTarget,
} from "./types.ts";
import {
  DEFAULT_MAX_TEXT_LENGTH,
  DEFAULT_TIMEOUT_MS,
  assertAbsolutePath,
  normalizeHwnd,
  normalizeWindowTarget,
  validateAllowedKey,
  validateAllowedRegions,
  validateClickCount,
  validateCoordinateSpace,
  validateFocusPolicy,
  validateMaxTextLength,
  validateMouseButton,
  validatePoint,
  validateScrollDeltas,
  validateTimeoutMs,
  validateTypeText,
} from "./validation.ts";

function isValidBackend(candidate: unknown): candidate is DesktopOperatorBackend {
  if (typeof candidate !== "object" || candidate === null) {
    return false;
  }
  const obj = candidate as Record<string, unknown>;
  return (
    typeof obj["preflight"] === "function" &&
    typeof obj["click"] === "function" &&
    typeof obj["scroll"] === "function" &&
    typeof obj["typeText"] === "function" &&
    typeof obj["pressKey"] === "function"
  );
}

/**
 * 受控 Windows 桌面 GUI 原子操作工具主类。
 */
export class DesktopOperator {
  private readonly defaultTimeoutMs: number;
  private readonly maxTextLength: number;
  private readonly backend: DesktopOperatorBackend;

  constructor(options?: DesktopOperatorOptions) {
    const opts = options ?? {};

    let helperPath: string | undefined;
    if (opts.helperPath !== undefined) {
      helperPath = assertAbsolutePath(opts.helperPath, "helperPath");
    }

    this.defaultTimeoutMs = validateTimeoutMs(opts.timeoutMs, DEFAULT_TIMEOUT_MS);
    this.maxTextLength = validateMaxTextLength(opts.maxTextLength ?? DEFAULT_MAX_TEXT_LENGTH);

    if (opts.backend !== undefined) {
      if (!isValidBackend(opts.backend)) {
        throw new DesktopOperatorError(
          DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
          "backend 必须实现 preflight/click/scroll/typeText/pressKey 方法",
        );
      }
      this.backend = opts.backend;
    } else {
      this.backend = new NativeDesktopOperatorBackend(helperPath);
    }
  }

  /**
   * T0 只读预检：校验三元组与窗口状态、可选坐标边界与像素遮挡，零输入注入。
   * 窗口不存在/三元组失配/无权限直接报错；非前台/最小化/遮挡/越界通过 operable=false + blockers 返回。
   */
  async preflight(
    target: WindowTarget,
    options?: PreflightOptions,
  ): Promise<PreflightResult> {
    const normalizedTarget = normalizeWindowTarget(target);
    const opts = options ?? {};
    const coordinateSpace = validateCoordinateSpace(opts.coordinateSpace);
    const point = opts.point !== undefined ? validatePoint(opts.point) : undefined;
    const allowedRegions = validateAllowedRegions(opts.allowedRegions, false);
    const timeoutMs = validateTimeoutMs(opts.timeoutMs, this.defaultTimeoutMs);

    const result = await this.backend.preflight(
      {
        target: normalizedTarget,
        coordinateSpace,
        point,
        allowedRegions,
      },
      { timeoutMs, signal: opts.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * T1/T3 区域受限点击：强校验三元组、非空 allowedRegions、前景与像素无遮挡。
   */
  async click(target: WindowTarget, options: ClickOptions): Promise<ClickResult> {
    const normalizedTarget = normalizeWindowTarget(target);
    if (typeof options !== "object" || options === null) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
        "click 必须显式提供 options（含 point 与非空 allowedRegions）",
      );
    }
    const point = validatePoint(options.point);
    const allowedRegions = validateAllowedRegions(options.allowedRegions, true) as NonNullable<
      ReturnType<typeof validateAllowedRegions>
    >;
    const button = validateMouseButton(options.button);
    const clickCount = validateClickCount(options.clickCount);
    const coordinateSpace = validateCoordinateSpace(options.coordinateSpace);
    const focusPolicy = validateFocusPolicy(options.focusPolicy);
    const timeoutMs = validateTimeoutMs(options.timeoutMs, this.defaultTimeoutMs);

    const result = await this.backend.click(
      {
        target: normalizedTarget,
        point,
        allowedRegions,
        button,
        clickCount,
        coordinateSpace,
        focusPolicy,
      },
      { timeoutMs, signal: options.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * T1 区域受限滚轮滚动：强校验三元组、非空 allowedRegions 与非零整数增量。
   */
  async scroll(target: WindowTarget, options: ScrollOptions): Promise<ScrollResult> {
    const normalizedTarget = normalizeWindowTarget(target);
    if (typeof options !== "object" || options === null) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
        "scroll 必须显式提供 options（含 point、非空 allowedRegions 与 deltaY）",
      );
    }
    const point = validatePoint(options.point);
    const allowedRegions = validateAllowedRegions(options.allowedRegions, true) as NonNullable<
      ReturnType<typeof validateAllowedRegions>
    >;
    const { deltaX, deltaY } = validateScrollDeltas(options.deltaY, options.deltaX);
    const coordinateSpace = validateCoordinateSpace(options.coordinateSpace);
    const focusPolicy = validateFocusPolicy(options.focusPolicy);
    const timeoutMs = validateTimeoutMs(options.timeoutMs, this.defaultTimeoutMs);

    const result = await this.backend.scroll(
      {
        target: normalizedTarget,
        point,
        allowedRegions,
        deltaX,
        deltaY,
        coordinateSpace,
        focusPolicy,
      },
      { timeoutMs, signal: options.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * T2 Unicode 文本键入：零剪贴板触碰，硬拒绝换行与控制字符。
   */
  async typeText(
    target: WindowTarget,
    options: TypeTextOptions,
  ): Promise<TypeTextResult> {
    const normalizedTarget = normalizeWindowTarget(target);
    if (typeof options !== "object" || options === null) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
        "typeText 必须显式提供 options（含 text）",
      );
    }
    const text = validateTypeText(options.text, this.maxTextLength);
    const focusPolicy = validateFocusPolicy(options.focusPolicy);
    const timeoutMs = validateTimeoutMs(options.timeoutMs, this.defaultTimeoutMs);

    const result = await this.backend.typeText(
      {
        target: normalizedTarget,
        text,
        focusPolicy,
      },
      { timeoutMs, signal: options.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * T2/T3 白名单按键/组合键：严格拒绝一切不在 ALLOWED_KEYS 内的危险按键。
   */
  async pressKey(
    target: WindowTarget,
    options: PressKeyOptions,
  ): Promise<PressKeyResult> {
    const normalizedTarget = normalizeWindowTarget(target);
    if (typeof options !== "object" || options === null) {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
        "pressKey 必须显式提供 options（含 key）",
      );
    }
    const key = validateAllowedKey(options.key);
    const focusPolicy = validateFocusPolicy(options.focusPolicy);
    const timeoutMs = validateTimeoutMs(options.timeoutMs, this.defaultTimeoutMs);

    const result = await this.backend.pressKey(
      {
        target: normalizedTarget,
        key,
        focusPolicy,
      },
      { timeoutMs, signal: options.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }

  /**
   * 尝试将前台焦点切回先前的窗口句柄（零输入注入、绝不还原最小化窗口）。
   */
  async restoreForeground(
    hwnd: string,
    options?: RestoreForegroundOptions,
  ): Promise<RestoreForegroundResult> {
    const normalizedHwnd = normalizeHwnd(hwnd);
    const timeoutMs = validateTimeoutMs(options?.timeoutMs, this.defaultTimeoutMs);
    if (typeof this.backend.restoreForeground !== "function") {
      throw new DesktopOperatorError(
        DESKTOP_OPERATOR_ERROR_CODES.INVALID_CONFIG,
        "当前 backend 未实现 restoreForeground 方法",
      );
    }
    const result = await this.backend.restoreForeground(
      { hwnd: normalizedHwnd },
      { timeoutMs, signal: options?.signal },
    );
    return { ...result, schemaVersion: SCHEMA_VERSION };
  }
}
