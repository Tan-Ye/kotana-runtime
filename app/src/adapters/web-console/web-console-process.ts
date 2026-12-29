import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { createInterface } from "node:readline";
import { redactControlText } from "../../control-plane/redaction.js";

/** 值班台请求的处理函数；由 Kotana 的 WebConsoleService 提供。 */
export type WebConsoleRequestHandler = (
  method: string,
  payload: unknown,
  source?: string,
) => Promise<unknown>;

/** 值班台日志级别。 */
export type WebConsoleLogLevel = "info" | "warn" | "error";

/** 值班台日志输出。 */
export type WebConsoleLog = (
  level: WebConsoleLogLevel,
  message: string,
) => void;

/** `--status` 的返回结构。 */
export interface WebConsoleStatus {
  readonly schemaVersion: 1;
  readonly running: boolean;
  readonly dataDir?: string;
  readonly pid?: number;
  readonly exePath: string;
}

/** 进程启动函数；测试可以注入假实现。 */
export type WebConsoleSpawn = typeof spawn;

/** 一次性命令执行函数；测试可以注入假实现。 */
export type WebConsoleRun = (
  command: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ stdout: string; stderr: string }>;

/** 值班台适配器配置。 */
export interface WebConsoleProcessOptions {
  /** Kotana 数据目录；值班台缓存与锁文件都在其下的 `web-console/`。 */
  readonly dataDir: string;
  /** 显式指定值班台 exe；优先于 `KOTANA_WEB_CONSOLE_EXE` 和默认部署路径。 */
  readonly exePath?: string;
  /** 只读请求处理函数。 */
  readonly handler: WebConsoleRequestHandler;
  /** 日志输出；默认静默。 */
  readonly log?: WebConsoleLog;
  /** 进程启动函数；默认使用 Node 的 spawn。 */
  readonly spawn?: WebConsoleSpawn;
  /** 一次性命令执行函数；默认使用 execFile。 */
  readonly run?: WebConsoleRun;
}

/** 值班台主动推送事件主题白名单（与 Tauri 壳及前端保持一致）。 */
export type WebConsoleEventTopic =
  | "approvals.changed"
  | "execution-control.changed"
  | "sessions.changed"
  | "dispatches.changed"
  | "watch.changed"
  | "storage.warning"
  | "chat.stream";

/** 发往 Tauri 壳 stdin 的主动推送事件帧。 */
export interface WebConsolePushEvent {
  readonly kind: "event";
  readonly schemaVersion: 1;
  readonly topic: WebConsoleEventTopic;
  readonly seq: number;
  readonly at: string;
  readonly payload?: unknown;
}

/** 单条 JSONL 消息的最大字节上限（防 OOM 与管道过载）。 */
const MAX_LINE_BYTES = 256 * 1024;
/** Tauri 壳发来的请求行。 */
interface ConsoleRequestLine {
  readonly kind?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly payload?: unknown;
}

/**
 * 值班台进程适配器。
 *
 * Kotana 拉起 Tauri 值班台时使用管道：子进程 stdout 里的请求转发给
 * `WebConsoleService`，响应与主动推送事件写回 stdin。Kotana 退出时关闭
 * 自己拉起的进程，值班台读到 stdin EOF 后自动退出。
 */
export class WebConsoleProcess {
  /** 规范化后的数据目录。 */
  private readonly dataDir: string;
  /** 显式指定的 exe；未指定时走环境变量或部署约定。 */
  private readonly explicitExePath: string | undefined;
  /** 只读请求处理函数。 */
  private readonly handler: WebConsoleRequestHandler;
  /** 日志输出。 */
  private readonly log: WebConsoleLog;
  /** 进程启动函数。 */
  private readonly spawn: WebConsoleSpawn;
  /** 一次性命令执行函数。 */
  private readonly run: WebConsoleRun;
  /** 当前由本进程拉起的值班台。 */
  private child: ChildProcess | null = null;
  /** 主动推送事件递增序号。 */
  private nextEventSeq = 0;

  /** 创建值班台适配器；构造阶段不检查 exe，避免影响其它 CLI 命令。 */
  constructor(options: WebConsoleProcessOptions) {
    if (!isAbsolute(options.dataDir)) {
      throw new Error(`值班台 dataDir 必须是绝对路径：${options.dataDir}`);
    }

    this.dataDir = resolve(options.dataDir);
    this.explicitExePath = options.exePath;
    this.handler = options.handler;
    this.log = options.log ?? (() => undefined);
    this.spawn = options.spawn ?? spawn;
    this.run = options.run ?? defaultRun;
  }

  /** 值班台 exe 路径：显式 > 环境变量 > `<dataDir>/tools/web-console/`。 */
  resolveExePath(): string {
    const explicit =
      this.explicitExePath ?? process.env.KOTANA_WEB_CONSOLE_EXE?.trim();
    return explicit
      ? resolve(explicit)
      : resolve(this.dataDir, "tools", "web-console", "kotana-web-console.exe");
  }

