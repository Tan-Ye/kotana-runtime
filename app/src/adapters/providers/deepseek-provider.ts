import type {
  Message,
  MessageToolCall,
} from "../../domain/message.js";
import type {
  Provider,
  ProviderRequest,
  ProviderResponse,
  ProviderToolCall,
  ProviderToolDefinition,
  ProviderStreamToolCallDelta,
} from "../../ports/provider.js";
import type { ProviderConfig } from "../../ports/provider-config.js";
import type { ProviderStreamEvent } from "../../ports/provider.js";
import { createAbortError, RequestRateLimiter } from "./request-rate-limiter.js";

/** DeepSeek Provider 支持的错误类别。 */
export type DeepSeekProviderErrorKind =
  | "configuration"
  | "network"
  | "http"
  | "response";

/** DeepSeek 适配器抛出的统一错误。 */
export class DeepSeekProviderError extends Error {
  /** 错误类别。 */
  readonly kind: DeepSeekProviderErrorKind;
  /** HTTP 状态码；非 HTTP 错误不设置。 */
  readonly statusCode?: number;

  /** 创建 DeepSeek 适配器错误。 */
  constructor(
    kind: DeepSeekProviderErrorKind,
    message: string,
    statusCode?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DeepSeekProviderError";
    this.kind = kind;
    if (statusCode !== undefined) {
      this.statusCode = statusCode;
    }
  }
}

/** DeepSeek Provider 的初始化参数。 */
export interface DeepSeekProviderOptions {
  /** 模型无关的 Provider 配置。 */
  readonly config: ProviderConfig;
  /** Provider 标识；OpenAI 兼容适配器复用时传入自己的名字。 */
  readonly providerName?: string;
  /** 出现在错误文案里的显示名。 */
  readonly displayName?: string;
  /** 未设置 baseUrl 时使用的默认 API 地址。 */
  readonly defaultBaseUrl?: string;
  /** 可注入 HTTP 实现，默认使用 Node.js 全局 fetch。 */
  readonly fetch?: typeof fetch;
  /** 可注入等待函数，便于测试退避策略。 */
  readonly sleep?: (delayMs: number) => Promise<void>;
  /** 可注入限流器；未提供时按 config 创建。 */
  readonly rateLimiter?: RequestRateLimiter;
}

/** DeepSeek 默认 OpenAI 兼容 API 地址。 */
const DEFAULT_BASE_URL = "https://api.deepseek.com";
/** 当前适配器调用的 Chat Completions 路径。 */
const CHAT_COMPLETIONS_PATH = "/chat/completions";
/** 直接构造 Provider 时的默认最大重试次数。 */
const DEFAULT_MAX_RETRIES = 2;
/** 直接构造 Provider 时的默认退避时间。 */
const DEFAULT_RETRY_DELAY_MS = 250;

/** DeepSeek Chat Completions Provider。 */
export class DeepSeekProvider implements Provider {
  /** Provider 的稳定名称。 */
  readonly name: string;

  /** 出现在错误文案里的显示名。 */
  private readonly displayName: string;

  /** 未设置 baseUrl 时使用的默认 API 地址。 */
  private readonly defaultBaseUrl: string;

  /** 已校验的 Provider 配置。 */
  private readonly config: ProviderConfig;

  /** HTTP 请求实现。 */
  private readonly fetchImpl: typeof fetch;

  /** 失败后的最大重试次数。 */
  private readonly maxRetries: number;

  /** 指数退避的基础等待时间。 */
  private readonly retryDelayMs: number;

  /** 等待实现。 */
  private readonly sleepImpl: (delayMs: number) => Promise<void>;

  /** Provider 请求限流器。 */
  private readonly rateLimiter: RequestRateLimiter;

