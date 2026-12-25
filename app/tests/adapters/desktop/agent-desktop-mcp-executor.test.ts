import { describe, expect, it } from "vitest";
import {
  AgentDesktopMcpExecutor,
  type McpClientLike,
} from "../../../src/adapters/desktop/agent-desktop-mcp-executor.js";
import type { McpToolInfo } from "../../../src/adapters/desktop/mcp-stdio-client.js";

/** 记录初始化与关闭次数的假 MCP 客户端。 */
class FakeMcpClient implements McpClientLike {
  initialized = 0;
  disposed = 0;

  async initialize(): Promise<void> {
    this.initialized += 1;
  }

  async listTools(): Promise<readonly McpToolInfo[]> {
    return [
      {
        name: "desktop_snapshot",
        description: "观察窗口",
        inputSchema: { type: "object", properties: {} },
      },
    ];
  }

  async callTool(): Promise<unknown> {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ ok: true, data: { snapshot_id: "snap" } }),
        },
      ],
    };
  }

  async dispose(): Promise<void> {
    this.disposed += 1;
  }
}

/** 构造一个不依赖真实目录的执行器。 */
function createExecutor(client: McpClientLike): AgentDesktopMcpExecutor {
  return new AgentDesktopMcpExecutor({
    exePath: "C:\\fake\\agent-desktop-win32-x64.exe",
    stateDir: "C:\\tmp\\agent-desktop",
    client,
    prepareStateDir: async () => undefined,
  });
}

describe("AgentDesktopMcpExecutor", () => {
  it("首次桌面任务前不启动 MCP 子进程", async () => {
    const client = new FakeMcpClient();
    const executor = createExecutor(client);

    expect(client.initialized).toBe(0);

    const tools = await executor.listTools();

    expect(client.initialized).toBe(1);
    expect(tools[0]?.name).toBe("desktop_snapshot");

    await executor.dispose();
  });

  it("关闭后可以按需重新启动", async () => {
    const client = new FakeMcpClient();
    const executor = createExecutor(client);

    await executor.listTools();
    await executor.dispose();

    expect(client.initialized).toBe(1);
    expect(client.disposed).toBe(1);

    await executor.listTools();

    expect(client.initialized).toBe(2);
    await executor.dispose();
  });

  it("内置二进制缺失时在启动前给出明确错误，不回退全局副本", async () => {
    const executor = new AgentDesktopMcpExecutor({
      exePath: "C:\\missing\\agent-desktop-win32-x64.exe",
      stateDir: "C:\\tmp\\agent-desktop",
      prepareStateDir: async () => undefined,
    });

    await expect(executor.listTools()).rejects.toThrow(
      /未找到 agent-desktop 可执行文件/u,
    );
    await expect(executor.listTools()).rejects.toThrow(
      /KOTANA_AGENT_DESKTOP_EXE/u,
    );
  });
});
