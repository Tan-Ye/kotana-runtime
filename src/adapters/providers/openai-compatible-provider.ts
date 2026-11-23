import {
  DeepSeekProvider,
  DeepSeekProviderError,
  type DeepSeekProviderOptions,
} from "./deepseek-provider.js";

/** OpenAI 兼容 Provider 的初始化参数。 */
export type OpenAICompatibleProviderOptions = Omit<
  DeepSeekProviderOptions,
  "providerName" | "displayName" | "defaultBaseUrl"
>;

/**
 * 任何提供 OpenAI 兼容 Chat Completions 接口的服务。
 *
 * 与 DeepSeek 适配器共用同一套协议实现：差别只有 Provider 标识，
 * 以及 `KOTANA_BASE_URL` 变成必填（硅基流动、Kimi、GLM 等的地址各不相同）。
 */
export class OpenAICompatibleProvider extends DeepSeekProvider {
  /** 创建 OpenAI 兼容 Provider。 */
  constructor(options: OpenAICompatibleProviderOptions) {
    const baseUrl = options.config.baseUrl?.trim();

    if (!baseUrl) {
      throw new DeepSeekProviderError(
        "configuration",
        "使用 openai 兼容 Provider 时必须设置 KOTANA_BASE_URL（例如 https://api.siliconflow.cn/v1）",
      );
    }

    super({
      ...options,
      providerName: "openai",
      displayName: "OpenAI 兼容",
      defaultBaseUrl: baseUrl,
    });
  }
}