  /** 创建 DeepSeek Provider。 */
  constructor(options: DeepSeekProviderOptions) {
    const providerName = options.providerName ?? "deepseek";
    const displayName = options.displayName ?? "DeepSeek";

    this.name = providerName;
    this.displayName = displayName;
    this.defaultBaseUrl = options.defaultBaseUrl ?? DEFAULT_BASE_URL;

    if (options.config.provider !== providerName) {
      throw new DeepSeekProviderError(
        "configuration",
        `${displayName} Provider 配置的 provider 必须是 ${providerName}：${options.config.provider}`,
      );
    }

    if (!options.config.model) {
      throw new DeepSeekProviderError(
        "configuration",
        `${displayName} Provider 缺少 model`,
      );
    }

    if (!Number.isInteger(options.config.timeoutMs) || options.config.timeoutMs <= 0) {
      throw new DeepSeekProviderError(
        "configuration",
        `${displayName} Provider 的 timeoutMs 必须是正整数`,
      );
    }

    const maxRetries = options.config.maxRetries ?? DEFAULT_MAX_RETRIES;
    const retryDelayMs = options.config.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new DeepSeekProviderError(
        "configuration",
        `${displayName} Provider 的 maxRetries 必须是非负整数`,
      );
    }

    if (!Number.isInteger(retryDelayMs) || retryDelayMs < 0) {
      throw new DeepSeekProviderError(
        "configuration",
        `${displayName} Provider 的 retryDelayMs 必须是非负整数`,
      );
    }

