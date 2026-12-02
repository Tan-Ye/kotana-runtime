import path from "node:path";
import { AgentScanner } from "../adapters/agents/agent-scanner.js";
import { FileAgentRoleStore } from "../adapters/agents/file-agent-role-store.js";
import { TaskAnalyzer } from "../adapters/analysis/task-analyzer.js";
import { SoftwareScanner } from "../adapters/software/software-scanner.js";
import { DshHeadlessExecutor } from "../adapters/execution/dsh-headless-executor.js";
import { AgentCliExecutor } from "../adapters/execution/agent-cli-executor.js";
import { CollectorProcess } from "../adapters/activity/collector-process.js";
import { ButlerInsight } from "../adapters/insight/butler-insight.js";
import type { ActivityCollector } from "../ports/activity-collector.js";
import type { InsightSource } from "../ports/insight-source.js";
import { FileRunLogger } from "../adapters/logging/file-run-logger.js";
import { FileRuntimeStateStore } from "../adapters/persistence/file-runtime-state-store.js";
import { FileSessionStore } from "../adapters/persistence/file-session-store.js";
import { DeepSeekProvider } from "../adapters/providers/deepseek-provider.js";
import { OpenAICompatibleProvider } from "../adapters/providers/openai-compatible-provider.js";
import { FakeProvider } from "../adapters/providers/fake-provider.js";
import { ModeTaskService } from "../application/mode-task-service.js";
import {
  LocalPromptAssembler,
  type PromptAssembler,
} from "../application/prompt-assembler.js";
import { RuntimeCommandService } from "../application/runtime-command-service.js";
import { RuntimeFacade } from "../application/runtime-facade.js";
import { RuntimeService } from "../application/runtime-service.js";
import { StewardService } from "../application/steward-service.js";
import { SessionService } from "../application/session-service.js";
import {
  EmbeddingMemoryRanker,
  FileMemoryStore,
  FileWriteQueue,
  MemoryRetriever,
  MemoryService,
  SiliconFlowEmbeddingProvider,
  TopicMemoryRanker,
  loadEmbeddingConfig,
  type EmbeddingConfig,
  type MemoryRanker,
  type MemoryStore,
} from "persistent-memory";
import type { Provider } from "../ports/provider.js";
import type { AgentExecutor } from "../ports/agent-executor.js";
import type { AgentRoleStore } from "../ports/agent-role-store.js";
import type { ProviderConfig } from "../ports/provider-config.js";
import type { RunLogger } from "../ports/run-logger.js";
import type { RuntimeStateStore } from "../ports/runtime-state-store.js";
import type { SessionStore } from "../ports/session-store.js";
import { loadRuntimeConfig, type RuntimeConfig } from "./config.js";
import { loadProviderConfig, validateProviderConfig } from "./provider-config.js";
import { loadProviderSettings } from "./settings.js";

/** Runtime 组装入口的可选依赖。 */
export interface CreateRuntimeOptions {
  /** 显式运行时配置；未提供时从环境变量解析。 */
  readonly config?: RuntimeConfig;
  /** Provider 实现；未提供时按 Provider 配置创建内置适配器。 */
  readonly provider?: Provider;
  /** Provider 通用配置；未提供时从环境变量解析。 */
  readonly providerConfig?: ProviderConfig;
  /** 会话存储；未提供时使用本地 JSON 文件存储。 */
  readonly sessionStore?: SessionStore;
  /** 运行状态存储；未提供时使用本地 JSON 文件存储。 */
  readonly runtimeStateStore?: RuntimeStateStore;
  /** 记忆存储；未提供时使用本地 JSON 文件存储。 */
  readonly memoryStore?: MemoryStore;
  /** 记忆相关度排序器；未提供时按嵌入配置决定，默认使用主题词重叠实现。 */
  readonly memoryRanker?: MemoryRanker;
  /** 记忆检索服务；未提供时按 memoryStore 与 memoryRanker 组装。 */
  readonly memoryRetriever?: MemoryRetriever;
  /** 嵌入检索配置；未提供时从环境变量解析。 */
  readonly embeddingConfig?: EmbeddingConfig;
  /** 运行日志；未提供时使用本地 JSONL 文件日志。 */
  readonly runLogger?: RunLogger;
  /** 提示装配器；未提供时使用本地默认实现。 */
  readonly promptAssembler?: PromptAssembler;
  /** 执行代理（下属）实现；未提供时使用 dsh headless。 */
  readonly agentExecutor?: AgentExecutor;
  /** 行为采集器控制；未提供时使用进程级命令控制 BehaviorCollector。 */
  readonly activityCollector?: ActivityCollector;
  /** 行为分析（日报/区间）；未提供时加载 butler 的分析函数。 */
  readonly insightSource?: InsightSource;
  /** 本机 agent 检测器；未提供时使用 workspace 工具 agent-scanner。 */
  readonly agentScanner?: AgentScanner;
  /** agent 岗位存储；未提供时使用本地 JSON 文件存储。 */
  readonly agentRoleStore?: AgentRoleStore;
  /** 派活文字分析器；未提供时使用 workspace 工具 task-analyzer。 */
  readonly taskAnalyzer?: TaskAnalyzer;
  /** 本机可调用软件检测器；未提供时使用 workspace 工具 software-scanner。 */
  readonly softwareScanner?: SoftwareScanner;
  /** 派活时下属的工作目录；未提供时使用当前进程目录。 */
  readonly stewardWorkDir?: string;
  /** 注入统一的当前时间函数。 */
  readonly now?: () => string;
}

