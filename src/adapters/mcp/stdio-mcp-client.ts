import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, extname, join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import type {
  McpCallToolResult,
  McpServerConfig,
  McpStdioTransportConfig,
  McpToolInfo,
} from "../../domain/mcp.js";
import type { McpClient, McpRequestOptions } from "../../ports/mcp-client.js";
import { JsonRpcPeer } from "./jsonrpc.js";

/** 客户端声明的 MCP 协议版本。 */
const MCP_PROTOCOL_VERSION = "2025-06-18";

/** 客户端名称，会出现在服务端日志里。 */
const CLIENT_INFO = { name: "kotana-runtime", version: "0.1.0" } as const;

/** 列表分页的最大页数，避免服务端游标异常时死循环。 */
const MAX_TOOL_PAGES = 10;

/** 保留的 stderr 尾部长度，用于拼接启动失败原因。 */
const STDERR_TAIL_LENGTH = 2000;

/**
 * 通过子进程与本地 MCP 服务器通信。
 *
 * 一行一个 JSON-RPC 消息；stdout 只认 JSON，stderr 只用于错误提示。
 * 关闭时会杀掉整个进程树，避免 Windows 上留下孤儿子进程。
 */
export class StdioMcpClient implements McpClient {
  /** 服务器配置。 */
  private readonly config: McpServerConfig;
  /** stdio 传输配置。 */
  private readonly transport: McpStdioTransportConfig;
  /** 子进程。 */
  private child: ChildProcessWithoutNullStreams | undefined;
  /** 逐行读取 stdout 的接口。 */
  private lines: Interface | undefined;
  /** JSON-RPC 对端。 */
  private peer: JsonRpcPeer | undefined;
  /** 子进程 stderr 的尾部内容。 */
  private stderrTail = "";
  /** 是否已经关闭。 */
  private closed = false;

  constructor(config: McpServerConfig) {
    if (config.transport.kind !== "stdio") {
      throw new Error(`MCP 服务器 ${config.id} 不是 stdio 传输`);
    }

    this.config = config;
    this.transport = config.transport;
  }

  /** 拉起子进程并完成握手。 */
  async connect(): Promise<void> {
    if (this.closed) {
      throw new Error(`MCP 服务器 ${this.config.id} 的客户端已关闭`);
    }

    if (this.child) return;

    const target = resolveSpawnTarget(this.transport.command);
    const args = [...(this.transport.args ?? [])];
    const child = spawn(
      target.file,
      target.shell ? args.map(quoteShellArg) : args,
      {
        ...(this.transport.cwd ? { cwd: this.transport.cwd } : {}),
        env: { ...process.env, ...this.transport.env },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        ...(target.shell ? { shell: true } : {}),
      },
    );
    this.child = child;

    const peer = new JsonRpcPeer({
      send: (message) => {
        if (!child.stdin.writable) {
          throw new Error(`MCP 服务器 ${this.config.id} 的 stdin 已关闭`);
        }
        child.stdin.write(`${JSON.stringify(message)}\n`);
      },
      ...(this.config.timeoutMs === undefined
        ? {}
        : { defaultTimeoutMs: this.config.timeoutMs }),
    });
    this.peer = peer;

    child.stdout.setEncoding("utf8");
    this.lines = createInterface({ input: child.stdout });
    this.lines.on("line", (line) => peer.handleLine(line));

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-STDERR_TAIL_LENGTH);
    });

    child.on("exit", (code, signal) => {
      const reason = signal ? `信号 ${signal}` : `退出码 ${code}`;
      peer.rejectAll(
        new Error(
          `MCP 服务器 ${this.config.id} 已退出（${reason}）${this.formatStderrHint()}`,
        ),
      );
    });

    await waitForSpawn(child);

    // 拉起来之后才注册的错误监听，避免与 waitForSpawn 的 once 重复处理。
    child.on("error", (error) => {
      peer.rejectAll(
        new Error(
          `MCP 服务器 ${this.config.id} 启动失败：${error.message}${this.formatStderrHint()}`,
        ),
      );
    });

    await peer.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });

    peer.notify("notifications/initialized", {});
  }

  /** 列出全部工具，跟随 nextCursor 翻页。 */
  async listTools(options: McpRequestOptions = {}): Promise<readonly McpToolInfo[]> {
    const peer = this.requirePeer();
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const result = await peer.request<unknown>(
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
    const peer = this.requirePeer();
    const result = await peer.request<unknown>(
      "tools/call",
      { name, arguments: args },
      options,
    );

    return toCallToolResult(result);
  }

  /** 关闭连接并杀掉进程树。 */
  async close(): Promise<void> {
    this.closed = true;
    this.peer?.rejectAll(new Error(`MCP 服务器 ${this.config.id} 的客户端已关闭`));
    this.peer = undefined;

    this.lines?.close();
    this.lines = undefined;

    const child = this.child;
    this.child = undefined;

    if (!child || child.killed) return;

    await killChildTree(child);
  }

  /** 取出已连接的 JSON-RPC 对端。 */
  private requirePeer(): JsonRpcPeer {
    if (!this.peer) {
      throw new Error(`MCP 服务器 ${this.config.id} 尚未连接`);
    }

    return this.peer;
  }

  /** 把 stderr 尾部拼成可读提示。 */
  private formatStderrHint(): string {
    const tail = this.stderrTail.trim();

    if (!tail) return "";

    return `：${tail.length > 600 ? `${tail.slice(-600)}…` : tail}`;
  }
}

