import type { CreateMemoryInput, Memory, MemoryStatus, UpdateMemoryInput } from "../domain/memory.js";
import type { McpServerConfig } from "../domain/mcp.js";
import type { Mode } from "../domain/mode.js";
import { createRuntimeCommand, type CreateRuntimeCommandInput, type RuntimeCommand } from "../domain/runtime-command.js";
import type { RunLogEvent } from "../domain/run-log.js";
import type { RuntimeState } from "../domain/runtime-state.js";
import type { CreateSessionInput, Session } from "../domain/session.js";
import type { CreateSkillInput } from "../domain/skill.js";
import type { CreateTaskInput, Task } from "../domain/task.js";
import type { RunLogFilter } from "../ports/run-logger.js";
import type { RuntimeCommandExecutionResult } from "../application/runtime-command-service.js";
import type { McpServerStatusView } from "../application/mcp-service.js";
import type { StewardReport, StewardTaskInput } from "../application/steward-service.js";
import type { ProviderConfigView, SkillView, ToolView } from "../application/runtime-facade.js";
import type {
  PetCompanionStatus,
  PetSayOptions,
  PetWorkState,
} from "../ports/pet-companion.js";
import type { PetUpdateInfo, PetUpdateResult } from "../ports/pet-updater.js";
import type { PetSettings } from "../ports/pet-settings.js";
import type {
  ChatInput,
  ChatResult,
  ChatStreamEvent,
  KotanaTransport,
  ProviderSettingsInput,
} from "./types.js";

/** Tauri invoke 的最小类型，避免 SDK 直接依赖 Tauri 包。 */
export type TauriInvoke = <T>(
  command: string,
  args?: Readonly<Record<string, unknown>>,
) => Promise<T>;

/** Tauri 事件取消订阅函数。 */
export type TauriUnlisten = () => void | Promise<void>;

/** Tauri listen 的最小类型，避免 SDK 直接依赖 Tauri 包。 */
export type TauriListen = <T>(
  event: string,
  handler: (event: { readonly payload: T }) => void,
) => Promise<TauriUnlisten>;

/** Rust 侧返回的 UI 元数据。 */
export interface TauriRuntimeMetadata {
  readonly provider: ProviderConfigView;
  readonly skills: readonly SkillView[];
  readonly tools: readonly ToolView[];
}

/** Rust 侧转发的聊天事件。 */
export interface TauriChatEventPayload {
  readonly runId: string;
  readonly event:
  | ChatStreamEvent
  | { readonly type: "error"; readonly error: string };
}

/** Tauri Transport 配置。 */
export interface TauriTransportOptions {
  /** Tauri 的 invoke 实现。 */
  readonly invoke: TauriInvoke;
  /** Tauri 的 listen 实现；缺少时只能使用非流式回退。 */
  readonly listen?: TauriListen;
  /** 首屏元数据；通常由 hydrate() 从 Runtime 读取。 */
  readonly metadata?: Partial<TauriRuntimeMetadata>;
}

/**
 * 通过 Tauri IPC 调用 Runtime 的 SDK Transport。
 *
 * WebView 不直接导入 Node.js Runtime，而是把所有操作编码为 JSON，
 * 交给 Rust 桌面边界转发给 Node Runtime。这样 Rust 不会侵入领域层。
 */
export class TauriKotanaTransport implements KotanaTransport {
  /** Tauri invoke 实现。 */
  private readonly invoke: TauriInvoke;
  /** Tauri 事件监听实现。 */
  private readonly listen: TauriListen | undefined;
  /** 当前首屏元数据缓存。 */
  private metadata: TauriRuntimeMetadata;

  /** 创建 Tauri Transport。 */
  constructor(options: TauriTransportOptions) {
    this.invoke = options.invoke;
    this.listen = options.listen;
    this.metadata = {
      provider: options.metadata?.provider ?? emptyProviderConfig(),
      skills: options.metadata?.skills ?? [],
      tools: options.metadata?.tools ?? [],
    };
  }

