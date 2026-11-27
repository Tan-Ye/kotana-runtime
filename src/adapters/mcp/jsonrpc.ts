/**
 * 零依赖的最小 JSON-RPC 2.0 对端。
 *
 * 只覆盖 MCP 客户端需要的部分：请求/响应关联、通知、超时和取消。
 * 分帧由调用方负责（stdio 是逐行，HTTP 是整段响应），
 * 这里只处理已经解析出来的消息对象。
 */

/** JSON-RPC 错误对象携带的服务端错误。 */
export class JsonRpcError extends Error {
  /** 服务端错误码。 */
  readonly code: number;
  /** 服务端附带的错误数据。 */
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }
}

/** 生成一个 name 为 AbortError 的错误，便于调用方统一识别取消。 */
export function createAbortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

/** 一个等待服务端响应的请求。 */
interface PendingRequest {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** JsonRpcPeer 的初始化参数。 */
export interface JsonRpcPeerOptions {
  /** 把一条完整的 JSON-RPC 消息写到传输层。 */
  readonly send: (message: unknown) => void;
  /** 默认请求超时时间，单位为毫秒。 */
  readonly defaultTimeoutMs?: number;
}

/** 默认请求超时时间。 */
const DEFAULT_TIMEOUT_MS = 30_000;

/** 进程内 JSON-RPC 对端。 */
export class JsonRpcPeer {
  /** 传输写入函数。 */
  private readonly send: (message: unknown) => void;
  /** 默认超时时间。 */
  private readonly defaultTimeoutMs: number;
  /** 尚未完成的请求。 */
  private readonly pending = new Map<number, PendingRequest>();
  /** 下一个请求 ID。 */
  private nextId = 1;
  /** 连接级失败；一旦设置，后续请求立即失败。 */
  private failure: Error | null = null;

  constructor(options: JsonRpcPeerOptions) {
    this.send = options.send;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** 发送一个请求并等待响应。 */
  request<T>(
    method: string,
    params: unknown,
    options: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
  ): Promise<T> {
    if (this.failure) {
      return Promise.reject(this.failure);
    }

    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        options.signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
      };

      const settle = (action: () => void): void => {
        if (settled) return;
        settled = true;
        cleanup();
        action();
      };

      const onAbort = (): void => {
        this.notifyCancelled(id, "cancelled");
        settle(() => reject(createAbortError(`MCP 请求已取消：${method}`)));
      };

      if (options.signal?.aborted) {
        onAbort();
        return;
      }

      timer = setTimeout(() => {
        this.notifyCancelled(id, "timeout");
        settle(() => reject(new Error(`MCP 请求超时：${method}（${timeoutMs}ms）`)));
      }, timeoutMs);

      options.signal?.addEventListener("abort", onAbort, { once: true });

      this.pending.set(id, {
        method,
        resolve: (value) => settle(() => resolve(value as T)),
        reject: (error) => settle(() => reject(error)),
      });

      try {
        this.send({
          jsonrpc: "2.0",
          id,
          method,
          params: params ?? {},
        });
      } catch (error) {
        settle(() =>
          reject(error instanceof Error ? error : new Error(String(error))),
        );
      }
    });
  }

  /** 发送通知；通知不等待响应。 */
  notify(method: string, params?: unknown): void {
    if (this.failure) return;

    try {
      this.send({
        jsonrpc: "2.0",
        method,
        ...(params === undefined ? {} : { params }),
      });
    } catch {
      // 通知失败不应该影响主流程；连接级错误会由退出事件报告。
    }
  }

  /** 处理一行或一整条 JSON-RPC 消息文本。 */
  handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let message: unknown;

    try {
      message = JSON.parse(trimmed);
    } catch {
      // stdout 里混入日志很常见，忽略无法解析的行。
      return;
    }

    this.handleMessage(message);
  }

  /** 处理已经解析的 JSON-RPC 消息。 */
  handleMessage(message: unknown): void {
    if (Array.isArray(message)) {
      for (const item of message) {
        this.handleMessage(item);
      }
      return;
    }

    if (!isRecord(message)) return;

    const id = message.id;

    // 服务端发起的请求：当前客户端不支持采样、根目录等回调。
    if (typeof message.method === "string") {
      if (id !== undefined && id !== null) {
        this.send({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Kotana 不支持 MCP 客户端方法：${message.method}`,
          },
        });
      }
      return;
    }

    if (typeof id !== "number") return;

    const pending = this.pending.get(id);
    if (!pending) return;

    const error = message.error;

    if (isRecord(error)) {
      pending.reject(
        new JsonRpcError(
          typeof error.code === "number" ? error.code : -32603,
          typeof error.message === "string" ? error.message : "MCP 请求失败",
          error.data,
        ),
      );
      return;
    }

    pending.resolve(message.result);
  }

  /** 连接断开时让全部等待中的请求失败。 */
  rejectAll(error: Error): void {
    this.failure = error;

    for (const pending of [...this.pending.values()]) {
      pending.reject(error);
    }

    this.pending.clear();
  }

  /** 向服务端发送取消通知。 */
  private notifyCancelled(requestId: number, reason: string): void {
    this.notify("notifications/cancelled", { requestId, reason });
  }
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