/**
 * 解析实际要启动的命令。
 *
 * Windows 上 npx、pnpm 是 `.cmd` 包装脚本：Node 的 spawn 不会自动补
 * PATHEXT，也不能直接创建 `.cmd` 进程，所以先按 PATH 找到真实文件，
 * 再决定是否需要经 cmd.exe（shell 模式）启动。
 */
function resolveSpawnTarget(command: string): {
  readonly file: string;
  readonly shell: boolean;
} {
  if (process.platform !== "win32") {
    return { file: command, shell: false };
  }

  const file = resolveWindowsExecutable(command);

  if (!file) {
    throw new Error(`找不到命令「${command}」，请确认它已安装并在 PATH 中`);
  }

  const shell = /\.(cmd|bat)$/i.test(file);

  // shell 模式下 file 会被拼进命令行，带空格的路径需要自己加引号。
  return {
    file: shell && /\s/.test(file) ? `"${file}"` : file,
    shell,
  };
}

/** 在 PATH 中按 PATHEXT 查找可执行文件。 */
function resolveWindowsExecutable(command: string): string | null {
  if (command.includes("\\") || command.includes("/") || extname(command)) {
    return command;
  }

  const extensions = (process.env.PATHEXT ?? "")
    .split(";")
    .map((item) => item.trim())
    .filter(Boolean);
  const candidates =
    extensions.length > 0 ? extensions : [".exe", ".cmd", ".bat", ".com"];

  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir.trim()) continue;

    for (const extension of candidates) {
      const candidate = join(dir, `${command}${extension}`);

      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

/** shell 模式下 Node 只做字符串拼接，带空格的参数需要自己加引号。 */
function quoteShellArg(arg: string): string {
  if (!/[\s"&|<>^]/.test(arg)) return arg;

  return `"${arg.replace(/"/g, '""')}"`;
}

/**
 * 杀掉 stdio 子进程并等待它真正退出。
 *
 * 不能只发出 taskkill 就返回：pnpm dlx 这类命令会操作共享缓存目录，
 * 上一个进程还没退干净就重连，会让新进程拿到「拒绝访问」。
 */
function killChildTree(
  child: ChildProcessWithoutNullStreams,
): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }

    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    // taskkill 偶尔会卡住；最多等 2 秒，不能让退出流程停在这里。
    const timer = setTimeout(finish, 2_000);
    timer.unref();

    child.once("exit", finish);
    child.once("error", finish);

    if (process.platform === "win32" && child.pid !== undefined) {
      try {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        }).once("error", () => {
          child.kill();
        });
        return;
      } catch {
        // 拿不到 taskkill 时退回普通 kill。
      }
    }

    child.kill();
  });
}

/** 等待子进程真正创建；spawn 失败时 reject。 */
function waitForSpawn(child: ChildProcessWithoutNullStreams): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSpawn = (): void => {
      child.off("error", onError);
      resolve();
    };
    const onError = (error: Error): void => {
      child.off("spawn", onSpawn);
      reject(error);
    };

    child.once("spawn", onSpawn);
    child.once("error", onError);
  });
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
