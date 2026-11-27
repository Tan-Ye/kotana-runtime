import type { Memory, CreateMemoryInput, UpdateMemoryInput } from "../domain/memory.js";
import type { Message } from "../domain/message.js";
import type { McpServerConfig } from "../domain/mcp.js";
import type { Mode } from "../domain/mode.js";
import {
  createRuntimeCommand,
  type CreateRuntimeCommandInput,
  type RuntimeCommand,
} from "../domain/runtime-command.js";
import type { RunLogEvent } from "../domain/run-log.js";
import type { RuntimeState } from "../domain/runtime-state.js";
import type { Session, CreateSessionInput } from "../domain/session.js";
import type { CreateTaskInput, Task } from "../domain/task.js";
import type { AgentEvent } from "../ports/agent-executor.js";
import type { ProviderConfig } from "../ports/provider-config.js";
import type {
  MemoryRanker,
  RankedMemory,
} from "../ports/memory-ranker.js";
import { TopicMemoryRanker } from "./topic-memory-ranker.js";
import type { RunLogFilter, RunLogger } from "../ports/run-logger.js";
import type {
  PetCompanionStatus,
  PetSayOptions,
  PetWorkState,
} from "../ports/pet-companion.js";
import type { PetCompanionService } from "./pet-companion-service.js";
import type { PetChatterService } from "./pet-chatter-service.js";
import type { PetUpdateInfo, PetUpdateResult } from "../ports/pet-updater.js";
import type { PetSettings, PetSettingsStore } from "../ports/pet-settings.js";
import type { CreateSkillInput, Skill, SkillTool } from "../domain/skill.js";
import type { SkillRegistry } from "../ports/skill-registry.js";
import type {
  RuntimeCommandExecutionContext,
  RuntimeCommandExecutionResult,
  RuntimeCommandService,
} from "./runtime-command-service.js";
import type {
  RuntimeRunInput,
  RuntimeRunResult,
  RuntimeService,
  RuntimeStreamEvent,
} from "./runtime-service.js";
import type { MemoryService } from "./memory-service.js";
import type { McpService, McpServerStatusView } from "./mcp-service.js";
import type { ModeTaskService } from "./mode-task-service.js";
import type { SessionService } from "./session-service.js";
import type { SkillService } from "./skill-service.js";
import type {
  StewardReport,
  StewardService,
  StewardTaskInput,
} from "./steward-service.js";

/** SDK 可以读取的脱敏 Provider 配置。API Key 永远不会从这里返回。 */
export interface ProviderConfigView {
  /** Provider 稳定标识。 */
  readonly provider: string;
  /** 当前模型名称；未配置时为 null。 */
  readonly model: string | null;
  /** 当前 API 地址；未配置时为 null。 */
  readonly baseUrl: string | null;
  /** 请求超时时间。 */
  readonly timeoutMs: number;
  /** 是否已经配置 API Key。 */
  readonly hasApiKey: boolean;
  /** 最大重试次数。 */
  readonly maxRetries: number;
  /** 限流请求数；0 表示不限制。 */
  readonly rateLimitMaxRequests: number;
  /** 限流窗口。 */
  readonly rateLimitWindowMs: number;
}

/** SDK 展示技能时使用的脱敏技能描述。 */
export interface SkillView {
  /** 技能名称。 */
  readonly name: string;
  /** 技能版本。 */
  readonly version: string;
  /** 技能说明。 */
  readonly description?: string;
  /** 技能生效的模式；未声明表示全部模式可用。 */
  readonly modes?: readonly Mode[];
  /** 技能注入系统提示的指令正文。 */
  readonly instructions?: string;
  /** 技能工具描述。 */
  readonly tools: readonly ToolView[];
}

/** SDK 展示技能工具时使用的脱敏工具描述。 */
export interface ToolView {
  /** 所属技能名称。 */
  readonly skillName: string;
  /** 工具名称。 */
  readonly name: string;
  /** 工具说明。 */
  readonly description?: string;
  /** 工具输入 Schema。 */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** 工具能力权限。 */
  readonly permissions: readonly string[];
  /** 工具专属超时时间。 */
  readonly timeoutMs?: number;
}

