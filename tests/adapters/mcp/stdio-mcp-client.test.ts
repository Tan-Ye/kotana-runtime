import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { StdioMcpClient } from "../../../src/adapters/mcp/stdio-mcp-client.js";
import type { McpServerConfig } from "../../../src/domain/mcp.js";

/** 指向仓库里的假 MCP 服务器。 */
const FIXTURE = resolve("tests/fixtures/fake-mcp-server.mjs");

/** 组装一份指向假服务器的配置。 */
function config(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: "fake",
    enabled: true,
    transport: {
      kind: "stdio",
      command: process.execPath,
      args: [FIXTURE],
    },
    allowedPermissions: ["safe"],
    timeoutMs: 3_000,
    ...overrides,
  };
}

describe("StdioMcpClient", () => {
  it("完成握手、忽略 stdout 杂音并列出工具", async () => {
    const client = new StdioMcpClient(config());

    try {
      await client.connect();
      const tools = await client.listTools();

      expect(tools.map((tool) => tool.name)).toEqual(["echo", "slow"]);
      expect(tools[0]).toMatchObject({ description: "回显输入文本", readOnly: true });
    } finally {
      await client.close();
    }
  });

  it("调用工具并取回文本结果", async () => {
    const client = new StdioMcpClient(config());

    try {
      await client.connect();
      const result = await client.callTool("echo", { text: "你好" });

      expect(result.content?.[0]?.text).toBe("echo:你好");
    } finally {
      await client.close();
    }
  });

  it("服务端不响应时按超时失败", async () => {
    const client = new StdioMcpClient(config({ timeoutMs: 200 }));

    try {
      await client.connect();
      await expect(client.callTool("slow", {})).rejects.toThrow("MCP 请求超时");
    } finally {
      await client.close();
    }
  });

  it("取消信号会中断等待中的请求", async () => {
    const client = new StdioMcpClient(config({ timeoutMs: 5_000 }));

    try {
      await client.connect();
      const controller = new AbortController();
      const pending = client.callTool("slow", {}, { signal: controller.signal });

      controller.abort();
      await expect(pending).rejects.toThrow("MCP 请求已取消");
    } finally {
      await client.close();
    }
  });

  it("进程退出后请求立即失败，关闭也不会挂住", async () => {
    const client = new StdioMcpClient(
      config({
        transport: {
          kind: "stdio",
          command: process.execPath,
          args: ["-e", "process.exit(7)"],
        },
        timeoutMs: 3_000,
      }),
    );

    await expect(client.connect()).rejects.toThrow();
    await client.close();
  });
});
