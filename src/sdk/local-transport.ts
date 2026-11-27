import { RuntimeCancellationError } from "../application/runtime-service.js";
import { RuntimeFacade } from "../application/runtime-facade.js";
import type { StewardTaskInput } from "../application/steward-service.js";
import type { RuntimeComponents } from "../runtime/create-runtime.js";
import type {
  ChatInput,
  ChatResult,
  ChatStreamEvent,
  KotanaTransport,
} from "./types.js";
import { KotanaCancellationError } from "./errors.js";
import type { CreateMemoryInput, MemoryStatus, UpdateMemoryInput } from "../domain/memory.js";
import type { McpServerConfig } from "../domain/mcp.js";
import type { CreateRuntimeCommandInput, RuntimeCommand } from "../domain/runtime-command.js";
import type { Mode } from "../domain/mode.js";
import type { CreateSessionInput } from "../domain/session.js";
import type { CreateSkillInput } from "../domain/skill.js";
import type { CreateTaskInput } from "../domain/task.js";
import type { RunLogFilter } from "../ports/run-logger.js";
import type {
  PetCompanionStatus,
  PetSayOptions,
  PetWorkState,
} from "../ports/pet-companion.js";
import type { PetUpdateInfo, PetUpdateResult } from "../ports/pet-updater.js";
import type { PetSettings } from "../ports/pet-settings.js";

/** 从 Runtime 组装结果创建一个本地门面。 */
export function createRuntimeFacade(runtime: RuntimeComponents): RuntimeFacade {
  return runtime.facade;
}

/** 将本地 Runtime 暴露为 SDK 传输协议。 */
export class LocalKotanaTransport implements KotanaTransport {
  /** 当前生效的 Runtime 门面。 */
  private facade: RuntimeFacade;

  /** 创建本地传输。 */
  constructor(facade: RuntimeFacade) {
    this.facade = facade;
  }

  /** 替换底层门面，供本地设置面板重新注入 Provider 配置。 */
  replaceFacade(facade: RuntimeFacade): void {
    this.facade = facade;
  }

  /** 执行非流式聊天。 */
  async chat(input: ChatInput): Promise<ChatResult> {
    try {
      return await this.facade.run(input);
    } catch (error) {
      throw mapLocalError(error);
    }
  }

  /** 执行流式聊天，并把 Runtime 事件映射为 SDK 事件。 */
  chatStream(input: ChatInput): AsyncIterable<ChatStreamEvent> {
    return mapLocalStream(this.facade.runStream(input));
  }

  createSession(input: CreateSessionInput = {}) {
    return this.facade.createSession(input);
  }

  getOrCreateCompanionSession() {
    return this.facade.getOrCreateCompanionSession();
  }

  getSession(sessionId: string) {
    return this.facade.getSession(sessionId);
  }

  listSessions() {
    return this.facade.listSessions();
  }

  closeSession(sessionId: string) {
    return this.facade.closeSession(sessionId);
  }

  createMemory(input: CreateMemoryInput) {
    return this.facade.createMemory(input);
  }

  getMemory(memoryId: string) {
    return this.facade.getMemory(memoryId);
  }

  updateMemory(memoryId: string, input: import("../domain/memory.js").UpdateMemoryInput) {
    return this.facade.updateMemory(memoryId, input);
  }

  archiveMemory(memoryId: string) {
    return this.facade.archiveMemory(memoryId);
  }

  listMemories(options?: { status?: MemoryStatus; tags?: readonly string[] }) {
    return this.facade.listMemories(options);
  }

  searchMemories(query: string, options?: { status?: MemoryStatus; limit?: number }) {
    return this.facade.searchMemories(query, options);
  }

  getState() {
    return this.facade.getState();
  }

  switchMode(mode: Mode) {
    return this.facade.switchMode(mode);
  }

  createTask(input: CreateTaskInput) {
    return this.facade.createTask(input);
  }

  getTask(taskId: string) {
    return this.facade.getTask(taskId);
  }

  listTasks() {
    return this.facade.listTasks();
  }

  startTask(taskId: string) {
    return this.facade.startTask(taskId);
  }

  pauseTask(taskId: string, checkpoint?: string) {
    return this.facade.pauseTask(taskId, checkpoint);
  }

  resumeTask(taskId: string) {
    return this.facade.resumeTask(taskId);
  }

  dispatchTask(input: StewardTaskInput) {
    return this.facade.dispatchTask(input);
  }

  createCommand(input: CreateRuntimeCommandInput) {
    return this.facade.createCommand(input);
  }

  executeCommand(command: RuntimeCommand) {
    return this.facade.executeCommand(command);
  }

  queryLogs(filter?: RunLogFilter) {
    return this.facade.queryLogs(filter);
  }

  listSkills() {
    return this.facade.listSkills();
  }

  listTools() {
    return this.facade.listTools();
  }

  createSkill(input: CreateSkillInput) {
    return this.facade.createSkill(input);
  }

  removeSkill(name: string) {
    return this.facade.removeSkill(name);
  }

  async listMcpServers() {
    return this.facade.listMcpServers();
  }

  async getMcpConfig() {
    return this.facade.getMcpConfig();
  }

  async saveMcpConfig(servers: readonly McpServerConfig[]) {
    return this.facade.saveMcpConfig(servers);
  }

  async restartMcpServer(serverId: string) {
    return this.facade.restartMcpServer(serverId);
  }

  async setMcpServerEnabled(serverId: string, enabled: boolean) {
    return this.facade.setMcpServerEnabled(serverId, enabled);
  }

  startMcp(): Promise<void> {
    return this.facade.startMcp();
  }

  stopMcp(): Promise<void> {
    return this.facade.stopMcp();
  }

  getPetStatus(): Promise<PetCompanionStatus> {
    return this.facade.getPetStatus();
  }

  startPet(): Promise<PetCompanionStatus> {
    return this.facade.startPet();
  }

  stopPet(): Promise<void> {
    return this.facade.stopPet();
  }

  sayPet(text: string, options?: PetSayOptions): Promise<void> {
    return this.facade.sayPet(text, options);
  }

  petWork(state: PetWorkState, task?: string | null): Promise<void> {
    return this.facade.petWork(state, task);
  }

  petPlay(animation: string): Promise<void> {
    return this.facade.petPlay(animation);
  }

  checkPetUpdate(): Promise<PetUpdateInfo> {
    return this.facade.getPetUpdate();
  }

  installPetUpdate(info?: PetUpdateInfo): Promise<PetUpdateResult> {
    return this.facade.installPetUpdate(info);
  }

  shutdownPet(): Promise<void> {
    return this.facade.shutdownPetOnExit();
  }

  getPetSettings(): Promise<PetSettings> {
    return this.facade.getPetSettings();
  }

  updatePetSettings(settings: PetSettings): Promise<PetSettings> {
    return this.facade.updatePetSettings(settings);
  }

  getProviderConfig() {
    return this.facade.getProviderConfig();
  }
}

/** 将 Runtime 流式异常转换为 SDK 取消错误。 */
async function* mapLocalStream(
  stream: AsyncIterable<ChatStreamEvent>,
): AsyncIterable<ChatStreamEvent> {
  try {
    for await (const event of stream) {
      yield event;
    }
  } catch (error) {
    throw mapLocalError(error);
  }
}

/** 将 Runtime 取消错误转换为 SDK 取消错误。 */
function mapLocalError(error: unknown): unknown {
  if (
    error instanceof RuntimeCancellationError ||
    (error instanceof Error && error.name === "AbortError")
  ) {
    return new KotanaCancellationError({ cause: error });
  }

  return error;
}


