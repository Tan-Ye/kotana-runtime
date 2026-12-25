/** 主动问候生成所需的最小模型请求。 */
export interface ProactiveModelMessage {
  /** 当前阶段只使用 user 消息。 */
  readonly role: "user";
  /** 消息正文。 */
  readonly content: string;
}

/** 主动问候模型请求；与具体 Provider 协议解耦。 */
export interface ProactiveModelRequest {
  /** 系统提示，包含人格与主动发起要求。 */
  readonly system: string;
  /** 对话消息。 */
  readonly messages: readonly ProactiveModelMessage[];
  /** 生成温度。 */
  readonly temperature?: number;
  /** 最大输出 token。 */
  readonly maxTokens?: number;
}

/** 主动问候模型响应。 */
export interface ProactiveModelResponse {
  /** 模型生成的文本。 */
  readonly content: string;
}

/** 主动问候的文本生成端口。 */
export interface ProactiveMessageModel {
  /** 生成一次文本。 */
  complete(request: ProactiveModelRequest): Promise<ProactiveModelResponse>;
}
