/**
 * 敏感凭据与密钥识别、脱敏工具（纯领域函数，无外部依赖）。
 *
 * 用于阻止明文密码、口令、API Key、Token 等随自动派活流向外部执行者，
 * 并在写入长期记忆或发送记忆抽取前完成脱敏。
 */

const REDACTED_PLACEHOLDER = "[已脱敏]";

/** 英文键值凭据（如 `password:ds123456`、`api_key=xxx`、`token: abc`）；跳过已脱敏占位符。 */
const EN_KV_CREDENTIAL_SOURCE =
  "(?:^|[\\s,，;；/、|\"'`(\\[{])((?:password|passwd|pwd|passcode|secret|api[_-]?key|apikey|access[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|cookie)\\s*[:=：]\\s*)(?!\\[已脱敏\\])([^\\s,，;；\"'`\\)\\]}]{2,})";

/** 中文明确分隔符凭据（如 `密码：ds123456`、`口令是 123456`、`密钥=abc`）；跳过已脱敏占位符。 */
const ZH_KV_CREDENTIAL_SOURCE =
  "((?:密码|口令|通行证|密钥|秘钥|令牌)\\s*(?:[:：=]|是|为)\\s*)(?!\\[已脱敏\\])([^\\s，。；、,;!！?？\"'`\\)\\]}]{2,})";

/** 中文空格分隔且值像真实凭据（至少 4 位 ASCII/数字/符号，避免误伤「密码 校验」）。 */
const ZH_SPACE_CREDENTIAL_SOURCE =
  "((?:密码|口令|密钥|秘钥|令牌)\\s+)(?!\\[已脱敏\\])([A-Za-z0-9!@#$%^&*._\\-+=]{4,})";

/** Bearer 令牌。 */
const BEARER_SOURCE = "(Bearer\\s+)(?!\\[已脱敏\\])([A-Za-z0-9._~+/=-]{8,})";

/** 常见模型/平台密钥前缀。 */
const KNOWN_SECRET_PREFIX_SOURCE =
  "(?:sk-[A-Za-z0-9_-]{12,}|gh[po]_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,})";

/** 私钥块。 */
const PRIVATE_KEY_SOURCE =
  "-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----";

function isAlreadyRedacted(value: string): boolean {
  return (
    value === REDACTED_PLACEHOLDER ||
    value.startsWith("[已脱敏") ||
    value === "***" ||
    value === "sk-***"
  );
}

/**
 * 判断文本是否包含疑似明文密码、口令、API Key、Token 或私钥。
 *
 * 尽量避免误伤正常开发任务（如「修复密码校验 bug」「移除 apiKey 配置」）；
 * 已脱敏为 `[已脱敏]` 的文本返回 `false`。
 */
export function containsCredentialOrSecret(text: string): boolean {
  if (!text || !text.trim()) {
    return false;
  }

  if (new RegExp(PRIVATE_KEY_SOURCE, "iu").test(text)) {
    return true;
  }

  if (new RegExp(KNOWN_SECRET_PREFIX_SOURCE, "u").test(text)) {
    return true;
  }

  for (const [source, flags] of [
    [EN_KV_CREDENTIAL_SOURCE, "giu"],
    [ZH_KV_CREDENTIAL_SOURCE, "giu"],
    [ZH_SPACE_CREDENTIAL_SOURCE, "giu"],
    [BEARER_SOURCE, "giu"],
  ] as const) {
    const regex = new RegExp(source, flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const value = match[2];
      if (value !== undefined && !isAlreadyRedacted(value)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * 将文本中的疑似明文凭据值替换为 `[已脱敏]`，保留键名便于理解语境。
 *
 * 幂等：对已脱敏文本重复调用不会破坏结果。
 */
export function redactSensitiveCredentials(text: string): string {
  if (!text) {
    return text;
  }

  let output = text;

  output = output.replace(
    new RegExp(PRIVATE_KEY_SOURCE, "giu"),
    REDACTED_PLACEHOLDER,
  );

  output = output.replace(
    new RegExp(KNOWN_SECRET_PREFIX_SOURCE, "gu"),
    REDACTED_PLACEHOLDER,
  );

  output = output.replace(
    new RegExp(BEARER_SOURCE, "giu"),
    (_full, prefix: string, value: string) =>
      isAlreadyRedacted(value) ? _full : `${prefix}${REDACTED_PLACEHOLDER}`,
  );

  output = output.replace(
    new RegExp(EN_KV_CREDENTIAL_SOURCE, "giu"),
    (full, prefix: string, value: string) => {
      if (isAlreadyRedacted(value)) {
        return full;
      }
      const leading = full.slice(0, full.length - prefix.length - value.length);
      return `${leading}${prefix}${REDACTED_PLACEHOLDER}`;
    },
  );

  output = output.replace(
    new RegExp(ZH_KV_CREDENTIAL_SOURCE, "giu"),
    (full, prefix: string, value: string) =>
      isAlreadyRedacted(value) ? full : `${prefix}${REDACTED_PLACEHOLDER}`,
  );

  output = output.replace(
    new RegExp(ZH_SPACE_CREDENTIAL_SOURCE, "giu"),
    (full, prefix: string, value: string) =>
      isAlreadyRedacted(value) ? full : `${prefix}${REDACTED_PLACEHOLDER}`,
  );

  return output;
}
