import type {
  McpCallToolResult,
  McpHttpTransportConfig,
  McpServerConfig,
  McpToolInfo,
} from "../../domain/mcp.js";
import type { McpClient, McpRequestOptions } from "../../ports/mcp-client.js";
import { JsonRpcError, createAbortError } from "./jsonrpc.js";

/** 客户端声明的 MCP 协议版本。 */
const MCP_PROTOCOL_VERSION = "2025-06-18";

/** 客户端名称，会出现在服务端日志里。 */
const CLIENT_INFO = { name: "kotana-runtime", version: "0.1.0" } as const;

/** 默认请求超时时间。 */
const DEFAULT_TIMEOUT_MS = 30_000;

/** 列表分页的最大页数。 */
const MAX_TOOL_PAGES = 10;

/**
 * 通过 Streamable HTTP 调用远端 MCP 服务器。
 *
 * 每次请求独立 POST，响应可以是普通 JSON，也可以是 SSE 流；
 * 客户端只读取与本次请求 ID 匹配的那条消息，进度通知直接忽略。
 */
export class HttpMcpClient implements McpClient {
  /** 服务器配置。 */
  private readonly config: McpServerConfig;
  /** HTTP 传输配置。 */
  private readonly transport: McpHttpTransportConfig;
  /** 服务端返回的会话 ID。 */
  private sessionId: string | undefined;
  /** 下一个 JSON-RPC 请求 ID。 */
  private nextId = 1;
  /** 是否已经完成握手。 */
  private connected = false;
  /** 是否已经关闭。 */
  private closed = false;

  constructor(config: McpServerConfig) {
    if (config.transport.kind !== "http") {
      throw new Error(`MCP 服务器 ${config.id} 不是 http 传输`);
    }

    this.config = config;
    this.transport = config.transport;
  }

  /** 完成 initialize 握手并发送 initialized 通知。 */
  async connect(): Promise<void> {
    if (this.closed) {
      throw new Error(`MCP 服务器 ${this.config.id} 的客户端已关闭`);
    }

    if (this.connected) return;

    await this.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });

    await this.notify("notifications/initialized", {});
    this.connected = true;
  }

  /** 列出全部工具，跟随 nextCursor 翻页。 */
  async listTools(options: McpRequestOptions = {}): Promise<readonly McpToolInfo[]> {
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const result = await this.request(
        "tools/list",
        cursor === undefined ? {} : { cursor },
        options,
      );
      const record = asRecord(result);

      if (!record) {
        throw new Error(`MCP 服务器 ${this.config.id} 的 tools/list 返回格式无效`);
      }

      for (const item of Array.isArray(record.tools) ? record.tools : []) {
        const tool = toToolInfo(item);

        if (tool) {
          tools.push(tool);
        }
      }

      cursor =
        typeof record.nextCursor === "string" && record.nextCursor
          ? record.nextCursor
          : undefined;

      if (cursor === undefined) {
        break;
      }
    }

    return tools;
  }

  /** 调用一个工具。 */
  async callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
    options: McpRequestOptions = {},
  ): Promise<McpCallToolResult> {
    const result = await this.request(
      "tools/call",
      { name, arguments: args },
      options,
    );

    return toCallToolResult(result);
  }

  /** 关闭连接；会话存在时尽力通知服务端结束。 */
  async close(): Promise<void> {
    this.closed = true;

    if (this.sessionId === undefined) return;

    try {
      await fetch(this.transport.url, {
        method: "DELETE",
        headers: this.headers(),
        signal: AbortSignal.timeout(2_000),
      });
    } catch {
      // 关闭失败不影响本地状态；远端会话会自行过期。
    }

    this.sessionId = undefined;
  }

  /** 发送一个请求。 */
  private async request(
    method: string,
    params: unknown,
    options: McpRequestOptions = {},
  ): Promise<unknown> {
    this.assertUsable();

    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const response = await this.post(
      { jsonrpc: "2.0", id, method, params: params ?? {} },
      timeoutMs,
      options.signal,
    );

    const messages = await this.readMessages(response);

    for (const message of messages) {
      const record = asRecord(message);

      if (!record || record.id !== id) continue;

      const error = asRecord(record.error);

      if (error) {
        throw new JsonRpcError(
          typeof error.code === "number" ? error.code : -32603,
          typeof error.message === "string" ? error.message : "MCP 请求失败",
          error.data,
        );
      }

      return record.result;
    }

    throw new Error(`MCP 服务器 ${this.config.id} 的 ${method} 响应缺少结果`);
  }

  /** 发送通知；服务端通常返回 202。 */
  private async notify(method: string, params: unknown): Promise<void> {
    this.assertUsable();

    const timeoutMs = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const response = await this.post(
      { jsonrpc: "2.0", method, params: params ?? {} },
      timeoutMs,
      undefined,
    );

    // 通知的响应体无关紧要，读掉以免连接悬挂。
    await response.text().catch(() => undefined);
  }

  /** 发送一次 POST 并返回响应。 */
  private async post(
    body: unknown,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = (): void => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const response = await fetch(this.transport.url, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const sessionId = response.headers.get("mcp-session-id");

      if (sessionId) {
        this.sessionId = sessionId;
      }

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        const snippet = detail.trim().slice(0, 300);
        throw new Error(
          `MCP 服务器 ${this.config.id} 返回 HTTP ${response.status}${snippet ? `：${snippet}` : ""}`,
        );
      }

      return response;
    } catch (error) {
      if (signal?.aborted) {
        throw createAbortError(`MCP 请求已取消：${this.config.id}`);
      }

      if (timedOut) {
        throw new Error(`MCP 请求超时：${this.config.id}（${timeoutMs}ms）`);
      }

      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /** 读取响应体，把 JSON 或 SSE 统一转成消息数组。 */
  private async readMessages(response: Response): Promise<readonly unknown[]> {
    const contentType = response.headers.get("content-type") ?? "";

    if (contentType.includes("text/event-stream")) {
      return parseSseMessages(await response.text());
    }

    const text = await response.text();

    if (!text.trim()) {
      return [];
    }

    try {
      return [JSON.parse(text) as unknown];
    } catch (error) {
      throw new Error(`MCP 服务器 ${this.config.id} 返回了无法解析的响应`, {
        cause: error,
      });
    }
  }

  /** 组装请求头。 */
  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.sessionId === undefined
        ? {}
        : { "mcp-session-id": this.sessionId }),
      ...this.transport.headers,
    };
  }

  /** 防止在关闭后继续发请求。 */
  private assertUsable(): void {
    if (this.closed) {
      throw new Error(`MCP 服务器 ${this.config.id} 的客户端已关闭`);
    }
  }
}

