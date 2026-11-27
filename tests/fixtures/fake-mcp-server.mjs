import { createInterface } from "node:readline";

/**
 * 测试用的最小 stdio MCP 服务器。
 *
 * 只实现 initialize / tools/list / tools/call；
 * 启动时故意往 stdout 写一行非 JSON 日志，验证客户端会忽略杂音。
 */

/** 写一条 JSON-RPC 消息。 */
function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

process.stdout.write("fake-mcp-server ready\n");

const lines = createInterface({ input: process.stdin });

lines.on("line", (line) => {
  let message;

  try {
    message = JSON.parse(line);
  } catch {
    return;
  }

  if (!message || typeof message !== "object") return;

  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-mcp-server", version: "1.0.0" },
      },
    });
    return;
  }

  if (message.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        tools: [
          {
            name: "echo",
            description: "回显输入文本",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
            },
            annotations: { readOnlyHint: true },
          },
          {
            name: "slow",
            description: "永不返回，用于超时测试",
            inputSchema: { type: "object" },
          },
        ],
      },
    });
    return;
  }

  if (message.method === "tools/call") {
    const name = message.params?.name;
    const args = message.params?.arguments ?? {};

    if (name === "slow") {
      // 故意不响应，让客户端触发超时或取消。
      return;
    }

    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        content: [{ type: "text", text: `echo:${String(args.text ?? "")}` }],
      },
    });
  }
});
