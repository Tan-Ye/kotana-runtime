import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface, type Interface } from "node:readline";
import type {
  ChatChannel,
  ChatChannelState,
  ChatChannelStatus,
  ChatMessageHandler,
  InboundChatMessage,
  OutboundChatMessage,
} from "../../ports/chat-channel.js";

/** QQ 外接工具返回的状态快照。 */
export interface QqToolStatus {
  readonly bound: boolean;
  readonly appId?: string;
  readonly allowOpenid?: string;
  readonly state: ChatChannelState;
  readonly lastError?: string;
}

/** 工具调用日志出口（不依赖 application 层类型）。 */
export type QqToolLog = (
  level: "info" | "warn" | "error",
  message: string,
  meta?: Record<string, unknown>,
) => void;

/**
 * QQ 工具客户端契约。
 *
 * 真实实现是 stdio 子进程；测试可以注入内存假实现。
 */
export interface QqToolClient {
  /** 拉起工具并等 ready；可重复调用。 */
  ensureReady(): Promise<QqToolStatus>;
  /** 建立 QQ 连接；未绑定或连接失败时 reject。 */
  start(): Promise<QqToolStatus>;
  /** 断开 QQ 连接，但保留工具进程。 */
  stop(): Promise<void>;
  /** 扫码绑定；二维码通过回调交给调用方渲染。 */
  bind(onQr: (url: string) => void | Promise<void>): Promise<QqToolStatus>;
  /** 解绑并删除凭据；返回是否真的删掉了凭据。 */
  off(): Promise<boolean>;
  /** 读取绑定与连接状态。 */
  describe(): Promise<QqToolStatus>;
  /** 发送一条回复。 */
  send(message: OutboundChatMessage): Promise<void>;
  /** 运行时同步额外允许的 QQ 私聊白名单 openid 列表。 */
  setAllowedOpenids?(openids: readonly string[]): Promise<void>;
  /** 主动推送给绑定人。 */
  sendOwner(text: string): Promise<void>;
  /** 停止工具进程。 */
  dispose(): Promise<void>;
  /** 注册入站消息处理器。 */
  onMessage(handler: ChatMessageHandler): void;
  /** 注册连接状态变化回调。 */
  onStateChange(handler: (status: ChatChannelStatus) => void): void;
}

/** 构造进程适配器的选项。 */
export interface QqChannelProcessOptions {
  /** 本地数据目录。 */
  readonly dataDir: string;
  /** 主动推送队列；默认 `<dataDir>/outbox/qq.jsonl`。 */
  readonly outboxPath?: string;
  /** 工具入口；默认解析 workspace 包 `qq-channel/entry`。 */
  readonly entryPath?: string;
  /** 日志出口。 */
  readonly log?: QqToolLog;
  /** 测试注入：替换整个工具客户端。 */
  readonly client?: QqToolClient;
}

/** 工具协议版本；与 qq-channel/src/server.js 保持一致。 */
const PROTOCOL_VERSION = 1;

/** 工具启动等待上限。 */
const READY_TIMEOUT_MS = 20_000;

/**
 * QQ 渠道适配器。
 *
 * QQ 的连接、凭据、扫码与 outbox 都在独立子进程 `qq-channel` 里；
 * 这里只负责 stdio JSONL 协议和 `ChatChannel` 端口映射。
 */
export class QqChannelProcess implements ChatChannel {
  readonly name = "qq";

  private readonly client: QqToolClient;
  private readonly log: QqToolLog | undefined;
  private handler: ChatMessageHandler | undefined;
  private state: ChatChannelStatus = { name: "qq", state: "idle" };

