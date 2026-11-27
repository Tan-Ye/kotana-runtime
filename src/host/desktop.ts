import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { loadDotEnv } from "../runtime/dotenv.js";
import {
  createLocalKotanaClient,
  type LocalKotanaClient,
} from "../sdk/index.js";
import type { RuntimeCommand } from "../domain/runtime-command.js";
import type {
  RuntimeCommandApproval,
  RuntimeCommandApprover,
} from "../ports/runtime-command-approver.js";
import type { PetUpdateInfo } from "../ports/pet-updater.js";
import type { PetSettings } from "../ports/pet-settings.js";
import type { McpServerConfig } from "../domain/mcp.js";

/**
 * 桌面壳的 Node 宿主进程。
 *
 * Rust 只负责拉起这个进程并转发 JSONL：请求/响应走 stdin/stdout，
 * 聊天事件与审批请求走同一通道。所有能力都来自 SDK 本地客户端，
 * 因此宿主本身没有任何业务规则。
 */

/** 桌面壳 → Node 的 JSONL 请求。 */
interface BackendRequest {
  readonly id: string;
  readonly method: string;
  readonly payload: unknown;
}

/** Node → 桌面壳的普通响应。 */
interface BackendResponse {
  readonly kind: "response";
  readonly id: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

/** Node → 桌面壳的聊天事件。 */
interface BackendChatEvent {
  readonly kind: "event";
  readonly runId: string;
  readonly event: unknown;
}

/** Node → 桌面壳的审批事件。 */
interface BackendApprovalEvent {
  readonly kind: "approval";
  readonly runId: string;
  readonly command: RuntimeCommand;
  readonly requestedAt: string;
}

/** 后端进程中等待 UI 决定的命令审批器。 */
class RemoteCommandApprover implements RuntimeCommandApprover {
  /** 尚未完成的审批请求。 */
  private readonly pending = new Map<
    string,
    { readonly resolve: (approval: RuntimeCommandApproval) => void }
  >();

  /** 发送审批请求，并等待桌面 UI 决定。 */
  approve(command: RuntimeCommand): Promise<RuntimeCommandApproval> {
    const promise = new Promise<RuntimeCommandApproval>((resolve) => {
      this.pending.set(command.id, { resolve });
    });

    writeLine({
      kind: "approval",
      runId: currentRunId,
      command,
      requestedAt: new Date().toISOString(),
    } satisfies BackendApprovalEvent);
    return promise;
  }

  /** 接收桌面壳转发的 UI 审批结果。 */
  decide(
    commandId: string,
    status: RuntimeCommandApproval["status"],
    reason?: string,
  ): void {
    const pending = this.pending.get(commandId);
    if (!pending) return;
    this.pending.delete(commandId);
    pending.resolve({
      commandId,
      status,
      ...(reason ? { reason } : {}),
    });
  }
}

/** 当前正在执行的交互 ID；单个宿主进程只服务一个桌面请求流。 */
let currentRunId = "";

/** 宿主进程内的可替换 SDK 客户端。 */
let client: LocalKotanaClient;
/** 当前聊天请求的取消控制器。 */
const controllers = new Map<string, AbortController>();
/** UI 审批器；Provider 配置切换时会复用。 */
const commandApprover = new RemoteCommandApprover();

/** 启动 JSONL 桌面宿主，直到 stdin 关闭。 */
export async function runDesktopHost(): Promise<void> {
  // 开发环境从仓库根目录读取 .env；API Key 只进入进程内 Provider 配置。
  loadDotEnv({ path: resolve(process.cwd(), ".env") });
  client = createLocalKotanaClient({ commandApprover });
  installExitHandlers();
  // MCP 连接异步拉起：任何服务器慢或失败都不影响主进程接收 IPC。
  void client.startMcp();

  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let request: BackendRequest;
    try {
      request = JSON.parse(trimmed) as BackendRequest;
    } catch (error) {
      writeLine({
        kind: "response",
        id: "unknown",
        ok: false,
        error: `后端请求不是合法 JSON：${formatError(error)}`,
      } satisfies BackendResponse);
      continue;
    }

    // 每条请求独立处理，避免聊天等待 Provider 时阻塞取消和审批响应。
    void handleRequest(request).catch((error: unknown) => {
      writeLine({
        kind: "response",
        id: request.id,
        ok: false,
        error: formatError(error),
      } satisfies BackendResponse);
    });
  }

