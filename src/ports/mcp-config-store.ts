import type { McpServerConfig } from "../domain/mcp.js";

/**
 * MCP 服务器配置的持久化端口。
 *
 * 读取是同步的：启动装配需要一份确定的配置快照；
 * 写入是异步的，避免设置面板保存时阻塞交互。
 */
export interface McpConfigStore {
  /** 读取全部服务器配置；文件不存在时返回空数组。 */
  load(): readonly McpServerConfig[];

  /** 覆盖保存全部服务器配置，并返回规范化后的结果。 */
  save(servers: readonly McpServerConfig[]): Promise<readonly McpServerConfig[]>;
}
