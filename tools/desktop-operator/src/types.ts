/**
 * desktop-operator 公共类型定义（schemaVersion = 1，只增不减）。
 * 独立于 desktop-observer，不含任何截图/OCR/UIA 只读采集类型。
 */
export const SCHEMA_VERSION = 1 as const;
export type SchemaVersion = typeof SCHEMA_VERSION;

/** 强绑定窗口目标三元组（防多实例 PID/HWND 复用串号）。 */
export interface WindowTarget {
  /** 十六进制（"0x..."）或十进制窗口句柄字符串，必须大于 0。 */
  readonly hwnd: string;
  /** 窗口所属进程 PID，正整数。 */
  readonly pid: number;
  /** 进程创建时间 FILETIME 无符号 100ns 整数字符串。 */
  readonly processStartTime: string;
}

/** 坐标空间：默认 client（客户区，排除边框与标题栏）。 */
export type CoordinateSpace = "client" | "window";

/** 焦点策略：默认严格要求目标已在前台（require_foreground）。 */
export type FocusPolicy = "require_foreground" | "allow_activate";

/** 鼠标按键（首期仅支持左键与右键）。 */
export type MouseButton = "left" | "right";

/** 允许的点击次数。 */
export type ClickCount = 1 | 2;

/** 归一化点坐标（0..1，相对所选坐标系宽高）。 */
export interface NormalizedPoint {
  readonly unit: "normalized";
  readonly x: number;
  readonly y: number;
}

/** 像素点坐标（非负整数，相对所选坐标系左上角）。 */
export interface PixelPoint {
  readonly unit: "pixels";
  readonly x: number;
  readonly y: number;
}

export type PointInput = NormalizedPoint | PixelPoint;

