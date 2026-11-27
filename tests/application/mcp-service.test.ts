import { describe, expect, it } from "vitest";
import { InMemorySkillRegistry } from "../../src/adapters/skills/in-memory-skill-registry.js";
import { McpService } from "../../src/application/mcp-service.js";
import type {
  McpCallToolResult,
  McpServerConfig,
  McpToolInfo,
} from "../../src/domain/mcp.js";
import type { McpConfigStore } from "../../src/ports/mcp-config-store.js";
import type { McpClient } from "../../src/ports/mcp-client.js";

/** 进程内配置存储，替代真实文件。 */
class MemoryConfigStore implements McpConfigStore {
  constructor(private servers: readonly McpServerConfig[]) {}

  load(): readonly McpServerConfig[] {
    return this.servers;
  }

  async save(
    servers: readonly McpServerConfig[],
  ): Promise<readonly McpServerConfig[]> {
    this.servers = servers;
    return servers;
  }
}

/** 一个可控的假 MCP 客户端。 */
class FakeClient implements McpClient {
  /** 是否已完成连接。 */
  connected = false;
  /** 是否已关闭。 */
  closed = false;
  /** 收到的工具调用。 */
  readonly calls: Array<{ name: string; args: Readonly<Record<string, unknown>> }> = [];

  constructor(
    private readonly options: {
      readonly tools: readonly McpToolInfo[];
      readonly failConnect?: boolean;
      readonly result?: McpCallToolResult;
    },
  ) {}

  async connect(): Promise<void> {
    if (this.options.failConnect) {
      throw new Error("连接被拒绝");
    }

    this.connected = true;
  }

  async listTools(): Promise<readonly McpToolInfo[]> {
    return this.options.tools;
  }

