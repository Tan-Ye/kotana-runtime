/**
 * 桌面操作工具执行端口。
 *
 * Kotana 不内嵌 UI 自动化逻辑：桌面观察与操作统一交给独立工具
 * agent-desktop。Runtime 只依赖这个端口，具体实现可以是 CLI 子进程，
 * 也可以是 MCP stdio 客户端，或两者的组合。
 */

/** 工具风险等级；写操作必须在 CLI 确认后才允许执行。 */
export type DesktopToolRisk = "read" | "write";

/** 暴露给模型的桌面工具定义。 */
export interface DesktopToolDefinition {
  /** 工具名，与 agent-desktop MCP 工具名一致，例如 desktop_snapshot。 */
  readonly name: string;
  /** 面向模型的能力说明。 */
  readonly description: string;
  /** 参数的 JSON Schema。 */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** 只读或写操作；写操作需要用户确认。 */
  readonly risk: DesktopToolRisk;
}

/** 一次桌面工具调用。 */
export interface DesktopToolCall {
  /** 工具名。 */
  readonly name: string;
  /** 已解析的参数。 */
  readonly arguments: Readonly<Record<string, unknown>>;
}

/** 结构化失败信息。 */
export interface DesktopToolErrorInfo {
  /** 稳定错误码；agent-desktop 的业务错误码原样保留。 */
  readonly code: string;
  /** 可读错误说明。 */
  readonly message: string;
  /** agent-desktop 给出的重试建议；只有 safe 表示可以原样重试。 */
  readonly retry?: string;
}

/** 一次桌面工具调用的结果。 */
export interface DesktopToolResult {
  /** 是否成功。 */
  readonly ok: boolean;
  /** 工具名。 */
  readonly tool: string;
  /** 工具返回的结构化数据；失败时通常为空。 */
  readonly data?: unknown;
  /** 给模型阅读的文本；已做敏感信息脱敏和长度截断。 */
  readonly text: string;
  /** 失败时的结构化信息。 */
  readonly error?: DesktopToolErrorInfo;
  /** 本次调用耗时。 */
  readonly durationMs: number;
}

/** 桌面工具执行端口。 */
export interface DesktopToolExecutor {
  /** 返回当前允许模型调用的白名单工具。 */
  listTools(options?: {
    readonly signal?: AbortSignal;
  }): Promise<readonly DesktopToolDefinition[]>;

  /** 执行一次调用；实现必须自己收敛失败，不向调用方抛异常。 */
  call(
    input: DesktopToolCall,
    options?: { readonly signal?: AbortSignal },
  ): Promise<DesktopToolResult>;

  /** 释放常驻资源（例如 MCP 子进程）；短命实现可以不提供。 */
  dispose?(): Promise<void>;
}