/** RuntimeFacade 的组装依赖。 */
export interface RuntimeFacadeOptions {
  /** Runtime 主交互服务。 */
  readonly runtimeService: RuntimeService;
  /** 会话应用服务。 */
  readonly sessionService: SessionService;
  /** 记忆应用服务。 */
  readonly memoryService: MemoryService;
  /** 记忆相关度排序器；未提供时使用 TopicMemoryRanker。 */
  readonly memoryRanker?: MemoryRanker;
  /** 模式和任务应用服务。 */
  readonly modeTaskService: ModeTaskService;
  /** 命令审批和执行服务。 */
  readonly runtimeCommandService: RuntimeCommandService;
  /** 技能注册表。 */
  readonly skillRegistry: SkillRegistry;
  /** 技能增删服务；提供时允许从 SDK 管理本地技能文件。 */
  readonly skillService?: SkillService;
  /** MCP 接入服务；提供时允许从 SDK 查看、启停和配置 MCP 服务器。 */
  readonly mcpService?: McpService;
  /** 桌宠伴侣服务；提供时允许从 SDK 启停桌宠、塞台词和工作状态。 */
  readonly petCompanionService?: PetCompanionService;
  /** 桌宠配置的读写；没接时设置面板里的桌宠表单一律报错。 */
  readonly petSettingsStore?: PetSettingsStore;
  /** 桌宠碎碎念调度；没接时不会自己说话。 */
  readonly petChatterService?: PetChatterService;
  /** 运行日志查询端口。 */
  readonly runLogger?: RunLogger;
  /** 当前 Provider 配置；只用于生成脱敏视图。 */
  readonly providerConfig?: ProviderConfig;
  /** 管家编排服务；提供时允许从 SDK 派活并拿到验收报告。 */
  readonly stewardService?: StewardService;
}

/**
 * Runtime 对外稳定门面。
 *
 * SDK 和 UI 只依赖这个门面，不直接访问 Runtime 内部的多个应用服务，
 * 这样后续替换存储、Provider 或桌面壳时，不需要把内部结构暴露出去。
 */
export class RuntimeFacade {
  /** 门面内部依赖。 */
  private readonly options: RuntimeFacadeOptions;

  /** 创建 Runtime 门面。 */
  constructor(options: RuntimeFacadeOptions) {
    this.options = options;
  }

  /** 执行一次非流式交互。 */
  run(input: RuntimeRunInput): Promise<RuntimeRunResult> {
    return this.options.runtimeService.run(input);
  }

  /** 执行一次流式交互。 */
  runStream(input: RuntimeRunInput): AsyncIterable<RuntimeStreamEvent> {
    return this.options.runtimeService.runStream(input);
  }

  /** 创建并持久化会话。 */
  createSession(input: CreateSessionInput = {}): Promise<Session> {
    return this.options.sessionService.create(input);
  }

  /** 获取或创建长期保留的一对一聊天会话。 */
  getOrCreateCompanionSession(): Promise<Session> {
    return this.options.sessionService.getOrCreateCompanion();
  }

  /** 读取会话。 */
  getSession(sessionId: string): Promise<Session | null> {
    return this.options.sessionService.get(sessionId);
  }

  /** 列出会话。 */
  listSessions(): Promise<readonly Session[]> {
    return this.options.sessionService.list();
  }

  /** 关闭会话。 */
  closeSession(sessionId: string): Promise<Session> {
    return this.options.sessionService.close(sessionId);
  }

  /** 创建记忆。 */
  createMemory(input: CreateMemoryInput): Promise<Memory> {
    return this.options.memoryService.create(input);
  }

  /** 读取记忆。 */
  getMemory(memoryId: string): Promise<Memory | null> {
    return this.options.memoryService.get(memoryId);
  }

  /** 更新记忆。 */
  updateMemory(memoryId: string, input: UpdateMemoryInput): Promise<Memory> {
    return this.options.memoryService.update(memoryId, input);
  }

  /** 归档记忆。 */
  archiveMemory(memoryId: string): Promise<Memory> {
    return this.options.memoryService.archive(memoryId);
  }

  /** 列出记忆。 */
  listMemories(options?: Parameters<MemoryService["list"]>[0]): Promise<readonly Memory[]> {
    return this.options.memoryService.list(options);
  }

  /** 搜索记忆。 */
  searchMemories(
    query: string,
    options?: Parameters<MemoryService["search"]>[1],
  ): Promise<readonly Memory[]> {
    return this.searchRanked(query, options);
  }

  /** 取 active 记忆并按相关度排序；空查询退化为按时间倒序。 */
  private async searchRanked(
    query: string,
    options?: Parameters<MemoryService["search"]>[1],
  ): Promise<readonly Memory[]> {
    const memories = await this.options.memoryService.list({ status: "active" });
    const ranker = this.options.memoryRanker ?? new TopicMemoryRanker();
    const limit = options?.limit ?? 20;
    const rankQuery = { text: query, limit };
    let ranked: readonly RankedMemory[];

    try {
      ranked = await ranker.rank(memories, rankQuery);
    } catch {
      // 嵌入排序不可用时退回本地排序：检索接口不应该因为远程服务失败而报错。
      ranked = await new TopicMemoryRanker().rank(memories, rankQuery);
    }

    return ranked
      .filter((entry) => entry.score > 0 || !query.trim())
      .map((entry) => entry.memory);
  }

  /** 读取当前模式和任务状态。 */
  getState(): Promise<RuntimeState> {
    return this.options.modeTaskService.getState();
  }

