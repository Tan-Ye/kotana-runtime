/**
 * 通过 MCP stdio 执行 agent-desktop 工具，并在 MCP 不可用时回退 CLI。
 *
 * MCP 是首选：一次握手后复用同一个进程，snapshot 的 ref 与状态
 * 在进程内保持一致。CLI 是兜底：MCP 启动失败或进程崩溃时仍能完成
 * 单次调用，但每次都是独立进程。
 */
import { existsSync } from "node:fs";
import type {
  DesktopToolCall,
  DesktopToolDefinition,
  DesktopToolExecutor,
  DesktopToolResult,
} from "../../ports/desktop-tool-executor.js";
import {
  DESKTOP_TOOL_CATALOG,
  findDesktopTool,
  sanitizeDesktopToolArguments,
} from "./desktop-tool-catalog.js";
import { parseDesktopEnvelope, redactSensitiveText } from "./desktop-result.js";
import { prepareDesktopStateDir } from "./desktop-state-dir.js";
import {
  McpClientError,
  McpStdioClient,
  type McpToolInfo,
} from "./mcp-stdio-client.js";

/** 测试可替换的 MCP 客户端能力。 */
export interface McpClientLike {
  initialize(): Promise<void>;
  listTools(options?: {
    readonly signal?: AbortSignal;
  }): Promise<readonly McpToolInfo[]>;
  callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
    options?: { readonly signal?: AbortSignal; readonly timeoutMs?: number },
  ): Promise<unknown>;
  dispose(): Promise<void>;
}

/** 构造 MCP 执行器的选项。 */
export interface AgentDesktopMcpExecutorOptions {
  /** agent-desktop 原生可执行文件。 */
  readonly exePath: string;
  /** agent-desktop 状态目录，作为 AGENT_DESKTOP_HOME。 */
  readonly stateDir: string;
  /** 单次请求超时，默认 30 秒；snapshot 慢时可调大。 */
  readonly timeoutMs?: number;
  /** 测试注入。 */
  readonly client?: McpClientLike;
  /** 测试注入：替换状态目录准备逻辑。 */
  readonly prepareStateDir?: (dir: string) => Promise<void>;
}

/** 默认请求超时；snapshot 冷启动可能 10–25 秒。 */
const DEFAULT_TIMEOUT_MS = 30_000;

/** 通过 MCP 执行桌面工具。 */
export class AgentDesktopMcpExecutor implements DesktopToolExecutor {
  private readonly client: McpClientLike;
  private readonly exePath: string;
  private readonly checkExecutable: boolean;
  private readonly stateDir: string;
  private readonly prepareStateDir: (dir: string) => Promise<void>;
  private stateDirReady: Promise<void> | undefined;

  constructor(options: AgentDesktopMcpExecutorOptions) {
    this.exePath = options.exePath;
    // 注入客户端用于测试时允许不存在的路径；真实客户端必须先确认内置二进制存在。
    this.checkExecutable = options.client === undefined;
    this.stateDir = options.stateDir;
    this.prepareStateDir = options.prepareStateDir ?? prepareDesktopStateDir;
    this.client =
      options.client ??
      new McpStdioClient({
        command: options.exePath,
        args: ["mcp"],
        env: { AGENT_DESKTOP_HOME: options.stateDir },
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      });
  }

