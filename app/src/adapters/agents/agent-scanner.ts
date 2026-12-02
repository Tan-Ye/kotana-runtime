import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** 真实调用的默认短提示，尽量少消耗额度。 */
const DEFAULT_INVOKE_TEXT = "回复 ok";

/** 真实调用的默认超时。 */
const DEFAULT_INVOKE_TIMEOUT_MS = 120_000;

/** agent 连接测试结果。 */
export interface AgentConnectionInfo {
  /** ok：探测命令或服务成功；failed：已安装但连接失败；skipped：未安装或不适用。 */
  readonly status: "ok" | "failed" | "skipped";
  /** 失败时的原始错误。 */
  readonly error?: string;
  /** 跳过测试的原因。 */
  readonly reason?: string;
  /** 可能原因。 */
  readonly hints?: readonly string[];
}

/** 一个被检测到的 agent 或本地模型服务。 */
export interface AgentScanItem {
  readonly id: string;
  readonly name: string;
  readonly kind: "cli" | "service" | "app";
  readonly available: boolean;
  readonly command?: string;
  readonly commands?: readonly string[];
  readonly path?: string;
  readonly version?: string;
  readonly endpoint?: string;
  readonly models?: readonly string[];
  /** 可用的调用方法：服务是 HTTP 路由，CLI 是子命令。 */
  readonly methods?: readonly string[];
  /** 是否支持 `/agents test` 的真实调用。 */
  readonly invokable?: boolean;
  readonly error?: string;
  /** 连接测试结果。 */
  readonly connection?: AgentConnectionInfo;
}

/** agent-scanner 的结构化输出。 */
export interface AgentScanResult {
  readonly schemaVersion: 1;
  readonly scannedAt: string;
  readonly platform: string;
  readonly items: readonly AgentScanItem[];
}

/** 一次真实调用的结果。 */
export interface AgentInvokeResult {
  readonly schemaVersion: 1;
  readonly invokedAt: string;
  readonly id: string;
  readonly name: string;
  /** 调用是否成功；agent 的业务失败也用 false 表达，不抛异常。 */
  readonly ok: boolean;
  readonly command: string;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly text: string;
  readonly error?: string;
  /** 失败时的可能原因。 */
  readonly hints?: readonly string[];
}

/** 适配器选项。 */
export interface AgentScannerOptions {
  /** 工具入口；默认解析 workspace 包 `agent-scanner/entry`。 */
  readonly entryPath?: string;
  /** 单项探测超时；默认 2 秒。 */
  readonly timeoutMs?: number;
  /** 测试注入：直接返回工具 stdout。 */
  readonly run?: () => Promise<string>;
  /** 测试注入：直接返回真实调用工具的 stdout。 */
  readonly runInvoke?: (id: string, text: string) => Promise<string>;
}

/**
 * 本机 agent 检测工具适配器。
 *
 * 每次 scan 起一次短命子进程，读完 JSON 就结束；不在 Kotana 进程内
 * 执行 PATH 扫描或版本命令，避免阻塞事件循环。
 */
export class AgentScanner {
  private readonly entryPath: string | undefined;
  private readonly timeoutMs: number;
  private readonly run: (() => Promise<string>) | undefined;
  private readonly runInvoke: ((id: string, text: string) => Promise<string>) | undefined;

  constructor(options: AgentScannerOptions = {}) {
    this.entryPath = options.entryPath;
    this.timeoutMs = options.timeoutMs ?? 2_000;
    this.run = options.run;
    this.runInvoke = options.runInvoke;
  }

  /** 检测本机可用 agent。 */
  async scan(): Promise<AgentScanResult> {
    const stdout = this.run === undefined ? await this.runTool() : await this.run();
    return parseAgentScanResult(stdout);
  }

  /**
   * 真实调用一次 agent。
   *
   * 会消耗模型额度或创建会话，只能在用户明确确认后调用；
   * scan 与连接测试不会走到这里。
   */
  async invoke(
    id: string,
    options: { text?: string; timeoutMs?: number } = {},
  ): Promise<AgentInvokeResult> {
    const text = options.text?.trim() ? options.text.trim() : DEFAULT_INVOKE_TEXT;
    const timeoutMs = options.timeoutMs ?? DEFAULT_INVOKE_TIMEOUT_MS;
    const stdout =
      this.runInvoke === undefined
        ? await this.runInvokeTool(id, text, timeoutMs)
        : await this.runInvoke(id, text);

    return parseAgentInvokeResult(stdout);
  }

  /** 调用独立工具并取 stdout。 */
  private async runTool(): Promise<string> {
    const args = [
      resolveEntry(this.entryPath),
      "scan",
      "--json",
      "--timeout",
      String(this.timeoutMs),
    ];

    try {
      const { stdout } = await execFileAsync(process.execPath, args, {
        timeout: this.timeoutMs + 10_000,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 10 * 1024 * 1024,
      });
      return stdout;
    } catch (error) {
      const stderr =
        typeof error === "object" && error !== null && "stderr" in error
          ? String((error as { stderr?: unknown }).stderr ?? "").trim()
          : "";
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`agent-scanner 执行失败：${stderr || message}`);
    }
  }

  /** 调用独立工具执行一次真实对话。 */
  private async runInvokeTool(
    id: string,
    text: string,
    timeoutMs: number,
  ): Promise<string> {
    const args = [
      resolveEntry(this.entryPath),
      "invoke",
      "--id",
      id,
      "--text",
      text,
      "--json",
      "--timeout",
      String(timeoutMs),
    ];

    try {
      const { stdout } = await execFileAsync(process.execPath, args, {
        timeout: timeoutMs + 15_000,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 10 * 1024 * 1024,
      });
      return stdout;
    } catch (error) {
      const stderr =
        typeof error === "object" && error !== null && "stderr" in error
          ? String((error as { stderr?: unknown }).stderr ?? "").trim()
          : "";
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`agent-scanner 真实调用失败：${stderr || message}`);
    }
  }
}