  // Rust 退出时会关掉 stdin；这时把本进程拉起的桌宠一起带走，别留孤儿进程。
  await shutdownPetOnExit();
  process.exit(0);
}

/** 退出前收尾：关桌宠与 MCP 连接，失败也不阻塞退出。 */
async function shutdownPetOnExit(): Promise<void> {
  try {
    await client.shutdownPet();
  } catch {
    // 退出阶段不报错，进程马上就要结束了。
  }

  try {
    await client.stopMcp();
  } catch {
    // MCP 关闭失败同样不阻塞退出。
  }
}

/** 收到信号时先收尾再退出，避免被 taskkill 时留下桌宠。 */
function installExitHandlers(): void {
  const close = (): void => {
    void shutdownPetOnExit().finally(() => {
      process.exit(0);
    });
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, close);
  }
}

/** 分发一条 JSONL 请求。 */
async function handleRequest(request: BackendRequest): Promise<void> {
  try {
    const result = await dispatch(request.method, request.payload);
    writeLine({ kind: "response", id: request.id, ok: true, result } satisfies BackendResponse);
  } catch (error) {
    writeLine({
      kind: "response",
      id: request.id,
      ok: false,
      error: formatError(error),
    } satisfies BackendResponse);
  }
}

/** 映射 SDK Transport 方法到本地客户端。 */
async function dispatch(method: string, payload: unknown): Promise<unknown> {
  switch (method) {
    case "metadata.get":
      return {
        provider: client.getProviderConfig(),
        skills: client.listSkills(),
        tools: client.listTools(),
      };
    case "chat.complete":
      return client.chat(readChatInput(payload));
    case "chat.start":
      return startChat(readChatInput(payload));
    case "chat.cancel":
      cancelChat(readRunId(payload), readOptionalString(payload, "reason"));
      return { runId: readRunId(payload) };
    case "command.decide":
      commandApprover.decide(
        readString(payload, "commandId"),
        readString(payload, "status") as RuntimeCommandApproval["status"],
        readOptionalString(payload, "reason"),
      );
      return null;
    case "provider.update":
      return client.updateProviderConfig(payload as Parameters<LocalKotanaClient["updateProviderConfig"]>[0]);
    case "session.create":
      return client.createSession(payload ?? {});
    case "session.companion":
      return client.getOrCreateCompanionSession();
    case "session.get":
      return client.getSession(readString(payload, "sessionId"));
    case "session.list":
      return client.listSessions();
    case "session.close":
      return client.closeSession(readString(payload, "sessionId"));
    case "memory.create":
      return client.createMemory(payload as Parameters<LocalKotanaClient["createMemory"]>[0]);
    case "memory.get":
      return client.getMemory(readString(payload, "memoryId"));
    case "memory.update": {
      const object = readObject(payload);
      return client.updateMemory(
        readRequiredString(object.memoryId, "memoryId"),
        object.input as Parameters<LocalKotanaClient["updateMemory"]>[1],
      );
    }
    case "memory.archive":
      return client.archiveMemory(readString(payload, "memoryId"));
    case "memory.list":
      return client.listMemories((payload ?? undefined) as Parameters<LocalKotanaClient["listMemories"]>[0]);
    case "memory.search": {
      const object = readObject(payload);
      return client.searchMemories(
        readString(object.query, "query"),
        object.options as Parameters<LocalKotanaClient["searchMemories"]>[1],
      );
    }
    case "state.get":
      return client.getState();
    case "mode.switch":
      return client.switchMode(readString(payload, "mode") as Parameters<LocalKotanaClient["switchMode"]>[0]);
    case "task.create":
      return client.createTask(payload as Parameters<LocalKotanaClient["createTask"]>[0]);
    case "task.get":
      return client.getTask(readString(payload, "taskId"));
    case "task.list":
      return client.listTasks();
    case "task.start":
      return client.startTask(readString(payload, "taskId"));
    case "task.pause":
      return client.pauseTask(
        readString(payload, "taskId"),
        readOptionalString(payload, "checkpoint"),
      );
    case "task.resume":
      return client.resumeTask(readString(payload, "taskId"));
    case "steward.dispatch":
      return client.dispatchTask(payload as Parameters<LocalKotanaClient["dispatchTask"]>[0]);
    case "command.execute": {
      const object = readObject(payload);
      return client.executeCommand(object.command as Parameters<LocalKotanaClient["executeCommand"]>[0]);
    }
    case "skill.create":
      return client.createSkill(payload as Parameters<LocalKotanaClient["createSkill"]>[0]);
    case "skill.remove":
      return client.removeSkill(readString(payload, "name"));
    case "mcp.list":
      return client.listMcpServers();
    case "mcp.config":
      return client.getMcpConfig();
    case "mcp.saveConfig":
      return client.saveMcpConfig(readMcpServers(payload));
    case "mcp.restart":
      return client.restartMcpServer(readString(payload, "serverId"));
    case "mcp.setEnabled":
      return client.setMcpServerEnabled(
        readString(payload, "serverId"),
        readBoolean(payload, "enabled"),
      );
    case "pet.status":
      return client.getPetStatus();
    case "pet.start":
      return client.startPet();
    case "pet.stop":
      return client.stopPet();
    case "pet.say":
      return client.sayPet(readString(payload, "text"), readPetSayOptions(payload));
    case "pet.work":
      return client.petWork(
        readString(payload, "state") as Parameters<LocalKotanaClient["petWork"]>[0],
        readOptionalString(payload, "task"),
      );
    case "pet.play":
      return client.petPlay(readString(payload, "animation"));
    case "pet.checkUpdate":
      return client.checkPetUpdate();
    case "pet.update":
      return client.installPetUpdate(readPetUpdateInfo(payload));
    case "pet.shutdown":
      return client.shutdownPet();
    case "pet.getSettings":
      return client.getPetSettings();
    case "pet.updateSettings":
      return client.updatePetSettings(readPetSettings(payload));
    case "logs.query":
      return client.queryLogs((payload ?? undefined) as Parameters<LocalKotanaClient["queryLogs"]>[0]);
    default:
      throw new Error(`桌面后端不支持请求：${method}`);
  }
}