  constructor(options: QqChannelProcessOptions) {
    this.log = options.log;
    this.client =
      options.client ??
      new StdioQqToolClient({
        dataDir: options.dataDir,
        outboxPath: options.outboxPath ?? path.join(options.dataDir, "outbox", "qq.jsonl"),
        ...(options.entryPath === undefined ? {} : { entryPath: options.entryPath }),
        ...(options.log === undefined ? {} : { log: options.log }),
      });

    this.client.onMessage((message) => {
      void Promise.resolve(this.handler?.(message)).catch((error: unknown) => {
        this.log?.("error", "QQ 渠道处理消息失败", {
          message: error instanceof Error ? error.message : String(error),
        });
      });
    });
    this.client.onStateChange((status) => {
      this.state = status;
    });
  }

  /** 拉起工具但不连接 QQ；供 CLI 判断是否已绑定。 */
  ensureReady(): Promise<QqToolStatus> {
    return this.client.ensureReady();
  }

  /** 扫码绑定。 */
  bind(onQr: (url: string) => void | Promise<void>): Promise<QqToolStatus> {
    return this.client.bind(onQr);
  }

  /** 读取绑定与连接状态。 */
  describe(): Promise<QqToolStatus> {
    return this.client.describe();
  }

  /** 解绑并删除凭据。 */
  off(): Promise<boolean> {
    return this.client.off();
  }

  /** 主动推送给绑定人。 */
  sendOwner(text: string): Promise<void> {
    return this.client.sendOwner(text);
  }

  /** 运行时同步额外允许的 QQ 私聊白名单 openid 列表（绑定人始终保留）。 */
  async setAllowedOpenids(openids: readonly string[]): Promise<void> {
    if (this.client.setAllowedOpenids) {
      await this.client.setAllowedOpenids(openids);
    }
  }

  /** 停止工具进程，CLI 退出时调用。 */
  dispose(): Promise<void> {
    return this.client.dispose();
  }

  onMessage(handler: ChatMessageHandler): void {
    this.handler = handler;
  }

  status(): ChatChannelStatus {
    return this.state;
  }

  async start(): Promise<void> {
    const status = await this.client.start();
    this.state = toChannelStatus(status);

    if (!status.bound) {
      throw new Error("QQ 未绑定，先执行 /qq bind 扫码");
    }
  }

  async stop(): Promise<void> {
    await this.client.stop();
    this.state = { name: "qq", state: "idle" };
  }

  send(message: OutboundChatMessage): Promise<void> {
    return this.client.send(message);
  }
}

/**
 * stdio JSONL 客户端。
 *
 * 协议行只走子进程 stdout；stderr 逐行转日志，避免污染协议。
 */
export class StdioQqToolClient implements QqToolClient {
  private readonly dataDir: string;
  private readonly outboxPath: string;
  private readonly entryPath: string | undefined;
  private readonly log: QqToolLog | undefined;
  private child: ChildProcessWithoutNullStreams | undefined;
  private stdoutReader: Interface | undefined;
  private stderrReader: Interface | undefined;
  private nextId = 1;
  private readonly pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private ready: Promise<QqToolStatus> | undefined;
  private resolveReady: ((status: QqToolStatus) => void) | undefined;
  private rejectReady: ((error: Error) => void) | undefined;
  private status: QqToolStatus = { bound: false, state: "idle" };
  private readonly messageHandlers = new Set<ChatMessageHandler>();
  private readonly stateHandlers = new Set<(status: ChatChannelStatus) => void>();
  private qrHandler: ((url: string) => void | Promise<void>) | undefined;
  private disposed = false;

  constructor(options: {
    readonly dataDir: string;
    readonly outboxPath: string;
    readonly entryPath?: string;
    readonly log?: QqToolLog;
  }) {
    this.dataDir = path.resolve(options.dataDir);
    this.outboxPath = path.resolve(options.outboxPath);
    this.entryPath = options.entryPath;
    this.log = options.log;
  }

  ensureReady(): Promise<QqToolStatus> {
    if (this.ready !== undefined) {
      return this.ready;
    }

    this.ready = this.spawnAndWaitReady().catch((error: unknown) => {
      // 启动失败允许下次命令重试（比如用户刚修好安装路径）。
      this.ready = undefined;
      throw error instanceof Error ? error : new Error(String(error));
    });

    return this.ready;
  }

