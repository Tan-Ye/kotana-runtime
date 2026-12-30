import type { Message, MessageToolCall } from "../domain/message.js";
import type { RuntimeCommand } from "../domain/runtime-command.js";

/** Provider 返回结果可以结束当前轮次的原因。 */
export type ProviderFinishReason =
  | "stop"
  | "tool_call"
  | "length"
  | "content_filter"
  | "error";

/** 提供给模型的工具描述，使用与具体 Provider 无关的 JSON Schema 形状。 */
export interface ProviderToolDefinition {
  /** 工具的稳定名称。 */
  readonly name: string;
  /** 工具用途说明。 */
  readonly description?: string;
  /** 工具参数的 JSON Schema。 */
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

/** 模型请求调用工具时返回的规范化调用信息。 */
export type ProviderToolCall = MessageToolCall;

/** Provider 使用量信息；具体字段可能因供应商能力而缺失。 */
export interface ProviderUsage {
  /** 输入 token 数量。 */
  readonly inputTokens?: number;
  /** 输出 token 数量。 */
  readonly outputTokens?: number;
  /** 总 token 数量。 */
  readonly totalTokens?: number;
}

/** 发给视觉/多模态模型的规范化附件（保持与具体供应商解耦）。 */
export interface ProviderMediaAttachment {
  readonly kind: "image";
  readonly mimeType: string;
  readonly dataBase64: string;
  readonly name?: string;
}

/** 发给模型 Provider 的模型无关请求。 */
export interface ProviderRequest {
  /** 已经规范化的会话消息。 */
  readonly messages: readonly Message[];
  /**
   * 系统提示正文。
   * 由 Runtime 的提示装配器生成（人格、模式、记忆、任务、技能），
   * Provider 自行决定是否支持；不支持时可以直接忽略。
   */
  readonly system?: string;
  /** 可选的多模态附件（如本地图片经隐私校验后转 Base64 附带至末条用户消息）。 */
  readonly attachments?: readonly ProviderMediaAttachment[];
  /** 当前轮次允许模型调用的工具。 */
  readonly tools?: readonly ProviderToolDefinition[];
  /** 生成随机性提示；具体 Provider 可以选择如何映射。 */
  readonly temperature?: number;
  /** 输出长度提示；具体 Provider 可以选择如何映射。 */
  readonly maxTokens?: number;
  /** 可选的单次请求模型名覆写，供认知网关按角色路由；未传时使用适配器默认模型。 */
  readonly model?: string;
  /** 不参与模型语义的调用关联信息。 */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** 允许 Runtime 取消尚未结束的 Provider 请求。 */
  readonly signal?: AbortSignal;
}

/** 流式文本增量事件。 */
export interface ProviderStreamTextDelta {
  /** 事件类型。 */
  readonly type: "text.delta";
  /** 本次新增的文本片段。 */
  readonly text: string;
}

/** 流式工具调用增量事件。 */
export interface ProviderStreamToolCallDelta {
  /** 事件类型。 */
  readonly type: "tool-call.delta";
  /** 同一响应中的工具调用索引。 */
  readonly index: number;
  /** 工具调用 ID 的增量；通常只在首个片段出现。 */
  readonly id?: string;
  /** 工具名称的增量；通常只在首个片段出现。 */
  readonly name?: string;
  /** JSON 参数字符串增量。 */
  readonly argumentsText?: string;
}

/** 流式响应完成事件，携带可持久化的完整规范化响应。 */
export interface ProviderStreamCompleted {
  /** 事件类型。 */
  readonly type: "completed";
  /** 聚合后的完整 Provider 响应。 */
  readonly response: ProviderResponse;
}

/** Provider 流式输出的模型无关事件。 */
export type ProviderStreamEvent =
  | ProviderStreamTextDelta
  | ProviderStreamToolCallDelta
  | ProviderStreamCompleted;

/** Provider 返回给 Runtime 的模型无关响应。 */
export interface ProviderResponse {
  /** 模型生成的文本；只有工具调用时可以为空字符串。 */
  readonly content: string;
  /** 模型请求的工具调用列表。 */
  readonly toolCalls: readonly ProviderToolCall[];
  /** 当前响应结束的原因。 */
  readonly finishReason: ProviderFinishReason;
  /** Provider 提出的应用命令；仅作为提案，不代表已执行。 */
  readonly commands?: readonly RuntimeCommand[];
  /** 可选的使用量统计。 */
  readonly usage?: ProviderUsage;
  /** 供应商特有信息，只能留在适配器边界内向外透传。 */
  readonly providerMetadata?: Readonly<Record<string, unknown>>;
}

/**
 * 模型 Provider 端口。
 * Runtime 只依赖这个接口，不直接依赖 DeepSeek 或其他供应商 SDK。
 */
export interface Provider {
  /** Provider 的稳定实现名称，例如 deepseek、fake。 */
  readonly name: string;

  /** 根据规范化请求生成一次模型响应。 */
  complete(request: ProviderRequest): Promise<ProviderResponse>;

  /** 可选的流式响应能力；不支持流式的 Provider 可以省略。 */
  stream?(request: ProviderRequest): AsyncIterable<ProviderStreamEvent>;
}
