/**
 * 控制面参数与日志脱敏。
 *
 * 控制面请求可能携带 API Key、token、会话正文和长文本。审计与日志只保留
 * 可追溯的最小信息：字段级替换 + 长度截断 + 已知密钥形态兜底。
 */
import { redactSensitiveCredentials } from "../domain/sensitive-text.js";

/** 被替换的敏感值占位。 */
export const REDACTED_VALUE = "[REDACTED]";

/** 截断后追加的说明。 */
const TRUNCATED_SUFFIX = "…（已截断）";

/** 请求体正文摘要的最大字符数。 */
export const MAX_PARAM_SUMMARY_CHARS = 1000;

/** 普通字符串的最大保留字符数。 */
const MAX_STRING_CHARS = 200;

/** 正文类字段的最大保留字符数。 */
const MAX_TEXT_CHARS = 80;

/** 数组最多保留的条目数。 */
const MAX_ARRAY_ITEMS = 20;

/** 对象最多展开的深度。 */
const MAX_DEPTH = 4;

/** 错误文本的最大保留字符数。 */
const MAX_ERROR_CHARS = 300;

/** 字段名命中时整值替换（含复合键名如 deepseekApiKey / botToken），不暴露任何长度或内容。 */
const SENSITIVE_KEY = /(?:api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|id[-_]?token|bot[-_]?token|token|authorization|cookie|secret|password|passwd|passphrase|passcode|credential)/iu;

/** 正文类字段；保留有限长度用于追溯，不写入全文。 */
const TEXT_KEY = /^(?:text|content|message|detail|prompt|reply|reason)$/iu;

/** 常见密钥形态；与桌面结果脱敏保持同一类规则（兼容 JSON 引号键值对）。 */
const SECRET_PATTERNS: readonly {
  readonly pattern: RegExp;
  readonly replacement: string;
}[] = [
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/gu, replacement: "sk-***" },
  {
    pattern: /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/giu,
    replacement: "$1 ***",
  },
  {
    pattern:
      /(["']?\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|passphrase|secret|token)\b["']?\s*[:=]\s*["']?)[^\s"',;}{]{8,}/giu,
    replacement: "$1***",
  },
  {
    pattern:
      /(["']?\b[A-Za-z0-9_-]*(?:api[_-]?key|token|secret|password|passphrase)[A-Za-z0-9_-]*\b["']?\s*[:=]\s*["']?)[^\s"',;}{]{8,}/giu,
    replacement: "$1***",
  },
];

/** 对任意文本做已知密钥形态替换（保留 sk- / Bearer 既有脱敏格式，并兜底脱敏中文凭据与短口令）。 */
export function redactControlText(text: string): string {
  let result = text;

  for (const { pattern, replacement } of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }

  return redactSensitiveCredentials(result);
}

/** 截断文本并明确标注已经截断。 */
export function truncateControlText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const keep = Math.max(1, maxChars - TRUNCATED_SUFFIX.length);
  return `${text.slice(0, keep)}${TRUNCATED_SUFFIX}`;
}

/**
 * 递归脱敏一个值。
 *
 * - 敏感字段名整值替换；
 * - 正文类字段只保留前 80 字符；
 * - 普通字符串最多保留 200 字符；
 * - 数组最多 20 项，对象最多 4 层；
 * - 每段字符串仍会经过密钥形态兜底。
 */
export function redactControlValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) {
    return "[MAX_DEPTH]";
  }

  if (typeof value === "string") {
    // 必须先脱敏再截断，避免跨截断边界的密钥前缀逃逸正则。
    return truncateControlText(redactControlText(value), MAX_STRING_CHARS);
  }

  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === undefined
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => redactControlValue(item, depth + 1));
    return value.length > MAX_ARRAY_ITEMS
      ? [...items, `…（共 ${value.length} 项）`]
      : items;
  }

  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      if (SENSITIVE_KEY.test(key)) {
        result[key] = REDACTED_VALUE;
      } else if (TEXT_KEY.test(key)) {
        result[key] =
          typeof entry === "string"
            ? truncateControlText(redactControlText(entry), MAX_TEXT_CHARS)
            : redactControlValue(entry, depth + 1);
      } else {
        result[key] = redactControlValue(entry, depth + 1);
      }
    }
    return result;
  }

  return "[UNSUPPORTED]";
}

/** 把参数整理成审计里的脱敏摘要文本。 */
export function summarizeControlParams(payload: unknown): string {
  let text: string;

  try {
    const serialized = JSON.stringify(redactControlValue(payload));
    text = serialized === undefined ? "{}" : serialized;
  } catch {
    text = "[无法序列化参数]";
  }

  return truncateControlText(text, MAX_PARAM_SUMMARY_CHARS);
}

/**
 * 把执行结果整理成审计里的摘要。
 *
 * 对话回复不写正文全文，只记录长度与是否带派活/错误。
 */
export function summarizeControlResult(method: string, result: unknown): string {
  if (method === "chat.send" && isRecord(result)) {
    const text = typeof result["text"] === "string" ? result["text"] : "";
    const dispatch = isRecord(result["dispatch"]) ? result["dispatch"] : undefined;
    return summarizeControlParams({
      textLength: text.length,
      dispatchId: dispatch?.["id"] ?? null,
      hasError: result["error"] !== null && result["error"] !== undefined,
      memoryWritten: Array.isArray(result["memoryWritten"])
        ? result["memoryWritten"].length
        : 0,
    });
  }

  return summarizeControlParams(result);
}

/** 把错误整理成可写入审计的文本。 */
export function summarizeControlError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return truncateControlText(redactControlText(message), MAX_ERROR_CHARS);
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
