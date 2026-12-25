import { CompanionPresenceError } from "./errors.js";

/** 判断字符串是否为可解析的 ISO 时间戳。 */
export function isValidIsoTimestamp(value: string): boolean {
  const normalized = value.trim();
  if (!normalized) {
    return false;
  }

  return Number.isFinite(Date.parse(normalized));
}

/** ISO 时间戳的最小规范化：非法值直接报错，不静默替换成当前时间。 */
export function normalizeIsoTimestamp(value: string, field = "时间"): string {
  const normalized = value.trim();
  const timestamp = Date.parse(normalized);

  if (!normalized || !Number.isFinite(timestamp)) {
    throw new CompanionPresenceError(
      "INVALID_TIMESTAMP",
      `${field}必须是有效的 ISO 时间：${value}`,
    );
  }

  return new Date(timestamp).toISOString();
}