    this.config = options.config;
    this.fetchImpl = options.fetch ?? fetch;
    this.maxRetries = maxRetries;
    this.retryDelayMs = retryDelayMs;
    this.sleepImpl = options.sleep ?? delay;
    this.rateLimiter =
      options.rateLimiter ??
      new RequestRateLimiter({
        maxRequests: options.config.rateLimitMaxRequests ?? 0,
        windowMs: options.config.rateLimitWindowMs ?? 60_000,
        sleep: options.sleep ?? delay,
      });
  }

  /** 调用 DeepSeek；只对网络错误、429 和 5xx 错误进行指数退避重试。 */
  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    for (let retryIndex = 0; ; retryIndex += 1) {
      try {
        return await this.completeOnce(request);
      } catch (error) {
        if (!this.shouldRetry(error) || retryIndex >= this.maxRetries) {
          throw error;
        }

        const delayMs = this.retryDelayMs * 2 ** retryIndex;
        await this.sleepImpl(delayMs);
      }
    }
  }

  /**
   * 以异步事件流返回 DeepSeek SSE 响应。
   * 文本和工具调用先以增量事件暴露，最后发送 completed 事件。
   */
  async *stream(request: ProviderRequest): AsyncIterable<ProviderStreamEvent> {
    // 流式响应已经向调用方发出增量后不能安全重试，否则会重复输出；
    // 因此流式请求只限流和超时，不在中途自动重放。
    yield* this.streamOnce(request);
  }

  /** 执行一次流式 HTTP 请求。 */
  private async *streamOnce(request: ProviderRequest): AsyncIterable<ProviderStreamEvent> {
    this.ensureApiKey();
    await this.rateLimiter.acquire(request.signal);
    const controller = new AbortController();
    const signal = combineAbortSignals(request.signal, controller.signal);
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.config.timeoutMs);

    try {
      const response = await this.fetchImpl(this.getEndpoint(), {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({ ...this.createRequestBody(request), stream: true }),
        signal,
      });

      if (!response.ok) {
        const detail = await readErrorDetail(response);
        throw new DeepSeekProviderError(
          "http",
          `DeepSeek 请求失败：HTTP ${response.status}：${detail}`,
          response.status,
        );
      }

      if (!response.body) {
        throw new DeepSeekProviderError("response", "DeepSeek 流式响应缺少 body");
      }

      yield* parseDeepSeekStream(response.body);
    } catch (error) {
      if (request.signal?.aborted) {
        throw createAbortError();
      }

      if (error instanceof DeepSeekProviderError) {
        throw error;
      }

      if (timedOut) {
        throw new DeepSeekProviderError(
          "network",
          `DeepSeek 请求超时：${this.config.timeoutMs}ms`,
          undefined,
          { cause: error },
        );
      }

      throw new DeepSeekProviderError(
        "network",
        `DeepSeek 网络请求失败：${formatError(error)}`,
        undefined,
        { cause: error },
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  /** 执行一次不带重试的 HTTP 请求。 */
  private async completeOnce(request: ProviderRequest): Promise<ProviderResponse> {
    this.ensureApiKey();
    await this.rateLimiter.acquire(request.signal);
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.config.timeoutMs);

    try {
      const response = await this.fetchImpl(this.getEndpoint(), {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(this.createRequestBody(request)),
        signal: combineAbortSignals(request.signal, controller.signal),
      });
      if (!response.ok) {
        const detail = await readErrorDetail(response);
        throw new DeepSeekProviderError(
          "http",
          `DeepSeek 请求失败：HTTP ${response.status}：${detail}`,
          response.status,
        );
      }

      const body = await readJson(response);

      return parseProviderResponse(body);
    } catch (error) {
      if (request.signal?.aborted) {
        throw createAbortError();
      }

      if (error instanceof DeepSeekProviderError) {
        throw error;
      }

      if (timedOut) {
        throw new DeepSeekProviderError(
          "network",
          `DeepSeek 请求超时：${this.config.timeoutMs}ms`,
          undefined,
          { cause: error },
        );
      }

      throw new DeepSeekProviderError(
        "network",
        `DeepSeek 网络请求失败：${formatError(error)}`,
        undefined,
        { cause: error },
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * 在真正发起模型请求前校验 API Key。
   *
   * 构造阶段允许缺少 Key，这样没有配置的 Runtime 仍能启动并打开设置中心；
   * 只有用户真正调用模型时才返回可读的配置错误。
   */
  private ensureApiKey(): void {
    if (!this.config.apiKey) {
      throw new DeepSeekProviderError(
        "configuration",
        `${this.displayName} Provider 缺少 apiKey，请在值班台设置中心配置；保存后 Runtime 会自动重启并生效`,
      );
    }
  }

  /** 判断错误是否属于安全的瞬时错误。 */
  private shouldRetry(error: unknown): boolean {
    if (!(error instanceof DeepSeekProviderError)) {
      return false;
    }

    return (
      error.kind === "network" ||
      (error.kind === "http" &&
        (error.statusCode === 429 || (error.statusCode !== undefined && error.statusCode >= 500)))
    );
  }

  /** 获取 Chat Completions 请求地址。 */
  private getEndpoint(): string {
    const baseUrl = (this.config.baseUrl ?? this.defaultBaseUrl).replace(/\/+$/, "");

    return baseUrl.endsWith(CHAT_COMPLETIONS_PATH)
      ? baseUrl
      : `${baseUrl}${CHAT_COMPLETIONS_PATH}`;
  }

  /** 将 Runtime 请求转换为 DeepSeek Chat Completions 请求。 */
  private createRequestBody(request: ProviderRequest): DeepSeekRequestBody {
    const messages: DeepSeekMessage[] = request.messages.map(toDeepSeekMessage);
    const imageAttachments = (request.attachments ?? []).filter(
      (item) => item.kind === "image",
    );
    if (imageAttachments.length > 0) {
      let targetIndex = -1;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i]!.role === "user") {
          targetIndex = i;
          break;
        }
      }
      if (targetIndex >= 0) {
        const target = messages[targetIndex]!;
        const textContent = typeof target.content === "string" ? target.content : "";
        messages[targetIndex] = {
          role: "user",
          content: [
            { type: "text", text: textContent },
            ...imageAttachments.map((img) => ({
              type: "image_url" as const,
              image_url: {
                url: `data:${img.mimeType};base64,${img.dataBase64}`,
              },
            })),
          ],
        };
      }
    }
    const system = request.system?.trim();

    return {
      model: request.model?.trim() || this.config.model!,
      // DeepSeek 把系统提示当成一条 system 消息，必须排在会话消息之前。
      messages: system
        ? [{ role: "system", content: system }, ...messages]
        : messages,
      ...(request.tools?.length
        ? { tools: request.tools.map(toDeepSeekTool) }
        : {}),
      ...(request.temperature === undefined
        ? {}
        : { temperature: request.temperature }),
      ...(request.maxTokens === undefined
        ? {}
        : { max_tokens: request.maxTokens }),
      stream: false,
    };
  }
}

