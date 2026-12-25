/** `watch-dispatch` 对外稳定的结构化错误码。 */
export type WatchDispatchErrorCode =
  | "INVALID_CONFIG"
  | "INVALID_SETTINGS"
  | "INVALID_RECORD"
  | "STORAGE_CORRUPTED"
  | "FILE_TOO_LARGE"
  | "UNSAFE_PATH";

/** `watch-dispatch` 的类型化错误，携带稳定 `code`。 */
export class WatchDispatchError extends Error {
  readonly code: WatchDispatchErrorCode;

  constructor(
    code: WatchDispatchErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "WatchDispatchError";
    this.code = code;
  }
}
