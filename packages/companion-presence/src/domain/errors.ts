/** `companion-presence` 对外稳定的结构化错误码。 */
export type CompanionPresenceErrorCode =
  | "INVALID_PERSONA"
  | "INVALID_SETTINGS"
  | "INVALID_TIMESTAMP"
  | "INVALID_CHANNEL"
  | "DUPLICATE_CHANNEL"
  | "EMPTY_MESSAGE"
  | "ALREADY_FIRING"
  | "BLOCKED_BY_GUARD"
  | "ALL_CHANNELS_FAILED"
  | "INVALID_CONFIG"
  | "STORAGE_CORRUPTED";

/**
 * `companion-presence` 的类型化错误基类。
 *
 * 对齐 `docs/TOOLS_API.md` 原则 7：携带稳定 `code` 与可读中文 `message`，
 * 便于宿主按 `code` 映射到可操作提示，无需解析错误文本。
 */
export class CompanionPresenceError extends Error {
  /** 稳定错误码。 */
  readonly code: CompanionPresenceErrorCode;

  /** 创建结构化错误。 */
  constructor(
    code: CompanionPresenceErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "CompanionPresenceError";
    this.code = code;
  }
}
