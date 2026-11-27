import type { CreateMemoryInput, Memory, MemoryStatus, UpdateMemoryInput } from "../domain/memory.js";
import type { McpServerConfig } from "../domain/mcp.js";
import type { Mode } from "../domain/mode.js";
import type { CreateRuntimeCommandInput, RuntimeCommand } from "../domain/runtime-command.js";
import type { RunLogEvent } from "../domain/run-log.js";
import type { RuntimeState } from "../domain/runtime-state.js";
import type { CreateSessionInput, Session } from "../domain/session.js";
import type { CreateSkillInput } from "../domain/skill.js";
import type { CreateTaskInput, Task } from "../domain/task.js";
import type { CreateMessageInput, Message } from "../domain/message.js";
import type { ProviderResponse } from "../ports/provider.js";
import type { RunLogFilter } from "../ports/run-logger.js";
import type {
  PetCompanionStatus,
  PetSayOptions,
  PetWorkState,
} from "../ports/pet-companion.js";
import type { PetUpdateInfo, PetUpdateResult } from "../ports/pet-updater.js";
import type { PetSettings } from "../ports/pet-settings.js";
import type { ToolExecutionResult } from "../ports/tool-dispatcher.js";
import type { RuntimeCommandExecutionResult } from "../application/runtime-command-service.js";
import type { McpServerStatusView } from "../application/mcp-service.js";
import type { StewardReport, StewardTaskInput } from "../application/steward-service.js";
import type { ProviderConfigView, SkillView, ToolView } from "../application/runtime-facade.js";

/** SDK 一次聊天请求。 */
export interface ChatInput {
  /** 已有会话 ID；不传时由 Runtime 创建会话。 */
  readonly sessionId?: string;
  /** 用户输入。 */
  readonly content: string;
  /** 取消本次聊天的信号。 */
  readonly signal?: AbortSignal;
}

/** SDK 一次聊天的完整结果。 */
export interface ChatResult {
  /** 会话完整快照。 */
  readonly session: Session;
  /** 最后一轮 Provider 响应。 */
  readonly response: ProviderResponse;
  /** 本次交互内的工具结果。 */
  readonly toolResults: readonly ToolExecutionResult[];
  /** 本次交互内的命令结果。 */
  readonly commandResults: readonly RuntimeCommandExecutionResult[];
  /** 注入 Provider 的本地记忆。 */
  readonly memoryResults: readonly Memory[];
}

/** SDK 流式文本事件。 */
export interface ChatTextDeltaEvent {
  /** 事件类型。 */
  readonly type: "text.delta";
  /** 增量文本。 */
  readonly text: string;
}

/** SDK 工具开始事件。 */
export interface ChatToolStartedEvent {
  /** 事件类型。 */
  readonly type: "tool.started";
  /** 调用 ID。 */
  readonly callId: string;
  /** 工具名称。 */
  readonly toolName: string;
}

/** SDK 工具完成事件。 */
export interface ChatToolCompletedEvent {
  /** 事件类型。 */
  readonly type: "tool.completed";
  /** 调用 ID。 */
  readonly callId: string;
  /** 工具名称。 */
  readonly toolName: string;
  /** 工具是否成功。 */
  readonly ok: boolean;
  /** 失败原因。 */
  readonly error?: string;
}

/** SDK 聊天完成事件。 */
export interface ChatCompletedEvent {
  /** 事件类型。 */
  readonly type: "completed";
  /** 完整结果。 */
  readonly result: ChatResult;
}

/** SDK 对外稳定的聊天流事件协议。 */
export type ChatStreamEvent =
  | ChatTextDeltaEvent
  | ChatToolStartedEvent
  | ChatToolCompletedEvent
  | ChatCompletedEvent;

/** SDK 可取消聊天句柄。 */
export interface ChatRunHandle {
  /** 可迭代的事件流。 */
  readonly events: AsyncIterable<ChatStreamEvent>;
  /** 本次请求使用的取消信号。 */
  readonly signal: AbortSignal;
  /** 请求取消函数。 */
  cancel(reason?: string): void;
  /** 清理外部取消信号监听器。 */
  dispose(): void;
}

/** SDK 暴露的 Provider 配置输入；API Key 只在内存中流转。 */
export interface ProviderSettingsInput {
  /** Provider 标识。 */
  readonly provider: string;
  /** 模型名称。 */
  readonly model?: string;
  /** API Key；不会被 SDK 写入运行数据。 */
  readonly apiKey?: string;
  /** API 地址。 */
  readonly baseUrl?: string;
  /** 请求超时时间。 */
  readonly timeoutMs?: number;
  /** 最大重试次数。 */
  readonly maxRetries?: number;
  /** 重试基础延迟。 */
  readonly retryDelayMs?: number;
  /** 限流请求数。 */
  readonly rateLimitMaxRequests?: number;
  /** 限流窗口。 */
  readonly rateLimitWindowMs?: number;
}

