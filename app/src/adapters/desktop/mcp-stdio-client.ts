/**
 * 最小 MCP stdio 客户端。
 *
 * 只实现 Kotana 需要的部分：initialize、tools/list、tools/call，
 * JSON-RPC 2.0 换行帧、请求超时、取消和子进程清理。
 * 不引入 MCP SDK，避免为单一工具增加重依赖。
 */
import { spawn, type ChildProcess } from "node:child_process";

/** MCP 客户端错误码。 */
export type McpClientErrorCode =
  | "MCP_UNAVAILABLE"
  | "MCP_TIMEOUT"
  | "MCP_RPC_ERROR"
  | "MCP_DISPOSED";

/** MCP 客户端抛出的统一错误。 */
export class McpClientError extends Error {
  /** 稳定错误码。 */
  readonly code: McpClientErrorCode;

  /** 创建 MCP 客户端错误。 */
  constructor(code: McpClientErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "McpClientError";
    this.code = code;
  }
}

/** MCP tools/list 返回的工具描述。 */
export interface McpToolInfo {
  /** 工具名。 */
  readonly name: string;
  /** 工具说明。 */
  readonly description?: string;
  /** 参数的 JSON Schema。 */
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

/** 构造 MCP 客户端的选项。 */
export interface McpStdioClientOptions {
  /** MCP 服务端可执行文件。 */
  readonly command: string;
  /** 传给可执行文件的参数，默认 ["mcp"]。 */
  readonly args?: readonly string[];
  /** 追加到子进程的环境变量。 */
  readonly env?: NodeJS.ProcessEnv;
  /** 子进程工作目录。 */
  readonly cwd?: string;
  /** 单次请求默认超时，默认 30 秒。 */
  readonly timeoutMs?: number;
  /** 单条消息最大字符数，默认 4 MiB。 */
  readonly maxMessageChars?: number;
  /** 测试注入：替换 child_process.spawn。 */
  readonly spawnProcess?: typeof spawn;
}

/** 默认请求超时。 */
const DEFAULT_TIMEOUT_MS = 30_000;

/** 默认单条消息上限，与 MCP 常见实现保持一致。 */
const DEFAULT_MAX_MESSAGE_CHARS = 4 * 1024 * 1024;

/** 等待中的请求。 */
interface PendingRequest {
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
  readonly cleanup: () => void;
}

/** 最小 MCP stdio 客户端。 */
export class McpStdioClient {
  private readonly command: string;
  private readonly args: readonly string[];
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly cwd: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxMessageChars: number;
  private readonly spawnProcess: typeof spawn;

  private child: ChildProcess | undefined;
  private startPromise: Promise<void> | undefined;
  private exitHook: (() => void) | undefined;
  private buffer = "";
  private nextId = 1;
  private broken = false;
  private stderrTail = "";
  private readonly pending = new Map<number, PendingRequest>();

  constructor(options: McpStdioClientOptions) {
    this.command = options.command;
    this.args = options.args ?? ["mcp"];
    this.env = options.env;
    this.cwd = options.cwd;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxMessageChars =
      options.maxMessageChars ?? DEFAULT_MAX_MESSAGE_CHARS;
    this.spawnProcess = options.spawnProcess ?? spawn;
  }

  /** 启动子进程并完成 MCP 握手；重复调用复用同一个进程。 */
  async initialize(): Promise<void> {
    if (this.broken) {
      throw new McpClientError("MCP_UNAVAILABLE", "MCP 子进程已不可用");
    }

    this.startPromise ??= this.startAndHandshake();
    return this.startPromise;
  }

  /** 列出服务端工具。 */
  async listTools(options: { readonly signal?: AbortSignal } = {}): Promise<
    readonly McpToolInfo[]
  > {
    const result = await this.request(
      "tools/list",
      {},
      options,
      this.timeoutMs,
    );

    if (!isRecord(result) || !Array.isArray(result["tools"])) {
      throw new McpClientError("MCP_RPC_ERROR", "MCP tools/list 返回格式无效");
    }

    return result["tools"].flatMap((item): McpToolInfo[] => {
      if (!isRecord(item) || typeof item["name"] !== "string") {
        return [];
      }

      const description =
        typeof item["description"] === "string"
          ? item["description"]
          : undefined;
      const schema = isRecord(item["inputSchema"])
        ? item["inputSchema"]
        : { type: "object", properties: {} };

      return [
        {
          name: item["name"],
          ...(description === undefined ? {} : { description }),
          inputSchema: schema,
        },
      ];
    });
  }

