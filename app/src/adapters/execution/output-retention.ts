/** stderr 默认保留的最新字符数。 */
export const DEFAULT_STDERR_TAIL_MAX_CHARS = 8_000;

/** stdout 默认保留的最新字符数。 */
export const DEFAULT_STDOUT_TAIL_MAX_CHARS = 64_000;

/** stdout 行数默认保留上限。 */
export const DEFAULT_STDOUT_MAX_LINES = 2_000;

/** 结构化进度事件默认保留上限。 */
export const DEFAULT_EVENTS_MAX_COUNT = 500;

/**
 * 追加文本并保留**真实尾部**（最新 `maxChars` 字符）。
 *
 * 当新内容导致总长度超过上限时，从开头裁切旧内容，确保末尾报错/结论不丢失。
 */
export function appendTailText(
  current: string,
  chunk: string,
  maxChars: number,
): string {
  if (maxChars <= 0) return "";
  const combined = current + chunk;
  if (combined.length <= maxChars) {
    return combined;
  }
  return combined.slice(combined.length - maxChars);
}

/**
 * 对任意文本执行尾部截断，保留最后 `maxChars` 字符。
 */
export function truncateTailText(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  return text.slice(text.length - maxChars);
}

/**
 * 向数组追加元素并保留**最新** `maxItems` 条。
 */
export function pushBoundedTail<T>(
  list: T[],
  item: T,
  maxItems: number,
): void {
  if (maxItems <= 0) {
    list.length = 0;
    return;
  }
  list.push(item);
  if (list.length > maxItems) {
    list.splice(0, list.length - maxItems);
  }
}