  /** 从 Rust 侧读取 Provider、技能和工具的脱敏视图。 */
  async hydrate(): Promise<TauriRuntimeMetadata> {
    const metadata = await this.invoke<TauriRuntimeMetadata>("kotana_request", {
      method: "metadata.get",
      payload: null,
    });
    this.metadata = metadata;
    return metadata;
  }

  /** 执行非流式聊天。 */
  chat(input: ChatInput): Promise<ChatResult> {
    return this.request<ChatResult>("chat.complete", toSerializableChatInput(input));
  }

  /** 执行可监听和可取消的流式聊天。 */
  chatStream(input: ChatInput): AsyncIterable<ChatStreamEvent> {
    return this.listen
      ? this.createEventStream(input)
      : this.createFallbackStream(input);
  }

  createSession(input: CreateSessionInput = {}): Promise<Session> {
    return this.request("session.create", input);
  }

  getOrCreateCompanionSession(): Promise<Session> {
    return this.request("session.companion", null);
  }

  getSession(sessionId: string): Promise<Session | null> {
    return this.request("session.get", { sessionId });
  }

  listSessions(): Promise<readonly Session[]> {
    return this.request("session.list", null);
  }

  closeSession(sessionId: string): Promise<Session> {
    return this.request("session.close", { sessionId });
  }

  createMemory(input: CreateMemoryInput): Promise<Memory> {
    return this.request("memory.create", input);
  }

  getMemory(memoryId: string): Promise<Memory | null> {
    return this.request("memory.get", { memoryId });
  }

  updateMemory(memoryId: string, input: UpdateMemoryInput): Promise<Memory> {
    return this.request("memory.update", { memoryId, input });
  }

  archiveMemory(memoryId: string): Promise<Memory> {
    return this.request("memory.archive", { memoryId });
  }

  listMemories(options?: { status?: MemoryStatus; tags?: readonly string[] }): Promise<readonly Memory[]> {
    return this.request("memory.list", options ?? null);
  }

  searchMemories(query: string, options?: { status?: MemoryStatus; limit?: number }): Promise<readonly Memory[]> {
    return this.request("memory.search", { query, options: options ?? null });
  }

  getState(): Promise<RuntimeState> {
    return this.request("state.get", null);
  }

  switchMode(mode: Mode): Promise<RuntimeState> {
    return this.request("mode.switch", { mode });
  }

  createTask(input: CreateTaskInput): Promise<Task> {
    return this.request("task.create", input);
  }

  getTask(taskId: string): Promise<Task> {
    return this.request("task.get", { taskId });
  }

  listTasks(): Promise<readonly Task[]> {
    return this.request("task.list", null);
  }

  startTask(taskId: string): Promise<Task> {
    return this.request("task.start", { taskId });
  }

  pauseTask(taskId: string, checkpoint?: string): Promise<Task> {
    const text = checkpoint?.trim();
    return this.request("task.pause", {
      taskId,
      ...(text ? { checkpoint: text } : {}),
    });
  }

  resumeTask(taskId: string): Promise<Task> {
    return this.request("task.resume", { taskId });
  }

  /** 把任务派给下属执行；结果由 Runtime 后端验收后回传。 */
  dispatchTask(input: StewardTaskInput): Promise<StewardReport> {
    return this.request("steward.dispatch", input);
  }

  createCommand(input: CreateRuntimeCommandInput): RuntimeCommand {
    // 命令提案的结构校验不需要经过 IPC，客户端先做一次稳定校验。
    return createRuntimeCommand(input);
  }

  executeCommand(command: RuntimeCommand): Promise<RuntimeCommandExecutionResult> {
    return this.request("command.execute", { command });
  }

  queryLogs(filter?: RunLogFilter): Promise<readonly RunLogEvent[]> {
    return this.request("logs.query", filter ?? null);
  }

  listSkills(): readonly SkillView[] {
    return this.metadata.skills;
  }

