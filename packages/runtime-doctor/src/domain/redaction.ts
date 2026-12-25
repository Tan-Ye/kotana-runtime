/**
 * 诊断包脱敏。
 *
 * 规则与 app 的控制面脱敏保持一致，但诊断包面对的是整行日志与 JSONL，
 * 因此这里同时处理「字段级替换」「密钥形态兜底」「长度截断」三层。
 */

/** 敏感字段整值替换占位。 */
export const REDACTED_VALUE = "[REDACTED]";

/** 正文类字段替换占位。 */
export const REDACTED_TEXT = "[REDACTED_TEXT]";

/** 单行最大字符数。 */
export const MAX_LINE_CHARS = 1000;

/** 普通字符串最大字符数。 */
export const MAX_STRING_CHARS = 200;

/** 截断标记。 */
const TRUNCATION_MARK = "…[TRUNCATED]";

/** 明确属于 token 计数而非令牌凭据的字段名白名单。 */
const TOKEN_COUNT_KEY =
  /^(?:prompt|completion|input|output|total|max|used|remaining)[_-]?tokens?$|token[_-]?count$/iu;

/** 字段名命中时整值替换（支持常见复合前缀/后缀，避开 token 计数字段）。 */
const SENSITIVE_KEY_CI =
  /(?:^|[-_])(?:api[-_]?key|apikey|token|authorization|auth[-_]?header|cookie|secret|password|passwd|passphrase|credential|credentials|private[-_]?key)$/iu;
const SENSITIVE_KEY_CAMEL =
  /(?:ApiKey|AccessToken|RefreshToken|IdToken|BotToken|SessionToken|SecretKey|PrivateKey|AuthHeader|Password)$/u;

/** 正文类字段；整值替换为固定占位，不保留正文片段。 */
const TEXT_KEY =
  /^(?:text|content|message|messages|userMessage|assistantReply|systemPrompt|prompt|reply|detail|params|result|stdout|stderr|body|query|clipboard)$/iu;

/** 常见密钥形态。 */
const SECRET_PATTERNS: readonly {
  readonly pattern: RegExp;
  readonly replacement: string;
}[] = [
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/gu, replacement: "sk-***" },
  { pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/gu, replacement: "gh***" },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/gu, replacement: "github_pat_***" },
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/gu, replacement: "AIza***" },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/gu, replacement: "AKIA***" },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/gu,
    replacement: "jwt.***",
  },
  {
    pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/giu,
    replacement: "$1 ***",
  },
  {
    pattern: /(https?:\/\/)([^:@\s/]+):([^@\s/]+)@/giu,
    replacement: "$1$2:***@ ",
  },
  {
    pattern:
      /\b([A-Za-z0-9_-]*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|token)[A-Za-z0-9_-]*)\b(\s*[:=]\s*)["']?[^\s"',;]{8,}/giu,
    replacement: "$1$2***",
  },
];

/** 用户主目录用户名脱敏。 */
const USER_HOME_PATTERNS: readonly {
  readonly pattern: RegExp;
  readonly replacement: string;
}[] = [
  {
    pattern: /([A-Za-z]:[\\/]+Users[\\/]+)([^\\/\s"'<>|]+)/giu,
    replacement: "$1<user>",
  },
  {
    pattern: /(\/(?:Users|home)\/)([^/\s"'<>|]+)/gu,
    replacement: "$1<user>",
  },
];

/** 判断字段名是否为敏感凭据字段。 */
function isSensitiveKey(key: string): boolean {
  if (TOKEN_COUNT_KEY.test(key)) {
    return false;
  }
  return (
    SENSITIVE_KEY_CI.test(key) ||
    SENSITIVE_KEY_CAMEL.test(key) ||
    /^(?:auth|cookie)$/iu.test(key)
  );
}

/** 对普通文本做密钥形态替换。 */
export function redactSecretPatterns(text: string): string {
  let result = text;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result.trimEnd();
}

/** 对本机路径中的用户名片段做脱敏占位。 */
export function redactUserHomePath(text: string): string {
  let result = text;
  for (const { pattern, replacement } of USER_HOME_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

/** 截断到最大字符数，并追加标记。 */
export function truncateLine(text: string, maxChars = MAX_LINE_CHARS): string {
  if (text.length <= maxChars) {
    return text;
  }
  const keep = Math.max(0, maxChars - TRUNCATION_MARK.length);
  return `${text.slice(0, keep)}${TRUNCATION_MARK}`;
}

/** 递归脱敏一个已解析的 JSON 值（先脱敏再截断，避免密钥被腰斩泄露）。 */
export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 5) {
    return "[MAX_DEPTH]";
  }

  if (typeof value === "string") {
    const redacted = redactSecretPatterns(value);
    if (redacted.length <= MAX_STRING_CHARS) {
      return redacted;
    }
    const keep = Math.max(0, MAX_STRING_CHARS - TRUNCATION_MARK.length);
    return `${redacted.slice(0, keep)}${TRUNCATION_MARK}`;
  }

  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactValue(item, depth + 1));
  }

  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};

    for (const [key, entry] of Object.entries(record)) {
      if (isSensitiveKey(key)) {
        result[key] = REDACTED_VALUE;
      } else if (TEXT_KEY.test(key)) {
        result[key] = REDACTED_TEXT;
      } else {
        result[key] = redactValue(entry, depth + 1);
      }
    }

    return result;
  }

  return "[UNSUPPORTED]";
}

/** 一行脱敏结果。 */
export interface RedactedLine {
  /** 脱敏后的文本；损坏 JSON 会退回文本脱敏。 */
  readonly text: string;
  /** 是否改写过内容。 */
  readonly redacted: boolean;
  /** 原行是否为损坏 JSON。 */
  readonly corrupt: boolean;
}

/**
 * 脱敏一行 JSONL。
 *
 * 优先解析 JSON 做字段级替换；解析失败时退回文本脱敏并标记损坏，
 * 让调用方可以跳过坏行但不中断导出。
 */
export function redactJsonLine(line: string): RedactedLine {
  const trimmed = line.trim();

  if (trimmed === "") {
    return { text: "", redacted: false, corrupt: false };
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const text = truncateLine(redactSecretPatterns(trimmed));
    return {
      text,
      redacted: text !== trimmed,
      corrupt: true,
    };
  }

  const redactedValue = redactValue(parsed);
  const text = truncateLine(JSON.stringify(redactedValue));
  return {
    text,
    redacted: text !== trimmed,
    corrupt: false,
  };
}

/** 脱敏一行普通文本日志。 */
export function redactTextLine(line: string): RedactedLine {
  const text = truncateLine(redactSecretPatterns(line));
  return {
    text,
    redacted: text !== line,
    corrupt: false,
  };
}
