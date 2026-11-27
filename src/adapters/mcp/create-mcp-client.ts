import type { McpServerConfig } from "../../domain/mcp.js";
import type { McpClient } from "../../ports/mcp-client.js";
import { HttpMcpClient } from "./http-mcp-client.js";
import { StdioMcpClient } from "./stdio-mcp-client.js";

/** 按服务器配置创建对应的 MCP 客户端。 */
export function createMcpClient(config: McpServerConfig): McpClient {
  return config.transport.kind === "http"
    ? new HttpMcpClient(config)
    : new StdioMcpClient(config);
}