/** 解析并校验工具输出。 */
export function parseAgentScanResult(text: string): AgentScanResult {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("agent-scanner 输出不是有效 JSON");
  }

  if (!isRecord(parsed) || parsed["schemaVersion"] !== 1 || !Array.isArray(parsed["items"])) {
    throw new Error("agent-scanner 输出格式无效：缺少 schemaVersion=1 或 items");
  }

  const scannedAt = parsed["scannedAt"];
  const platform = parsed["platform"];

  return {
    schemaVersion: 1,
    scannedAt: typeof scannedAt === "string" ? scannedAt : new Date().toISOString(),
    platform: typeof platform === "string" ? platform : "unknown",
    items: parsed["items"].map(parseItem),
  };
}

/** 解析并校验真实调用输出。 */
export function parseAgentInvokeResult(text: string): AgentInvokeResult {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("agent-scanner invoke 输出不是有效 JSON");
  }

  if (!isRecord(parsed) || parsed["schemaVersion"] !== 1) {
    throw new Error("agent-scanner invoke 输出格式无效：缺少 schemaVersion=1");
  }

  const invokedAt = parsed["invokedAt"];
  const id = parsed["id"];
  const name = parsed["name"];
  const ok = parsed["ok"];
  const command = parsed["command"];
  const exitCode = parsed["exitCode"];
  const durationMs = parsed["durationMs"];
  const output = parsed["text"];

  if (
    typeof invokedAt !== "string" ||
    typeof id !== "string" ||
    typeof name !== "string" ||
    typeof ok !== "boolean" ||
    typeof command !== "string" ||
    (exitCode !== null && typeof exitCode !== "number") ||
    typeof durationMs !== "number" ||
    typeof output !== "string"
  ) {
    throw new Error(
      "agent-scanner invoke 输出格式无效：缺少 id/name/ok/command/exitCode/durationMs/text",
    );
  }

  const errorText = parsed["error"];
  const hints = Array.isArray(parsed["hints"])
    ? parsed["hints"].filter((item): item is string => typeof item === "string")
    : [];

  return {
    schemaVersion: 1,
    invokedAt,
    id,
    name,
    ok,
    command,
    exitCode,
    durationMs,
    text: output,
    ...(typeof errorText === "string" ? { error: errorText } : {}),
    ...(hints.length === 0 ? {} : { hints }),
  };
}

/** 解析单个条目；字段不符直接报错，避免把坏数据渲染给用户。 */
function parseItem(value: unknown, index: number): AgentScanItem {
  if (!isRecord(value)) {
    throw new Error(`agent-scanner 第 ${index + 1} 项不是对象`);
  }

  const id = value["id"];
  const name = value["name"];
  const kind = value["kind"];

  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    (kind !== "cli" && kind !== "service" && kind !== "app") ||
    typeof value["available"] !== "boolean"
  ) {
    throw new Error(`agent-scanner 第 ${index + 1} 项缺少 id/name/kind/available`);
  }

  return {
    id,
    name,
    kind,
    available: value["available"],
    ...readString(value, "command"),
    ...readStringArray(value, "commands"),
    ...readString(value, "path"),
    ...readString(value, "version"),
    ...readString(value, "endpoint"),
    ...readStringArray(value, "models"),
    ...readStringArray(value, "methods"),
    ...(typeof value["invokable"] === "boolean" ? { invokable: value["invokable"] } : {}),
    ...readString(value, "error"),
    ...readConnection(value),
  };
}

/** 读取可选的连接测试结果。 */
function readConnection(
  value: Record<string, unknown>,
): Record<string, AgentConnectionInfo> {
  const field = value["connection"];

  if (!isRecord(field)) {
    return {};
  }

  const status = field["status"];

  if (status !== "ok" && status !== "failed" && status !== "skipped") {
    return {};
  }

  return {
    connection: {
      status,
      ...readString(field, "error"),
      ...readString(field, "reason"),
      ...readStringArray(field, "hints"),
    },
  };
}

/** 读取可选字符串字段。 */
function readString(
  value: Record<string, unknown>,
  key: string,
): Record<string, string> {
  const field = value[key];
  return typeof field === "string" ? { [key]: field } : {};
}

/** 读取可选字符串数组字段。 */
function readStringArray(
  value: Record<string, unknown>,
  key: string,
): Record<string, readonly string[]> {
  const field = value[key];

  if (!Array.isArray(field)) {
    return {};
  }

  return { [key]: field.filter((item): item is string => typeof item === "string") };
}

/** 解析 workspace 包入口。 */
function resolveEntry(explicit: string | undefined): string {
  if (explicit !== undefined) {
    return path.resolve(explicit);
  }

  const require = createRequire(import.meta.url);
  return require.resolve("agent-scanner/entry");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
