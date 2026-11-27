import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpMcpClient } from "../../../src/adapters/mcp/http-mcp-client.js";
import type { McpServerConfig } from "../../../src/domain/mcp.js";

/** 一份指向本地端点的 HTTP 配置。 */
const CONFIG: McpServerConfig = {
  id: "remote",
  enabled: true,
  transport: { kind: "http", url: "http://127.0.0.1:7331/mcp" },
  allowedPermissions: ["safe", "network"],
};

/** 读取一次 fetch 调用的 JSON 请求体。 */
function bodyOf(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("HttpMcpClient", () => {
  it("完成握手、保存会话 ID，并从 SSE 响应里读取工具", async () => {
    const calls: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> =
      [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = bodyOf(init);
        calls.push({
          headers: init.headers as Record<string, string>,
          body,
        });

        if (body.method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { protocolVersion: "2025-06-18", capabilities: {} },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "mcp-session-id": "sess-1",
              },
            },
          );
        }

        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }

        if (body.method === "tools/list") {
          const event = {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [
                {
                  name: "search",
                  description: "搜索",
                  inputSchema: { type: "object" },
                  annotations: { readOnlyHint: true },
                },
              ],
            },
          };

          return new Response(`event: message\ndata: ${JSON.stringify(event)}\n\n`, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          });
        }

        throw new Error(`未预期的请求：${String(body.method)}`);
      }),
    );

    const client = new HttpMcpClient(CONFIG);
    await client.connect();
    const tools = await client.listTools();

    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ name: "search", readOnly: true });
    expect(calls[2]?.headers["mcp-session-id"]).toBe("sess-1");
    expect(calls[1]?.body.method).toBe("notifications/initialized");
  });

  it("HTTP 错误会带上状态码与服务端片段", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("session expired", { status: 404 })),
    );

    const client = new HttpMcpClient(CONFIG);

    await expect(client.connect()).rejects.toThrow("HTTP 404：session expired");
  });

  it("JSON-RPC 错误会转换为可读异常", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = bodyOf(init);

        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32602, message: "参数不合法" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const client = new HttpMcpClient(CONFIG);

    await expect(client.callTool("search", { q: "x" })).rejects.toThrow("参数不合法");
  });

  it("超时按毫秒数失败", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              reject(new DOMException("aborted", "AbortError"));
            });
          }),
      ),
    );

    const client = new HttpMcpClient({ ...CONFIG, timeoutMs: 100 });

    await expect(client.listTools()).rejects.toThrow("MCP 请求超时");
  });
});
