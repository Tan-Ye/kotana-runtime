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
}

/** 默认 API 地址。 */
const DEFAULT_BASE_URL = "https://api.siliconflow.cn/v1";

/** 默认嵌入模型。 */
const DEFAULT_MODEL = "BAAI/bge-m3";

/** 视为「关闭嵌入检索」的取值。 */
const DISABLED_VALUES = new Set(["", "none", "off", "false", "0"]);

/** 目前支持的嵌入供应商。 */
const SUPPORTED_PROVIDERS = new Set(["siliconflow"]);

/**
 * 从环境变量解析嵌入检索配置。
 *
 * 只认四个变量：`KOTANA_EMBEDDING_PROVIDER`、`KOTANA_EMBEDDING_API_KEY`、
 * `KOTANA_EMBEDDING_BASE_URL`、`KOTANA_EMBEDDING_MODEL`。默认关闭，
 * 只有显式设置 provider 才启用，避免「有 Key 就偷偷联网」；
 * 配置不完整时直接报错，否则用户会以为语义检索已经生效。
 */
export function loadEmbeddingConfig(
  options: LoadEmbeddingConfigOptions = {},
): EmbeddingConfig | undefined {
  const env = options.env ?? process.env;
  const provider = (env.KOTANA_EMBEDDING_PROVIDER ?? "").trim().toLowerCase();

  if (DISABLED_VALUES.has(provider)) {
    return undefined;
  }

  if (!SUPPORTED_PROVIDERS.has(provider)) {
    throw new Error(
      `不支持的嵌入 Provider：${provider}（当前只支持 siliconflow）`,
    );
  }

  const apiKey = (env.KOTANA_EMBEDDING_API_KEY ?? "").trim();

  if (!apiKey) {
    throw new Error(
      "已启用嵌入检索，但缺少 KOTANA_EMBEDDING_API_KEY；请补上密钥或把 KOTANA_EMBEDDING_PROVIDER 设为 none",
    );
  }

  return {
    provider,
    apiKey,
    baseUrl: (env.KOTANA_EMBEDDING_BASE_URL ?? "").trim() || DEFAULT_BASE_URL,
    model: (env.KOTANA_EMBEDDING_MODEL ?? "").trim() || DEFAULT_MODEL,
  };
}