  /** 拉起值班台并等待进程创建完成。 */
  async start(): Promise<WebConsoleStatus> {
    const current = await this.status();
    if (current.running) {
      throw new Error("值班台已在运行，请先 /web stop");
    }

    const exePath = this.resolveExePath();
    if (!existsSync(exePath)) {
      throw new Error(
        `值班台未安装：${exePath}（可设置 KOTANA_WEB_CONSOLE_EXE 指向 kotana-web-console.exe）`,
      );
    }

    const args = ["--data-dir", this.dataDir];
    // 启动器管理值班台时不创建托盘，避免出现第二个托盘图标。
    if (isEnabledFlag(process.env.KOTANA_WEB_CONSOLE_NO_TRAY)) {
      args.push("--no-tray");
    }

    const child = this.spawn(exePath, args, {
      cwd: dirname(exePath),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    this.pipeChild(child);
    await this.waitForSpawn(child);

    // 先握手，再让页面发请求；Tauri 壳收到 hello 前会等待最多 10 秒。
    child.stdin?.write(
      `${JSON.stringify({ kind: "hello", schemaVersion: 1 })}\n`,
    );

    this.log("info", `值班台已启动：${exePath}`);
    return {
      schemaVersion: 1,
      running: true,
      dataDir: this.dataDir,
      ...(child.pid === undefined ? {} : { pid: child.pid }),
      exePath,
    };
  }

  /** 查询运行状态；优先看本进程子进程，其次执行 `--status` 探测其它实例。 */
  async status(): Promise<WebConsoleStatus> {
    const exePath = this.resolveExePath();

    if (this.child !== null && this.child.exitCode === null) {
      return {
        schemaVersion: 1,
        running: true,
        dataDir: this.dataDir,
        ...(this.child.pid === undefined ? {} : { pid: this.child.pid }),
        exePath,
      };
    }

    if (!existsSync(exePath)) {
      return { schemaVersion: 1, running: false, exePath };
    }

    try {
      const { stdout } = await this.run(
        exePath,
        ["--status", "--data-dir", this.dataDir],
        5000,
      );
      const parsed = JSON.parse(stdout.trim()) as Partial<WebConsoleStatus>;
      if (parsed.running === true) {
        return {
          schemaVersion: 1,
          running: true,
          dataDir:
            typeof parsed.dataDir === "string" ? parsed.dataDir : this.dataDir,
          ...(typeof parsed.pid === "number" ? { pid: parsed.pid } : {}),
          exePath,
        };
      }
    } catch (error) {
      this.log("info", `值班台状态查询失败：${formatError(error)}`);
    }

    return {
      schemaVersion: 1,
      running: false,
      dataDir: this.dataDir,
      exePath,
    };
  }

  /** 显式停止值班台；本进程没有子进程时用 `--quit` 停止其它实例。 */
  async stop(): Promise<void> {
    if (this.child !== null) {
      await this.closeChild(3000);
      return;
    }

    const exePath = this.resolveExePath();
    if (!existsSync(exePath)) {
      return;
    }

    try {
      await this.run(
        exePath,
        ["--quit", "--data-dir", this.dataDir],
        10_000,
      );
      this.log("info", "已停止值班台。");
    } catch (error) {
      this.log("warn", `停止值班台失败：${formatError(error)}`);
    }
  }

  /** Kotana 退出时只关闭自己拉起的实例，不影响其它 Kotana 的值班台。 */
  async dispose(): Promise<void> {
    if (this.child === null) {
      return;
    }
    await this.closeChild(3000);
  }

  /**
   * 向已连接的值班台子进程主动推送一条事件帧。
   *
   * 值班台未运行或管道不可写时静默返回 `false`，避免在无值班台模式下刷警告。
   */
  publishEvent(topic: WebConsoleEventTopic, payload?: unknown): boolean {
    const stdin = this.child?.stdin;
    if (stdin === null || stdin === undefined || !stdin.writable) {
      return false;
    }

    const seq = ++this.nextEventSeq;
    const frame: WebConsolePushEvent = {
      kind: "event",
      schemaVersion: 1,
      topic,
      seq,
      at: new Date().toISOString(),
      ...(payload === undefined ? {} : { payload }),
    };

    let serialized: string;
    try {
      serialized = `${JSON.stringify(frame)}\n`;
    } catch (error) {
      this.log(
        "warn",
        `序列化值班台推送事件失败（${topic}）：${redactControlText(formatError(error))}`,
      );
      return false;
    }

    const byteLength = Buffer.byteLength(serialized, "utf8");
    if (byteLength > MAX_LINE_BYTES) {
      this.log(
        "warn",
        `忽略超过 ${MAX_LINE_BYTES} 字节的值班台推送事件（${topic}，${byteLength} 字节）`,
      );
      return false;
    }

    try {
      stdin.write(serialized);
      return true;
    } catch (error) {
      this.log(
        "warn",
        `发送值班台推送事件失败（${topic}）：${redactControlText(formatError(error))}`,
      );
      return false;
    }
  }

  /** 配置子进程的输入输出转发（带单行最大字节上限防 OOM，并捕获 stdin EPIPE）。 */
  private pipeChild(child: ChildProcess): void {
    child.stdin?.on("error", (error) => {
      this.log("warn", `值班台 stdin 写入异常：${redactControlText(formatError(error))}`);
    });

    if (child.stdout !== null) {
      const maxLineBytes = 256 * 1024;
      let pending = "";
      let pendingBytes = 0;
      let skippingOversized = false;

      child.stdout.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        let start = 0;
        for (let i = 0; i < text.length; i += 1) {
          if (text[i] === "\n") {
            const part = text.slice(start, i);
            start = i + 1;
            if (skippingOversized) {
              skippingOversized = false;
              pending = "";
              pendingBytes = 0;
              continue;
            }
            const partBytes = Buffer.byteLength(part, "utf8");
            if (pendingBytes + partBytes > maxLineBytes) {
              this.log("warn", `忽略超过 ${maxLineBytes} 字节的异常值班台消息行`);
              pending = "";
              pendingBytes = 0;
              continue;
            }
            this.handleLine(pending + part);
            pending = "";
            pendingBytes = 0;
          }
        }
        if (start < text.length) {
          const rest = text.slice(start);
          if (!skippingOversized) {
            const restBytes = Buffer.byteLength(rest, "utf8");
            if (pendingBytes + restBytes > maxLineBytes) {
              this.log("warn", `忽略超过 ${maxLineBytes} 字节的异常值班台消息行`);
              pending = "";
              pendingBytes = 0;
              skippingOversized = true;
            } else {
              pending += rest;
              pendingBytes += restBytes;
            }
          }
        }
      });
    }

    if (child.stderr !== null) {
      const errors = createInterface({
        input: child.stderr,
        crlfDelay: Infinity,
      });
      errors.on("line", (line) => {
        if (line.trim()) {
          this.log("warn", `[值班台] ${truncateForLog(redactControlText(line))}`);
        }
      });
    }

    child.on("exit", (code, signal) => {
      if (this.child === child) {
        this.child = null;
      }
      this.log(
        code === 0 ? "info" : "warn",
        `值班台已退出（code=${String(code)} signal=${String(signal)}）`,
      );
    });
  }