/** 启动一个可流式聊天，并立即返回运行 ID。 */
function startChat(input: { readonly sessionId?: string; readonly content: string }): { readonly runId: string } {
  const runId = randomUUID();
  const controller = new AbortController();
  controllers.set(runId, controller);
  currentRunId = runId;

  const handle = client.startChat({
    ...input,
    signal: controller.signal,
  });
  void (async () => {
    try {
      for await (const event of handle.events) {
        writeLine({ kind: "event", runId, event } satisfies BackendChatEvent);
      }
    } catch (error) {
      writeLine({
        kind: "event",
        runId,
        event: { type: "error", error: formatError(error) },
      } satisfies BackendChatEvent);
    } finally {
      handle.dispose();
      controllers.delete(runId);
      if (currentRunId === runId) currentRunId = "";
    }
  })();

  return { runId };
}

/** 取消指定聊天。 */
function cancelChat(runId: string, reason: string | undefined): void {
  controllers.get(runId)?.abort(reason ?? "桌面 UI 取消了聊天");
}

/** 读取聊天输入并剔除不可序列化字段。 */
function readChatInput(value: unknown): { readonly sessionId?: string; readonly content: string } {
  const object = readObject(value);
  const content = typeof object.content === "string" ? object.content : "";
  if (!content.trim()) throw new Error("聊天内容不能为空");
  return {
    ...(typeof object.sessionId === "string" && object.sessionId ? { sessionId: object.sessionId } : {}),
    content,
  };
}