/** 已完成依赖组装的 Runtime 组件。 */
export interface RuntimeComponents {
  /** 实际生效的运行时配置。 */
  readonly config: RuntimeConfig;
  /** 当前 Provider。 */
  readonly provider: Provider;
  /** 当前生效的 Provider 配置。 */
  readonly providerConfig: ProviderConfig;
  /** 会话存储。 */
  readonly sessionStore: SessionStore;
  /** 会话应用服务。 */
  readonly sessionService: SessionService;
  /** 运行状态存储。 */
  readonly runtimeStateStore: RuntimeStateStore;
  /** 原始记忆存储。 */
  readonly memoryStore: MemoryStore;
  /** 记忆应用服务。 */
  readonly memoryService: MemoryService;
  /** 记忆相关度排序器。 */
  readonly memoryRanker: MemoryRanker;
  /** 记忆检索服务。 */
  readonly memoryRetriever: MemoryRetriever;
  /** 生效的嵌入检索配置；未启用嵌入时为 undefined。 */
  readonly embeddingConfig: EmbeddingConfig | undefined;
  /** 运行日志。 */
  readonly runLogger: RunLogger;
  /** Mode / Task 应用服务。 */
  readonly modeTaskService: ModeTaskService;
  /** 命令执行应用服务。 */
  readonly runtimeCommandService: RuntimeCommandService;
  /** Runtime 主应用服务。 */
  readonly runtimeService: RuntimeService;
  /** 管家编排服务：装工单、派活、验收、生成汇报话术。 */
  readonly stewardService: StewardService;
  /** 行为采集器控制（启动/暂停/继续/停止）。 */
  readonly activityCollector: ActivityCollector;
  /** 行为分析（butler 的日报与区间回放）。 */
  readonly insightSource: InsightSource;
  /** 本机 agent 检测器。 */
  readonly agentScanner: AgentScanner;
  /** agent 岗位存储。 */
  readonly agentRoleStore: AgentRoleStore;
  /** 派活文字分析器。 */
  readonly taskAnalyzer: TaskAnalyzer;
  /** 本机可调用软件检测器。 */
  readonly softwareScanner: SoftwareScanner;
  /** Runtime 对外稳定门面，供 SDK 和 UI 复用。 */
  readonly facade: RuntimeFacade;
}

/**
 * 创建本地 Runtime 的完整依赖图。
 *
 * 该函数只负责组装，不启动网络、不执行模型调用，也不执行命令。
 * Provider 配置可以从环境变量读取，但不会写入本地运行数据。
 * 具体 Provider、审批器和存储都可以通过 options 替换。
 */