  /** 等待子进程真正创建；错误或超时都抛给调用方。 */
  private waitForSpawn(child: ChildProcess): Promise<void> {
    return new Promise((resolvePromise, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("值班台启动超时"));
      }, 5000);

      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise();
      });

      child.once("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.child === child) {
          this.child = null;
        }
        reject(error);
      });
    });
  }

  /** 处理 Tauri 壳写出的一行 JSON。 */
  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }

    let message: ConsoleRequestLine;
    try {
      message = JSON.parse(trimmed) as ConsoleRequestLine;
    } catch {
      // 畸形请求可能夹带密钥或正文；日志只保留脱敏后的短片段。
      this.log(
        "warn",
        `无法解析值班台消息：${truncateForLog(redactControlText(trimmed))}`,
      );
      return;
    }

    if (
      message.kind !== "request" ||
      typeof message.id !== "string" ||
      typeof message.method !== "string"
    ) {
      return;
    }

    // 每条请求独立处理，避免一次慢查询挡住其它只读请求。
    void this.respond(message.id, message.method, message.payload);
  }

  /** 调用只读接口层并把结果写回子进程。 */
  private async respond(
    id: string,
    method: string,
    payload: unknown,
  ): Promise<void> {
    try {
      const result = await this.handler(method, payload, "web-console");
      this.write({ kind: "response", id, ok: true, result });
    } catch (error) {
      this.write({ kind: "response", id, ok: false, error: formatError(error) });
    }
  }

  /** 写一行 JSON 到子进程 stdin。 */
  private write(message: unknown): void {
    const stdin = this.child?.stdin;
    if (stdin === null || stdin === undefined || !stdin.writable) {
      this.log("warn", "值班台已断开，响应未发送");
      return;
    }
    try {
      stdin.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.log("warn", `发送值班台响应失败：${redactControlText(formatError(error))}`);
    }
  }

  /** 关闭子进程：先关 stdin 让 Tauri 自行退出，超时再强杀。 */
  private async closeChild(timeoutMs: number): Promise<void> {
    const child = this.child;
    if (child === null) {
      return;
    }
    this.child = null;

    if (child.exitCode !== null) {
      return;
    }

    const exited = new Promise<void>((resolvePromise) => {
      child.once("exit", () => resolvePromise());
    });

    try {
      child.stdin?.end();
    } catch {
      // stdin 可能已经关闭。
    }

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // 进程可能已经退出。
      }
    }, timeoutMs);

    await exited;
    clearTimeout(timer);
  }
}

/** 默认的一次性命令执行：带超时，GUI 程序不弹窗。 */
function defaultRun(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      command,
      args,
      { timeout: timeoutMs, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolvePromise({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/** 统一转换未知错误。 */
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 日志里的畸形消息最多保留的字符数。 */
function truncateForLog(text: string): string {
  return text.length <= 200 ? text : `${text.slice(0, 200)}…`;
}

/** 环境变量开关：1 或 true 视为开启。 */
function isEnabledFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}