  listTools(): readonly ToolView[] {
    return this.metadata.tools;
  }

  /** 新增技能并把返回结果合并进本地元数据缓存。 */
  async createSkill(input: CreateSkillInput): Promise<SkillView> {
    const skill = await this.request<SkillView>("skill.create", input);
    this.metadata = {
      ...this.metadata,
      skills: [
        ...this.metadata.skills.filter((item) => item.name !== skill.name),
        skill,
      ],
    };

    return skill;
  }

  /** 删除技能；成功后同步清理元数据缓存。 */
  async removeSkill(name: string): Promise<boolean> {
    const removed = await this.request<boolean>("skill.remove", { name });

    if (removed) {
      this.metadata = {
        ...this.metadata,
        skills: this.metadata.skills.filter((item) => item.name !== name),
      };
    }

    return removed;
  }

  /** 读取 MCP 服务器状态。 */
  listMcpServers(): Promise<readonly McpServerStatusView[]> {
    return this.request("mcp.list");
  }

  /** 读取 MCP 原始配置。 */
  getMcpConfig(): Promise<readonly McpServerConfig[]> {
    return this.request("mcp.config");
  }

  /** 覆盖保存 MCP 配置。 */
  saveMcpConfig(servers: readonly McpServerConfig[]): Promise<readonly McpServerStatusView[]> {
    return this.request("mcp.saveConfig", { servers });
  }

  /** 重启一个 MCP 服务器。 */
  restartMcpServer(serverId: string): Promise<readonly McpServerStatusView[]> {
    return this.request("mcp.restart", { serverId });
  }

  /** 启用或停用一个 MCP 服务器。 */
  setMcpServerEnabled(serverId: string, enabled: boolean): Promise<readonly McpServerStatusView[]> {
    return this.request("mcp.setEnabled", { serverId, enabled });
  }

  /** 读取桌宠状态。 */
  getPetStatus(): Promise<PetCompanionStatus> {
    return this.request<PetCompanionStatus>("pet.status");
  }

  /** 启动桌宠。 */
  startPet(): Promise<PetCompanionStatus> {
    return this.request<PetCompanionStatus>("pet.start");
  }

  /** 关闭桌宠。 */
  async stopPet(): Promise<void> {
    await this.request<null>("pet.stop");
  }

  /** 让桌宠说一句台词。 */
  async sayPet(text: string, options: PetSayOptions = {}): Promise<void> {
    await this.request<null>("pet.say", {
      text,
      ...(options.durationMs === undefined
        ? {}
        : { durationMs: options.durationMs }),
      ...(options.animate === undefined ? {} : { animate: options.animate }),
    });
  }

  /** 同步工作状态。 */
  async petWork(state: PetWorkState, task?: string | null): Promise<void> {
    await this.request<null>("pet.work", {
      state,
      ...(task === undefined || task === null ? {} : { task }),
    });
  }

  /** 点播动画。 */
  async petPlay(animation: string): Promise<void> {
    await this.request<null>("pet.play", { animation });
  }

  /** 检查桌宠更新（宿主去问 GitHub Releases）。 */
  async checkPetUpdate(): Promise<PetUpdateInfo> {
    return this.request<PetUpdateInfo>("pet.checkUpdate");
  }

  /** 安装桌宠更新；耗时较长，宿主同步等待结果。 */
  async installPetUpdate(info?: PetUpdateInfo): Promise<PetUpdateResult> {
    return this.request<PetUpdateResult>("pet.update", { ...(info ? { info } : {}) });
  }

  /** 退出前收尾；桌面端由宿主进程负责关闭，WebView 侧只转发请求。 */
  async shutdownPet(): Promise<void> {
    await this.request<void>("pet.shutdown");
  }

  /** 读取桌宠配置。 */
  async getPetSettings(): Promise<PetSettings> {
    return this.request<PetSettings>("pet.getSettings");
  }