/** 归一化允许区域矩形（0<=x,y，w,h>0，x+w<=1，y+h<=1）。 */
export interface NormalizedRegionRect {
  readonly unit: "normalized";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 像素允许区域矩形（非负整数坐标，正整数宽高）。 */
export interface PixelRegionRect {
  readonly unit: "pixels";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type RegionRect = NormalizedRegionRect | PixelRegionRect;

/** 像素二维坐标点。 */
export interface IntPoint {
  readonly x: number;
  readonly y: number;
}

/** 像素矩形。 */
export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 窗口状态字符串枚举。 */
export type WindowState = "normal" | "minimized" | "maximized" | "hidden" | "cloaked";

/** 预检返回的窗口只读快照。 */
export interface WindowSnapshot {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
  readonly processName: string;
  readonly title: string;
  readonly className: string;
  readonly state: WindowState;
  readonly bounds: PixelRect;
  readonly clientBounds: PixelRect;
  readonly dpi: number;
  readonly scaleFactor: number;
  readonly isForeground: boolean;
  readonly isMinimized: boolean;
  readonly isVisible: boolean;
  readonly isCloaked: boolean;
}

/**
 * 严格白名单热键名称（TS 与 Rust 双端一致校验）。
 * 编辑/导航键：ctrl+a、backspace、escape、tab、up、down、left、right、home、end
 * 提交键：enter、ctrl+enter
 */
export const ALLOWED_KEYS = [
  "ctrl+a",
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
] as const;

export type AllowedKeyName = (typeof ALLOWED_KEYS)[number];

/** 通用调用控制选项。 */
export interface CallOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** T0 只读预检选项。 */
export interface PreflightOptions extends CallOptions {
  readonly coordinateSpace?: CoordinateSpace;
  readonly point?: PointInput;
  readonly allowedRegions?: readonly RegionRect[];
}

/** 预检解析后的点坐标快照。 */
export interface ResolvedPoint {
  readonly localX: number;
  readonly localY: number;
  readonly screenX: number;
  readonly screenY: number;
}

/** T0 只读预检结果。 */
export interface PreflightResult {
  readonly schemaVersion: SchemaVersion;
  readonly checkedAt: string;
  readonly target: WindowTarget;
  readonly window: WindowSnapshot;
  readonly operable: boolean;
  readonly blockers: readonly string[];
  readonly isForeground: boolean;
  readonly resolvedPoint?: ResolvedPoint;
  readonly inAllowedRegion?: boolean;
  readonly occluded?: boolean;
  readonly hitRootHwnd?: string;
}

/** click 选项：必须提供目标点与至少一个允许区域。 */
export interface ClickOptions extends CallOptions {
  readonly point: PointInput;
  readonly allowedRegions: readonly RegionRect[];
  readonly button?: MouseButton;
  readonly clickCount?: ClickCount;
  readonly coordinateSpace?: CoordinateSpace;
  readonly focusPolicy?: FocusPolicy;
}

/** click 结果。 */
export interface ClickResult {
  readonly schemaVersion: SchemaVersion;
  readonly executedAt: string;
  readonly action: "click";
  readonly target: WindowTarget;
  readonly activated: boolean;
  readonly screenPoint: IntPoint;
  readonly localPoint: IntPoint;
  readonly button: MouseButton;
  readonly clickCount: ClickCount;
  readonly eventsInjected: number;
  readonly postVerified: true;
  readonly previousForegroundHwnd?: string;
  readonly durationMs: number;
}

/** scroll 选项：必须提供目标点、非空允许区域与非零滚动增量。 */
export interface ScrollOptions extends CallOptions {
  readonly point: PointInput;
  readonly allowedRegions: readonly RegionRect[];
  readonly deltaY: number;
  readonly deltaX?: number;
  readonly coordinateSpace?: CoordinateSpace;
  readonly focusPolicy?: FocusPolicy;
}

/** scroll 结果。 */
export interface ScrollResult {
  readonly schemaVersion: SchemaVersion;
  readonly executedAt: string;
  readonly action: "scroll";
  readonly target: WindowTarget;
  readonly activated: boolean;
  readonly screenPoint: IntPoint;
  readonly localPoint: IntPoint;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly eventsInjected: number;
  readonly postVerified: true;
  readonly previousForegroundHwnd?: string;
  readonly durationMs: number;
}

/** typeText 选项：纯 Unicode 键入，零剪贴板触碰，硬拒绝换行与控制字符。 */
export interface TypeTextOptions extends CallOptions {
  readonly text: string;
  readonly focusPolicy?: FocusPolicy;
}

/** typeText 结果。 */
export interface TypeTextResult {
  readonly schemaVersion: SchemaVersion;
  readonly executedAt: string;
  readonly action: "type_text";
  readonly target: WindowTarget;
  readonly activated: boolean;
  readonly charCount: number;
  readonly utf16UnitCount: number;
  readonly eventsInjected: number;
  readonly postVerified: true;
  readonly previousForegroundHwnd?: string;
  readonly durationMs: number;
}

/** pressKey 选项：严格受 ALLOWED_KEYS 白名单限制。 */
export interface PressKeyOptions extends CallOptions {
  readonly key: AllowedKeyName;
  readonly focusPolicy?: FocusPolicy;
}

/** pressKey 结果。 */
export interface PressKeyResult {
  readonly schemaVersion: SchemaVersion;
  readonly executedAt: string;
  readonly action: "press_key";
  readonly target: WindowTarget;
  readonly activated: boolean;
  readonly key: AllowedKeyName;
  readonly eventsInjected: number;
  readonly postVerified: true;
  readonly previousForegroundHwnd?: string;
  readonly durationMs: number;
}

/** restoreForeground 选项（仅控制超时与取消）。 */
export type RestoreForegroundOptions = CallOptions;

/** restoreForeground 结果（零输入注入、绝不还原最小化窗口）。 */
export interface RestoreForegroundResult {
  readonly schemaVersion: SchemaVersion;
  readonly executedAt: string;
  readonly action: "restore_foreground";
  readonly hwnd: string;
  readonly restored: boolean;
  readonly alreadyForeground: boolean;
  readonly reason?: string;
  readonly durationMs: number;
}

/** 后端控制参数。 */
export interface BackendCallControl {
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface BackendPreflightRequest {
  readonly target: WindowTarget;
  readonly coordinateSpace: CoordinateSpace;
  readonly point?: PointInput;
  readonly allowedRegions?: readonly RegionRect[];
}

export interface BackendClickRequest {
  readonly target: WindowTarget;
  readonly point: PointInput;
  readonly allowedRegions: readonly RegionRect[];
  readonly button: MouseButton;
  readonly clickCount: ClickCount;
  readonly coordinateSpace: CoordinateSpace;
  readonly focusPolicy: FocusPolicy;
}

export interface BackendScrollRequest {
  readonly target: WindowTarget;
  readonly point: PointInput;
  readonly allowedRegions: readonly RegionRect[];
  readonly deltaX: number;
  readonly deltaY: number;
  readonly coordinateSpace: CoordinateSpace;
  readonly focusPolicy: FocusPolicy;
}

export interface BackendTypeTextRequest {
  readonly target: WindowTarget;
  readonly text: string;
  readonly focusPolicy: FocusPolicy;
}

export interface BackendPressKeyRequest {
  readonly target: WindowTarget;
  readonly key: AllowedKeyName;
  readonly focusPolicy: FocusPolicy;
}

export interface BackendRestoreForegroundRequest {
  readonly hwnd: string;
}

/** 可注入的底层执行后端（测试可替换为桩实现）。 */
export interface DesktopOperatorBackend {
  preflight(
    request: BackendPreflightRequest,
    control: BackendCallControl,
  ): Promise<PreflightResult>;
  click(
    request: BackendClickRequest,
    control: BackendCallControl,
  ): Promise<ClickResult>;
  scroll(
    request: BackendScrollRequest,
    control: BackendCallControl,
  ): Promise<ScrollResult>;
  typeText(
    request: BackendTypeTextRequest,
    control: BackendCallControl,
  ): Promise<TypeTextResult>;
  pressKey(
    request: BackendPressKeyRequest,
    control: BackendCallControl,
  ): Promise<PressKeyResult>;
  restoreForeground?(
    request: BackendRestoreForegroundRequest,
    control: BackendCallControl,
  ): Promise<RestoreForegroundResult>;
}

/** DesktopOperator 构造选项。 */
export interface DesktopOperatorOptions {
  /** 显式原生辅助程序绝对路径（可选；不传则按本包默认路径查找，绝不读环境变量）。 */
  readonly helperPath?: string;
  /** 默认单次调用超时（毫秒，100..120000，默认 10000）。 */
  readonly timeoutMs?: number;
  /** 单次 typeText 字符上限（整数，1..2000，默认 500）。 */
  readonly maxTextLength?: number;
  /** 可选注入自定义后端（用于单测或第二宿主适配）。 */
  readonly backend?: DesktopOperatorBackend;
}
