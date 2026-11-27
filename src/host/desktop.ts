import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { startQrConnect } from "@tencent-connect/qqbot-connector";
import QRCode from "qrcode";
import { writeQqCredentials } from "../adapters/channels/qq-credentials.js";
import { loadDotEnv } from "../runtime/dotenv.js";
import { startQqChannel, type RunningQqChannel } from "../runtime/qq-channel.js";
import { startQqOutbox, type RunningQqOutbox } from "../runtime/qq-outbox.js";
import {
  createLocalKotanaClient,
  type LocalKotanaClient,
} from "../sdk/index.js";
import type { PetUpdateInfo } from "../ports/pet-updater.js";
import type { PetSettings } from "../ports/pet-settings.js";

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

/** 当前正在执行的交互 ID；单个宿主进程只服务一个桌面请求流。 */
let currentRunId = "";

/** 宿主进程内的可替换 SDK 客户端。 */
let client: LocalKotanaClient;
/** 当前聊天请求的取消控制器。 */
const controllers = new Map<string, AbortController>();
/** 当前在跑的 QQ 私聊通道；没绑定时为 null。 */
let qqChannel: RunningQqChannel | null = null;
/** QQ 主动推送队列轮询器。 */
let qqOutbox: RunningQqOutbox | null = null;
/** QQ 扫码绑定会话状态。 */
let qqBindState: "idle" | "pending" | "bound" | "failed" = "idle";
/** 扫码失败原因。 */
let qqBindError = "";
/** 取消当前扫码轮询。 */
let stopQqBind: (() => void) | null = null;