  async start(): Promise<QqToolStatus> {
    await this.request("start", undefined, 30_000);
    return this.describe();
  }

  async stop(): Promise<void> {
    if (this.child === undefined) {
      return;
    }

    await this.request("stop");
    this.status = { ...this.status, state: "idle" };
    this.emitState();
  }

  async bind(onQr: (url: string) => void | Promise<void>): Promise<QqToolStatus> {
    this.qrHandler = onQr;

    try {
      const result = await this.request("bind", undefined, 10 * 60_000);
      this.status = { ...normalizeStatus(result), bound: true };
      this.emitState();
      return this.status;
    } catch (error) {
      // 扫码等待超时后取消工具端的挂起绑定，否则后续绑定会一直被
      // 「已有扫码绑定正在进行」拒绝，QR 也会在后台无限刷新。
      if (error instanceof Error && error.message === "QQ 工具请求超时：bind") {
        await this.request("cancelBind", undefined, 2_000).catch(() => undefined);
      }
      throw error;
    } finally {
      this.qrHandler = undefined;
    }
  }

  async off(): Promise<boolean> {
    const result = await this.request("off");
    const deleted = isRecord(result) && result["deleted"] === true;
    this.status = { bound: false, state: "idle" };
    this.emitState();
    return deleted;
  }

  async describe(): Promise<QqToolStatus> {
    // 状态探测必须给启动器的 3 秒控制面预算留余量：工具异常时快速失败，
    // 而不是把 Runtime 的 /status 拖到默认的 30 秒。
    const result = await this.request("status", undefined, 2_000);
    this.status = normalizeStatus(result);
    return this.status;
  }

  async send(message: OutboundChatMessage): Promise<void> {
    await this.request("send", {
      channel: message.channel,
      scope: message.scope,
      targetId: message.targetId,
      text: message.text,
      ...(message.replyToMessageId === undefined
        ? {}
        : { replyToMessageId: message.replyToMessageId }),
    });
  }

  async sendOwner(text: string): Promise<void> {
    await this.request("sendOwner", { text }, 60_000);
  }

  async setAllowedOpenids(openids: readonly string[]): Promise<void> {
    await this.request("setAllowedOpenids", { openids: [...openids] }, 5_000);
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }

    this.disposed = true;

    if (this.child === undefined) {
      return;
    }

    try {
      await this.request("shutdown", undefined, 1_000);
    } catch {
      // 工具没响应就强杀；CLI 退出不能被它拖住。
    }

