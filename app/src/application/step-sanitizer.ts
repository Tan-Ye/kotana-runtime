/**
 * 派活步骤脱敏。
 *
 * agent 的工具参数、输出与思考摘要可能包含路径、密钥或个人信息；
 * 落盘前统一脱敏并截断。不写入截图、剪贴板与完整 stderr。
 */

/** 常见密钥形态；命中后替换为占位符。 */
const SECRET_PATTERNS: readonly { readonly pattern: RegExp; readonly replacement: string }[] = [
  { pattern: /(sk-[A-Za-z0-9_-]{8,})/gu, replacement: "sk-***" },
  { pattern: /(Bearer\s+)[A-Za-z0-9._-]{8,}/giu, replacement: "$1***" },
  {
    pattern: /((?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?)[^\s"',}]+/giu,
    replacement: "$1***",
  },
];

/** 单条步骤 detail 的最大长度。 */
const MAX_DETAIL_CHARS = 500;

/** 脱敏并截断一段步骤文本。 */
export function sanitizeStepText(
  text: string,
  max = MAX_DETAIL_CHARS,
): string {
  let result = text;

  for (const { pattern, replacement } of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }

  result = result.replace(/\s+/gu, " ").trim();

  return result.length <= max ? result : `${result.slice(0, max)}…`;
}