/** 等待指定毫秒；单独封装以便测试和未来替换调度策略。 */
function delay(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/** 解析 DeepSeek SSE 响应并聚合为模型无关流事件。 */
async function* parseDeepSeekStream(
  body: ReadableStream<Uint8Array>,
): AsyncIterable<ProviderStreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const toolCalls = new Map<number, { id: string; name: string; argumentsText: string }>();
  let content = "";
  let finishReason: ProviderResponse["finishReason"] = "stop";
  let usage: ProviderResponse["usage"];
  let buffer = "";

  try {
    while (true) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value ?? new Uint8Array(), { stream: !chunk.done });
      if (chunk.done && buffer) {
        // 某些 HTTP 实现不会在最后一条 SSE 数据后补换行。
        buffer += "\n\n";
      }
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const event = parseSseLine(line);
        if (!event) continue;
        if (event === "[DONE]") {
          continue;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(event);
        } catch (error) {
          throw new DeepSeekProviderError(
            "response",
            `DeepSeek 流事件不是有效 JSON：${event.slice(0, 200)}`,
            undefined,
            { cause: error },
          );
        }
        const delta = parseStreamDelta(parsed);
        if (delta.text) {
          content += delta.text;
          yield { type: "text.delta", text: delta.text };
        }
        for (const tool of delta.toolCalls) {
          const current = toolCalls.get(tool.index) ?? { id: "", name: "", argumentsText: "" };
          current.id += tool.id ?? "";
          current.name += tool.name ?? "";
          current.argumentsText += tool.argumentsText ?? "";
          toolCalls.set(tool.index, current);
          yield tool;
        }
        if (delta.finishReason) finishReason = toFinishReason(delta.finishReason, toolCalls.size > 0);
        if (delta.usage) usage = delta.usage;
      }

      if (chunk.done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  const normalizedToolCalls: ProviderToolCall[] = [...toolCalls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, item]) => {
      let args: unknown;
      try { args = JSON.parse(item.argumentsText || "{}"); }
      catch (error) { throw new DeepSeekProviderError("response", `DeepSeek 流式工具参数不是有效 JSON：${item.name}`, undefined, { cause: error }); }
      if (!isRecord(args)) throw new DeepSeekProviderError("response", `DeepSeek 流式工具参数必须是对象：${item.name}`);
      return { id: item.id || `tool-call-${index}`, name: item.name, arguments: args };
    });

  yield {
    type: "completed",
    response: {
      content,
      toolCalls: normalizedToolCalls,
      finishReason: normalizedToolCalls.length > 0 && finishReason === "stop" ? "tool_call" : finishReason,
      ...(usage === undefined ? {} : { usage }),
    },
  };
}

/** 解析单行 SSE data 字段。 */
function parseSseLine(line: string): string | undefined {
  if (!line.startsWith("data:")) return undefined;
  return line.slice(5).trim();
}

/** 从 DeepSeek 流事件中读取增量字段。 */
function parseStreamDelta(body: unknown): { text: string; toolCalls: ProviderStreamToolCallDelta[]; finishReason?: unknown; usage?: ProviderResponse["usage"] } {
  if (!isRecord(body) || !Array.isArray(body.choices)) throw new DeepSeekProviderError("response", "DeepSeek 流事件格式无效");
  const streamUsage = isRecord(body.usage) ? parseUsage(body.usage) : undefined;
  if (body.choices.length === 0) {
    return { text: "", toolCalls: [], ...(streamUsage === undefined ? {} : { usage: streamUsage }) };
  }
  const choice = body.choices[0];
  if (!isRecord(choice)) throw new DeepSeekProviderError("response", "DeepSeek 流事件缺少 choice");
  const delta = isRecord(choice.delta) ? choice.delta : {};
  const toolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls.flatMap((item): ProviderStreamToolCallDelta[] => {
    if (!isRecord(item) || typeof item.index !== "number" || !isRecord(item.function)) return [];
    return [{ type: "tool-call.delta", index: item.index, ...(typeof item.id === "string" ? { id: item.id } : {}), ...(typeof item.function.name === "string" ? { name: item.function.name } : {}), ...(typeof item.function.arguments === "string" ? { argumentsText: item.function.arguments } : {}) }];
  }) : [];
  return { text: typeof delta.content === "string" ? delta.content : "", toolCalls, finishReason: choice.finish_reason, ...(streamUsage === undefined ? {} : { usage: streamUsage }) };
}