/** 启动 JSONL 桌面宿主，直到 stdin 关闭。 */
export async function runDesktopHost(): Promise<void> {
  // 开发环境从仓库根目录读取 .env；API Key 只进入进程内 Provider 配置。
  loadDotEnv({ path: resolve(process.cwd(), ".env") });
  client = createLocalKotanaClient();
  installExitHandlers();
  // QQ 通道按本地凭据自动连接；没绑定或连不上都不阻塞桌面启动。
  void startQqChannelIfConfigured();
  // 采集器随管家一起起来；已在跑（登录自启）就跳过。
  void startActivityCollector();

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

/** 退出前收尾：关桌宠、停 QQ 通道，失败也不阻塞退出。 */
async function shutdownPetOnExit(): Promise<void> {
  stopQqOutbox();

  if (qqChannel !== null) {
    await qqChannel.router.stop().catch(() => undefined);
    qqChannel = null;
  }

  try {
    await client.shutdownPet();
  } catch {
    // 退出阶段不报错，进程马上就要结束了。
  }
}

/** 停掉 outbox 轮询。 */
function stopQqOutbox(): void {
  qqOutbox?.stop();
  qqOutbox = null;
}

/** 拉起行为采集器；已在运行时什么都不做，失败也不阻塞桌面启动。 */
async function startActivityCollector(): Promise<void> {
  try {
    await client.getRuntimeComponents().activityCollector.start();
  } catch {
    // 采集器不可用时管家照常工作，只是没有新的行为数据。
  }
}

/** 按本地凭据启动 QQ 私聊通道；已启动或未绑定时什么也不做。 */
async function startQqChannelIfConfigured(): Promise<void> {
  if (qqChannel !== null) {
    return;
  }

  const runtime = client.getRuntimeComponents();

  try {
    qqChannel = await startQqChannel({
      dataDir: runtime.config.dataDir,
      runtimeService: runtime.runtimeService,
      sessionService: runtime.sessionService,
      log: (level, message) => {
        if (level !== "info") {
          console.error(`[qq] ${message}`);
        }
      },
    });
  } catch (error) {
    qqChannel = null;
    console.error(`[qq] 启动失败：${formatError(error)}`);
    return;
  }

  if (qqChannel === null) {
    return;
  }

  // 通道连上后开始消费 butler 等外部进程写进来的主动推送队列。
  qqOutbox = startQqOutbox({
    filePath: join(runtime.config.dataDir, "outbox", "qq.jsonl"),
    send: (text) => {
      const channel = qqChannel;

      if (channel === null) {
        throw new Error("QQ 通道没有在跑");
      }

      return channel.channel.sendToOwner(text);
    },
    log: (level, message) => {
      console.error(`[qq] ${message}`);
    },
  });
}

/** Provider 重建后 QQ 通道要把旧的 Runtime 换掉，否则对话走的是旧依赖图。 */
async function restartQqChannel(): Promise<void> {
  stopQqOutbox();

  if (qqChannel !== null) {
    await qqChannel.router.stop().catch(() => undefined);
    qqChannel = null;
  }

  await startQqChannelIfConfigured();
}

/** 生成 QQ 绑定二维码，返回可直接显示的 data URL；扫码成功后自动连接。 */
async function startQqBind(): Promise<{ url: string }> {
  stopQqBind?.();
  qqBindState = "pending";
  qqBindError = "";
  // 扫码结果由 onSuccess 异步写盘并重启通道，这里等到二维码 URL 就返回。
  const connectUrl = await new Promise<string>((resolveConnect, rejectConnect) => {
    let settled = false;
    const finish = (error?: Error, url?: string): void => {
      if (settled) return;
      settled = true;
      if (error) rejectConnect(error);
      else resolveConnect(url ?? "");
    };
    stopQqBind = startQrConnect(
      {
        onQrDisplayed: (url: string) => {
          finish(undefined, url);
        },
        onQrExpired: () => undefined,
        onSuccess: (credentials) => {
          const first = credentials[0];
          if (!first) {
            qqBindState = "failed";
            qqBindError = "扫码结果为空";
            return;
          }
          void (async () => {
            try {
              const runtime = client.getRuntimeComponents();
              await writeQqCredentials(runtime.config.dataDir, {
                appId: first.appId,
                appSecret: first.appSecret,
                ...(first.userOpenid ? { allowOpenid: first.userOpenid } : {}),
              });
              await restartQqChannel();
              qqBindState = "bound";
            } catch (error) {
              qqBindState = "failed";
              qqBindError = formatError(error);
            }
          })();
        },
        onFailure: (error) => {
          qqBindState = "failed";
          qqBindError = error.message;
          finish(error);
        },
      },
      { displayQrCodeToConsole: false, source: "kotana" },
    );
  });
  const dataUrl = await QRCode.toDataURL(connectUrl, { margin: 1, width: 240 });
  return { url: dataUrl };
}

/** 查询扫码进度，供桌宠轮询。 */
function qqBindStatus(): { readonly state: string; readonly error?: string } {
  return qqBindError ? { state: qqBindState, error: qqBindError } : { state: qqBindState };
}

/** 派发记录落盘路径：`<dataDir>/steward/dispatches.jsonl`。 */
function stewardRecordPath(): string {
  return join(client.getRuntimeComponents().config.dataDir, "steward", "dispatches.jsonl");
}

/** 把一次派活的验收报告追加进派发记录。 */
function appendStewardRecord(report: unknown): void {
  try {
    const file = stewardRecordPath();
    mkdirSync(join(file, ".."), { recursive: true });
    appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), report })}\n`, "utf8");
  } catch (error) {
    // 落盘失败不影响派活结果，但要留痕。
    process.stderr.write(`写入派发记录失败：${formatError(error)}\n`);
  }
}

/** 读取最近的派发记录，供主界面查看任务。 */
function readStewardRecords(limit: number): readonly unknown[] {
  try {
    const content = readFileSync(stewardRecordPath(), "utf8");
    const lines = content.split(/\r?\n/u).filter((line) => line.trim() !== "");
    const slice = lines.slice(Math.max(0, lines.length - limit));
    const records: unknown[] = [];
    for (const line of slice) {
      try {
        records.push(JSON.parse(line));
      } catch {
        // 坏行跳过。
      }
    }
    return records.reverse();
  } catch {
    return [];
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
      };
    case "chat.complete":
      return client.chat(readChatInput(payload));
    case "chat.start":
      return startChat(readChatInput(payload));
    case "chat.cancel":
      cancelChat(readRunId(payload), readOptionalString(payload, "reason"));
      return { runId: readRunId(payload) };
    case "provider.update": {
      const result = await client.updateProviderConfig(
        payload as Parameters<LocalKotanaClient["updateProviderConfig"]>[0],
      );
      // Runtime 依赖图被重建，QQ 通道要切到新图。
      void restartQqChannel();
      return result;
    }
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
    case "steward.dispatch": {
      const report = await client.dispatchTask(
        payload as Parameters<LocalKotanaClient["dispatchTask"]>[0],
      );
      appendStewardRecord(report);
      return report;
    }
    case "steward.history":
      return readStewardRecords(readOptionalNumber(payload, "limit") ?? 30);
    case "insight.daily": {
      const raw = readOptionalString(payload, "date");
      const dateMs = raw === undefined ? Date.now() : parseLocalDate(raw);
      return client.getRuntimeComponents().insightSource.daily(dateMs);
    }
    case "insight.range": {
      const from = Date.parse(readRequiredString(readObject(payload).from, "from"));
      const to = Date.parse(readRequiredString(readObject(payload).to, "to"));
      if (Number.isNaN(from) || Number.isNaN(to)) throw new Error("时间区间格式无法识别");
      return client.getRuntimeComponents().insightSource.range(from, to);
    }
    case "command.execute": {
      const object = readObject(payload);
      return client.executeCommand(object.command as Parameters<LocalKotanaClient["executeCommand"]>[0]);
    }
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
    case "pet.prefs.get":
      return readBuiltinPetPrefs();
    case "pet.prefs.set":
      return writeBuiltinPetPrefs(readObject(payload).settings);
    case "logs.query":
      return client.queryLogs((payload ?? undefined) as Parameters<LocalKotanaClient["queryLogs"]>[0]);
    case "collector.status":
      return client.getRuntimeComponents().activityCollector.status();
    case "collector.start":
      return client.getRuntimeComponents().activityCollector.start();
    case "collector.stop":
      return client.getRuntimeComponents().activityCollector.stop();
    case "collector.pause":
      return client.getRuntimeComponents().activityCollector.pause();
    case "collector.resume":
      return client.getRuntimeComponents().activityCollector.resume();
    case "qq.bind.start":
      return startQqBind();
    case "qq.bind.status":
      return qqBindStatus();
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

/** 内置桌宠（Tauri 窗口）自己的显示偏好；与外部 dsh-pet 的 config 分开存。 */
interface BuiltinPetPrefs {
  appearance: {
    scale: number;
    corner: "bottom-right" | "bottom-left" | "top-right" | "top-left";
    alwaysOnTop: boolean;
    bubbleFontSize: number;
  };
  behavior: {
    idleActions: boolean;
    idleIntervalMin: number;
    clickReact: boolean;
    dragAnimation: boolean;
  };
  speech: {
    bubbleDurationSec: number;
    chatter: boolean;
    chatterIntervalMin: number;
    chatterLines: string[];
  };
}

const BUILTIN_PET_CORNERS = ["bottom-right", "bottom-left", "top-right", "top-left"] as const;

/** 默认偏好：与 web/public/pet/settings.js 的 DEFAULTS 保持一致。 */
function defaultBuiltinPetPrefs(): BuiltinPetPrefs {
  return {
    appearance: { scale: 100, corner: "bottom-right", alwaysOnTop: true, bubbleFontSize: 15 },
    behavior: { idleActions: true, idleIntervalMin: 3, clickReact: true, dragAnimation: true },
    speech: { bubbleDurationSec: 6, chatter: true, chatterIntervalMin: 6, chatterLines: [] },
  };
}

function builtinPetPrefsPath(): string {
  return join(client.getRuntimeComponents().config.dataDir, "pet", "prefs.json");
}

/** 把任意输入清洗成合法偏好；缺字段或类型不对就落回默认值。 */
function mergeBuiltinPetPrefs(value: unknown): BuiltinPetPrefs {
  const fallback = defaultBuiltinPetPrefs();
  const root = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const section = (name: string): Record<string, unknown> => {
    const item = root[name];
    return item !== null && typeof item === "object" ? (item as Record<string, unknown>) : {};
  };

  const appearance = section("appearance");
  const behavior = section("behavior");
  const speech = section("speech");
  const corner =
    BUILTIN_PET_CORNERS.find((item) => item === appearance.corner) ?? fallback.appearance.corner;
  const lines = Array.isArray(speech.chatterLines)
    ? speech.chatterLines
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim())
        .slice(0, 60)
    : fallback.speech.chatterLines;

  return {
    appearance: {
      scale: clampFinite(appearance.scale, 80, 140, fallback.appearance.scale),
      corner,
      alwaysOnTop:
        typeof appearance.alwaysOnTop === "boolean"
          ? appearance.alwaysOnTop
          : fallback.appearance.alwaysOnTop,
      bubbleFontSize: clampFinite(
        appearance.bubbleFontSize,
        13,
        18,
        fallback.appearance.bubbleFontSize,
      ),
    },
    behavior: {
      idleActions:
        typeof behavior.idleActions === "boolean"
          ? behavior.idleActions
          : fallback.behavior.idleActions,
      idleIntervalMin: clampFinite(
        behavior.idleIntervalMin,
        1,
        30,
        fallback.behavior.idleIntervalMin,
      ),
      clickReact:
        typeof behavior.clickReact === "boolean" ? behavior.clickReact : fallback.behavior.clickReact,
      dragAnimation:
        typeof behavior.dragAnimation === "boolean"
          ? behavior.dragAnimation
          : fallback.behavior.dragAnimation,
    },
    speech: {
      bubbleDurationSec: clampFinite(
        speech.bubbleDurationSec,
        2,
        30,
        fallback.speech.bubbleDurationSec,
      ),
      chatter: typeof speech.chatter === "boolean" ? speech.chatter : fallback.speech.chatter,
      chatterIntervalMin: clampFinite(
        speech.chatterIntervalMin,
        1,
        120,
        fallback.speech.chatterIntervalMin,
      ),
      chatterLines: lines,
    },
  };
}

/** 四舍五入并夹到区间内；非数字回落默认值。 */
function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readBuiltinPetPrefs(): { settings: BuiltinPetPrefs; dataDir: string } {
  const dataDir = client.getRuntimeComponents().config.dataDir;
  let stored: unknown = null;
  try {
    stored = JSON.parse(readFileSync(builtinPetPrefsPath(), "utf8"));
  } catch {
    stored = null;
  }
  return { settings: mergeBuiltinPetPrefs(stored), dataDir };
}

function writeBuiltinPetPrefs(value: unknown): { settings: BuiltinPetPrefs; dataDir: string } {
  const settings = mergeBuiltinPetPrefs(value);
  const path = builtinPetPrefsPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(settings, null, 2), "utf8");
  return { settings, dataDir: client.getRuntimeComponents().config.dataDir };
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

/** 读取布尔字段。 */
function readBoolean(value: unknown, field: string): boolean {
  const item = readObject(value)[field];

  if (typeof item !== "boolean") {
    throw new Error(`字段 ${field} 必须是布尔值`);
  }

  return item;
}

/** 读取可选数字字段。 */
function readOptionalNumber(value: unknown, field: string): number | undefined {
  const item = readObject(value)[field];
  return typeof item === "number" && Number.isFinite(item) ? item : undefined;
}

/** 把 `YYYY-MM-DD` 或 ISO 时间解析成本地时间戳。 */
function parseLocalDate(text: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(text.trim());
  if (match) {
    const [, year, month, day] = match;
    return new Date(Number(year), Number(month) - 1, Number(day)).getTime();
  }
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) {
    throw new Error(`日期格式无法识别：${text}`);
  }
  return parsed;
}

/** 将未知输入限制为普通对象。 */
function readObject(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("请求 payload 必须是对象");
  }
  return value as Record<string, any>;
}

/** 输出一行 JSON；API Key 不会出现在任何主动输出的结果中。 */
function writeLine(value: BackendResponse | BackendChatEvent): void {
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
