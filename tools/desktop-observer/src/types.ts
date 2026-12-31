/** 对外 JSON 输出契约版本号，字段只增不减。 */
export const SCHEMA_VERSION = 1 as const;

export type SchemaVersion = typeof SCHEMA_VERSION;

/** 强绑定窗口目标：防止多实例 PID/HWND 复用串号。 */
export interface WindowTarget {
  /** 规范化顶层窗口句柄（"0x..." 字符串，承载 64-bit HWND 防精度丢失）。 */
  readonly hwnd: string;
  /** 目标进程 PID（正整数）。 */
  readonly pid: number;
  /** 进程精确创建时间（Win32 FILETIME 100ns 无符号整数字符串）。 */
  readonly processStartTime: string;
}

/** 整数像素矩形。 */
export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 图像尺寸。 */
export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** 归一化裁剪矩形（取值范围 [0, 1]）。 */
export interface NormalizedCropRect {
  readonly unit: "normalized";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 像素裁剪矩形（非负整数）。 */
export interface PixelCropRect {
  readonly unit: "pixels";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 显式带单位的裁剪矩形。 */
export type CropRect = NormalizedCropRect | PixelCropRect;

/** 裁剪与捕获坐标系。 */
export type CoordinateSpace = "window" | "client";

/** 顶层窗口状态。 */
export type WindowState = "normal" | "minimized" | "maximized" | "hidden" | "cloaked";

/** 顶层窗口只读元数据。 */
export interface WindowInfo {
  readonly hwnd: string;
  readonly pid: number;
  readonly processStartTime: string;
  readonly processStartTimeIso: string;
  readonly processName: string;
  readonly executablePath: string;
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
  readonly zOrder: number;
}

/** `listWindows` 过滤条件。 */
export interface ListWindowsFilter {
  readonly processName?: string;
  readonly titleContains?: string;
  readonly pid?: number;
  /** 是否包含最小化窗口，默认 true。 */
  readonly includeMinimized?: boolean;
  /** 是否包含隐藏/托盘窗口，默认 false。 */
  readonly includeHidden?: boolean;
  /** 是否包含被 DWM 遮罩窗口，默认 false。 */
  readonly includeCloaked?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** `listWindows` 返回结果。 */
export interface ListWindowsResult {
  readonly schemaVersion: SchemaVersion;
  readonly windows: readonly WindowInfo[];
  readonly total: number;
  readonly skippedInaccessible: number;
}

/** 单次调用通用控制选项。 */
export interface CallOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** `inspectWindow` 返回结果。 */
export interface InspectWindowResult {
  readonly schemaVersion: SchemaVersion;
  readonly window: WindowInfo;
  readonly capturable: boolean;
  readonly uncapturableReason?: string;
}

/** `capture` 选项。 */
export interface CaptureOptions extends CallOptions {
  readonly crop?: CropRect;
  /** 默认 "window"。 */
  readonly coordinateSpace?: CoordinateSpace;
  /** 显式指定落盘 PNG 绝对路径（若构造时指定 outputDir，必须在 outputDir 内）。 */
  readonly outputPath?: string;
  /** 是否在结果中返回 PNG Base64；未落盘时必须为 true。 */
  readonly includeBase64?: boolean;
}

/** 帧指纹（供零成本变化检测与空白帧诊断）。 */
export interface FrameFingerprint {
  readonly sha256: string;
  readonly dHash: string;
  readonly meanLuma: number;
  readonly lumaStdDev: number;
  readonly isLikelyBlank: boolean;
}

/** `capture` 返回结果。 */
export interface CaptureResult {
  readonly schemaVersion: SchemaVersion;
  readonly target: WindowTarget;
  readonly windowSize: ImageSize;
  readonly coordinateSpace: CoordinateSpace;
  readonly appliedCrop: PixelRect;
  readonly imageSize: ImageSize;
  readonly dpi: number;
  readonly scaleFactor: number;
  readonly outputPath: string | null;
  readonly imageBase64?: string;
  readonly byteLength: number;
  readonly fingerprint: FrameFingerprint;
  readonly capturedAt: string;
  readonly durationMs: number;
}

/** `diff` 判定原因。 */
export type DiffReason =
  | "exact_match"
  | "dimensions_changed"
  | "pixel_ratio_exceeded"
  | "dhash_exceeded"
  | "both_exceeded"
  | "below_threshold";

/** `diff` 阈值快照。 */
export interface DiffThresholds {
  readonly pixelDeltaThreshold: number;
  readonly minChangedPixelRatio: number;
  readonly minDHashDistance: number;
}

/** `diff` 选项。 */
export interface DiffOptions extends CallOptions {
  /** 单像素 RGB 最大通道差阈值（0..255），默认 12。 */
  readonly pixelDeltaThreshold?: number;
  /** 触发变更的最小变化像素占比（0..1），默认 0.002。 */
  readonly minChangedPixelRatio?: number;
  /** 触发变更的最小 dHash 汉明距离（0..64），默认 2。 */
  readonly minDHashDistance?: number;
}

/** `diff` 返回结果。 */
export interface DiffResult {
  readonly schemaVersion: SchemaVersion;
  readonly changed: boolean;
  readonly exactMatch: boolean;
  readonly dimensionsMatch: boolean;
  readonly reason: DiffReason;
  readonly beforeSize: ImageSize;
  readonly afterSize: ImageSize;
  readonly changedPixelCount: number;
  readonly totalPixelCount: number;
  readonly changedPixelRatio: number;
  readonly meanAbsDiff: number;
  readonly dHashDistance: number;
  readonly changedBounds: PixelRect | null;
  readonly thresholds: DiffThresholds;
  readonly durationMs: number;
}

/** OCR 识别选项（图像输入）。 */
export interface OcrImageOptions extends CallOptions {
  /** WinRT OCR 语言标签，默认 "zh-Hans-CN"。 */
  readonly language?: string;
  /** 识别前放大倍率（1..4），默认 2。 */
  readonly scaleFactor?: number;
}

/** OCR 识别选项（窗口输入）。 */
export interface OcrWindowOptions extends OcrImageOptions {
  readonly crop?: CropRect;
  readonly coordinateSpace?: CoordinateSpace;
}

/** OCR 词级结果（坐标已还原回原图）。 */
export interface OcrWord {
  readonly text: string;
  readonly bounds: PixelRect;
}

/** OCR 行级结果（坐标已还原回原图）。 */
export interface OcrLine {
  readonly text: string;
  readonly bounds: PixelRect;
  readonly words: readonly OcrWord[];
}

/** OCR 返回结果。 */
export interface OcrResult {
  readonly schemaVersion: SchemaVersion;
  readonly engine: "winrt-ocr";
  readonly language: string;
  readonly scaleFactor: number;
  readonly imageSize: ImageSize;
  readonly text: string;
  readonly normalizedText: string;
  readonly textSha256: string;
  readonly lines: readonly OcrLine[];
  readonly durationMs: number;
}

/** UIA 只读树遍历选项。 */
export interface UiaTreeOptions extends CallOptions {
  /** 最大遍历深度（0..12），默认 4。 */
  readonly maxDepth?: number;
  /** 最大返回节点数（1..2000），默认 200。 */
  readonly maxNodes?: number;
  /** 是否包含屏幕外节点，默认 false。 */
  readonly includeOffscreen?: boolean;
}

/** UIA 只读节点。 */
export interface UiaNode {
  readonly controlType: string;
  readonly name: string;
  readonly automationId: string;
  readonly className: string;
  readonly bounds: PixelRect;
  readonly isEnabled: boolean;
  readonly isOffscreen: boolean;
  readonly valuePreview?: string;
  readonly children: readonly UiaNode[];
}

/** UIA 只读树遍历结果。 */
export interface UiaTreeResult {
  readonly schemaVersion: SchemaVersion;
  readonly target: WindowTarget;
  readonly root: UiaNode;
  readonly nodeCount: number;
  readonly truncated: boolean;
  readonly maxDepthReached: boolean;
  readonly durationMs: number;
}

/** DesktopObserver 后端抽象（便于离线注入测试替身）。 */
export interface DesktopBackend {
  listWindows(
    filter: NormalizedListWindowsFilter,
    control: BackendCallControl,
  ): Promise<ListWindowsResult>;
  inspectWindow(target: WindowTarget, control: BackendCallControl): Promise<InspectWindowResult>;
  capture(request: BackendCaptureRequest, control: BackendCallControl): Promise<CaptureResult>;
  diff(request: BackendDiffRequest, control: BackendCallControl): Promise<DiffResult>;
  ocrImage(request: BackendOcrImageRequest, control: BackendCallControl): Promise<OcrResult>;
  ocrWindow(request: BackendOcrWindowRequest, control: BackendCallControl): Promise<OcrResult>;
  uiaTree(request: BackendUiaTreeRequest, control: BackendCallControl): Promise<UiaTreeResult>;
}

/** 传给后端的超时与取消控制。 */
export interface BackendCallControl {
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface NormalizedListWindowsFilter {
  readonly processName?: string;
  readonly titleContains?: string;
  readonly pid?: number;
  readonly includeMinimized: boolean;
  readonly includeHidden: boolean;
  readonly includeCloaked: boolean;
}

export interface BackendCaptureRequest {
  readonly target: WindowTarget;
  readonly crop?: CropRect;
  readonly coordinateSpace: CoordinateSpace;
  readonly outputPath?: string;
  readonly includeBase64: boolean;
}

export interface BackendDiffRequest {
  readonly beforePath: string;
  readonly afterPath: string;
  readonly pixelDeltaThreshold: number;
  readonly minChangedPixelRatio: number;
  readonly minDHashDistance: number;
}

export interface BackendOcrImageRequest {
  readonly imagePath: string;
  readonly language: string;
  readonly scaleFactor: number;
}

export interface BackendOcrWindowRequest {
  readonly target: WindowTarget;
  readonly crop?: CropRect;
  readonly coordinateSpace: CoordinateSpace;
  readonly language: string;
  readonly scaleFactor: number;
}

export interface BackendUiaTreeRequest {
  readonly target: WindowTarget;
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly includeOffscreen: boolean;
}

/** `new DesktopObserver(options)` 构造选项；基础配置须显式传入。 */
export interface DesktopObserverOptions {
  /** 可选截图落盘根目录（必须为绝对路径）；配置后所有落盘文件严格限制在该目录内。 */
  readonly outputDir?: string;
  /** 可选原生辅助可执行文件绝对路径；未传时仅查找本包自带的编译产物路径。 */
  readonly helperPath?: string;
  /** 单次原生调用默认超时（毫秒，默认 10000，上限 60000）。 */
  readonly timeoutMs?: number;
  /** 测试或宿主注入的底层后端实现。 */
  readonly backend?: DesktopBackend;
}
