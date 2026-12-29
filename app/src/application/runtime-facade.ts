import {
  TopicMemoryRanker,
  type CreateMemoryInput,
  type Memory,
  type MemoryRanker,
  type MemoryRetriever,
  type MemoryService,
  type RankedMemory,
  type UpdateMemoryInput,
} from "persistent-memory";
import type { Message } from "../domain/message.js";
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
import type { RunLogFilter, RunLogger } from "../ports/run-logger.js";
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
import type { IndividualService } from "./individual-service.js";
import type { ModeTaskService } from "./mode-task-service.js";
import type { SessionService } from "./session-service.js";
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

/** SDK 可以读取的脱敏 Provider 配置。API Key 永远不会从这里返回。 */
export interface RuntimeFacadeOptions {
  /** Runtime 主交互服务。 */
  readonly runtimeService: RuntimeService;
  /** 会话应用服务。 */
  readonly sessionService: SessionService;
  /** 记忆应用服务。 */
  readonly memoryService: MemoryService;
  /** 记忆检索服务；优先用于记忆搜索。 */
  readonly memoryRetriever?: MemoryRetriever;
  /** 记忆相关度排序器；未提供 memoryRetriever 时使用。 */
  readonly memoryRanker?: MemoryRanker;
  /** 模式和任务应用服务。 */
  readonly modeTaskService: ModeTaskService;
  /** 命令执行服务。 */
  readonly runtimeCommandService: RuntimeCommandService;
  /** 运行日志查询端口。 */
  readonly runLogger?: RunLogger;
  /** 当前 Provider 配置；只用于生成脱敏视图。 */
  readonly providerConfig?: ProviderConfig;
  /** 管家编排服务；提供时允许从 SDK 派活并拿到验收报告。 */
  readonly stewardService?: StewardService;
  /** 个体核心应用服务；提供时对外暴露只读个体与人格审计查询。 */
  readonly individualService?: IndividualService;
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
    const limit = options?.limit ?? 20;

    if (this.options.memoryRetriever) {
      const result = await this.options.memoryRetriever.retrieve({
        text: query,
        limit,
        ...(options?.status === undefined ? {} : { status: options.status }),
      });
      return result.memories.map((entry) => entry.memory);
    }

    const memories = await this.options.memoryService.list({ status: "active" });
    const ranker = this.options.memoryRanker ?? new TopicMemoryRanker();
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
      throw new Error("Kotana 主程序没有启用派活能力。");
    }

    return service.dispatch(
      service.submit(input),
      onEvent === undefined ? {} : { onEvent },
    );
  }

  /** 读取运行日志；未配置日志端口时返回空列表。 */
  async queryLogs(filter?: RunLogFilter): Promise<readonly RunLogEvent[]> {
    return (await this.options.runLogger?.query(filter)) ?? [];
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

  /** 读取当前个体身份、三套时间与人格只读快照。 */
  async getIndividual() {
    if (!this.options.individualService) {
      throw new Error("Kotana 主程序没有启用个体核心服务。");
    }
    return this.options.individualService.getSnapshot();
  }

  /** 查询后天人格变更与回滚审计记录。 */
  async listPersonalityAudits(options?: { readonly limit?: number; readonly since?: string }) {
    if (!this.options.individualService) {
      return [];
    }
    return this.options.individualService.listPersonalityAudits(options);
  }
}