  /** 保存桌宠配置；宿主落盘后原样返回。 */
  async updatePetSettings(settings: PetSettings): Promise<PetSettings> {
    return this.request<PetSettings>("pet.updateSettings", { settings });
  }

  getProviderConfig(): ProviderConfigView {
    return this.metadata.provider;
  }
  /** 通过 IPC 更新内存中的 Provider 配置。API Key 不会写入运行数据。 */
  async updateProviderConfig(input: ProviderSettingsInput): Promise<ProviderConfigView> {
    const provider = await this.request<ProviderConfigView>("provider.update", input);
    this.metadata = { ...this.metadata, provider };
    return provider;
  }

  /** 发送普通请求并统一解包 Rust 侧错误。 */
  private request<T>(method: string, payload: unknown = {}): Promise<T> {
    return this.invoke<T>("kotana_request", { method, payload });
  }

  /** 通过 Tauri 事件把聊天流转换为 AsyncIterable。 */
  private async *createEventStream(input: ChatInput): AsyncIterable<ChatStreamEvent> {
    const listen = this.listen;
    if (!listen) return;

    let runId: string | undefined;
    let completed = false;
    let resolveNext: (() => void) | undefined;
    let streamError: Error | undefined;
    const queue: ChatStreamEvent[] = [];
    const onAbort = () => {
      if (runId) {
        void this.invoke("kotana_chat_cancel", {
          runId,
          reason: input.signal?.reason instanceof Error
            ? input.signal.reason.message
            : String(input.signal?.reason ?? "调用方取消"),
        });
      }
    };

    const listenerPromise = listen<TauriChatEventPayload>(
      "kotana://chat-event",
      ({ payload }) => {
        // runId 尚未返回前先接收事件，避免极快响应造成事件丢失。
        if (runId && payload.runId !== runId) return;
        if (payload.event.type === "error") {
          streamError = new Error(payload.event.error);
          completed = true;
        } else {
          queue.push(payload.event);
          if (payload.event.type === "completed") completed = true;
        }
        resolveNext?.();
        resolveNext = undefined;
      },
    );

    if (input.signal) {
      if (input.signal.aborted) onAbort();
      else input.signal.addEventListener("abort", onAbort, { once: true });
    }

    let unlisten: TauriUnlisten | undefined;
    try {
      const [listener, started] = await Promise.all([
        listenerPromise,
        this.invoke<{ readonly runId: string }>("kotana_chat_start", {
          input: toSerializableChatInput(input),
        }),
      ]);
      unlisten = listener;
      runId = started.runId;

      while (!completed || queue.length > 0) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => {
            resolveNext = resolve;
          });
          continue;
        }

        const event = queue.shift();
        if (event) yield event;
      }

      if (streamError) throw streamError;
    } finally {
      input.signal?.removeEventListener("abort", onAbort);
      await unlisten?.();
      if (runId && !completed) {
        await this.invoke("kotana_chat_cancel", {
          runId,
          reason: "流式迭代器已关闭",
        }).catch(() => undefined);
      }
    }
  }

  /** 没有 Tauri 事件 API 时的非流式回退，保证 Transport 仍可用于简单宿主。 */
  private async *createFallbackStream(input: ChatInput): AsyncIterable<ChatStreamEvent> {
    const result = await this.chat(input);
    if (result.response.content) {
      yield { type: "text.delta", text: result.response.content };
    }
    yield { type: "completed", result };
  }
}

/** 去掉 AbortSignal 等不可序列化字段。 */
function toSerializableChatInput(input: ChatInput): Omit<ChatInput, "signal"> {
  return {
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    content: input.content,
  };
}

/** 创建尚未 hydrate 前使用的脱敏 Provider 视图。 */
function emptyProviderConfig(): ProviderConfigView {
  return {
    provider: "unknown",
    model: null,
    baseUrl: null,
    timeoutMs: 0,
    hasApiKey: false,
    maxRetries: 0,
    rateLimitMaxRequests: 0,
    rateLimitWindowMs: 0,
  };
}