    this.child?.kill();
    this.cleanup();
  }

  onMessage(handler: ChatMessageHandler): void {
    this.messageHandlers.add(handler);
  }

  onStateChange(handler: (status: ChatChannelStatus) => void): void {
    this.stateHandlers.add(handler);
  }

  /** 拉起子进程并等待 ready；exit/error 都会让等待落地。 */
  private spawnAndWaitReady(): Promise<QqToolStatus> {
    return new Promise<QqToolStatus>((resolve, reject) => {
      const entry = this.entryPath ?? resolveDefaultEntry();
      const args = [entry, "serve", "--data-dir", this.dataDir, "--outbox", this.outboxPath];
      const child = spawn(process.execPath, args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      this.child = child;

      const timer = setTimeout(() => {
        this.failReady(new Error("QQ 工具启动超时"));
      }, READY_TIMEOUT_MS);

      this.resolveReady = (status) => {
        clearTimeout(timer);
        this.resolveReady = undefined;
        this.rejectReady = undefined;
        resolve(status);
      };
      this.rejectReady = (error) => {
        clearTimeout(timer);
        reject(error);
      };

      this.attach(child);
    });
  }

  /** 挂上协议解析与退出处理。 */
  private attach(child: ChildProcessWithoutNullStreams): void {
    this.stdoutReader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.stdoutReader.on("line", (line) => this.handleLine(line));

    this.stderrReader = createInterface({ input: child.stderr, crlfDelay: Infinity });
    this.stderrReader.on("line", (line) => {
      if (line.trim()) {
        this.log?.("warn", `[qq-tool] ${line.trim()}`);
      }
    });

    child.on("error", (error) => {
      this.handleExit(`QQ 工具启动失败：${error.message}`);
    });

    child.on("exit", (code, signal) => {
      this.handleExit(`QQ 工具已退出（${code ?? signal ?? "未知"}）`);
    });
  }

  /** 处理一条协议行。 */
  private handleLine(line: string): void {
    const trimmed = line.trim();

    if (!trimmed) {
      return;
    }

    let message: Record<string, unknown>;

    try {
      const parsed: unknown = JSON.parse(trimmed);

      if (!isRecord(parsed)) {
        return;
      }

      message = parsed;
    } catch {
      this.log?.("warn", "忽略无法解析的 QQ 工具输出");
      return;
    }

    const id = message["id"];

    if (typeof id === "string") {
      this.settle(id, message);
      return;
    }

    const event = message["event"];

    if (event === "ready") {
      if (message["protocolVersion"] !== PROTOCOL_VERSION) {
        this.failReady(new Error("QQ 工具协议版本不匹配，请更新 qq-channel"));
        return;
      }

      this.status = normalizeStatus(message);
      this.resolveReady?.(this.status);
      return;
    }

    if (event === "connection") {
      const state = normalizeState(message["state"]);
      this.status = {
        ...this.status,
        state,
        ...(state === "failed" && typeof message["lastError"] === "string"
          ? { lastError: message["lastError"] }
          : {}),
      };
      this.emitState();
      return;
    }

    if (event === "inbound") {
      const inbound = parseInbound(message["message"]);

      if (inbound !== undefined) {
        for (const handler of this.messageHandlers) {
          void Promise.resolve(handler(inbound)).catch((error: unknown) => {
            this.log?.("error", "QQ 入站处理失败", {
              message: error instanceof Error ? error.message : String(error),
            });
          });
        }
      }

      return;
    }

    if (event === "qr") {
      const url = message["url"];

      if (typeof url === "string" && this.qrHandler !== undefined) {
        void Promise.resolve(this.qrHandler(url)).catch((error: unknown) => {
          this.log?.("warn", "渲染 QQ 二维码失败", {
            message: error instanceof Error ? error.message : String(error),
          });
        });
      }

      return;
    }

    if (event === "log") {
      const level = message["level"];
      const text = message["message"];
      this.log?.(
        level === "error" ? "error" : level === "warn" ? "warn" : "info",
        typeof text === "string" ? text : "QQ 工具日志",
      );
    }
  }

  /** 落地一次请求应答。 */
  private settle(id: string, message: Record<string, unknown>): void {
    const entry = this.pending.get(id);

    if (entry === undefined) {
      return;
    }

    this.pending.delete(id);
    clearTimeout(entry.timer);

    if (message["ok"] === true) {
      entry.resolve(message["result"]);
      return;
    }

    entry.reject(
      new Error(typeof message["error"] === "string" ? message["error"] : "QQ 工具请求失败"),
    );
  }

  /** 发一次请求；调用前确保 ready，并将 ensureReady 等待计入总超时预算。 */
  private async request(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<unknown> {
    const deadline = Date.now() + timeoutMs;
    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const readyPromise = this.ensureReady();
      // 防止竞态超时先 reject 后，底层 ensureReady 延迟失败触发未处理拒绝。
      readyPromise.catch(() => undefined);
      await Promise.race([
        readyPromise,
        new Promise<never>((_, reject) => {
          readyTimer = setTimeout(() => {
            reject(new Error(`QQ 工具请求超时：${method}`));
          }, Math.max(1, timeoutMs));
        }),
      ]);
    } finally {
      if (readyTimer !== undefined) {
        clearTimeout(readyTimer);
      }
    }

    const child = this.child;

    if (child === undefined) {
      throw new Error("QQ 工具未启动");
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(`QQ 工具请求超时：${method}`);
    }

    return new Promise<unknown>((resolve, reject) => {
      const id = String(this.nextId);
      this.nextId += 1;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`QQ 工具请求超时：${method}`));
      }, Math.max(1, remainingMs));

      this.pending.set(id, { resolve, reject, timer });

      try {
        child.stdin.write(
          `${JSON.stringify({ id, method, ...(params === undefined ? {} : { params }) })}\n`,
        );
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** ready 等待失败；还在等的进程直接杀掉，避免下次重试时留下孤儿。 */
  private failReady(error: Error): void {
    const reject = this.rejectReady;
    this.rejectReady = undefined;
    this.resolveReady = undefined;

    if (reject !== undefined) {
      this.child?.kill();
      this.child = undefined;
      this.cleanupReaders();
      reject(error);
    }
  }

  /** 子进程退出/启动失败。 */
  private handleExit(message: string): void {
    if (this.disposed) {
      return;
    }

    this.ready = undefined;
    this.child = undefined;
    this.failReady(new Error(message));

    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
      this.pending.delete(id);
    }

    this.status = { bound: false, state: "failed", lastError: message };
    this.emitState();
    this.cleanupReaders();
  }

  /** 通知状态监听者。 */
  private emitState(): void {
    const snapshot = toChannelStatus(this.status);

    for (const handler of this.stateHandlers) {
      handler(snapshot);
    }
  }

  /** 清理读流、句柄与所有挂起请求定时器。 */
  private cleanup(reason = "QQ 工具已停止"): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pending.delete(id);
    }
    this.cleanupReaders();
    this.child = undefined;
    this.ready = undefined;
  }

  private cleanupReaders(): void {
    this.stdoutReader?.close();
    this.stderrReader?.close();
    this.stdoutReader = undefined;
    this.stderrReader = undefined;
  }
}

