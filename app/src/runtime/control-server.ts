import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** 控制接口里 QQ 的状态快照。 */
export interface QqControlStatus {
  /** 是否已绑定。 */
  readonly bound: boolean;
  /** 连接状态。 */
  readonly state: string;
  /** 绑定后的 appId。 */
  readonly appId?: string;
  /** 绑定人 openid（脱敏前由调用方决定是否返回）。 */
  readonly allowOpenid?: string;
  /** 最近一次错误。 */
  readonly lastError?: string;
}

/** QQ 扫码绑定的阶段。 */
export type QqBindStatus =
  | { readonly state: "idle" }
  | { readonly state: "waiting" }
  | { readonly state: "qr"; readonly qrSvg: string }
  | { readonly state: "connected"; readonly appId?: string }
  | { readonly state: "failed"; readonly error: string };

/** 控制接口里值班台的状态快照。 */
export interface WebControlStatus {
  /** 是否运行中。 */
  readonly running: boolean;
  /** 数据目录。 */
  readonly dataDir?: string;
  /** 进程号。 */
  readonly pid?: number;
  /** exe 路径。 */
  readonly exePath: string;
}

/** `GET /status` 的返回体。 */
export interface ControlStatusPayload {
  /** 固定为 1。 */
  readonly schemaVersion: 1;
  /** Runtime 是否运行；能响应就一定是 true。 */
  readonly running: true;
  /** Runtime 进程号。 */
  readonly pid: number;
  /** Runtime 启动时间。 */
  readonly startedAt: string;
  /** 当前 Provider（不含密钥）。 */
  readonly provider: {
    readonly name: string;
    readonly model?: string;
  };
  /** QQ 状态。 */
  readonly qq: QqControlStatus;
  /** 值班台状态。 */
  readonly web: WebControlStatus;
}

/** 控制接口的业务处理函数；由无头 Runtime 注入。 */
export interface ControlServerHandlers {
  /** 读取整体状态。 */
  readonly status: () => Promise<ControlStatusPayload>;
  /** 启动值班台；已运行时应直接返回当前状态。 */
  readonly webStart: () => Promise<WebControlStatus>;
  /** 停止值班台。 */
  readonly webStop: () => Promise<WebControlStatus>;
  /** 读取 QQ 状态。 */
  readonly qqStatus: () => Promise<QqControlStatus>;
  /** 开始扫码绑定；重复调用应返回当前阶段。 */
  readonly startQqBind: () => Promise<QqBindStatus>;
  /** 读取扫码绑定阶段。 */
  readonly qqBindStatus: () => Promise<QqBindStatus>;
  /** 请求 Runtime 退出。 */
  readonly shutdown: (reason: string) => void;
}

/** 控制接口日志出口。 */
export type ControlServerLog = (
  level: "info" | "warn" | "error",
  message: string,
) => void;

/** 启动控制接口的选项。 */
export interface ControlServerOptions {
  /** Kotana 数据目录；`control.json` 写在这里。 */
  readonly dataDir: string;
  /** 业务处理函数。 */
  readonly handlers: ControlServerHandlers;
  /** 监听地址；默认只监听本机回环。 */
  readonly host?: string;
  /** 监听端口；默认随机端口。 */
  readonly port?: number;
  /** 启动时间；默认当前时间。 */
  readonly startedAt?: string;
  /** 日志出口。 */
  readonly log?: ControlServerLog;
}

/** 运行中的控制接口。 */
export interface RunningControlServer {
  /** 监听端口。 */
  readonly port: number;
  /** 访问令牌。 */
  readonly token: string;
  /** `control.json` 路径。 */
  readonly filePath: string;
  /** 启动时间。 */
  readonly startedAt: string;
  /** 关闭接口并删除 `control.json`。 */
  stop(): Promise<void>;
}

/** `control.json` 的内容。 */
export interface ControlFile {
  /** 固定为 1。 */
  readonly schemaVersion: 1;
  /** Runtime 进程号。 */
  readonly pid: number;
  /** 控制接口端口。 */
  readonly port: number;
  /** 访问令牌。 */
  readonly token: string;
  /** Runtime 启动时间。 */
  readonly startedAt: string;
}

/** 控制文件路径。 */
export function controlFilePath(dataDir: string): string {
  return join(dataDir, "control.json");
}

