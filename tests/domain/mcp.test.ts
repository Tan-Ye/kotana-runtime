import { describe, expect, it } from "vitest";
import {
  normalizeMcpServerConfigs,
  parseMcpServerConfigInput,
  mcpResultText,
  resolveMcpToolPermissions,
  type McpToolInfo,
} from "../../src/domain/mcp.js";
import { normalizeMcpToolSchema } from "../../src/domain/mcp-schema.js";

describe("MCP 领域规则", () => {
  it("缺省启用、只放行 safe，并保留可选字段", () => {
    const [server] = normalizeMcpServerConfigs([
      {
        id: "filesystem",
        transport: { kind: "stdio", command: "npx", args: ["-y", "server"] },
      },
    ]);

    expect(server).toMatchObject({
      id: "filesystem",
      enabled: true,
      allowedPermissions: ["safe"],
      transport: { kind: "stdio", command: "npx", args: ["-y", "server"] },
    });
  });

  it("拒绝非法 id、重复 id、未知权限和非法传输", () => {
    expect(() =>
      normalizeMcpServerConfigs([
        { id: "bad id", transport: { kind: "stdio", command: "x" } },
      ]),
    ).toThrow("MCP 服务器 id 无效");

    expect(() =>
      normalizeMcpServerConfigs([
        { id: "a", transport: { kind: "stdio", command: "x" } },
        { id: "a", transport: { kind: "stdio", command: "y" } },
      ]),
    ).toThrow("MCP 服务器 id 重复");

    expect(() =>
      normalizeMcpServerConfigs([
        {
          id: "a",
          transport: { kind: "stdio", command: "x" },
          allowedPermissions: ["root"],
        },
      ]),
    ).toThrow("未知权限");

    expect(() =>
      normalizeMcpServerConfigs([
        { id: "a", transport: { kind: "http", url: "ftp://example.com" } },
      ]),
    ).toThrow("url 必须是 http(s) 地址");
  });

  it("按传输方式和只读标记推导工具权限", () => {
    const tool: McpToolInfo = {
      name: "read",
      inputSchema: {},
      readOnly: true,
    };

    expect(resolveMcpToolPermissions(tool, "stdio")).toEqual(["safe"]);
    expect(resolveMcpToolPermissions({ ...tool, readOnly: false }, "stdio")).toEqual([
      "safe",
      "process",
    ]);
    expect(resolveMcpToolPermissions({ ...tool, readOnly: false }, "http")).toEqual([
      "safe",
      "network",
    ]);
    expect(
      resolveMcpToolPermissions(
        { ...tool, readOnly: false, destructive: true },
        "http",
      ),
    ).toEqual(["safe", "network", "filesystem.write"]);
  });

  it("结果文本按 content 拼接，结构化结果兜底，忽略非文本项", () => {
    expect(
      mcpResultText({
        content: [
          { type: "text", text: "第一段" },
          { type: "image", data: "..." },
          { type: "text", text: "第二段" },
        ],
      }),
    ).toBe("第一段\n第二段");

    expect(mcpResultText({ structuredContent: { ok: true } })).toBe('{"ok":true}');
    expect(mcpResultText({})).toBe("");
  });
});

describe("MCP 配置输入兼容", () => {
  it("接受标准 mcpServers 映射，并拆分写在 command 里的参数", () => {
    const [server] = parseMcpServerConfigInput({
      mcpServers: {
        playwright: {
          command: "pnpm dlx",
          args: ["@playwright/mcp@latest"],
        },
      },
    });

    expect(server).toMatchObject({
      id: "playwright",
      enabled: true,
      allowedPermissions: ["safe"],
      transport: {
        kind: "stdio",
        command: "pnpm",
        args: ["dlx", "@playwright/mcp@latest"],
      },
    });
  });

  it("支持 http 地址、disabled 标记与带引号的 command", () => {
    const [remote] = parseMcpServerConfigInput({
      mcpServers: {
        remote: { url: "https://example.com/mcp", disabled: true },
      },
    });

    expect(remote).toMatchObject({
      id: "remote",
      enabled: false,
      transport: { kind: "http", url: "https://example.com/mcp" },
    });

    const [local] = parseMcpServerConfigInput({
      mcpServers: {
        local: { command: '"C:\\Program Files\\nodejs\\npx.cmd" -y' },
      },
    });

    expect(local).toMatchObject({
      transport: {
        kind: "stdio",
        command: "C:\\Program Files\\nodejs\\npx.cmd",
        args: ["-y"],
      },
    });
  });

  it("继续接受服务器数组和 servers 包装", () => {
    const entry = {
      id: "local",
      transport: { kind: "stdio", command: "node" },
    };

    expect(parseMcpServerConfigInput([entry])).toHaveLength(1);
    expect(parseMcpServerConfigInput({ servers: [entry] })).toHaveLength(1);
  });

  it("无法识别的结构会说明支持哪些写法", () => {
    expect(() => parseMcpServerConfigInput({ foo: [] })).toThrow("mcpServers");
  });
});

describe("MCP 工具 Schema 降级", () => {
  it("保留对象属性与 required，未知属性放行", () => {
    const schema = normalizeMcpToolSchema({
      type: "object",
      properties: {
        path: { type: "string", description: "路径" },
        mode: { type: "string", enum: ["read", "write"] },
      },
      required: ["path", "missing"],
      additionalProperties: false,
    });

    expect(schema).toMatchObject({
      type: "object",
      properties: {
        path: { type: "string", description: "路径" },
        mode: { type: "string", enum: ["read", "write"] },
      },
      required: ["path"],
      additionalProperties: true,
    });
  });

  it("组合结构降级为任意值，保留 enum", () => {
    const schema = normalizeMcpToolSchema({
      anyOf: [{ type: "string" }, { type: "null" }],
      properties: {
        value: { anyOf: [{ type: "string" }, { type: "number" }], enum: [1, 2] },
        ref: { $ref: "#/defs/x" },
        list: { type: "array" },
      },
      required: ["value"],
    });

    expect(schema).toMatchObject({
      type: "object",
      properties: {
        value: { enum: [1, 2] },
        ref: {},
        list: { type: "array" },
      },
      required: ["value"],
    });
  });

  it("非对象 Schema 退化为宽松对象", () => {
    expect(normalizeMcpToolSchema(undefined)).toEqual({
      type: "object",
      properties: {},
      additionalProperties: true,
    });
  });
});