/** 解析 workspace 包入口。 */
function resolveDefaultEntry(): string {
  const require = createRequire(import.meta.url);
  return require.resolve("qq-channel/entry");
}

/** 把工具状态映射成渠道状态。 */
function toChannelStatus(status: QqToolStatus): ChatChannelStatus {
  return {
    name: "qq",
    state: status.state,
    ...(status.lastError === undefined ? {} : { lastError: status.lastError }),
  };
}

/** 归一化工具返回的状态对象。 */
function normalizeStatus(value: unknown): QqToolStatus {
  if (!isRecord(value)) {
    return { bound: false, state: "idle" };
  }

  return {
    bound: value["bound"] === true,
    state: normalizeState(value["state"]),
    ...(typeof value["appId"] === "string" ? { appId: value["appId"] } : {}),
    ...(typeof value["allowOpenid"] === "string"
      ? { allowOpenid: value["allowOpenid"] }
      : {}),
    ...(typeof value["lastError"] === "string" ? { lastError: value["lastError"] } : {}),
  };
}

/** 归一化连接状态。 */
function normalizeState(value: unknown): ChatChannelState {
  return value === "connecting" || value === "connected" || value === "failed"
    ? value
    : "idle";
}

/** 校验入站消息形状。 */
function parseInbound(value: unknown): InboundChatMessage | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const messageId = value["messageId"];
  const senderId = value["senderId"];
  const text = value["text"];

  if (
    typeof messageId !== "string" ||
    typeof senderId !== "string" ||
    typeof text !== "string"
  ) {
    return undefined;
  }

  return {
    channel: "qq",
    messageId,
    scope: value["scope"] === "group" ? "group" : "c2c",
    senderId,
    ...(typeof value["senderName"] === "string" ? { senderName: value["senderName"] } : {}),
    text,
    receivedAt: typeof value["receivedAt"] === "number" ? value["receivedAt"] : Date.now(),
  };
}

/** 只接受普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
