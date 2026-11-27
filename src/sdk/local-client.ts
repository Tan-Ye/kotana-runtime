import { createRuntime, type CreateRuntimeOptions, type RuntimeComponents } from "../runtime/create-runtime.js";
import { validateProviderConfig } from "../runtime/provider-config.js";
import type { ProviderConfig } from "../ports/provider-config.js";
import { LocalKotanaTransport, createRuntimeFacade } from "./local-transport.js";
import { KotanaClient } from "./client.js";
import type { ProviderSettingsInput } from "./types.js";

/** 本地 SDK 客户端，支持从设置面板重新注入 Provider 配置。 */
export class LocalKotanaClient extends KotanaClient {
  /** 创建本地 Runtime 时使用的原始选项。 */
  private readonly runtimeOptions: CreateRuntimeOptions;
  /** 当前本地 Runtime 组件。 */
  private runtime: RuntimeComponents;
  /** 可替换门面的本地传输。 */
  private readonly localTransport: LocalKotanaTransport;

  /** 创建本地 SDK 客户端。 */
  constructor(options: CreateRuntimeOptions = {}) {
    const runtime = createRuntime(options);
    const localTransport = new LocalKotanaTransport(createRuntimeFacade(runtime));
    super(localTransport);
    this.runtimeOptions = options;
    this.runtime = runtime;
    this.localTransport = localTransport;
  }

  /**
   * 更新 Provider 配置并重建内存中的 Runtime 依赖图。
   * 数据目录、会话、记忆和日志保持不变，API Key 不写入文件。
   */
  override async updateProviderConfig(input: ProviderSettingsInput) {
    const current = this.runtime.providerConfig;
    const providerConfig = validateProviderConfig({
      ...current,
      ...input,
    });
    // 旧依赖图会被整个替换，先断开它的 MCP 子进程，避免遗留孤儿连接。
    await this.runtime.mcpService.stop().catch(() => undefined);
    const nextRuntime = createRuntime({
      ...this.runtimeOptions,
      providerConfig,
    });

    this.runtime = nextRuntime;
    this.localTransport.replaceFacade(createRuntimeFacade(nextRuntime));
    // 新依赖图的 MCP 连接异步拉起，不阻塞设置面板返回。
    void nextRuntime.mcpService.start();
    return this.localTransport.getProviderConfig();
  }

  /** 返回当前本地 Runtime 组件，仅供本地宿主做诊断，不建议 UI 依赖。 */
  getRuntimeComponents(): RuntimeComponents {
    return this.runtime;
  }
}

/** 创建默认使用本地文件存储的 SDK 客户端。 */
export function createLocalKotanaClient(
  options: CreateRuntimeOptions = {},
): LocalKotanaClient {
  return new LocalKotanaClient(options);
}

/** 允许设置面板只提交部分字段，同时保留未修改的当前配置。 */
export function mergeProviderSettings(
  current: ProviderConfig,
  input: ProviderSettingsInput,
): ProviderConfig {
  return validateProviderConfig({ ...current, ...input });
}