/** SDK 访问 Runtime 的传输端口；本地实现和未来 IPC 实现共用此协议。 */
export interface KotanaTransport {
  chat(input: ChatInput): Promise<ChatResult>;
  chatStream(input: ChatInput): AsyncIterable<ChatStreamEvent>;
  createSession(input?: CreateSessionInput): Promise<Session>;
  /** 获取或创建长期保留的一对一聊天会话。 */
  getOrCreateCompanionSession(): Promise<Session>;
  getSession(sessionId: string): Promise<Session | null>;
  listSessions(): Promise<readonly Session[]>;
  closeSession(sessionId: string): Promise<Session>;
  createMemory(input: CreateMemoryInput): Promise<Memory>;
  getMemory(memoryId: string): Promise<Memory | null>;
  updateMemory(memoryId: string, input: UpdateMemoryInput): Promise<Memory>;
  archiveMemory(memoryId: string): Promise<Memory>;
  listMemories(options?: { status?: MemoryStatus; tags?: readonly string[] }): Promise<readonly Memory[]>;
  searchMemories(query: string, options?: { status?: MemoryStatus; limit?: number }): Promise<readonly Memory[]>;
  getState(): Promise<RuntimeState>;
  switchMode(mode: Mode): Promise<RuntimeState>;
  createTask(input: CreateTaskInput): Promise<Task>;
  getTask(taskId: string): Promise<Task>;
  listTasks(): Promise<readonly Task[]>;
  startTask(taskId: string): Promise<Task>;
  pauseTask(taskId: string, checkpoint?: string): Promise<Task>;
  resumeTask(taskId: string): Promise<Task>;
  /** 把任务派给下属执行，返回验收结论与汇报话术。 */
  dispatchTask(input: StewardTaskInput): Promise<StewardReport>;
  createCommand(input: CreateRuntimeCommandInput): RuntimeCommand;
  executeCommand(command: RuntimeCommand): Promise<RuntimeCommandExecutionResult>;
  queryLogs(filter?: RunLogFilter): Promise<readonly RunLogEvent[]>;
  listSkills(): readonly SkillView[];
  listTools(): readonly ToolView[];
  /** 新增本地技能；技能内容会写入数据目录。 */
  createSkill(input: CreateSkillInput): Promise<SkillView>;
  /** 删除本地技能；返回是否实际删除。 */
  removeSkill(name: string): Promise<boolean>;
  /** 列出 MCP 服务器状态。 */
  listMcpServers(): Promise<readonly McpServerStatusView[]>;
  /** 读取 MCP 原始配置。 */
  getMcpConfig(): Promise<readonly McpServerConfig[]>;
  /** 覆盖保存 MCP 配置并重连。 */
  saveMcpConfig(servers: readonly McpServerConfig[]): Promise<readonly McpServerStatusView[]>;
  /** 重启一个 MCP 服务器。 */
  restartMcpServer(serverId: string): Promise<readonly McpServerStatusView[]>;
  /** 启用或停用一个 MCP 服务器。 */
  setMcpServerEnabled(serverId: string, enabled: boolean): Promise<readonly McpServerStatusView[]>;
  /** 可选的 MCP 启动能力；桌面宿主用它异步拉起连接。 */
  startMcp?(): Promise<void>;
  /** 可选的 MCP 关闭能力；桌面宿主退出时调用。 */
  stopMcp?(): Promise<void>;
  /** 读取桌宠伴侣状态。 */
  getPetStatus(): Promise<PetCompanionStatus>;
  /** 启动桌宠伴侣；未配置程序路径时会抛错。 */
  startPet(): Promise<PetCompanionStatus>;
  /** 关闭桌宠伴侣。 */
  stopPet(): Promise<void>;
  /** 让桌宠说一句台词。 */
  sayPet(text: string, options?: PetSayOptions): Promise<void>;
  /** 同步工作状态给桌宠。 */
  petWork(state: PetWorkState, task?: string | null): Promise<void>;
  /** 点播桌宠动画。 */
  petPlay(animation: string): Promise<void>;
  /** 检查桌宠是否有新版本（来源是 GitHub Releases）。 */
  checkPetUpdate(): Promise<PetUpdateInfo>;
  /** 下载并安装桌宠更新；约 200 MB。 */
  installPetUpdate(info?: PetUpdateInfo): Promise<PetUpdateResult>;
  /** Kotana 退出时收尾：关掉本进程拉起的桌宠。 */
  shutdownPet(): Promise<void>;
  /** 读取桌宠配置（外观、开关、语音、字体、动作权重、环境）。 */
  getPetSettings(): Promise<PetSettings>;
  /** 保存桌宠配置；保存后需要重启桌宠生效。 */
  updatePetSettings(settings: PetSettings): Promise<PetSettings>;
  getProviderConfig(): ProviderConfigView;
  /** 可选的配置更新能力；远程 Transport 可以由宿主决定是否实现。 */
  updateProviderConfig?(input: ProviderSettingsInput): Promise<ProviderConfigView>;
}

/** SDK 的消息类型别名，便于 UI 只依赖 SDK。 */
export type SdkMessage = Message;
/** SDK 的消息创建输入别名，便于 UI 构建本地草稿。 */
export type SdkMessageInput = CreateMessageInput;

/** 将 SDK 事件协议映射为文本，供简单 UI 或日志查看器使用。 */
export function getChatEventText(event: ChatStreamEvent): string {
  return event.type === "text.delta" ? event.text : "";
}



