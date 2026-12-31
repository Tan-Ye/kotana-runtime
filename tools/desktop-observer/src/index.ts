/**
 * desktop-observer 零副作用库入口（exports["."]）。
 * 导入本模块不会读取 process.argv、不读取环境变量、不访问磁盘或枚举窗口。
 * 遵循 TOOLS_API.md：仅导出类、稳定常量与公共类型。
 */
export { DesktopObserver } from "./observer.ts";
export {
  DESKTOP_OBSERVER_ERROR_CODES,
  DesktopObserverError,
} from "./errors.ts";
export { SCHEMA_VERSION } from "./types.ts";

export type {
  DesktopObserverErrorCode,
  DesktopObserverErrorOptions,
  SerializedDesktopObserverError,
} from "./errors.ts";
export type {
  BackendCallControl,
  BackendCaptureRequest,
  BackendDiffRequest,
  BackendOcrImageRequest,
  BackendOcrWindowRequest,
  BackendUiaTreeRequest,
  CallOptions,
  CaptureOptions,
  CaptureResult,
  CoordinateSpace,
  CropRect,
  DesktopBackend,
  DesktopObserverOptions,
  DiffOptions,
  DiffReason,
  DiffResult,
  DiffThresholds,
  FrameFingerprint,
  ImageSize,
  InspectWindowResult,
  ListWindowsFilter,
  ListWindowsResult,
  NormalizedCropRect,
  NormalizedListWindowsFilter,
  OcrImageOptions,
  OcrLine,
  OcrResult,
  OcrWindowOptions,
  OcrWord,
  PixelCropRect,
  PixelRect,
  SchemaVersion,
  UiaNode,
  UiaTreeOptions,
  UiaTreeResult,
  WindowInfo,
  WindowState,
  WindowTarget,
} from "./types.ts";