/** 组合外部取消信号和当前请求的超时信号。 */
function combineAbortSignals(...signals: (AbortSignal | undefined)[]): AbortSignal {
  const active = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  if (active.length === 0) return new AbortController().signal;
  if (active.length === 1) return active[0]!;
  return AbortSignal.any(active);
}

/** DeepSeek Chat Completions 请求体的最小结构。 */
interface DeepSeekRequestBody {
  readonly model: string;
  readonly messages: readonly DeepSeekMessage[];
  readonly tools?: readonly DeepSeekTool[];
  readonly temperature?: number;
  readonly max_tokens?: number;
  readonly stream: false;
}

/** OpenAI 兼容多模态用户消息片段。 */
type DeepSeekContentPart =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image_url";
      readonly image_url: { readonly url: string };
    };

/** DeepSeek 消息结构。 */
type DeepSeekMessage =
  | {
      readonly role: "system" | "user" | "assistant";
      readonly content: string | readonly DeepSeekContentPart[];
    }
  | {
      readonly role: "assistant";
      readonly content: string | null;
      readonly tool_calls?: readonly DeepSeekToolCall[];
    }
  | {
      readonly role: "tool";
      readonly content: string;
      readonly tool_call_id: string;
    };

/** DeepSeek 工具定义结构。 */
interface DeepSeekTool {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description?: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  };
}

/** DeepSeek 工具调用结构。 */
interface DeepSeekToolCall {
  readonly id: string;
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}

/** 将 Runtime 消息转换为 DeepSeek 消息。 */
function toDeepSeekMessage(message: Message): DeepSeekMessage {
  if (message.role === "tool") {
    return {
      role: "tool",
      content: message.content,
      tool_call_id: message.toolCallId!,
    };
  }

  if (message.role === "assistant") {
    return {
      role: "assistant",
      content: message.content || null,
      ...(message.toolCalls?.length
        ? { tool_calls: message.toolCalls.map(toDeepSeekToolCall) }
        : {}),
    };
  }

  return {
    role: message.role,
    content: message.content,
  };
}

/** 将 Runtime 工具调用转换为 DeepSeek 工具调用。 */
function toDeepSeekToolCall(toolCall: MessageToolCall): DeepSeekToolCall {
  return {
    id: toolCall.id,
    type: "function",
    function: {
      name: toolCall.name,
      arguments: JSON.stringify(toolCall.arguments),
    },
  };
}

/** 将 Runtime 工具定义转换为 DeepSeek 函数工具。 */
function toDeepSeekTool(tool: ProviderToolDefinition): DeepSeekTool {
  return {
    type: "function",
    function: {
      name: tool.name,
      ...(tool.description === undefined ? {} : { description: tool.description }),
      parameters: tool.inputSchema,
    },
  };
}

/** 安全读取非 2xx 响应体；兼容网关返回的 HTML/纯文本，确保不丢失 HTTP 状态码。 */
async function readErrorDetail(response: Response): Promise<string> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return response.statusText || "未知错误";
  }

  if (!text.trim()) {
    return response.statusText || "未知错误";
  }

  try {
    return getApiErrorMessage(JSON.parse(text));
  } catch {
    return text.trim().slice(0, 300);
  }
}

/** 读取 JSON 响应。 */
async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();

  if (!text.trim()) {
    return undefined;
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new DeepSeekProviderError(
      "response",
      `DeepSeek 响应不是有效 JSON：${text.slice(0, 200)}`,
      undefined,
      { cause: error },
    );
  }
}

/** 解析供应商错误信息。 */
function getApiErrorMessage(body: unknown): string {
  if (!isRecord(body)) {
    return "未知错误";
  }

  const error = body.error;

  if (isRecord(error) && typeof error.message === "string") {
    return error.message;
  }

  return "未知错误";
}