/** 从对象中读取必填字符串字段。 */
function readString(value: unknown, field: string): string {
  const object = readObject(value);
  const result = object[field];
  if (typeof result !== "string" || !result.trim()) {
    throw new Error(`${field} 必须是非空字符串`);
  }
  return result;
}

/** 从对象中读取可选字符串字段。 */
function readOptionalString(value: unknown, field: string): string | undefined {
  const object = readObject(value);
  const result = object[field];
  return typeof result === "string" && result.trim() ? result : undefined;
}

/** 读取已经取出的字符串值。 */
function readRequiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} 必须是非空字符串`);
  }
  return value;
}

/** 从对象中读取运行 ID。 */
function readRunId(value: unknown): string {
  return readString(value, "runId");
}

/** 读取桌宠台词的展示参数；字段可选，缺省交给适配器决定。 */
function readPetSayOptions(value: unknown): {
  durationMs?: number;
  animate?: boolean;
} {
  const object = readObject(value);
  const durationMs =
    typeof object.durationMs === "number" &&
    Number.isFinite(object.durationMs) &&
    object.durationMs >= 0
      ? object.durationMs
      : undefined;
  const animate = typeof object.animate === "boolean" ? object.animate : undefined;

  return {
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(animate === undefined ? {} : { animate }),
  };
}

/**
 * 解析更新参数：界面会把上一次检查结果原样传回来。
 *
 * 只认必要的三个字段，其余内容不信任；缺字段就当作「没传」。
 */
/** 读取设置面板提交的桌宠配置；字段的清洗交给适配器。 */
function readPetSettings(value: unknown): PetSettings {
  const settings = readObject(value).settings;
  if (settings === undefined || settings === null || typeof settings !== "object") {
    throw new Error("桌宠配置格式不正确：缺少 settings。");
  }

  const candidate = settings as Record<string, unknown>;
  if (!Array.isArray(candidate.pets)) {
    throw new Error("桌宠配置格式不正确：缺少 pets。");
  }

  return settings as PetSettings;
}

function readPetUpdateInfo(value: unknown): PetUpdateInfo | undefined {  const object = readObject(value);
  const info = object.info;
  if (!info || typeof info !== "object") return undefined;

  const candidate = info as Record<string, unknown>;
  const latest = typeof candidate.latest === "string" ? candidate.latest.trim() : "";
  if (latest.length === 0) return undefined;

  return {
    current: typeof candidate.current === "string" ? candidate.current : "unknown",
    latest,
    needsUpdate: candidate.needsUpdate === true,
    downloadUrl: typeof candidate.downloadUrl === "string" ? candidate.downloadUrl : null,
    ...(typeof candidate.publishedAt === "string" ? { publishedAt: candidate.publishedAt } : {}),
  };
}

/** 读取 MCP 服务器数组；字段清洗交给领域层。 */
function readMcpServers(value: unknown): readonly McpServerConfig[] {
  const servers = readObject(value).servers;

  if (!Array.isArray(servers)) {
    throw new Error("MCP 配置格式不正确：缺少 servers 数组。");
  }

  return servers as readonly McpServerConfig[];
}

/** 读取布尔字段。 */
function readBoolean(value: unknown, field: string): boolean {
  const item = readObject(value)[field];

  if (typeof item !== "boolean") {
    throw new Error(`字段 ${field} 必须是布尔值`);
  }

  return item;
}

/** 将未知输入限制为普通对象。 */
function readObject(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("请求 payload 必须是对象");
  }
  return value as Record<string, any>;
}

/** 输出一行 JSON；API Key 不会出现在任何主动输出的结果中。 */
function writeLine(value: BackendResponse | BackendChatEvent | BackendApprovalEvent): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** 统一转换未知错误。 */
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// 仅在作为入口脚本直接运行时启动宿主；被 import 时不产生副作用。
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runDesktopHost().catch((error: unknown) => {
    process.stderr.write(`Kotana 桌面后端启动失败：${formatError(error)}\n`);
    process.exitCode = 1;
  });
}