  /** 切换运行模式。 */
  switchMode(mode: Mode): Promise<RuntimeState> {
    return this.options.modeTaskService.switchMode(mode);
  }

  /** 创建任务。 */
  createTask(input: CreateTaskInput): Promise<Task> {
    return this.options.modeTaskService.createTask(input);
  }

  /** 读取任务。 */
  getTask(taskId: string): Promise<Task> {
    return this.options.modeTaskService.getTask(taskId);
  }

  /** 列出当前状态中的任务。 */
  async listTasks(): Promise<readonly Task[]> {
    return (await this.getState()).tasks;
  }

  /** 启动任务。 */
  startTask(taskId: string): Promise<Task> {
    return this.options.modeTaskService.startTask(taskId);
  }

  /** 暂停任务。 */
  pauseTask(taskId: string, checkpoint?: string): Promise<Task> {
    return this.options.modeTaskService.pauseTask(taskId, checkpoint);
  }

  /** 恢复任务。 */
  resumeTask(taskId: string): Promise<Task> {
    return this.options.modeTaskService.resumeTask(taskId);
  }

  /** 创建并校验一个本地命令提案。 */
  createCommand(input: CreateRuntimeCommandInput): RuntimeCommand {
    return createRuntimeCommand(input);
  }

  /** 审批并执行一个本地命令提案。 */
  executeCommand(
    command: RuntimeCommand,
    context?: RuntimeCommandExecutionContext,
  ): Promise<RuntimeCommandExecutionResult> {
    return this.options.runtimeCommandService.execute(command, context);
  }

  /**
   * 把一条任务派给下属，返回验收报告。
   *
   * 管家自己不做判断也不执行，只负责装工单、催进度、验收、生成汇报话术；
   * 未接入编排服务时给出明确错误，而不是静默失败。
   */
  async dispatchTask(
    input: StewardTaskInput,
    onEvent?: (event: AgentEvent) => void,
  ): Promise<StewardReport> {
    const service = this.options.stewardService;
    if (!service) {
      throw new Error("当前 Runtime 未启用管家编排");
    }

    return service.dispatch(service.submit(input), onEvent);
  }

  /** 读取运行日志；未配置日志端口时返回空列表。 */
  async queryLogs(filter?: RunLogFilter): Promise<readonly RunLogEvent[]> {
    return (await this.options.runLogger?.query(filter)) ?? [];
  }

  /** 列出当前已注册技能的脱敏视图。 */
  listSkills(): readonly SkillView[] {
    return this.options.skillRegistry.list().map((skill) => ({
      name: skill.name,
      version: skill.version,
      ...(skill.description ? { description: skill.description } : {}),
      ...(skill.modes ? { modes: [...skill.modes] } : {}),
      ...(skill.instructions ? { instructions: skill.instructions } : {}),
      tools: skill.tools.map((tool) => toToolView(skill, tool)),
    }));
  }

  /** 新增本地技能；未接入技能服务时拒绝。 */
  async createSkill(input: CreateSkillInput): Promise<SkillView> {
    const service = this.options.skillService;
    if (!service) {
      throw new Error("当前 Runtime 未启用技能管理");
    }

    const skill = await service.create(input);

    return {
      name: skill.name,
      version: skill.version,
      ...(skill.description ? { description: skill.description } : {}),
      ...(skill.modes ? { modes: [...skill.modes] } : {}),
      ...(skill.instructions ? { instructions: skill.instructions } : {}),
      tools: skill.tools.map((tool) => toToolView(skill, tool)),
    };
  }

  /** 删除本地技能；未接入技能服务时拒绝。 */
  async removeSkill(name: string): Promise<boolean> {
    const service = this.options.skillService;
    if (!service) {
      throw new Error("当前 Runtime 未启用技能管理");
    }

    return service.remove(name);
  }

  /** 异步启动 MCP 连接；不阻塞宿主启动。 */
  startMcp(): Promise<void> {
    return this.options.mcpService?.start() ?? Promise.resolve();
  }

  /** 断开全部 MCP 连接；退出时调用。 */
  stopMcp(): Promise<void> {
    return this.options.mcpService?.stop() ?? Promise.resolve();
  }

  /** 列出 MCP 服务器状态；未接入时返回空列表。 */
  listMcpServers(): readonly McpServerStatusView[] {
    return this.options.mcpService?.list() ?? [];
  }

  /** 读取 MCP 原始配置；配置文件损坏时抛错而不是静默返回空。 */
  getMcpConfig(): readonly McpServerConfig[] {
    return this.options.mcpService?.getConfig() ?? [];
  }

  /** 覆盖保存 MCP 配置，并按新配置重连。 */
  async saveMcpConfig(
    servers: readonly McpServerConfig[],
  ): Promise<readonly McpServerStatusView[]> {
    return this.requireMcpService().saveConfig(servers);
  }

