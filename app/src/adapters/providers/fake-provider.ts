import type {
  Provider,
  ProviderRequest,
  ProviderResponse,
  ProviderStreamEvent,
} from "../../ports/provider.js";

/** FakeProvider 的初始化参数。 */
export interface FakeProviderOptions {
  /** Provider 名称，默认是 fake。 */
  name?: string;
  /** 按调用顺序返回的预设响应。 */
  responses?: readonly ProviderResponse[];
  /** 预设响应耗尽后的默认响应。 */
  defaultResponse?: ProviderResponse;
}

/** FakeProvider 在没有更多预设响应时返回的默认结果。 */
const DEFAULT_RESPONSE: ProviderResponse = {
  content: "FakeProvider 默认响应",
  toolCalls: [],
  finishReason: "stop",
};

/**
 * 用于离线开发和测试的模型 Provider。
 *
 * FakeProvider 不访问网络，也不模拟任何具体供应商协议；它只按预设顺序
 * 返回规范化响应，并记录收到的请求。
 */
export class FakeProvider implements Provider {
  /** Provider 的稳定名称。 */
  readonly name: string;

  /** 等待返回的响应队列。 */
  private readonly responseQueue: ProviderResponse[];

  /** 收到过的请求历史。 */
  private readonly requestHistory: ProviderRequest[] = [];

  /** 预设响应用完后的回退响应。 */
  private readonly fallbackResponse: ProviderResponse;

  /** 创建一个可脚本化的 FakeProvider。 */
  constructor(options: FakeProviderOptions = {}) {
    this.name = options.name?.trim() || "fake";
    this.responseQueue = [...(options.responses ?? [])];
    this.fallbackResponse = options.defaultResponse ?? DEFAULT_RESPONSE;
  }

  /** 返回请求历史的只读副本，避免调用方修改内部状态。 */
  get requests(): readonly ProviderRequest[] {
    return [...this.requestHistory];
  }

  /** 添加一个将在后续调用中返回的预设响应。 */
  enqueueResponse(response: ProviderResponse): void {
    this.responseQueue.push(response);
  }

  /** 清空已经记录的请求，不影响待返回的响应队列。 */
  clearRequests(): void {
    this.requestHistory.length = 0;
  }

  /** 记录请求，并按队列顺序返回响应。 */
  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    this.requestHistory.push(request);
    return this.responseQueue.shift() ?? this.fallbackResponse;
  }

  /** 将完整响应拆成最小文本流，供离线 UI 和测试验证流式接口。 */
  async *stream(request: ProviderRequest): AsyncIterable<ProviderStreamEvent> {
    const response = await this.complete(request);

    if (response.content) {
      yield { type: "text.delta", text: response.content };
    }

    yield { type: "completed", response };
  }
}


