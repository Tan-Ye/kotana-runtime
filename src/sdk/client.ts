import type { CreateMemoryInput, Memory, MemoryStatus, UpdateMemoryInput } from "../domain/memory.js";
import type { McpServerConfig } from "../domain/mcp.js";
import type { Mode } from "../domain/mode.js";
import type { CreateRuntimeCommandInput, RuntimeCommand } from "../domain/runtime-command.js";
import type { RuntimeState } from "../domain/runtime-state.js";
import type { CreateSessionInput, Session } from "../domain/session.js";
import type { CreateSkillInput } from "../domain/skill.js";
import type { CreateTaskInput, Task } from "../domain/task.js";
import type { RunLogEvent } from "../domain/run-log.js";
import type { RunLogFilter } from "../ports/run-logger.js";
import type {
  PetCompanionStatus,
  PetSayOptions,
  PetWorkState,
} from "../ports/pet-companion.js";
import type { PetUpdateInfo, PetUpdateResult } from "../ports/pet-updater.js";
import type { PetSettings } from "../ports/pet-settings.js";
import type { RuntimeCommandExecutionResult } from "../application/runtime-command-service.js";
import type { StewardReport, StewardTaskInput } from "../application/steward-service.js";
import type {
  ChatInput,
  ChatResult,
  ChatRunHandle,
  ChatStreamEvent,
  KotanaTransport,
  ProviderSettingsInput,
} from "./types.js";
import { KotanaSdkError } from "./errors.js";

/**
 * SDK 客户端。
 *
 * 这个文件只依赖 SDK 类型和传输端口，不依赖 Node.js 或文件系统，
 * 因此桌面 WebView、浏览器 UI 和未来的 IPC 客户端都可以复用它。
 */
export class KotanaClient {
  /** 当前传输实现。 */
  protected readonly transport: KotanaTransport;

  /** 创建 SDK 客户端。 */
  constructor(transport: KotanaTransport) {
    this.transport = transport;
  }

  /** 执行一次非流式聊天。 */
  chat(input: ChatInput): Promise<ChatResult> {
    return this.transport.chat(input);
  }

  /** 获取一次聊天的流式事件。 */
  chatStream(input: ChatInput): AsyncIterable<ChatStreamEvent> {
    return this.transport.chatStream(input);
  }

  /** 创建一个可以由 UI 主动取消的聊天句柄。 */
  startChat(input: Omit<ChatInput, "signal"> & { signal?: AbortSignal }): ChatRunHandle {    const controller = new AbortController();
    let detach: () => void = () => undefined;

    if (input.signal) {
      const onAbort = () => controller.abort(input.signal?.reason);
      if (input.signal.aborted) {
        controller.abort(input.signal.reason);
      } else {
        input.signal.addEventListener("abort", onAbort, { once: true });
        detach = () => {
          input.signal?.removeEventListener("abort", onAbort);
        };
      }
    }

    const events = this.withCleanup(
      this.chatStream({
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        content: input.content,
        signal: controller.signal,
      }),
      detach,
    );

    return {
      events,
      signal: controller.signal,
      cancel: (reason?: string) => controller.abort(reason),
      dispose: detach,
    };
  }

  createSession(input: CreateSessionInput = {}): Promise<Session> {
    return this.transport.createSession(input);
  }

  getOrCreateCompanionSession(): Promise<Session> {
    return this.transport.getOrCreateCompanionSession();
  }

  getSession(sessionId: string): Promise<Session | null> {
    return this.transport.getSession(sessionId);
  }

  listSessions(): Promise<readonly Session[]> {
    return this.transport.listSessions();
  }

  closeSession(sessionId: string): Promise<Session> {
    return this.transport.closeSession(sessionId);
  }

  createMemory(input: CreateMemoryInput): Promise<Memory> {
    return this.transport.createMemory(input);
  }

  getMemory(memoryId: string): Promise<Memory | null> {
    return this.transport.getMemory(memoryId);
  }

  updateMemory(memoryId: string, input: UpdateMemoryInput): Promise<Memory> {
    return this.transport.updateMemory(memoryId, input);
  }

  archiveMemory(memoryId: string): Promise<Memory> {
    return this.transport.archiveMemory(memoryId);
  }

  listMemories(options?: { status?: MemoryStatus; tags?: readonly string[] }): Promise<readonly Memory[]> {
    return this.transport.listMemories(options);
  }

  searchMemories(query: string, options?: { status?: MemoryStatus; limit?: number }): Promise<readonly Memory[]> {
    return this.transport.searchMemories(query, options);
  }

