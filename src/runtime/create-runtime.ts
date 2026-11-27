import { LocalCommandApprover } from "../adapters/approvals/local-command-approver.js";
import { DshHeadlessExecutor } from "../adapters/execution/dsh-headless-executor.js";
import { FileRunLogger } from "../adapters/logging/file-run-logger.js";
import { FileMcpConfigStore } from "../adapters/mcp/file-mcp-config-store.js";
import { createMcpClient } from "../adapters/mcp/create-mcp-client.js";
import { FileWriteQueue } from "../adapters/persistence/file-write-queue.js";
import { FileRuntimeStateStore } from "../adapters/persistence/file-runtime-state-store.js";
import { FileMemoryStore } from "../adapters/persistence/file-memory-store.js";
import { FileSessionStore } from "../adapters/persistence/file-session-store.js";
import { FileSkillStore } from "../adapters/persistence/file-skill-store.js";
import { DeepSeekProvider } from "../adapters/providers/deepseek-provider.js";
import { OpenAICompatibleProvider } from "../adapters/providers/openai-compatible-provider.js";
import { FakeProvider } from "../adapters/providers/fake-provider.js";
import { InMemorySkillRegistry } from "../adapters/skills/in-memory-skill-registry.js";
import { InMemoryToolDispatcher } from "../adapters/skills/in-memory-tool-dispatcher.js";
import { DshPetCompanion } from "../adapters/pet/dsh-pet-companion.js";
import { PetCompanionService } from "../application/pet-companion-service.js";
import { PetChatterService } from "../application/pet-chatter-service.js";
import { DEFAULT_PERSONA } from "../domain/persona.js";
import { createMessage } from "../domain/message.js";
import { MemoryService } from "../application/memory-service.js";
import { McpService } from "../application/mcp-service.js";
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
import { SkillService } from "../application/skill-service.js";
import { EmbeddingMemoryRanker } from "../application/embedding-memory-ranker.js";
import { TopicMemoryRanker } from "../application/topic-memory-ranker.js";
import { SiliconFlowEmbeddingProvider } from "../adapters/embeddings/siliconflow-embedding-provider.js";
import {
  loadEmbeddingConfig,
  type EmbeddingConfig,
} from "./embedding-config.js";
import type { MemoryRanker } from "../ports/memory-ranker.js";
import { DshPetUpdater } from "../adapters/pet/dsh-pet-updater.js";
import { DshPetSettingsStore } from "../adapters/pet/dsh-pet-settings.js";
import type { PetCompanion } from "../ports/pet-companion.js";
import type { PetUpdater } from "../ports/pet-updater.js";
import type { PetSettingsStore } from "../ports/pet-settings.js";
import { bundledPetVersion, loadPetCompanionConfig } from "./pet-companion-config.js";
import type { SkillStore } from "../ports/skill-store.js";
import type { McpConfigStore } from "../ports/mcp-config-store.js";
import type { McpClientFactory } from "../ports/mcp-client.js";
import type { MemoryStore } from "../ports/memory-store.js";
import type { Provider } from "../ports/provider.js";
import type { AgentExecutor } from "../ports/agent-executor.js";
import type { ProviderConfig } from "../ports/provider-config.js";
import type { RunLogger } from "../ports/run-logger.js";
import type {
  RuntimeCommandApprovalMode,
  RuntimeCommandApprover,
} from "../ports/runtime-command-approver.js";
import type { RuntimeStateStore } from "../ports/runtime-state-store.js";
import type { ToolDispatcher } from "../ports/tool-dispatcher.js";
import type { ToolPermission } from "../domain/tool-permission.js";
import type { SessionStore } from "../ports/session-store.js";
import type { SkillRegistry } from "../ports/skill-registry.js";
import { loadRuntimeConfig, type RuntimeConfig } from "./config.js";
import { loadProviderConfig, validateProviderConfig } from "./provider-config.js";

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
  /** 嵌入检索配置；未提供时从环境变量解析。 */
  readonly embeddingConfig?: EmbeddingConfig;
  /** 运行日志；未提供时使用本地 JSONL 文件日志。 */
  readonly runLogger?: RunLogger;
  /** 技能注册表；未提供时使用进程内注册表。 */
  readonly skillRegistry?: SkillRegistry;
  /** 技能持久化实现；未提供时使用本地文件技能存储。 */
  readonly skillStore?: SkillStore;
  /** MCP 服务器配置存储；未提供时使用 `<dataDir>/mcp/servers.json`。 */
  readonly mcpConfigStore?: McpConfigStore;
  /** MCP 客户端工厂；未提供时按传输类型创建设置好的 stdio / HTTP 客户端。 */
  readonly mcpClientFactory?: McpClientFactory;
  /** MCP 单次请求默认超时时间，单位为毫秒。 */
  readonly mcpToolTimeoutMs?: number;
  /** 桌宠伴侣实现；未提供时按 `<dataDir>/pet/companion.json` 创建 dsh-pet 适配器。 */
  readonly petCompanion?: PetCompanion;
  /** 桌宠更新器；未提供时从 GitHub Releases 拉取。 */
  readonly petUpdater?: PetUpdater;
  /** 桌宠配置读写；未提供时直接读写 `<dataDir>/pet/home/dsh-pet/main-config.jsonc`。 */
  readonly petSettingsStore?: PetSettingsStore;
  /** 提示装配器；未提供时使用本地默认实现。 */
  readonly promptAssembler?: PromptAssembler;
  /** 命令审批器；未提供时使用本地策略审批器。 */
  readonly commandApprover?: RuntimeCommandApprover;
  /** 执行代理（下属）实现；未提供时使用 dsh headless。 */
  readonly agentExecutor?: AgentExecutor;
  /** 派活时下属的工作目录；未提供时使用当前进程目录。 */
  readonly stewardWorkDir?: string;
  /** 工具调度器；未提供时基于 skillRegistry 创建进程内实现。 */
  readonly toolDispatcher?: ToolDispatcher;
  /** 覆盖配置中的本地命令审批策略。 */
  readonly commandApprovalMode?: RuntimeCommandApprovalMode;
  /** 注入统一的当前时间函数。 */
  readonly now?: () => string;
  /** 单次交互允许的最大工具调用轮次。 */
  readonly maxToolRounds?: number;
  /** 工具默认超时时间，单位为毫秒。 */
  readonly toolTimeoutMs?: number;
  /** Runtime 允许工具使用的能力权限。 */
  readonly allowedToolPermissions?: readonly ToolPermission[];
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
  /** 生效的嵌入检索配置；未启用嵌入时为 undefined。 */
  readonly embeddingConfig: EmbeddingConfig | undefined;
  /** 运行日志。 */
  readonly runLogger: RunLogger;
  /** 技能注册表。 */
  readonly skillRegistry: SkillRegistry;
  /** 技能持久化存储。 */
  readonly skillStore: SkillStore;
  /** 技能增删应用服务。 */
  readonly skillService: SkillService;
  /** MCP 配置存储。 */
  readonly mcpConfigStore: McpConfigStore;
  /** MCP 接入应用服务；连接过程由宿主异步触发。 */
  readonly mcpService: McpService;
  /** 桌宠伴侣。 */
  readonly petCompanion: PetCompanion;
  /** 桌宠更新器。 */
  readonly petUpdater: PetUpdater;
  /** 桌宠配置读写。 */
  readonly petSettingsStore: PetSettingsStore;
  /** 桌宠应用服务。 */
  readonly petCompanionService: PetCompanionService;
  /** 工具调度器。 */
  readonly toolDispatcher: ToolDispatcher;
  /** Mode / Task 应用服务。 */
  readonly modeTaskService: ModeTaskService;
  /** 命令审批和执行应用服务。 */
  readonly runtimeCommandService: RuntimeCommandService;
  /** Runtime 主应用服务。 */
  readonly runtimeService: RuntimeService;
  /** 管家编排服务：装工单、派活、验收、生成汇报话术。 */
  readonly stewardService: StewardService;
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
  const runLogger =
    options.runLogger ??
    new FileRunLogger({
      dataDir: config.dataDir,
      writeQueue: fileWriteQueue,
    });
  const skillRegistry = options.skillRegistry ?? new InMemorySkillRegistry();
  const skillStore =
    options.skillStore ??
    new FileSkillStore({ dataDir: config.dataDir, writeQueue: fileWriteQueue });
  const skillService = new SkillService({
    store: skillStore,
    registry: skillRegistry,
  });
  // 只有注册表由本函数创建时才从磁盘装载技能；
  // 调用方显式传入注册表时，视为它自己负责装配内容。
  if (!options.skillRegistry) {
    skillService.initialize();
  }
  const petCompanion = options.petCompanion ?? createPetCompanion(config);
  // 随包分发的桌宠版本号从目录名里解析，更新器用它显示「当前版本」。
  const petBundledVersion = bundledPetVersion(process.env.KOTANA_PET_BUNDLED_EXE);
  // 访问 GitHub 慢或被拦时，可以用镜像的 releases 接口替换。
  const petReleaseApi = process.env.KOTANA_PET_UPDATE_API?.trim();
  const petUpdater =
    options.petUpdater ??
    new DshPetUpdater({
      dataDir: config.dataDir,
      ...(petBundledVersion === undefined ? {} : { bundledVersion: petBundledVersion }),
      ...(petReleaseApi ? { releaseApi: petReleaseApi } : {}),
    });
  const petCompanionService = new PetCompanionService({
    companion: petCompanion,
    updater: petUpdater,
  });
  // 设置面板直接改它的用户配置；exePath 用来从随包的 app.asar 里取默认值。
  const petConfig = loadPetCompanionConfig({ dataDir: config.dataDir });
  const petSettingsStore =
    options.petSettingsStore ??
    new DshPetSettingsStore({
      dataDir: config.dataDir,
      ...(petConfig.exePath === undefined ? {} : { exePath: petConfig.exePath }),
    });
  const toolDispatcher =
    options.toolDispatcher ??
    new InMemoryToolDispatcher(skillRegistry, {
      ...(options.toolTimeoutMs === undefined
        ? {}
        : { timeoutMs: options.toolTimeoutMs }),
      ...(options.allowedToolPermissions === undefined
        ? {}
        : { allowedPermissions: options.allowedToolPermissions }),
    });
  const modeTaskService = new ModeTaskService({
    stateStore: runtimeStateStore,
    ...(now ? { now } : {}),
  });
  const mcpConfigStore =
    options.mcpConfigStore ??
    new FileMcpConfigStore({
      dataDir: config.dataDir,
      writeQueue: fileWriteQueue,
    });
  // MCP 连接在宿主启动后异步触发，这里只负责组装，不发起任何网络或子进程。
  const mcpService = new McpService({
    store: mcpConfigStore,
    registry: skillRegistry,
    createClient: options.mcpClientFactory ?? createMcpClient,
    runLogger,
    ...(options.mcpToolTimeoutMs === undefined
      ? {}
      : { toolTimeoutMs: options.mcpToolTimeoutMs }),
  });
  const commandApprover =
    options.commandApprover ??
    new LocalCommandApprover({
      mode: options.commandApprovalMode ?? config.commandApprovalMode,
    });
  const runtimeCommandService = new RuntimeCommandService({
    modeTaskService,
    memoryService,
    approver: commandApprover,
    runLogger,
    ...(now ? { now } : {}),
  });
  // 无论配置来自环境变量还是设置面板，都在 Runtime 边界统一校验并复制。
  const providerConfig = validateProviderConfig(
    options.providerConfig ?? loadProviderConfig(),
  );
  const provider = options.provider ?? createConfiguredProvider(providerConfig);
  // 碎碎念由 Kotana 调度：大多数时候用本地台词，偶尔让模型按人格现编一句。
  const petChatterService = createPetChatterService(provider, petCompanionService);
  const runtimeService = new RuntimeService({
    sessionStore,
    sessionService,
    provider,
    skillRegistry,
    toolDispatcher,
    runLogger,
    runtimeStateReader: modeTaskService,
    runtimeCommandService,
    memoryStore,
    memoryRanker,
    promptAssembler: options.promptAssembler ?? new LocalPromptAssembler(),
    ...(now ? { now } : {}),
    ...(options.maxToolRounds === undefined
      ? {}
      : { maxToolRounds: options.maxToolRounds }),
  });
  const agentExecutor = options.agentExecutor ?? new DshHeadlessExecutor();
  // 管家只负责派活和验收；工作目录显式给出，避免下属跑到别的地方。
  const stewardService = new StewardService({
    executor: agentExecutor,
    cwd: options.stewardWorkDir ?? process.cwd(),
    ...(now ? { now } : {}),
  });
  const facade = new RuntimeFacade({
    runtimeService,
    sessionService,
    memoryService,
    memoryRanker,
    modeTaskService,
    runtimeCommandService,
    skillRegistry,
    skillService,
    mcpService,
    petCompanionService,
    petSettingsStore,
    ...(petChatterService === undefined ? {} : { petChatterService }),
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
    embeddingConfig,
    runLogger,
    skillRegistry,
    skillStore,
    skillService,
    mcpConfigStore,
    mcpService,
    petCompanion,
    petUpdater,
    petCompanionService,
    petSettingsStore,
    toolDispatcher,
    modeTaskService,
    runtimeCommandService,
    runtimeService,
    stewardService,
    facade,
  };
}

