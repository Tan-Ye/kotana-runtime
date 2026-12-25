import type {
  Provider,
  ProviderRequest,
  ProviderResponse,
  ProviderStreamEvent,
} from "../../ports/provider.js";
import {
  normalizeUsageChannel,
  type RecordModelCallInput,
  type UsageService,
} from "usage-metering";

/** 计量 Provider 的依赖。 */
export interface MeteredProviderOptions {
  /** 真正执行模型调用的 Provider。 */
  readonly provider: Provider;
  /** 只暴露记录方法的用量服务，便于测试注入。 */
  readonly recorder: Pick<UsageService, "recordModelCall">;
  /** 默认模型名；请求元数据可用 `model` 覆盖。 */
  readonly model?: string;
  /** 计量本身失败时的观测出口；不能影响已经完成的模型调用。 */
  readonly onError?: (error: unknown) => void;
}

/**
 * 给任意 Provider 套上用量记录。
 *
 * 只读取 Provider 请求元数据里的 `channel`、`sessionId`、`purpose` 与
 * `model`，并记录实际耗时；usage 完全来自 Provider 响应，缺失时由
 * usage-metering 标记为 unknown。
 */
export class MeteredProvider implements Provider {
  /** 与内层 Provider 保持同名，避免上层路由判断漂移。 */
  readonly name: string;

  /** 可选的流式能力与内层 Provider 保持一致。 */
  readonly stream?: (request: ProviderRequest) => AsyncIterable<ProviderStreamEvent>;

  private readonly provider: Provider;
  private readonly recorder: Pick<UsageService, "recordModelCall">;
  private readonly model: string;
  private readonly onError: (error: unknown) => void;

  /** 创建计量 Provider。 */
  constructor(options: MeteredProviderOptions) {
    this.provider = options.provider;
    this.recorder = options.recorder;
    this.name = options.provider.name;
    this.model = options.model?.trim() || options.provider.name;
    this.onError = options.onError ?? (() => undefined);

    if (options.provider.stream !== undefined) {
      this.stream = (request) => this.streamWithUsage(request);
    }
  }

  /** 执行非流式调用并记录实际 usage 与耗时。 */
  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    const startedAt = Date.now();

    try {
      const response = await this.provider.complete(request);
      await this.record(request, startedAt, response);
      return response;
    } catch (error) {
      await this.recordFailure(request, startedAt, error);
      throw error;
    }
  }

  /** 流式调用在 completed 事件到达后记录。 */
  private async *streamWithUsage(
    request: ProviderRequest,
  ): AsyncIterable<ProviderStreamEvent> {
    const startedAt = Date.now();
    let recorded = false;

    try {
      for await (const event of this.provider.stream!(request)) {
        if (event.type === "completed") {
          recorded = true;
          await this.record(request, startedAt, event.response);
        }
        yield event;
      }

      if (!recorded) {
        recorded = true;
        await this.recordFailure(
          request,
          startedAt,
          new Error("Provider 流式响应缺少 completed 事件"),
        );
      }
    } catch (error) {
      if (!recorded) {
        recorded = true;
        await this.recordFailure(request, startedAt, error);
      }
      throw error;
    } finally {
      // 调用方提前关闭迭代器时没有 completed；保留一条 unknown 记录。
      if (!recorded) {
        await this.recordFailure(
          request,
          startedAt,
          new Error("流式响应在完成前被关闭"),
        );
      }
    }
  }

  /** 记录成功响应；计量失败只走诊断出口。 */
  private async record(
    request: ProviderRequest,
    startedAt: number,
    response: ProviderResponse,
  ): Promise<void> {
    await this.recordSafely({
      ...this.baseInput(request, startedAt),
      ...(response.usage === undefined
        ? {}
        : {
            usage: {
              ...(response.usage.inputTokens === undefined
                ? {}
                : { inputTokens: response.usage.inputTokens }),
              ...(response.usage.outputTokens === undefined
                ? {}
                : { outputTokens: response.usage.outputTokens }),
              ...(response.usage.totalTokens === undefined
                ? {}
                : { totalTokens: response.usage.totalTokens }),
            },
          }),
    });
  }

  /** 记录失败调用；usage 留空，由领域层标记 unknown。 */
  private async recordFailure(
    request: ProviderRequest,
    startedAt: number,
    error: unknown,
  ): Promise<void> {
    await this.recordSafely({
      ...this.baseInput(request, startedAt),
      error: error instanceof Error ? error.message : String(error),
    });
  }

  /** 从请求元数据提取渠道、会话、用途与模型名。 */
  private baseInput(
    request: ProviderRequest,
    startedAt: number,
  ): Omit<RecordModelCallInput, "usage"> {
    const metadata = request.metadata;
    return {
      provider: this.provider.name,
      model: readMetadataText(metadata, "model") ?? this.model,
      channel: normalizeUsageChannel(readMetadataText(metadata, "channel")),
      ...(readMetadataText(metadata, "sessionId") === undefined
        ? {}
        : { sessionId: readMetadataText(metadata, "sessionId") as string }),
      ...(readMetadataText(metadata, "purpose") === undefined
        ? {}
        : { purpose: readMetadataText(metadata, "purpose") as string }),
      durationMs: Date.now() - startedAt,
      at: new Date().toISOString(),
    };
  }

  /** 计量故障不能改变模型调用的成败。 */
  private async recordSafely(input: RecordModelCallInput): Promise<void> {
    try {
      await this.recorder.recordModelCall(input);
    } catch (error) {
      this.onError(error);
    }
  }
}

/** 从请求元数据读取非空字符串。 */
function readMetadataText(
  metadata: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}