/**
 * 启动本机控制接口。
 *
 * 只监听 127.0.0.1，所有请求都要带 `Authorization: Bearer <token>`；
 * 端口与令牌写入 `<dataDir>/control.json`，供启动器读取。
 */
export async function startControlServer(
  options: ControlServerOptions,
): Promise<RunningControlServer> {
  const host = options.host ?? "127.0.0.1";
  const token = randomBytes(32).toString("hex");
  const log = options.log ?? (() => undefined);
  const server = createServer((request, response) => {
    void handleRequest(request, response, token, options.handlers, log);
  });

  await new Promise<void>((resolvePromise, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolvePromise();
    };

    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port ?? 0, host);
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("控制接口没有拿到监听端口");
  }

  const port = address.port;
  const startedAt = options.startedAt ?? new Date().toISOString();
  const filePath = controlFilePath(options.dataDir);
  const controlFile: ControlFile = {
    schemaVersion: 1,
    pid: process.pid,
    port,
    token,
    startedAt,
  };

  try {
    await mkdir(dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.${process.pid}.tmp`;
    await writeFile(
      temporaryPath,
      `${JSON.stringify(controlFile, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    await rename(temporaryPath, filePath);
  } catch (error) {
    server.closeAllConnections?.();
    server.close();
    throw error;
  }

  return {
    port,
    token,
    filePath,
    startedAt,
    async stop(): Promise<void> {
      server.closeAllConnections?.();
      await new Promise<void>((resolvePromise) => {
        server.close(() => resolvePromise());
      });
      await unlink(filePath).catch(() => undefined);
    },
  };
}

/** 处理一条 HTTP 请求。 */
async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  token: string,
  handlers: ControlServerHandlers,
  log: ControlServerLog,
): Promise<void> {
  // 控制请求没有请求体，直接把可能存在的 body 排空，避免连接挂住。
  request.resume();

  try {
    if (!isAuthorized(request, token)) {
      fail(response, 401, "未授权");
      return;
    }

    const method = (request.method ?? "GET").toUpperCase();
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;

    if (method === "GET" && path === "/status") {
      ok(response, await handlers.status());
      return;
    }

    if (method === "GET" && path === "/qq/status") {
      ok(response, await handlers.qqStatus());
      return;
    }

    if (method === "POST" && path === "/qq/bind") {
      ok(response, await handlers.startQqBind(), 202);
      return;
    }

    if (method === "GET" && path === "/qq/bind") {
      ok(response, await handlers.qqBindStatus());
      return;
    }

    if (method === "POST" && path === "/web/start") {
      ok(response, await handlers.webStart());
      return;
    }

    if (method === "POST" && path === "/web/stop") {
      ok(response, await handlers.webStop());
      return;
    }

    if (method === "POST" && path === "/shutdown") {
      ok(response, { shuttingDown: true }, 202);
      // 先把响应发出去，再让 Runtime 进入退出流程。
      setImmediate(() => handlers.shutdown("control"));
      return;
    }

    fail(response, 404, `未知控制接口：${method} ${path}`);
  } catch (error) {
    const message = formatError(error);
    log("warn", `控制接口请求失败：${message}`);

    if (!response.headersSent) {
      fail(response, 500, message);
    } else {
      response.end();
    }
  }
}

/** 校验 Bearer 令牌。 */
function isAuthorized(request: IncomingMessage, token: string): boolean {
  const header = request.headers.authorization;
  if (typeof header !== "string") {
    return false;
  }

  const match = /^Bearer\s+(.+)$/u.exec(header);
  const provided = match?.[1];
  if (!provided) {
    return false;
  }

  const supplied = Buffer.from(provided, "utf8");
  const expected = Buffer.from(token, "utf8");
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

/** 写入成功响应。 */
function ok(response: ServerResponse, data: unknown, status = 200): void {
  writeJson(response, status, { ok: true, data });
}

/** 写入失败响应。 */
function fail(
  response: ServerResponse,
  status: number,
  message: string,
): void {
  writeJson(response, status, { ok: false, error: message });
}

/** 写 JSON 响应。 */
function writeJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  const text = JSON.stringify(body);
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Content-Length", Buffer.byteLength(text));
  response.end(text);
}

/** 统一转换未知错误。 */
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