/** 解析 SSE 文本中的全部 data 消息。 */
function parseSseMessages(text: string): readonly unknown[] {
  const messages: unknown[] = [];
  const blocks = text.split(/\r?\n\r?\n/);

  for (const block of blocks) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trimStart());

    if (dataLines.length === 0) continue;

    const data = dataLines.join("\n").trim();

    if (!data) continue;

    try {
      messages.push(JSON.parse(data) as unknown);
    } catch {
      // 非 JSON 的 data 不是 MCP 消息，忽略。
    }
  }

  return messages;
}

/** 把服务端返回的工具描述转成领域类型。 */
function toToolInfo(value: unknown): McpToolInfo | null {
  const record = asRecord(value);

  if (!record || typeof record.name !== "string" || !record.name.trim()) {
    return null;
  }

  const annotations = asRecord(record.annotations);
  const inputSchema = asRecord(record.inputSchema);

  return {
    name: record.name.trim(),
    ...(typeof record.description === "string" && record.description.trim()
      ? { description: record.description.trim() }
      : {}),
    inputSchema: inputSchema ?? {},
    ...(annotations?.readOnlyHint === true ? { readOnly: true } : {}),
    ...(annotations?.destructiveHint === true ? { destructive: true } : {}),
  };
}

/** 把 tools/call 的返回值收敛为领域类型。 */
function toCallToolResult(value: unknown): McpCallToolResult {
  const record = asRecord(value);

  if (!record) {
    return {
      content: [{ type: "text", text: String(value ?? "") }],
    };
  }

  const content = Array.isArray(record.content)
    ? record.content.filter((item): item is Record<string, unknown> => asRecord(item) !== null)
    : undefined;

  return {
    ...(content ? { content } : {}),
    ...(record.structuredContent === undefined
      ? {}
      : { structuredContent: record.structuredContent }),
    ...(record.isError === true ? { isError: true } : {}),
  };
}

/** 判断未知值是否为普通对象。 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