  getState(): Promise<RuntimeState> {
    return this.transport.getState();
  }

  switchMode(mode: Mode): Promise<RuntimeState> {
    return this.transport.switchMode(mode);
  }

  createTask(input: CreateTaskInput): Promise<Task> {
    return this.transport.createTask(input);
  }

  getTask(taskId: string): Promise<Task> {
    return this.transport.getTask(taskId);
  }

  listTasks(): Promise<readonly Task[]> {
    return this.transport.listTasks();
  }

  startTask(taskId: string): Promise<Task> {
    return this.transport.startTask(taskId);
  }

  pauseTask(taskId: string, checkpoint?: string): Promise<Task> {
    return this.transport.pauseTask(taskId, checkpoint);
  }

  resumeTask(taskId: string): Promise<Task> {
    return this.transport.resumeTask(taskId);
  }

  /** 把任务派给下属执行，返回验收结论与汇报话术。 */
  dispatchTask(input: StewardTaskInput): Promise<StewardReport> {
    return this.transport.dispatchTask(input);
  }

  createCommand(input: CreateRuntimeCommandInput): RuntimeCommand {
    return this.transport.createCommand(input);
  }

  executeCommand(command: RuntimeCommand): Promise<RuntimeCommandExecutionResult> {
    return this.transport.executeCommand(command);
  }

  queryLogs(filter?: RunLogFilter): Promise<readonly RunLogEvent[]> {
    return this.transport.queryLogs(filter);
  }

  listSkills() {
    return this.transport.listSkills();
  }

  listTools() {
    return this.transport.listTools();
  }

  createSkill(input: CreateSkillInput) {
    return this.transport.createSkill(input);
  }

  removeSkill(name: string) {
    return this.transport.removeSkill(name);
  }

  listMcpServers() {
    return this.transport.listMcpServers();
  }

  getMcpConfig() {
    return this.transport.getMcpConfig();
  }

  saveMcpConfig(servers: readonly McpServerConfig[]) {
    return this.transport.saveMcpConfig(servers);
  }

  restartMcpServer(serverId: string) {
    return this.transport.restartMcpServer(serverId);
  }

  setMcpServerEnabled(serverId: string, enabled: boolean) {
    return this.transport.setMcpServerEnabled(serverId, enabled);
  }

  /** 让 Transport 异步启动 MCP；不支持时静默跳过。 */
  async startMcp(): Promise<void> {
    await this.transport.startMcp?.();
  }

  /** 让 Transport 关闭 MCP；不支持时静默跳过。 */
  async stopMcp(): Promise<void> {
    await this.transport.stopMcp?.();
  }

  getPetStatus(): Promise<PetCompanionStatus> {
    return this.transport.getPetStatus();
  }

  startPet(): Promise<PetCompanionStatus> {
    return this.transport.startPet();
  }

  stopPet(): Promise<void> {
    return this.transport.stopPet();
  }

  sayPet(text: string, options?: PetSayOptions): Promise<void> {
    return this.transport.sayPet(text, options);
  }

  petWork(state: PetWorkState, task?: string | null): Promise<void> {
    return this.transport.petWork(state, task);
  }

  petPlay(animation: string): Promise<void> {
    return this.transport.petPlay(animation);
  }

  checkPetUpdate(): Promise<PetUpdateInfo> {
    return this.transport.checkPetUpdate();
  }

  installPetUpdate(info?: PetUpdateInfo): Promise<PetUpdateResult> {
    return this.transport.installPetUpdate(info);
  }

  shutdownPet(): Promise<void> {
    return this.transport.shutdownPet();
  }

  getPetSettings(): Promise<PetSettings> {
    return this.transport.getPetSettings();
  }

  updatePetSettings(settings: PetSettings): Promise<PetSettings> {
    return this.transport.updatePetSettings(settings);
  }

  getProviderConfig() {
    return this.transport.getProviderConfig();
  }

  /** 通过当前 Transport 更新 Provider 配置。 */
  updateProviderConfig(input: ProviderSettingsInput) {
    if (!this.transport.updateProviderConfig) {
      throw new KotanaSdkError("UNSUPPORTED", "当前 Transport 不支持更新 Provider 配置");
    }

    return this.transport.updateProviderConfig(input);
  }

  /** 为流式句柄自动清理外部 AbortSignal 监听器。 */
  private async *withCleanup(
    stream: AsyncIterable<ChatStreamEvent>,
    cleanup: () => void,
  ): AsyncIterable<ChatStreamEvent> {
    try {
      for await (const event of stream) {
        yield event;
      }
    } finally {
      cleanup();
    }
  }
}