  /** 从服务端工具清单中过滤出白名单，并补上风险等级。 */
  async listTools(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly DesktopToolDefinition[]> {
    this.ensureExecutable();
    await this.ensureStateDir();
    await this.client.initialize();
    const tools = await this.client.listTools(options);
    const result: DesktopToolDefinition[] = [];

    for (const tool of tools) {
      const catalogTool = findDesktopTool(tool.name);

      if (catalogTool === undefined) {
        continue;
      }

      const schema =
        tool.name === "desktop_press"
          ? withoutProperty(tool.inputSchema, "force")
          : tool.inputSchema;

      result.push({
        name: tool.name,
        description: tool.description ?? catalogTool.description,
        inputSchema:
          Object.keys(schema).length > 0 ? schema : catalogTool.inputSchema,
        risk: catalogTool.risk,
      });
    }

    // 服务端没有返回任何白名单工具时退回静态目录，避免模型无工具可用。
    return result.length > 0 ? result : DESKTOP_TOOL_CATALOG;
  }

  /** 执行一次 MCP 工具调用。 */
  async call(
    input: DesktopToolCall,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<DesktopToolResult> {
    const startedAt = Date.now();
    const catalogTool = findDesktopTool(input.name);

    if (catalogTool === undefined) {
      return {
        ok: false,
        tool: input.name,
        text: "",
        error: {
          code: "TOOL_NOT_ALLOWED",
          message: `不在桌面工具白名单内：${input.name}`,
        },
        durationMs: Date.now() - startedAt,
      };
    }

    if (options.signal?.aborted === true) {
      return {
        ok: false,
        tool: input.name,
        text: "",
        error: { code: "CANCELLED", message: "桌面工具调用已取消" },
        durationMs: Date.now() - startedAt,
      };
    }

    try {
      this.ensureExecutable();
      await this.ensureStateDir();
      await this.client.initialize();
      const result = await this.client.callTool(
        input.name,
        sanitizeDesktopToolArguments(input.arguments),
        {
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        },
      );

      return parseMcpToolResult(result, input.name, startedAt);
    } catch (error) {
      return {
        ok: false,
        tool: input.name,
        text: "",
        error: {
          code: error instanceof McpClientError ? error.code : "MCP_UNAVAILABLE",
          message: redactSensitiveText(
            error instanceof Error ? error.message : String(error),
          ),
        },
        durationMs: Date.now() - startedAt,
      };
    }
  }

  /** 关闭 MCP 子进程。 */
  async dispose(): Promise<void> {
    await this.client.dispose();
  }

  /** 真实客户端启动前确认内置二进制存在；缺失时给出可操作的明确错误。 */
  private ensureExecutable(): void {
    if (!this.checkExecutable || existsSync(this.exePath)) {
      return;
    }

    throw new Error(
      `未找到 agent-desktop 可执行文件：${this.exePath}。` +
        "请确认仓库/安装包内的 tools/agent-desktop 完整，或用 KOTANA_AGENT_DESKTOP_EXE 指定路径。",
    );
  }

  /** 准备状态目录；与 CLI 执行器共用同一套 DACL 处理。 */
  private ensureStateDir(): Promise<void> {
    this.stateDirReady ??= this.prepareStateDir(this.stateDir);
    return this.stateDirReady;
  }
}

/**
 * 解析 MCP tools/call 的返回值。
 *
 * agent-desktop 把 CLI 的 JSON envelope 放进 content[0].text；
 * 新版本也可能直接给 structuredContent，两种都兼容。
 */
export function parseMcpToolResult(
  result: unknown,
  tool: string,
  startedAt = Date.now(),
): DesktopToolResult {
  if (isRecord(result) && typeof result["structuredContent"] === "object") {
    const structured = result["structuredContent"];

    if (isRecord(structured) && typeof structured["ok"] === "boolean") {
      return parseDesktopEnvelope(JSON.stringify(structured), tool, {
        startedAt,
      });
    }
  }

  const text = readMcpText(result);

  if (text !== undefined) {
    return parseDesktopEnvelope(text, tool, { startedAt });
  }

  const isError = isRecord(result) && result["isError"] === true;

  return {
    ok: false,
    tool,
    text: "",
    error: {
      code: isError ? "TOOL_FAILED" : "INVALID_OUTPUT",
      message: "MCP tools/call 没有返回可解析的文本结果",
    },
    durationMs: Date.now() - startedAt,
  };
}

/** 读取 MCP content 数组中的第一段文本。 */
function readMcpText(result: unknown): string | undefined {
  if (!isRecord(result) || !Array.isArray(result["content"])) {
    return undefined;
  }

  for (const item of result["content"]) {
    if (isRecord(item) && item["type"] === "text" && typeof item["text"] === "string") {
      return item["text"];
    }
  }

  return undefined;
}

/**
 * MCP 优先、CLI 兜底的组合执行器。
 *
 * 只有传输层失败才回退；工具业务错误（STALE_REF 等）原样返回，
 * 避免用另一个进程重放一次不确定的动作。
 */
export class FallbackDesktopToolExecutor implements DesktopToolExecutor {
  private readonly primary: DesktopToolExecutor;
  private readonly fallback: DesktopToolExecutor;

  constructor(options: {
    readonly primary: DesktopToolExecutor;
    readonly fallback: DesktopToolExecutor;
  }) {
    this.primary = options.primary;
    this.fallback = options.fallback;
  }

  /** 优先使用 MCP 的工具清单；MCP 不可用时用 CLI 的静态白名单。 */
  async listTools(
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<readonly DesktopToolDefinition[]> {
    try {
      return await this.primary.listTools(options);
    } catch {
      return this.fallback.listTools(options);
    }
  }

  /** 执行调用；传输层失败时按风险策略回退（写操作超时不重放）。 */
  async call(
    input: DesktopToolCall,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<DesktopToolResult> {
    const result = await this.primary.call(input, options);
    const isWriteTool = findDesktopTool(input.name)?.risk === "write";

    if (!shouldFallback(result, isWriteTool, options.signal?.aborted === true)) {
      return result;
    }

    const fallbackResult = await this.fallback.call(input, options);

    if (fallbackResult.ok) {
      return fallbackResult;
    }

    return {
      ...fallbackResult,
      error: {
        code: fallbackResult.error?.code ?? "TOOL_FAILED",
        message: `${fallbackResult.error?.message ?? "工具调用失败"}（MCP 不可用：${
          result.error?.message ?? "unknown"
        }）`,
      },
    };
  }

  /** 依次释放两个执行器。 */
  async dispose(): Promise<void> {
    await this.primary.dispose?.().catch(() => undefined);
    await this.fallback.dispose?.().catch(() => undefined);
  }
}

/** 只有传输层错误才回退 CLI；写操作超时不能回退以免静默重放副作用，已取消也不回退。 */
function shouldFallback(
  result: DesktopToolResult,
  isWriteTool: boolean,
  aborted: boolean,
): boolean {
  if (result.ok || aborted) {
    return false;
  }

  const code = result.error?.code;

  if (isWriteTool) {
    return code === "MCP_UNAVAILABLE";
  }

  return (
    code === "MCP_UNAVAILABLE" ||
    code === "MCP_TIMEOUT" ||
    code === "MCP_DISPOSED"
  );
}

/** 从 JSON Schema 的 properties 中删除一个字段。 */
function withoutProperty(
  schema: Readonly<Record<string, unknown>>,
  key: string,
): Readonly<Record<string, unknown>> {
  if (!isRecord(schema["properties"]) || !(key in schema["properties"])) {
    return schema;
  }

  const properties = { ...schema["properties"] };
  delete properties[key];

  return { ...schema, properties };
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
