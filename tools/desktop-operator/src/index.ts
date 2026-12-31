/**
 * desktop-operator 零副作用库入口（exports["."]）。
 * 导入本模块不会读取 process.argv、不读取环境变量、不访问磁盘或操控窗口。
 * 遵循 TOOLS_API.md：仅导出类、稳定常量与公共类型。
 */
export { DesktopOperator } from "./operator.ts";
export {
  DESKTOP_OPERATOR_ERROR_CODES,
  DesktopOperatorError,
} from "./errors.ts";
export { ALLOWED_KEYS, SCHEMA_VERSION } from "./types.ts";

export type {
  DesktopOperatorErrorCode,
  DesktopOperatorErrorOptions,
  SerializedDesktopOperatorError,
} from "./errors.ts";
export type {
  AllowedKeyName,
  BackendCallControl,
  BackendClickRequest,
  BackendPreflightRequest,
  BackendPressKeyRequest,
  BackendScrollRequest,
  BackendTypeTextRequest,
  CallOptions,
  ClickCount,
  ClickOptions,
  ClickResult,
  CoordinateSpace,
  DesktopOperatorBackend,
  DesktopOperatorOptions,
  FocusPolicy,
  IntPoint,
  MouseButton,
  NormalizedPoint,
  NormalizedRegionRect,
  PixelPoint,
  PixelRect,
  PixelRegionRect,
  PointInput,
  PreflightOptions,
  PreflightResult,
  PressKeyOptions,
  PressKeyResult,
  RegionRect,
  ResolvedPoint,
  SchemaVersion,
  ScrollOptions,
  ScrollResult,
  TypeTextOptions,
  TypeTextResult,
  WindowSnapshot,
  WindowState,
  WindowTarget,
} from "./types.ts";
