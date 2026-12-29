import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CollectorStatus } from "../ports/activity-collector.js";
import type { ControlMethodPolicy } from "../control-plane/method-policy.js";
import type { ControlPlaneService } from "../control-plane/control-plane-service.js";
import { redactControlText } from "../control-plane/redaction.js";
import {
  DEFAULT_CONTROL_MAX_BODY_BYTES,
  DEFAULT_CONTROL_RATE_LIMIT_MAX_REQUESTS,
  DEFAULT_CONTROL_RATE_LIMIT_WINDOW_MS,
  RequestRateLimiter,
} from "../control-plane/rate-limiter.js";
import type { RuntimeMode } from "./config.js";
import type {
  AgentActionView,
  AgentInstallScope,
  AgentsStatusView,
} from "./agents-service.js";

/** 控制接口里的桌宠状态。 */
export interface PetControlStatus {
  /** 设置中的桌宠开关是否开启。 */
  readonly enabled: boolean;
  /** 桌宠进程是否在运行。 */
  readonly running: boolean;
  /** 桌宠是否因启动失败或异常退出处于降级状态。 */
  readonly degraded?: boolean;
  /** 最近一次启动失败或异常退出的诊断信息。 */
  readonly lastError?: string;
  /** 桌宠控制端口；未运行时省略。 */
  readonly port?: number;
}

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
  /** 当前运行模式（desktop / headless / development）。 */
  readonly mode?: RuntimeMode;
  /** 当前 Provider（不含密钥）。 */
  readonly provider: {
    readonly name: string;
    readonly model?: string;
  };
  /** QQ 状态。 */
  readonly qq: QqControlStatus;
  /** 值班台状态。 */
  readonly web: WebControlStatus;
  /** 桌宠状态。 */
  readonly pet: PetControlStatus;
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
  /** 读取桌宠状态。 */
  readonly petStatus: () => Promise<PetControlStatus>;
  /** 立即启动桌宠。 */
  readonly petStart: () => Promise<PetControlStatus>;
  /** 立即停止桌宠。 */
  readonly petStop: () => Promise<PetControlStatus>;
  /** 读取采集器状态。 */
  readonly collectorStatus: () => Promise<CollectorStatus>;
  /** 启动采集器。 */
  readonly collectorStart: () => Promise<CollectorStatus>;
  /** 停止采集器。 */
  readonly collectorStop: () => Promise<CollectorStatus>;
  /** 暂停采集。 */
  readonly collectorPause: () => Promise<CollectorStatus>;
  /** 继续采集。 */
  readonly collectorResume: () => Promise<CollectorStatus>;
  /** 读取 agent 卡片状态。 */
  readonly agentsStatus: () => Promise<AgentsStatusView>;
  /** 真实调用一次 agent 并记录结果。 */
  readonly agentsTest: (id: string) => Promise<AgentActionView>;
  /** 安装 agent；安装后自动测试。 */
  readonly agentsInstall: (id: string, scope: AgentInstallScope) => Promise<AgentActionView>;
  /** 保存或清除用户指定的安装路径。 */
  readonly agentsSetPath: (id: string, filePath: string) => Promise<AgentActionView>;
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
  /** 单个来源地址在窗口内允许的最大请求数；默认 120。 */
  readonly rateLimitMaxRequests?: number;
  /** 限流窗口；默认 60 秒。 */
  readonly rateLimitWindowMs?: number;
  /** 单个请求体最大字节数；默认 64 KiB。 */
  readonly maxBodyBytes?: number;
  /**
   * 控制面服务；提供时写操作、限流与超限都会落审计。
   *
   * 未提供时保持旧行为，仅执行不审计（测试或嵌入式调用可省略）。
   */
  readonly controlPlane?: ControlPlaneService;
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
  const limiter = new RequestRateLimiter({
    maxRequests:
      options.rateLimitMaxRequests ?? DEFAULT_CONTROL_RATE_LIMIT_MAX_REQUESTS,
    windowMs:
      options.rateLimitWindowMs ?? DEFAULT_CONTROL_RATE_LIMIT_WINDOW_MS,
  });
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_CONTROL_MAX_BODY_BYTES;
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new Error("控制接口请求体上限必须是正整数");
  }
  const server = createServer((request, response) => {
    void handleRequest(
      request,
      response,
      token,
      options.handlers,
      log,
      limiter,
      maxBodyBytes,
      options.controlPlane,
    );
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
  limiter: RequestRateLimiter,
  maxBodyBytes: number,
  controlPlane: ControlPlaneService | undefined,
): Promise<void> {
  const source = request.socket.remoteAddress ?? "unknown";
  const method = (request.method ?? "GET").toUpperCase();
  let methodLabel = `${method} /`;

  try {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    methodLabel = `${method} ${path}`;
    if (!isAuthorized(request, token)) {
      request.resume();
      fail(response, 401, "没有有效的访问令牌。");
      return;
    }

    const retryAfter = limiter.check(source);
    if (retryAfter !== undefined) {
      request.resume();
      response.setHeader("Retry-After", String(retryAfter));
      await recordRejection(
        controlPlane,
        methodLabel,
        source,
        "rate-limited",
        "控制接口请求过于频繁",
        log,
      );
      fail(response, 429, "控制接口请求过于频繁");
      return;
    }

    const body = await readBody(request, maxBodyBytes);

    // 写路由统一经过控制面；成功与失败都会留下审计。
    const runWrite = (
      run: () => Promise<unknown>,
      payload: unknown = writePayload(body),
    ): Promise<unknown> =>
      controlPlane === undefined
        ? run()
        : controlPlane.execute(
            {
              method: methodLabel,
              source,
              payload,
              target: path,
              policy: CONTROL_SERVER_WRITE_POLICY,
            },
            run,
          );

    if (method === "GET" && path === "/status") {
      ok(response, await handlers.status());
      return;
    }

    if (method === "GET" && path === "/qq/status") {
      ok(response, await handlers.qqStatus());
      return;
    }

    if (method === "POST" && path === "/qq/bind") {
      ok(response, await runWrite(() => handlers.startQqBind()), 202);
      return;
    }

    if (method === "GET" && path === "/qq/bind") {
      ok(response, await handlers.qqBindStatus());
      return;
    }

    if (method === "GET" && path === "/pet/status") {
      ok(response, await handlers.petStatus());
      return;
    }

    if (method === "POST" && path === "/pet/start") {
      ok(response, await runWrite(() => handlers.petStart()));
      return;
    }

    if (method === "POST" && path === "/pet/stop") {
      ok(response, await runWrite(() => handlers.petStop()));
      return;
    }

    if (method === "GET" && path === "/collector/status") {
      ok(response, await handlers.collectorStatus());
      return;
    }

    if (method === "POST" && path === "/collector/start") {
      ok(response, await runWrite(() => handlers.collectorStart()));
      return;
    }

    if (method === "POST" && path === "/collector/stop") {
      ok(response, await runWrite(() => handlers.collectorStop()));
      return;
    }

    if (method === "POST" && path === "/collector/pause") {
      ok(response, await runWrite(() => handlers.collectorPause()));
      return;
    }

    if (method === "POST" && path === "/collector/resume") {
      ok(response, await runWrite(() => handlers.collectorResume()));
      return;
    }

    if (method === "GET" && path === "/agents/status") {
      ok(response, await handlers.agentsStatus());
      return;
    }

    if (method === "POST" && path === "/agents/test") {
      const id = readRequiredString(body, "id");
      ok(response, await runWrite(() => handlers.agentsTest(id), { id }));
      return;
    }

    if (method === "POST" && path === "/agents/install") {
      const id = readRequiredString(body, "id");
      const scope = readRequiredString(body, "scope");
      if (scope !== "private" && scope !== "global") {
        fail(response, 400, "scope 必须是 private 或 global");
        return;
      }
      ok(
        response,
        await runWrite(() => handlers.agentsInstall(id, scope), { id, scope }),
      );
      return;
    }

    if (method === "POST" && path === "/agents/path") {
      const id = readRequiredString(body, "id");
      const filePath = readRequiredString(body, "path", true);
      ok(
        response,
        await runWrite(() => handlers.agentsSetPath(id, filePath), {
          id,
          path: filePath,
        }),
      );
      return;
    }

    if (method === "POST" && path === "/web/start") {
      ok(response, await runWrite(() => handlers.webStart()));
      return;
    }

    if (method === "POST" && path === "/web/stop") {
      ok(response, await runWrite(() => handlers.webStop()));
      return;
    }

    if (method === "POST" && path === "/shutdown") {
      ok(response, await runWrite(async () => ({ shuttingDown: true }), {}), 202);
      // 先把响应发出去，再让 Runtime 进入退出流程。
      setImmediate(() => handlers.shutdown("control"));
      return;
    }

    fail(response, 404, `未知控制接口：${method} ${path}`);
  } catch (error) {
    const message = redactControlText(formatError(error));
    log("warn", `控制接口请求失败：${message}`);

    if (error instanceof RequestBodyTooLargeError) {
      await recordRejection(
        controlPlane,
        methodLabel,
        source,
        "too-large",
        message,
        log,
      );
    }

    if (!response.headersSent) {
      if (error instanceof RequestBodyTooLargeError) {
        fail(response, 413, message);
      } else {
        fail(response, 500, message);
      }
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

/** 控制接口写路由的统一风险策略；确认由启动器/UI 负责。 */
const CONTROL_SERVER_WRITE_POLICY: ControlMethodPolicy = {
  method: "control-server.write",
  risk: "write",
};

/** 写路由的审计参数：只保留有限的请求体片段。 */
function writePayload(body: string): unknown {
  const trimmed = body.trim();
  return trimmed === "" ? {} : { body: trimmed };
}

/**
 * 记录传输层直接拒绝的请求。
 *
 * 审计写失败只记录日志，不改变已经确定的 HTTP 响应；正常路径仍会经过
 * 控制面的 execute 并写入审计。
 */
async function recordRejection(
  controlPlane: ControlPlaneService | undefined,
  method: string,
  source: string,
  outcome: "rate-limited" | "too-large",
  error: string,
  log: ControlServerLog,
): Promise<void> {
  if (controlPlane === undefined) {
    return;
  }

  try {
    await controlPlane.recordRejection({
      method,
      source,
      outcome,
      error,
      risk: "write",
    });
  } catch (auditError) {
    log("error", `控制面审计写入失败：${formatError(auditError)}`);
  }
}

/** 请求体超出控制接口允许的字节上限。 */
class RequestBodyTooLargeError extends Error {
  constructor(maxBodyBytes: number) {
    super(`请求体过大，最多允许 ${maxBodyBytes} 字节`);
    this.name = "RequestBodyTooLargeError";
  }
}

/** 读取请求体；无 body 时返回空字符串。 */
async function readBody(request: IncomingMessage, maxBodyBytes: number): Promise<string> {
  const declaredLength = Number(request.headers["content-length"] ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
    request.resume();
    throw new RequestBodyTooLargeError(maxBodyBytes);
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBodyBytes) {
      request.resume();
      throw new RequestBodyTooLargeError(maxBodyBytes);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** 从 JSON 请求体读取字符串字段。 */
function readRequiredString(
  body: string,
  field: string,
  allowEmpty = false,
): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.trim() === "" ? "{}" : body);
  } catch (error) {
    throw new Error(`请求体不是有效 JSON：${formatError(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("请求体必须是对象");
  }
  const value = (parsed as Record<string, unknown>)[field];
  if (typeof value !== "string") throw new Error(`${field} 必须是字符串`);
  if (!allowEmpty && value.trim() === "") throw new Error(`${field} 不能为空`);
  return value;
}

/** 统一转换未知错误。 */
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
