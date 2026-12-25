/** `runtime-doctor` 对外稳定的结构化错误码。 */
export type RuntimeDoctorErrorCode =
  | "INVALID_CONFIG"
  | "INVALID_RANGE_DAYS"
  | "UNSAFE_PATH"
  | "BUNDLE_TOO_LARGE"
  | "INVALID_ZIP_INPUT";

/** `runtime-doctor` 的类型化错误，携带稳定 `code` 便于宿主分类处理。 */
export class RuntimeDoctorError extends Error {
  readonly code: RuntimeDoctorErrorCode;

  constructor(
    code: RuntimeDoctorErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "RuntimeDoctorError";
    this.code = code;
  }
}
