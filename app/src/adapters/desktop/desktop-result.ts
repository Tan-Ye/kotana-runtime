/**
 * 桌面工具结果的公共解析与脱敏。
 *
 * agent-desktop 的每个命令都输出一个 JSON envelope；快照、剪贴板、
 * 截图和命令输出可能包含隐私内容，进入日志或终端前必须脱敏和截断。
 */
import type {
  DesktopToolErrorInfo,
  DesktopToolResult,
} from "../../ports/desktop-tool-executor.js";

/** 单次工具结果进入模型上下文的最大字符数。 */
export const DEFAULT_MAX_RESULT_CHARS = 20_000;

/** 从工具 stdout 中解析出最后一个 JSON 对象。 */
export function parseLastJsonObject(text: string): unknown {
  const trimmed = text.trim();

  if (!trimmed) {
    return undefined;
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    // agents-desktop batch 等命令可能输出多行；取最后一个能解析的对象。
  }

  const lines = trimmed.split(/\r?\n/u).filter((line) => line.trim() !== "");

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      return JSON.parse(lines[index]!);
    } catch {
      continue;
    }
  }

  return undefined;
}

/**
 * 解析 agent-desktop 的 JSON envelope。
 *
 * 格式无效时返回结构化失败，而不是抛给调用方；工具业务失败时保留
 * error.code、error.message 与 disposition.retry。
 */
export function parseDesktopEnvelope(
  text: string,
  tool: string,
  options: {
    readonly startedAt?: number;
    readonly maxChars?: number;
  } = {},
): DesktopToolResult {
  const startedAt = options.startedAt ?? Date.now();
  const maxChars = options.maxChars ?? DEFAULT_MAX_RESULT_CHARS;
  const parsed = parseLastJsonObject(text);

  if (!isRecord(parsed) || typeof parsed["ok"] !== "boolean") {
    return {
      ok: false,
      tool,
      text: "",
      error: {
        code: "INVALID_OUTPUT",
        message: "agent-desktop 输出不是有效的 JSON envelope",
      },
      durationMs: Date.now() - startedAt,
    };
  }

  const ok = parsed["ok"] === true;
  const error = readError(parsed["error"]);
  const data = parsed["data"];

  if (!ok) {
    return {
      ok: false,
      tool,
      text: formatErrorText(error),
      ...(error === undefined ? {} : { error }),
      durationMs: Date.now() - startedAt,
    };
  }

  return {
    ok: true,
    tool,
    ...(data === undefined ? {} : { data }),
    text: truncateText(
      redactSensitiveText(stringifyData(data)),
      maxChars,
    ),
    durationMs: Date.now() - startedAt,
  };
}

/** 把任意数据序列化为稳定文本；无法序列化时退回 String()。 */
function stringifyData(data: unknown): string {
  if (data === undefined) {
    return "{}";
  }

  try {
    return JSON.stringify(data, null, 2);
  } catch {
    return String(data);
  }
}

/** 工具失败时给模型看的文本。 */
function formatErrorText(error: DesktopToolErrorInfo | undefined): string {
  if (error === undefined) {
    return "工具调用失败，但没有返回错误详情。";
  }

  return `${error.code}: ${error.message}${
    error.retry === undefined ? "" : `（retry=${error.retry}）`
  }`;
}

/** 解析 envelope.error。 */
function readError(value: unknown): DesktopToolErrorInfo | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const code = readString(value["code"]);
  const message = readString(value["message"]);

  if (code === undefined || message === undefined) {
    return undefined;
  }

  const disposition = isRecord(value["disposition"])
    ? value["disposition"]
    : undefined;
  const retry =
    disposition === undefined ? undefined : readString(disposition["retry"]);

  return {
    code,
    message,
    ...(retry === undefined ? {} : { retry }),
  };
}

/** 常见的密钥形态；只处理可识别的高风险模式，避免误伤普通文本。 */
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
      /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret)\b(\s*[:=]\s*)["']?[^\s"',;]{8,}/giu,
    replacement: "$1$2***",
  },
  {
    pattern: /\b([A-Za-z0-9_-]*(?:api[_-]?key|token|secret)[A-Za-z0-9_-]*)\s*=\s*[^\s"',;]{8,}/giu,
    replacement: "$1=***",
  },
];

/** 对可能包含密钥的文本做脱敏。 */
export function redactSensitiveText(text: string): string {
  let result = text;

  for (const { pattern, replacement } of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }

  return result;
}

/** 截断过长的工具结果，并明确告知模型如何获取更精确的信息。 */
export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }

  return `${text.slice(0, maxChars)}\n…（结果已截断，原始长度 ${text.length} 字符；请用 desktop_find / desktop_get 精确读取需要的部分）`;
}

/** 判断未知值是否为普通对象。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 读取非空字符串。 */
export function readString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}