  async callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<McpCallToolResult> {
    this.calls.push({ name, args });
    return this.options.result ?? { content: [{ type: "text", text: "工具结果" }] };
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

/** 只读工具。 */
const READ_TOOL: McpToolInfo = {
  name: "read-notes",
  description: "读取笔记",
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
  },
  readOnly: true,
};

/** 需要进程能力的工具。 */
const WRITE_TOOL: McpToolInfo = {
  name: "write.notes",
  description: "写入笔记",
  inputSchema: {
    anyOf: [{ type: "object" }, { type: "string" }],
  },
};

/** 组装一份 stdio 配置。 */
function stdioConfig(
  overrides: Partial<McpServerConfig> = {},
): McpServerConfig {
  return {
    id: "demo",
    enabled: true,
    transport: { kind: "stdio", command: "fake-mcp" },
    allowedPermissions: ["safe"],
    ...overrides,
  };
}

/** 创建服务与依赖，并暴露创建的客户端。 */
function setup(
  servers: readonly McpServerConfig[],
  clientOptions: ConstructorParameters<typeof FakeClient>[0],
  options: { readonly maxResultChars?: number } = {},
) {
  const store = new MemoryConfigStore(servers);
  const registry = new InMemorySkillRegistry();
  const clients: FakeClient[] = [];

  const service = new McpService({
    store,
    registry,
    createClient: () => {
      const client = new FakeClient(clientOptions);
      clients.push(client);
      return client;
    },
    ...(options.maxResultChars === undefined
      ? {}
      : { maxResultChars: options.maxResultChars }),
  });

  return { service, store, registry, clients };
}

describe("McpService", () => {
  it("连接成功后注册权限内的工具，并跳过超出白名单的工具", async () => {
    const { service, registry, clients } = setup([stdioConfig()], {
      tools: [READ_TOOL, WRITE_TOOL],
    });

    await service.start();

    expect(clients[0]?.connected).toBe(true);
    expect(registry.findTool("mcp__demo__read-notes")?.skillName).toBe("mcp:demo");
    expect(registry.findTool("mcp__demo__write_notes")).toBeNull();

    const [status] = service.list();
    expect(status?.state).toBe("connected");
    expect(status?.toolCount).toBe(1);
    expect(status?.skippedToolCount).toBe(1);
    expect(status?.message).toContain("1 个工具");
  });

  it("单个服务器失败只标记自己，不影响其它服务器", async () => {
    const store = new MemoryConfigStore([
      stdioConfig(),
      stdioConfig({ id: "broken" }),
    ]);
    const registry = new InMemorySkillRegistry();

    const service = new McpService({
      store,
      registry,
      createClient: (config) => {
        const client = new FakeClient({
          tools: [READ_TOOL],
          failConnect: config.id === "broken",
        });
        return client;
      },
    });

    await service.start();

    const statuses = service.list();
    const demo = statuses.find((item) => item.id === "demo");
    const broken = statuses.find((item) => item.id === "broken");

    expect(demo?.state).toBe("connected");
    expect(broken?.state).toBe("failed");
    expect(broken?.message).toContain("连接被拒绝");
    expect(registry.findTool("mcp__broken__read-notes")).toBeNull();
  });

  it("调用工具时转发参数，并把结果标注为不可信外部内容", async () => {
    const { service, registry } = setup([stdioConfig()], {
      tools: [READ_TOOL],
      result: { content: [{ type: "text", text: "今天有 3 条笔记" }] },
    });

    await service.start();

    const tool = registry.findTool("mcp__demo__read-notes")?.tool;
    expect(tool?.handler).toBeDefined();

    const output = await tool!.handler!(
      { path: "notes.md" },
      {
        signal: new AbortController().signal,
        permissions: ["safe"],
        callId: "call-1",
        toolName: "mcp__demo__read_notes",
        skillName: "mcp:demo",
      },
    );

    expect(String(output)).toContain("不可信数据");
    expect(String(output)).toContain("今天有 3 条笔记");
  });

  it("过长结果会被截断", async () => {
    const { service, registry } = setup(
      [stdioConfig()],
      {
        tools: [READ_TOOL],
        result: { content: [{ type: "text", text: "x".repeat(100) }] },
      },
      { maxResultChars: 20 },
    );

    await service.start();

    const output = String(
      await registry.findTool("mcp__demo__read-notes")!.tool.handler!(
        { path: "a" },
        {
          signal: new AbortController().signal,
          permissions: ["safe"],
          callId: "call-1",
          toolName: "mcp__demo__read_notes",
          skillName: "mcp:demo",
        },
      ),
    );

    expect(output).toContain("[truncated]");
  });

  it("服务端标记 isError 时按工具失败抛出", async () => {
    const { service, registry } = setup([stdioConfig()], {
      tools: [READ_TOOL],
      result: { content: [{ type: "text", text: "文件不存在" }], isError: true },
    });

    await service.start();

    await expect(
      registry.findTool("mcp__demo__read-notes")!.tool.handler!(
        { path: "missing.md" },
        {
          signal: new AbortController().signal,
          permissions: ["safe"],
          callId: "call-1",
          toolName: "mcp__demo__read_notes",
          skillName: "mcp:demo",
        },
      ),
    ).rejects.toThrow("MCP 工具返回错误：文件不存在");
  });

  it("重启会关闭旧客户端并重新注册，技能不会重复", async () => {
    const { service, registry, clients } = setup([stdioConfig()], {
      tools: [READ_TOOL],
    });

    await service.start();
    await service.restart("demo");

    expect(clients).toHaveLength(2);
    expect(clients[0]?.closed).toBe(true);
    expect(clients[1]?.connected).toBe(true);
    expect(registry.list().filter((skill) => skill.name === "mcp:demo")).toHaveLength(1);
  });

  it("停用后注销技能并断开客户端", async () => {
    const { service, registry, clients, store } = setup([stdioConfig()], {
      tools: [READ_TOOL],
    });

    await service.start();
    const statuses = await service.setEnabled("demo", false);

    expect(clients[0]?.closed).toBe(true);
    expect(registry.findTool("mcp__demo__read-notes")).toBeNull();
    expect(statuses[0]?.state).toBe("disabled");
    expect(store.load()[0]?.enabled).toBe(false);
  });

  it("保存新配置后按新配置重连", async () => {
    const { service, registry, clients } = setup([stdioConfig()], {
      tools: [READ_TOOL],
    });

    await service.start();

    const statuses = await service.saveConfig([
      stdioConfig({
        id: "renamed",
        transport: { kind: "http", url: "http://127.0.0.1:7331/mcp" },
      }),
    ]);

    expect(clients[0]?.closed).toBe(true);
    expect(registry.findTool("mcp__demo__read-notes")).toBeNull();
    expect(registry.findTool("mcp__renamed__read-notes")).not.toBeNull();
    expect(statuses[0]?.transport).toBe("http");
  });

  it("无效配置在断开旧连接前就被拒绝", async () => {
    const { service, clients } = setup([stdioConfig()], {
      tools: [READ_TOOL],
    });

    await service.start();

    await expect(
      service.saveConfig([
        {
          ...stdioConfig(),
          id: "bad id",
        },
      ]),
    ).rejects.toThrow("MCP 服务器 id 无效");

    expect(clients[0]?.closed).toBe(false);
  });
});
