import { redactControlText } from "../control-plane/redaction.js";

/** 本机用户目录路径脱敏规则：隐藏用户名，保留其余路径语义。 */
const USER_HOME_PATH_PATTERNS: readonly {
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

/**
 * 外发远程嵌入接口前的文本脱敏钩子。
 *
 * 在把记忆正文或查询发往第三方 `/embeddings` 之前，先复用控制面规则
 * 剔除常见 API Key、Bearer Token 与密码键值对，再把本机用户目录中的
 * 用户名替换为 `<user>`，尽量降低私人敏感信息外泄风险。
 */
export function redactMemoryTextForEmbedding(text: string): string {
  let result = redactControlText(text);

  for (const { pattern, replacement } of USER_HOME_PATH_PATTERNS) {
    result = result.replace(pattern, replacement);
  }

  return result;
}

/** 嵌入检索的运行配置；没有配置时表示继续使用本地主题词排序。 */
export interface EmbeddingConfig {
  /** 供应商标识，目前只支持 siliconflow。 */
  readonly provider: string;
  /** 供应商认证密钥；只存在于进程内，不写入数据文件。 */
  readonly apiKey: string;
  /** API 地址。 */
  readonly baseUrl: string;
  /** 嵌入模型名称。 */
  readonly model: string;
}

/** 解析嵌入配置时的可选项。 */
export interface LoadEmbeddingConfigOptions {
  /** 读取配置的环境变量；未提供时使用当前进程环境变量。 */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * 环境变量前缀，默认 `KOTANA_`。
   *
   * 变量名依次为 `<prefix>EMBEDDING_PROVIDER`、`<prefix>EMBEDDING_API_KEY`、
   * `<prefix>EMBEDDING_BASE_URL`、`<prefix>EMBEDDING_MODEL`。
   */
  readonly prefix?: string;
}

/** 默认环境变量前缀，保持与 kotana-runtime 现有 .env 兼容。 */
const DEFAULT_PREFIX = "KOTANA_";

/** 默认 API 地址。 */
const DEFAULT_BASE_URL = "https://api.siliconflow.cn/v1";

/** 默认嵌入模型。 */
const DEFAULT_MODEL = "BAAI/bge-m3";

/** 视为「关闭嵌入检索」的取值；空值表示未配置，走默认开启。 */
const DISABLED_VALUES = new Set(["none", "off", "false", "0"]);

/** 目前支持的嵌入供应商。 */
const SUPPORTED_PROVIDERS = new Set(["siliconflow"]);

/**
 * 从环境变量解析嵌入检索配置（宿主配置层）。
 *
 * 只认四个变量：`<prefix>EMBEDDING_PROVIDER`、`<prefix>EMBEDDING_API_KEY`、
 * `<prefix>EMBEDDING_BASE_URL`、`<prefix>EMBEDDING_MODEL`。语义检索是默认排序器：
 * 未显式设置 provider 时按 siliconflow + BAAI/bge-m3 处理；要关闭必须显式写
 * none/off。缺少 Key 时直接报错并给出下一步，避免用户以为语义检索已经生效。
 */
export function loadEmbeddingConfig(
  options: LoadEmbeddingConfigOptions = {},
): EmbeddingConfig | undefined {
  const env = options.env ?? process.env;
  const prefix = options.prefix ?? DEFAULT_PREFIX;
  const read = (name: string): string => (env[`${prefix}${name}`] ?? "").trim();
  const configuredProvider = read("EMBEDDING_PROVIDER").toLowerCase();

  if (DISABLED_VALUES.has(configuredProvider)) {
    return undefined;
  }

  const provider = configuredProvider || "siliconflow";

  if (!SUPPORTED_PROVIDERS.has(provider)) {
    throw new Error(
      `不支持的嵌入 Provider：${provider}（当前只支持 siliconflow）`,
    );
  }

  const apiKey = read("EMBEDDING_API_KEY");

  if (!apiKey) {
    throw new Error(
      `语义记忆检索默认使用 SiliconFlow，但缺少 ${prefix}EMBEDDING_API_KEY；` +
        `请设置该密钥（模型 ${DEFAULT_MODEL}，地址 ${DEFAULT_BASE_URL}），` +
        `或把 ${prefix}EMBEDDING_PROVIDER 设为 none 关闭语义检索。`,
    );
  }

  return {
    provider,
    apiKey,
    baseUrl: read("EMBEDDING_BASE_URL") || DEFAULT_BASE_URL,
    model: read("EMBEDDING_MODEL") || DEFAULT_MODEL,
  };
}
