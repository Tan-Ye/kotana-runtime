import type {
  McpCallToolResult,
  McpServerConfig,
  McpToolInfo,
} from "../domain/mcp.js";

/** 单次 MCP 请求的可选控制参数。 */
export interface McpRequestOptions {
  /** 覆盖客户端默认超时时间，单位为毫秒。 */
  readonly timeoutMs?: number;
  /** 取消信号；取消时会尽力向服务端发送 notifications/cancelled。 */
  readonly signal?: AbortSignal;
}

/**
 * 一个已配置的 MCP 客户端。
 *
 * 客户端只负责协议层：握手、列工具、调工具和关闭；
 * 工具如何暴露给模型、权限如何裁决，全部由应用层决定。
 */
export interface McpClient {
  /** 建立连接并完成 initialize 握手。 */
  connect(): Promise<void>;

  /** 列出服务端工具；实现可以自行处理分页。 */
  listTools(options?: McpRequestOptions): Promise<readonly McpToolInfo[]>;

  /** 调用服务端工具并返回原始结果。 */
  callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
    options?: McpRequestOptions,
  ): Promise<McpCallToolResult>;

  /** 关闭连接并释放子进程或会话。 */
  close(): Promise<void>;
}

/** 按服务器配置创建客户端的工厂；测试可以注入假实现。 */
export type McpClientFactory = (config: McpServerConfig) => McpClient;