export function createRuntime(
  options: CreateRuntimeOptions = {},
): RuntimeComponents {
  const config = options.config ?? loadRuntimeConfig();
  const now = options.now;
  // 默认文件适配器共享一个写入队列，避免同一 Runtime 内并发写文件。
  const fileWriteQueue = new FileWriteQueue();
  const runtimeStateStore =
    options.runtimeStateStore ??
    new FileRuntimeStateStore({
      dataDir: config.dataDir,
      writeQueue: fileWriteQueue,
    });
  const sessionStore =
    options.sessionStore ??
    new FileSessionStore({
      dataDir: config.dataDir,
      writeQueue: fileWriteQueue,
    });
  const sessionService = new SessionService({
    sessionStore,
    ...(now ? { now } : {}),
  });
  const memoryStore =
    options.memoryStore ??
    new FileMemoryStore({
      dataDir: config.dataDir,
      writeQueue: fileWriteQueue,
    });
  const memoryService = new MemoryService({
    memoryStore,
    ...(now ? { now } : {}),
  });
  const embeddingConfig = options.embeddingConfig ?? loadEmbeddingConfig();
  const memoryRanker =
    options.memoryRanker ?? createMemoryRanker(embeddingConfig);
  const memoryRetriever =
    options.memoryRetriever ??
    new MemoryRetriever({
      memoryStore,
      ranker: memoryRanker,
    });
  const runLogger =
    options.runLogger ??
    new FileRunLogger({
      dataDir: config.dataDir,
      writeQueue: fileWriteQueue,
    });
  const modeTaskService = new ModeTaskService({
    stateStore: runtimeStateStore,
    ...(now ? { now } : {}),
  });
  const runtimeCommandService = new RuntimeCommandService({
    modeTaskService,
    memoryService,
    runLogger,
    ...(now ? { now } : {}),
  });
  // 无论配置来自环境变量还是设置面板，都在 Runtime 边界统一校验并复制。
  // 设置文件只提供非敏感字段；认证密钥仍从环境变量读取，不落盘。
  const providerConfig = validateProviderConfig(
    options.providerConfig ??
      loadProviderConfig({ file: loadProviderSettings(config.dataDir) }),
  );
  const provider = options.provider ?? createConfiguredProvider(providerConfig);
  const runtimeService = new RuntimeService({
    sessionStore,
    sessionService,
    provider,
    runLogger,
    runtimeStateReader: modeTaskService,
    runtimeCommandService,
    memoryStore,
    memoryRanker,
    memoryRetriever,
    promptAssembler: options.promptAssembler ?? new LocalPromptAssembler(),
    ...(now ? { now } : {}),
  });
  const agentExecutor = options.agentExecutor ?? new DshHeadlessExecutor();
  // 采集与分析都是「用到才动」的组件：这里只组装，不启动进程、不读数据库。
  // 两者都是独立外部工具，路径按 `<dataDir>/tools/…` 约定解析，不猜兄弟仓库。
  // 采集器实例目录必须由同一处算出后同时交给控制端和分析端，否则可能出现
  // 「Kotana 控制 A 实例、butler 分析 B 实例」。
  const collectorDataDir = resolveCollectorDataDir(config.dataDir);
  const activityCollector =
    options.activityCollector ??
    new CollectorProcess({ dataDir: config.dataDir, collectorDataDir });
  const insightSource =
    options.insightSource ?? new ButlerInsight({ dataDir: config.dataDir, collectorDataDir });
  // agent 检测、岗位存储与文字分析都只在 CLI 命令触发时工作，不参与派活。
  const agentScanner = options.agentScanner ?? new AgentScanner();
  const agentRoleStore =
    options.agentRoleStore ??
    new FileAgentRoleStore({ dataDir: config.dataDir, writeQueue: fileWriteQueue });
  const taskAnalyzer = options.taskAnalyzer ?? new TaskAnalyzer();
  // 软件清单独立于 agent 清单：前者回答“派出去的活能用什么工具”，
  // 后者回答“活派给谁”。两者都只在 CLI 命令触发时工作。
  const softwareScanner = options.softwareScanner ?? new SoftwareScanner();
  // 管家只负责派活和验收；工作目录显式给出，避免下属跑到别的地方。
  // dsh 用自己的流式执行器；Claude Code、Antigravity 走 agent-scanner 的真实调用。
  const agentCliExecutor = new AgentCliExecutor({ invoker: agentScanner });
  const stewardService = new StewardService({
    executor: agentExecutor,
    ...(options.agentExecutor === undefined
      ? { executors: { claude: agentCliExecutor, antigravity: agentCliExecutor } }
      : {}),
    cwd: options.stewardWorkDir ?? process.cwd(),
    ...(now ? { now } : {}),
  });
  const facade = new RuntimeFacade({
    runtimeService,
    sessionService,
    memoryService,
    memoryRanker,
    memoryRetriever,
    modeTaskService,
    runtimeCommandService,
    runLogger,
    providerConfig,
    stewardService,
  });

  return {
    config,
    provider,
    providerConfig,
    sessionStore,
    sessionService,
    runtimeStateStore,
    memoryStore,
    memoryService,
    memoryRanker,
    memoryRetriever,
    embeddingConfig,
    runLogger,
    modeTaskService,
    runtimeCommandService,
    runtimeService,
    stewardService,
    activityCollector,
    insightSource,
    agentScanner,
    agentRoleStore,
    taskAnalyzer,
    softwareScanner,
    facade,
  };
}

/**
 * 解析采集器实例数据目录。
 *
 * 控制端和分析端必须指向同一个实例：显式环境变量优先，
 * 否则使用部署约定 `<dataDir>/tools/collector/data-v2`。
 */
function resolveCollectorDataDir(dataDir: string): string {
  const explicit = process.env.KOTANA_COLLECTOR_DATA_DIR?.trim();
  return explicit ? path.resolve(explicit) : path.join(dataDir, "tools", "collector", "data-v2");
}

/**
 * 创建默认记忆排序器。
 *
 * 配置了嵌入检索就用语义排序，否则退回本地主题词排序；
 * 两者都实现 MemoryRanker，上层与界面无感知。
 */
function createMemoryRanker(
  config: EmbeddingConfig | undefined,
): MemoryRanker {
  if (!config) {
    return new TopicMemoryRanker();
  }

  return new EmbeddingMemoryRanker({
    embedding: new SiliconFlowEmbeddingProvider({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
    }),
  });
}

/** 根据通用 Provider 配置创建当前阶段已注册的内置 Provider。 */
function createConfiguredProvider(config: ProviderConfig): Provider {
  if (config.provider === "fake") {
    return new FakeProvider({
      name: config.provider,
    });
  }

  if (config.provider === "deepseek") {
    return new DeepSeekProvider({ config });
  }

  if (config.provider === "openai") {
    return new OpenAICompatibleProvider({ config });
  }

  throw new Error(`未注册 Provider 适配器：${config.provider}`);
}
