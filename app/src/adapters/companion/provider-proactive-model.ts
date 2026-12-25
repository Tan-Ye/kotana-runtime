import { createMessage } from "../../domain/message.js";
import type { Provider } from "../../ports/provider.js";
import type {
  ProactiveMessageModel,
  ProactiveModelRequest,
  ProactiveModelResponse,
} from "companion-presence";

/**
 * 把 Runtime 的 Provider 适配成主动问候需要的极简文本生成端口。
 *
 * 只做请求结构转换，不包含提示词或渠道选择；那些逻辑在
 * companion-presence 内。
 */
export class ProviderProactiveMessageModel implements ProactiveMessageModel {
  private readonly provider: Provider;

  /** 创建适配器。 */
  constructor(provider: Provider) {
    this.provider = provider;
  }

  /** 调用 Provider 生成文本。 */
  async complete(
    request: ProactiveModelRequest,
  ): Promise<ProactiveModelResponse> {
    const response = await this.provider.complete({
      system: request.system,
      messages: request.messages.map((message) =>
        createMessage({ role: "user", content: message.content }),
      ),
      metadata: { purpose: "proactive", channel: "system" },
      ...(request.temperature === undefined
        ? {}
        : { temperature: request.temperature }),
      ...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
    });

    return { content: response.content };
  }
}