/** 解析 DeepSeek 响应并转换为 ProviderResponse。 */
function parseProviderResponse(body: unknown): ProviderResponse {
  if (!isRecord(body) || !Array.isArray(body.choices) || body.choices.length === 0) {
    throw new DeepSeekProviderError("response", "DeepSeek 响应缺少 choices");
  }

  const choice = body.choices[0];

  if (!isRecord(choice) || !isRecord(choice.message)) {
    throw new DeepSeekProviderError("response", "DeepSeek 响应缺少有效 message");
  }

  const content =
    choice.message.content === null || choice.message.content === undefined
      ? ""
      : choice.message.content;

  if (typeof content !== "string") {
    throw new DeepSeekProviderError(
      "response",
      "DeepSeek 响应的 message.content 必须是字符串或 null",
    );
  }

  const toolCalls = parseToolCalls(choice.message.tool_calls);
  const finishReason = toFinishReason(choice.finish_reason, toolCalls.length > 0);
  const usage = parseUsage(body.usage);

  return {
    content,
    toolCalls,
    finishReason,
    ...(usage === undefined ? {} : { usage }),
  };}

/** 解析 DeepSeek 工具调用，并严格拒绝无效 JSON 参数。 */
function parseToolCalls(value: unknown): ProviderToolCall[] {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw new DeepSeekProviderError("response", "DeepSeek 响应的 tool_calls 必须是数组");
  }

  return value.map((item, index) => {
    if (!isRecord(item) || item.type !== "function" || !isRecord(item.function)) {
      throw new DeepSeekProviderError(
        "response",
        `DeepSeek 响应的第 ${index + 1} 个工具调用格式无效`,
      );
    }

    if (typeof item.id !== "string" || typeof item.function.name !== "string" || typeof item.function.arguments !== "string") {
      throw new DeepSeekProviderError(
        "response",
        `DeepSeek 响应的第 ${index + 1} 个工具调用字段无效`,
      );
    }

    let parsedArguments: unknown;

    try {
      parsedArguments = JSON.parse(item.function.arguments);
    } catch (error) {
      throw new DeepSeekProviderError(
        "response",
        `DeepSeek 工具调用参数不是有效 JSON：${item.function.name}`,
        undefined,
        { cause: error },
      );
    }

    if (!isRecord(parsedArguments)) {
      throw new DeepSeekProviderError(
        "response",
        `DeepSeek 工具调用参数必须是对象：${item.function.name}`,
      );
    }

    return {
      id: item.id,
      name: item.function.name,
      arguments: parsedArguments,
    };
  });
}

/** 将供应商结束原因转换为 Runtime 的有限枚举。 */
function toFinishReason(
  value: unknown,
  hasToolCalls: boolean,
): ProviderResponse["finishReason"] {
  if (value === "stop") {
    return "stop";
  }

  if (value === "length") {
    return "length";
  }

  if (value === "content_filter") {
    return "content_filter";
  }

  if (value === "tool_calls" || hasToolCalls) {
    return "tool_call";
  }

  throw new DeepSeekProviderError(
    "response",
    `DeepSeek 响应的 finish_reason 无效：${String(value)}`,
  );
}

/** 解析供应商 token 使用量。 */
function parseUsage(value: unknown): ProviderResponse["usage"] {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    throw new DeepSeekProviderError("response", "DeepSeek 响应的 usage 格式无效");
  }

  const inputTokens = readOptionalInteger(value.prompt_tokens, "prompt_tokens");
  const outputTokens = readOptionalInteger(value.completion_tokens, "completion_tokens");
  const totalTokens = readOptionalInteger(value.total_tokens, "total_tokens");

  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  };
}

/** 读取可选的非负整数响应字段。 */
function readOptionalInteger(value: unknown, fieldName: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new DeepSeekProviderError(
      "response",
      `DeepSeek 响应的 ${fieldName} 必须是非负整数`,
    );
  }

  return value;
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 将未知异常转换为稳定的错误文本。 */
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}