  /** 重启一个 MCP 服务器。 */
  async restartMcpServer(serverId: string): Promise<readonly McpServerStatusView[]> {
    return this.requireMcpService().restart(serverId);
  }

  /** 启用或停用一个 MCP 服务器。 */
  async setMcpServerEnabled(
    serverId: string,
    enabled: boolean,
  ): Promise<readonly McpServerStatusView[]> {
    return this.requireMcpService().setEnabled(serverId, enabled);
  }

  /** 取出 MCP 服务，未接线时给出明确错误。 */
  private requireMcpService(): McpService {
    const service = this.options.mcpService;
    if (!service) {
      throw new Error("当前 Runtime 未启用 MCP 接入");
    }

    return service;
  }

  /** 读取桌宠状态；未配置桌宠时 configured 为 false。 */
  async getPetStatus(): Promise<PetCompanionStatus> {
    return this.requirePetService().status();
  }

  /** 启动桌宠并等它就绪。 */
  async startPet(): Promise<PetCompanionStatus> {
    const status = await this.requirePetService().start();
    this.options.petChatterService?.start();
    return status;
  }

  /** 让桌宠退出。 */
  async stopPet(): Promise<void> {
    this.options.petChatterService?.stop();
    await this.requirePetService().stop();
  }

  /** 让桌宠说一句台词。 */
  async sayPet(text: string, options: PetSayOptions = {}): Promise<void> {
    await this.requirePetService().say(text, options);
  }

  /** 同步工作状态给桌宠。 */
  async petWork(state: PetWorkState, task?: string | null): Promise<void> {
    await this.requirePetService().work(state, task);
  }

  /** 点播一段桌宠动画。 */
  async petPlay(animation: string): Promise<void> {
    await this.requirePetService().play(animation);
  }

  /** 检查桌宠是否有新版本。 */
  async getPetUpdate(): Promise<PetUpdateInfo> {
    return this.requirePetService().checkUpdate();
  }

  /** 下载并安装桌宠更新。 */
  async installPetUpdate(info?: PetUpdateInfo): Promise<PetUpdateResult> {
    return this.requirePetService().installUpdate(info);
  }

  /** 读取桌宠配置（宠物外观、开关、语音、字体、动作权重、环境）。 */
  async getPetSettings(): Promise<PetSettings> {
    return this.requirePetSettingsStore().load();
  }

  /** 保存桌宠配置；保存后需要重启桌宠才会生效。 */
  async updatePetSettings(settings: PetSettings): Promise<PetSettings> {
    return this.requirePetSettingsStore().save(settings);
  }

  /** 取出桌宠配置存储，未接线时给出明确错误。 */
  private requirePetSettingsStore(): PetSettingsStore {
    const store = this.options.petSettingsStore;
    if (!store) {
      throw new Error("当前 Runtime 未启用桌宠配置");
    }

    return store;
  }

  /** Kotana 退出时收尾：先停碎碎念，再关掉本进程拉起的桌宠。 */
  async shutdownPetOnExit(): Promise<void> {
    this.options.petChatterService?.stop();
    const service = this.options.petCompanionService;
    if (!service) return;
    await service.shutdownOnExit();
  }

  /** 取出桌宠服务，未接线时给出明确错误。 */
  private requirePetService(): PetCompanionService {
    const service = this.options.petCompanionService;
    if (!service) {
      throw new Error("当前 Runtime 未启用桌宠伴侣");
    }

    return service;
  }

  /** 列出当前已注册工具，但不暴露处理函数。 */  listTools(): readonly ToolView[] {
    return this.options.skillRegistry.list().flatMap((skill) =>
      skill.tools.map((tool) => toToolView(skill, tool)),
    );
  }

  /** 返回不包含 API Key 的 Provider 配置视图。 */
  getProviderConfig(): ProviderConfigView {
    const config = this.options.providerConfig;

    return {
      provider: config?.provider ?? "unknown",
      model: config?.model ?? null,
      baseUrl: config?.baseUrl ?? null,
      timeoutMs: config?.timeoutMs ?? 0,
      hasApiKey: Boolean(config?.apiKey),
      maxRetries: config?.maxRetries ?? 0,
      rateLimitMaxRequests: config?.rateLimitMaxRequests ?? 0,
      rateLimitWindowMs: config?.rateLimitWindowMs ?? 0,
    };
  }
}

/** 将内部技能工具转换为 UI/SDK 可读取的描述。 */
function toToolView(skill: Skill, tool: SkillTool): ToolView {
  return {
    skillName: skill.name,
    name: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    inputSchema: tool.inputSchema,
    permissions: [...(tool.permissions ?? ["safe"])],
    ...(tool.timeoutMs === undefined ? {} : { timeoutMs: tool.timeoutMs }),
  };
}