  /** 调用一个工具，返回 MCP 原始 result。 */
  async callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal; readonly timeoutMs?: number } = {},
  ): Promise<unknown> {
    return this.request(
      "tools/call",
      { name, arguments: args },
      options,
      options.timeoutMs ?? this.timeoutMs,
    );
  }

  /** 关闭子进程并拒绝所有未完成请求。 */
  async dispose(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    this.startPromise = undefined;
    this.broken = false;
    this.buffer = "";
    this.stderrTail = "";
    this.detachExitHook();

    this.rejectAll(new McpClientError("MCP_DISPOSED", "MCP 客户端已关闭"));

    if (child === undefined) {
      return;
    }

    if (child.exitCode !== null) {
      return;
    }

    await new Promise<void>((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        // 进程可能卡在原生调用里，超时后强制结束，避免 Kotana 退出被拖住。
        try {
          child.kill("SIGKILL");
        } catch {
          // 进程已经退出时忽略。
        }
        resolve();
      }, 2_000);

      child.once("exit", finish);
      child.kill();
    });
  }

  /** 启动并握手。 */
  private async startAndHandshake(): Promise<void> {
    this.buffer = "";
    this.stderrTail = "";

    const child = this.spawnProcess(this.command, [...this.args], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(this.cwd === undefined ? {} : { cwd: this.cwd }),
      ...(this.env === undefined
        ? {}
        : { env: { ...process.env, ...this.env } }),
    });

    this.child = child;
    // 进程异常退出时同步结束子进程，避免 Kotana 退出后留下 MCP 孤儿子进程。
    this.detachExitHook();
    this.exitHook = () => {
      try {
        child.kill();
      } catch {
        // 子进程已经退出时忽略。
      }
    };
    process.once("exit", this.exitHook);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");

    child.stdout?.on("data", (chunk: string) => this.handleStdout(chunk));
    child.stderr?.on("data", (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-4_000);
    });
    child.once("error", (error) => {
      this.markBroken(
        new McpClientError("MCP_UNAVAILABLE", `MCP 子进程启动失败：${error.message}`, {
          cause: error,
        }),
      );
    });
    child.once("exit", (code, signal) => {
      if (this.child !== child) {
        return;
      }

      this.markBroken(
        new McpClientError(
          "MCP_UNAVAILABLE",
          `MCP 子进程已退出（code=${code ?? "unknown"}, signal=${signal ?? "none"}）${
            this.stderrTail.trim() === "" ? "" : `：${this.stderrTail.trim().slice(-500)}`
          }`,
        ),
      );
    });

    // 先确认进程真的起来了，再发 initialize，避免写入已关闭的 stdin。
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("MCP 子进程启动超时")), 5_000);
      const onSpawn = (): void => {
        clearTimeout(timer);
        child.off("error", onError);
        resolve();
      };
      const onError = (error: Error): void => {
        clearTimeout(timer);
        reject(error);
      };
      child.once("spawn", onSpawn);
      child.once("error", onError);
    }).catch((error: unknown) => {
      throw new McpClientError(
        "MCP_UNAVAILABLE",
        `MCP 子进程启动失败：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    });

    try {
      await this.request(
        "initialize",
        {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "kotana-runtime", version: "0.1.0" },
        },
        {},
        this.timeoutMs,
      );
      this.notify("notifications/initialized");
    } catch (error) {
      await this.dispose();
      throw error instanceof McpClientError
        ? error
        : new McpClientError("MCP_UNAVAILABLE", "MCP 初始化失败", { cause: error });
    }
  }

  /** 发送请求并等待响应。 */
  private request(
    method: string,
    params: Readonly<Record<string, unknown>>,
    options: { readonly signal?: AbortSignal },
    timeoutMs: number,
  ): Promise<unknown> {
    if (this.broken || this.child === undefined) {
      return Promise.reject(
        new McpClientError("MCP_UNAVAILABLE", "MCP 子进程不可用"),
      );
    }

    if (options.signal?.aborted === true) {
      return Promise.reject(new McpClientError("MCP_DISPOSED", "MCP 请求已取消"));
    }

    const id = this.nextId;
    this.nextId += 1;

    return new Promise<unknown>((resolve, reject) => {
      const onAbort = (): void => {
        this.removePending(id);
        this.markBroken(new McpClientError("MCP_DISPOSED", "MCP 请求已取消"));
        reject(new McpClientError("MCP_DISPOSED", "MCP 请求已取消"));
      };
      const timer = setTimeout(() => {
        this.removePending(id);
        this.markBroken(
          new McpClientError("MCP_TIMEOUT", `MCP 请求超时：${method}`),
        );
        reject(new McpClientError("MCP_TIMEOUT", `MCP 请求超时：${method}`));
      }, timeoutMs);

      options.signal?.addEventListener("abort", onAbort, { once: true });

      this.pending.set(id, {
        resolve: (result) => {
          options.signal?.removeEventListener("abort", onAbort);
          resolve(result);
        },
        reject: (error) => {
          options.signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
        timer,
        cleanup: () => options.signal?.removeEventListener("abort", onAbort),
      });

      try {
        this.write({
          jsonrpc: "2.0",
          id,
          method,
          params,
        });
      } catch (error) {
        this.removePending(id);
        reject(
          error instanceof McpClientError
            ? error
            : new McpClientError("MCP_UNAVAILABLE", "MCP 请求写入失败", {
                cause: error,
              }),
        );
      }
    });
  }

  /** 发送通知，不需要响应。 */
  private notify(method: string): void {
    try {
      this.write({ jsonrpc: "2.0", method });
    } catch {
      // 通知失败不单独报错；下一次请求会暴露进程状态。
    }
  }

  /** 写入一行 JSON。 */
  private write(message: Readonly<Record<string, unknown>>): void {
    const stdin = this.child?.stdin;

    if (stdin === undefined || stdin === null || stdin.destroyed) {
      throw new McpClientError("MCP_UNAVAILABLE", "MCP 子进程 stdin 不可用");
    }

    stdin.write(`${JSON.stringify(message)}\n`);
  }

  /** 处理 stdout 数据，按换行切分 JSON-RPC 消息。 */
  private handleStdout(chunk: string): void {
    this.buffer += chunk;

    if (this.buffer.length > this.maxMessageChars) {
      this.markBroken(
        new McpClientError(
          "MCP_RPC_ERROR",
          `MCP 消息超过上限（${this.maxMessageChars} 字符）`,
        ),
      );
      return;
    }

    let index = this.buffer.indexOf("\n");

    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);

      if (line !== "") {
        this.handleLine(line);
      }

      index = this.buffer.indexOf("\n");
    }
  }

  /** 处理一条 JSON-RPC 消息。 */
  private handleLine(line: string): void {
    let message: unknown;

    try {
      message = JSON.parse(line);
    } catch {
      // 非 JSON 的 stdout 视为噪声；真正错误由 stderr 和超时暴露。
      return;
    }

    if (!isRecord(message)) {
      return;
    }

    const id = typeof message["id"] === "number" ? message["id"] : undefined;

    if (id !== undefined && message["method"] === undefined) {
      const pending = this.pending.get(id);

      if (pending === undefined) {
        return;
      }

      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.cleanup();

      if (isRecord(message["error"])) {
        const code =
          typeof message["error"]["code"] === "number"
            ? message["error"]["code"]
            : -32000;
        const text =
          typeof message["error"]["message"] === "string"
            ? message["error"]["message"]
            : "MCP 调用失败";
        pending.reject(
          new McpClientError("MCP_RPC_ERROR", `MCP RPC 错误 ${code}：${text}`),
        );
        return;
      }

      pending.resolve(message["result"]);
      return;
    }

    // 服务端反向请求：Kotana 没有声明任何能力，直接回 method not found。
    if (id !== undefined && typeof message["method"] === "string") {
      try {
        this.write({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Method not found" },
        });
      } catch {
        // 进程已不可用，交给 exit 处理。
      }
    }
  }

  /** 移除进程退出钩子，避免重复注册和监听器泄漏。 */
  private detachExitHook(): void {
    if (this.exitHook === undefined) {
      return;
    }

    process.off("exit", this.exitHook);
    this.exitHook = undefined;
  }

  /** 标记进程不可用并清理所有等待请求。 */
  private markBroken(error: Error): void {
    if (this.broken) {
      return;
    }

    this.broken = true;
    this.startPromise = undefined;
    this.rejectAll(error);
    this.detachExitHook();

    const child = this.child;
    this.child = undefined;

    if (child !== undefined && child.exitCode === null) {
      try {
        child.kill();
      } catch {
        // 进程已经退出时忽略。
      }
    }
  }

  /** 移除单个等待请求。 */
  private removePending(id: number): void {
    const pending = this.pending.get(id);

    if (pending === undefined) {
      return;
    }

    clearTimeout(pending.timer);
    pending.cleanup();
    this.pending.delete(id);
  }

  /** 拒绝所有等待请求。 */
  private rejectAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.cleanup();
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