/**
 * 创建桌宠伴侣。
 *
 * 没有配置 exe 路径时适配器处于「未配置」状态：状态接口仍然是可用的，
 * 只是 start() 会给出明确原因，而不是悄悄失败。
 *
 * 桌宠的配置、日志与 Chromium profile 都放在同一个 `config.dataDir` 下
 * （`pet/home` 与 `pet/appdata`），所以它跟会话、记忆一样受 `KOTANA_DATA_DIR` 控制。
 */
function createPetCompanion(config: RuntimeConfig): PetCompanion {
  const petConfig = loadPetCompanionConfig({ dataDir: config.dataDir });

  return new DshPetCompanion({
    ...(petConfig.exePath === undefined ? {} : { exePath: petConfig.exePath }),
    port: petConfig.port,
    petId: petConfig.petId,
    dataDir: config.dataDir,
  });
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

/**
 * 创建桌宠碎碎念调度。
 *
 * 可用环境变量：KOTANA_PET_CHATTER=off 关闭；KOTANA_PET_CHATTER_MIN_MS /
 * KOTANA_PET_CHATTER_MAX_MS 调整间隔；KOTANA_PET_CHATTER_EVERY 调整多久用一次模型。
 */
function createPetChatterService(
  provider: Provider,
  petCompanionService: PetCompanionService,
): PetChatterService | undefined {
  const flag = process.env.KOTANA_PET_CHATTER?.trim().toLowerCase();
  if (flag === "off" || flag === "0" || flag === "false") {
    return undefined;
  }

  const minDelayMs = readPositiveInt(process.env.KOTANA_PET_CHATTER_MIN_MS);
  const maxDelayMs = readPositiveInt(process.env.KOTANA_PET_CHATTER_MAX_MS);
  const modelEvery = readPositiveInt(process.env.KOTANA_PET_CHATTER_EVERY);

  return new PetChatterService({
    say: (text) => petCompanionService.say(text),
    isRunning: async () => (await petCompanionService.status()).running,
    generate: () => generateChatterLine(provider),
    ...(minDelayMs === undefined ? {} : { minDelayMs }),
    ...(maxDelayMs === undefined ? {} : { maxDelayMs }),
    ...(modelEvery === undefined ? {} : { modelEvery }),
  });
}

/** 让模型按当前人格说一句自言自语；失败时返回 null，交给本地台词池兜底。 */
async function generateChatterLine(provider: Provider): Promise<string | null> {
  const response = await provider.complete({
    system: [
      `你是「${DEFAULT_PERSONA.name}」：${DEFAULT_PERSONA.summary}`,
      DEFAULT_PERSONA.description,
      "现在只说一句自言自语：不超过 20 个字，不用引号，不提问，不提“用户”，不解释。",
    ].join("\n"),
    messages: [
      createMessage({
        role: "user",
        content: "你脑子里冒出一句话，说出来。",
      }),
    ],
    temperature: 1,
    maxTokens: 64,
  });

  const text = response.content.replace(/\s+/g, " ").trim();
  return text.length > 0 ? text.slice(0, 24) : null;
}

/** 读取正整数环境变量；空值或非法值返回 undefined。 */
function readPositiveInt(value: string | undefined): number | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
