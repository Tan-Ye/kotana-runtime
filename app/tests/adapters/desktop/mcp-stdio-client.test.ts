import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  McpClientError,
  McpStdioClient,
} from "../../../src/adapters/desktop/mcp-stdio-client.js";

/** 模拟 MCP 子进程的可写/可读流。 */
class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin = new PassThrough();
  exitCode: number | null = null;
  pid = 1234;
  killed = false;

  kill(): boolean {
    this.killed = true;
    this.exitCode = 0;
    this.emit("exit", 0, null);
    return true;
  }
}

/** 构造一个按 JSON-RPC 消息响应的假 spawn。 */
function createFakeSpawn(
  handle: (
    message: Record<string, unknown>,
    child: FakeChild,
  ) => void,
): typeof import("node:child_process").spawn {
  return ((_command: string, _args: string[]) => {
    const child = new FakeChild();

    child.stdin.setEncoding("utf8");
    child.stdin.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        if (!line.trim()) {
          continue;
        }

        handle(JSON.parse(line) as Record<string, unknown>, child);
      }
    });

    setImmediate(() => child.emit("spawn"));
    return child as unknown as ChildProcess;
  }) as unknown as typeof import("node:child_process").spawn;
}

/** 向假子进程写一条 JSON-RPC 响应。 */
function respond(
  child: FakeChild,
  id: unknown,
  result: unknown,
): void {
  child.stdout.write(
    `${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`,
  );
}

describe("McpStdioClient", () => {
  it("完成握手、列出工具并调用工具", async () => {
    const client = new McpStdioClient({
      command: "agent-desktop",
      spawnProcess: createFakeSpawn((message, child) => {
        if (message["method"] === "initialize") {
          respond(child, message["id"], {
            protocolVersion: "2025-11-25",
            serverInfo: { name: "agent-desktop", version: "1.4.0" },
          });
          return;
        }

        if (message["method"] === "tools/list") {
          respond(child, message["id"], {
            tools: [
              {
                name: "desktop_get",
                description: "read element",
                inputSchema: { type: "object" },
              },
            ],
          });
          return;
        }

        if (message["method"] === "tools/call") {
          respond(child, message["id"], {
            content: [
              {
                type: "text",
                text: JSON.stringify({ ok: true, data: { value: "hello" } }),
              },
            ],
          });
        }
      }),
    });

    await client.initialize();
    const tools = await client.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe("desktop_get");

    const result = await client.callTool("desktop_get", {
      ref_id: "@s:e1",
    });
    expect(result).toMatchObject({
      content: [{ type: "text", text: expect.stringContaining("hello") }],
    });

    await client.dispose();
  });

  it("把 JSON-RPC 错误转换成稳定错误码", async () => {
    const client = new McpStdioClient({
      command: "agent-desktop",
      spawnProcess: createFakeSpawn((message, child) => {
        if (message["method"] === "initialize") {
          respond(child, message["id"], { protocolVersion: "2025-11-25" });
          return;
        }

        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: message["id"],
            error: { code: -32602, message: "invalid args" },
          })}\n`,
        );
      }),
    });

    await client.initialize();

    await expect(client.callTool("desktop_get", {})).rejects.toMatchObject({
      code: "MCP_RPC_ERROR",
    });

    await client.dispose();
  });

  it("初始化超时会结束子进程", async () => {
    let child: FakeChild | undefined;

    const client = new McpStdioClient({
      command: "agent-desktop",
      timeoutMs: 50,
      spawnProcess: ((_command: string, _args: string[]) => {
        child = new FakeChild();
        setImmediate(() => child!.emit("spawn"));
        return child as unknown as ChildProcess;
      }) as unknown as typeof import("node:child_process").spawn,
    });

    await expect(client.initialize()).rejects.toBeInstanceOf(McpClientError);
    expect(child?.killed).toBe(true);
  });
});
