import type {
  BudgetConfig,
  BudgetService,
  UpdateBudgetConfigInput,
  UsageService,
} from "usage-metering";
import { normalizeUsageChannel, type RecordModelCallInput } from "usage-metering";
import { DeepSeekProviderError } from "../adapters/providers/deepseek-provider.js";
import {
  CognitionGatewayError,
  MODEL_ROLES,
  MODEL_ROLE_LABELS,
  estimateRequestInputTokens,
  estimateRequestOutputTokens,
  isModelRole,
  isPaidCognitionLevel,
  resolveCognitionProfile,
  type CognitionLevel,
  type CognitionProfile,
  type LocalCognitionLevel,
  type ModelRole,
} from "../domain/cognition.js";
import type {
  CognitionAccessCheck,
  CognitionGateway,
  CognitionGatewayStatus,
  CognitionNetworkErrorView,
  CognitionRoutingView,
  UpdateCognitionRoutingInput,
} from "../ports/cognition-gateway.js";
import type {
  Provider,
  ProviderRequest,
  ProviderResponse,
  ProviderStreamEvent,
} from "../ports/provider.js";

/** 危险键名，禁止写入角色路由映射。 */
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** 认知网关服务构造选项。 */
export interface CognitionGatewayServiceOptions {
  /** 默认主 Provider。 */
  readonly provider: Provider;
  /** 可选的角色专用 Provider 映射（为未来多厂商解耦预留）。 */
  readonly roleProviders?: Partial<Record<ModelRole, Provider>>;
  /** 默认主模型名。 */
  readonly defaultModel?: string;
  /** 显式配置的角色模型覆写（不含从主模型回退的条目）。 */
  readonly configuredRoles?: Partial<Record<ModelRole, string>>;
  /** 持久化角色模型覆写的回调（写入 config.json，不含任何密钥）。 */
  readonly saveRouting?: (
    roles: Partial<Record<ModelRole, { readonly model?: string }>>,
  ) => Promise<void>;
  /** 月度预算与原子预留服务。 */
  readonly budgetService: BudgetService;
  /** 用量明细记录器（与原有 usage-YYYY-MM-DD.jsonl 共享）。 */
  readonly usageRecorder: Pick<UsageService, "recordModelCall">;
  /** 只读全局暂停态查询；暂停后新增后台自主 API 调用 = 0。 */
  readonly isPaused?: () => boolean;
  /** 可注入时间函数。 */
  readonly now?: () => string;
  /** 诊断错误出口；不改变业务调用的成败语义。 */
  readonly onError?: (error: unknown) => void;
}

/**
 * 认知分级与预算网关应用服务。
 *
 * 统一拦截全部付费模型请求（non-stream 与 stream）：
 * 1. L0/L1 纯本地执行不经网络，也不受暂停/预算限制；
 * 2. 全局暂停时立即拒绝 `autonomous=true` 的付费调用；
 * 3. 请求前 100% 原子预留额度，并发防超支，达硬上限或预计超 100% 直接拒绝；
 * 4. 成功后按真实 usage 结算并写计量明细；失败/缺 usage/流提前关闭按保守金额保留；
 * 5. 断网或超时记录诊断并抛出可读错误，不导致进程崩溃或伪造回复。
 */
export class CognitionGatewayService implements CognitionGateway {
  readonly name: string;
  readonly stream?: (request: ProviderRequest) => AsyncIterable<ProviderStreamEvent>;

  private readonly provider: Provider;
  private readonly roleProviders: Partial<Record<ModelRole, Provider>>;
  private readonly defaultModel: string | undefined;
  private readonly configuredRoles: Partial<Record<ModelRole, string>>;
  private readonly saveRouting:
    | ((roles: Partial<Record<ModelRole, { readonly model?: string }>>) => Promise<void>)
    | undefined;
  private readonly budgetService: BudgetService;
  private readonly usageRecorder: Pick<UsageService, "recordModelCall">;
  private readonly isPaused: () => boolean;
  private readonly now: () => string;
  private readonly onError: (error: unknown) => void;

  private readonly counters: Record<CognitionLevel, number> = {
    L0: 0,
    L1: 0,
    L2: 0,
    L3: 0,
    L4: 0,
  };
  private blockedByBudgetCount = 0;
  private blockedByPauseCount = 0;
  private lastNetworkError: CognitionNetworkErrorView | null = null;

  constructor(options: CognitionGatewayServiceOptions) {
    this.provider = options.provider;
    this.name = options.provider.name;
    this.roleProviders = { ...(options.roleProviders ?? {}) };
    this.defaultModel = options.defaultModel?.trim() || undefined;
    this.configuredRoles = normalizeRoleMap(options.configuredRoles);
    this.saveRouting = options.saveRouting;
    this.budgetService = options.budgetService;
    this.usageRecorder = options.usageRecorder;
    this.isPaused = options.isPaused ?? (() => false);
    this.now = options.now ?? (() => new Date().toISOString());
    this.onError = options.onError ?? (() => undefined);

    if (
      options.provider.stream !== undefined ||
      Object.values(this.roleProviders).some((item) => item?.stream !== undefined)
    ) {
      this.stream = (request) => this.streamWithGateway(request);
    }
  }

  /** 执行纯本地 L0 / L1 计算，零 API 消耗。 */
  runLocal<T>(level: LocalCognitionLevel, task: () => T): T {
    this.counters[level] += 1;
    return task();
  }

  /** 无副作用预检当前是否允许执行该认知请求。 */
  async evaluateAccess(
    profile: CognitionProfile,
    estimatedAmount?: number,
  ): Promise<CognitionAccessCheck> {
    if (!isPaidCognitionLevel(profile.level)) {
      const status = await this.budgetService.getStatus();
      return { allowed: true, waterline: status.waterline };
    }

    if (this.isPaused() && profile.autonomous) {
      const status = await this.budgetService.getStatus();
      return {
        allowed: false,
        waterline: status.waterline,
        code: "AUTONOMOUS_PAUSED",
        reason: "当前已暂停运行，已停止新增后台自主推理。",
      };
    }

    const preview = await this.budgetService.evaluatePreview({
      category: profile.category,
      cognitionLevel: profile.level,
      autonomous: profile.autonomous,
      ...(estimatedAmount === undefined ? {} : { estimatedAmount }),
    });
    return {
      allowed: preview.allowed,
      waterline: preview.waterline,
      ...(preview.code === undefined ? {} : { code: preview.code }),
      ...(preview.reason === undefined ? {} : { reason: preview.reason }),
    };
  }

  /** 执行非流式请求。 */
  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    const context = await this.preparePaidCall(request);
    const startedAt = Date.now();
    this.counters[context.profile.level] += 1;

    try {
      const response = await context.targetProvider.complete(context.request);
      this.lastNetworkError = null;
      await this.settleSafely(context.reservationId, {
        kind: "actual",
        ...(response.usage === undefined ? {} : { usage: response.usage }),
      });
      await this.recordUsageSafely(context, startedAt, { response });
      return response;
    } catch (error) {
      this.handleCallFailure(context, error);
      await this.settleFailureSafely(context.reservationId, error);
      await this.recordUsageSafely(context, startedAt, { error });
      throw error;
    }
  }

  /** 执行流式请求；在 completed 或 finally 中保证 100% 结算，绝不泄漏预留。 */
  private async *streamWithGateway(
    request: ProviderRequest,
  ): AsyncIterable<ProviderStreamEvent> {
    const context = await this.preparePaidCall(request);
    const streamFn = context.targetProvider.stream;
    if (streamFn === undefined) {
      await this.settleSafely(context.reservationId, {
        kind: "released",
        error: "目标模型服务不支持流式输出",
      });
      throw new Error(`模型服务 ${context.targetProvider.name} 不支持流式输出`);
    }

    const startedAt = Date.now();
    let settled = false;
    this.counters[context.profile.level] += 1;

    try {
      for await (const event of streamFn.call(
        context.targetProvider,
        context.request,
      )) {
        if (event.type === "completed") {
          settled = true;
          this.lastNetworkError = null;
          await this.settleSafely(context.reservationId, {
            kind: "actual",
            ...(event.response.usage === undefined
              ? {}
              : { usage: event.response.usage }),
          });
          await this.recordUsageSafely(context, startedAt, {
            response: event.response,
          });
        }
        yield event;
      }

      if (!settled) {
        settled = true;
        const missingError = new Error("流式响应缺少结束标记");
        await this.settleSafely(context.reservationId, {
          kind: "conservative",
          error: missingError.message,
        });
        await this.recordUsageSafely(context, startedAt, {
          error: missingError,
        });
      }
    } catch (error) {
      if (!settled) {
        settled = true;
        this.handleCallFailure(context, error);
        await this.settleFailureSafely(context.reservationId, error);
        await this.recordUsageSafely(context, startedAt, { error });
      }
      throw error;
    } finally {
      if (!settled) {
        const closedError = new Error("流式响应在完成前被关闭");
        await this.settleSafely(context.reservationId, {
          kind: "conservative",
          error: closedError.message,
        });
        await this.recordUsageSafely(context, startedAt, {
          error: closedError,
        });
      }
    }
  }

  /** 获取网关完整状态快照。 */
  async getStatus(): Promise<CognitionGatewayStatus> {
    const budget = await this.budgetService.getStatus();
    return {
      paused: this.isPaused(),
      budget,
      routing: this.getModelRouting(),
      counters: { ...this.counters },
      blockedByBudgetCount: this.blockedByBudgetCount,
      blockedByPauseCount: this.blockedByPauseCount,
      lastNetworkError: this.lastNetworkError,
    };
  }

  /** 读取当前月度预算配置。 */
  getBudgetConfig(): Promise<BudgetConfig> {
    return this.budgetService.getConfig();
  }

  /** 更新月度预算配置。 */
  updateBudgetConfig(input: UpdateBudgetConfigInput): Promise<BudgetConfig> {
    return this.budgetService.updateConfig(input);
  }

  /** 读取当前模型角色路由视图。 */
  getModelRouting(): CognitionRoutingView {
    return {
      defaultProvider: this.provider.name,
      defaultModel: this.defaultModel ?? null,
      roles: MODEL_ROLES.map((role) => {
        const target = this.roleProviders[role] ?? this.provider;
        const configured = this.configuredRoles[role] ?? null;
        return {
          role,
          label: MODEL_ROLE_LABELS[role],
          provider: target.name,
          model: configured ?? this.defaultModel ?? null,
          configuredModel: configured,
        };
      }),
    };
  }

  /** 更新并持久化模型角色路由配置。 */
  async updateModelRouting(
    patch: UpdateCognitionRoutingInput,
  ): Promise<CognitionRoutingView> {
    const next: Partial<Record<ModelRole, string>> = { ...this.configuredRoles };

    for (const [rawKey, rawValue] of Object.entries(patch)) {
      if (FORBIDDEN_KEYS.has(rawKey) || !isModelRole(rawKey)) {
        throw new Error(`非法模型角色：${rawKey}`);
      }
      if (rawValue === undefined) continue;
      if (rawValue === null || rawValue.trim() === "") {
        delete next[rawKey];
      } else {
        const cleaned = rawValue.trim();
        if (cleaned.length > 120) {
          throw new Error(`模型名称过长：${rawKey}`);
        }
        next[rawKey] = cleaned;
      }
    }

    if (this.saveRouting !== undefined) {
      const persisted: Partial<Record<ModelRole, { readonly model?: string }>> = {};
      for (const role of MODEL_ROLES) {
        if (next[role] !== undefined) {
          persisted[role] = { model: next[role] };
        }
      }
      await this.saveRouting(persisted);
    }

    for (const role of MODEL_ROLES) {
      delete this.configuredRoles[role];
      if (next[role] !== undefined) {
        this.configuredRoles[role] = next[role];
      }
    }

    return this.getModelRouting();
  }

  /** 请求前统一检查：分类、暂停态拦截、角色路由与原子额度预留。 */
  private async preparePaidCall(request: ProviderRequest): Promise<PreparedPaidCall> {
    const profile = resolveCognitionProfile(request.metadata);
    if (!isPaidCognitionLevel(profile.level)) {
      throw new CognitionGatewayError(
        "COGNITION_LOCAL_ONLY",
        `${profile.level} 属于纯本地认知等级，不允许发起付费模型请求。`,
        { level: profile.level, category: profile.category },
      );
    }

    if (this.isPaused() && profile.autonomous) {
      this.blockedByPauseCount += 1;
      throw new CognitionGatewayError(
        "AUTONOMOUS_PAUSED",
        "当前已暂停运行，已停止新增后台自主推理。",
        { level: profile.level, category: profile.category },
      );
    }

    const targetProvider = this.roleProviders[profile.role] ?? this.provider;
    const requestedModel =
      readMetadataText(request.metadata, "model") ?? request.model?.trim();
    const targetModel =
      requestedModel ||
      this.configuredRoles[profile.role] ||
      this.defaultModel ||
      targetProvider.name;

    const channel = normalizeUsageChannel(
      readMetadataText(request.metadata, "channel"),
    );
    const sessionId = readMetadataText(request.metadata, "sessionId");
    const estimatedInputTokens = estimateRequestInputTokens(request);
    const estimatedOutputTokens = estimateRequestOutputTokens(
      request,
      profile.level,
    );

    const reserved = await this.budgetService.reserve({
      provider: targetProvider.name,
      model: targetModel,
      category: profile.category,
      cognitionLevel: profile.level,
      autonomous: profile.autonomous,
      channel,
      purpose: profile.purpose,
      estimatedInputTokens,
      estimatedOutputTokens,
    });

    if (!reserved.ok) {
      this.blockedByBudgetCount += 1;
      throw new CognitionGatewayError(reserved.code, reserved.reason, {
        waterline: reserved.waterline,
        level: profile.level,
        category: profile.category,
      });
    }

    const forwardedRequest: ProviderRequest = {
      ...request,
      model: targetModel,
      metadata: {
        ...(request.metadata ?? {}),
        model: targetModel,
        cognitionLevel: profile.level,
        budgetCategory: profile.category,
      },
    };

    return {
      profile,
      targetProvider,
      targetModel,
      channel,
      ...(sessionId === undefined ? {} : { sessionId }),
      reservationId: reserved.reservation.id,
      request: forwardedRequest,
    };
  }

  private handleCallFailure(context: PreparedPaidCall, error: unknown): void {
    if (isNetworkOrTimeoutError(error)) {
      this.lastNetworkError = {
        at: this.now(),
        message: error instanceof Error ? error.message : String(error),
        level: context.profile.level,
        model: context.targetModel,
      };
    }
  }

  private async settleFailureSafely(
    reservationId: string,
    error: unknown,
  ): Promise<void> {
    // 缺 API Key 等本地配置校验失败不会真正发出远端请求，释放预留避免误扣额度。
    if (
      error instanceof DeepSeekProviderError &&
      error.kind === "configuration"
    ) {
      await this.settleSafely(reservationId, {
        kind: "released",
        error: error.message,
      });
      return;
    }

    await this.settleSafely(reservationId, {
      kind: "conservative",
      error: error instanceof Error ? error.message : String(error),
    });
  }

  private async settleSafely(
    reservationId: string,
    outcome: Parameters<BudgetService["settle"]>[1],
  ): Promise<void> {
    try {
      await this.budgetService.settle(reservationId, outcome);
    } catch (error) {
      this.onError(error);
    }
  }

  private async recordUsageSafely(
    context: PreparedPaidCall,
    startedAt: number,
    outcome: { readonly response?: ProviderResponse; readonly error?: unknown },
  ): Promise<void> {
    const input: RecordModelCallInput = {
      provider: context.targetProvider.name,
      model: context.targetModel,
      channel: context.channel,
      ...(context.sessionId === undefined
        ? {}
        : { sessionId: context.sessionId }),
      purpose: context.profile.purpose,
      cognitionLevel: context.profile.level,
      budgetCategory: context.profile.category,
      durationMs: Date.now() - startedAt,
      at: this.now(),
      ...(outcome.response?.usage === undefined
        ? {}
        : {
            usage: {
              ...(outcome.response.usage.inputTokens === undefined
                ? {}
                : { inputTokens: outcome.response.usage.inputTokens }),
              ...(outcome.response.usage.outputTokens === undefined
                ? {}
                : { outputTokens: outcome.response.usage.outputTokens }),
              ...(outcome.response.usage.totalTokens === undefined
                ? {}
                : { totalTokens: outcome.response.usage.totalTokens }),
            },
          }),
      ...(outcome.error === undefined
        ? {}
        : {
            error:
              outcome.error instanceof Error
                ? outcome.error.message
                : String(outcome.error),
          }),
    };

    try {
      await this.usageRecorder.recordModelCall(input);
    } catch (error) {
      this.onError(error);
    }
  }
}

interface PreparedPaidCall {
  readonly profile: CognitionProfile;
  readonly targetProvider: Provider;
  readonly targetModel: string;
  readonly channel: ReturnType<typeof normalizeUsageChannel>;
  readonly sessionId?: string;
  readonly reservationId: string;
  readonly request: ProviderRequest;
}

function normalizeRoleMap(
  raw: Partial<Record<ModelRole, string>> | undefined,
): Partial<Record<ModelRole, string>> {
  const result: Partial<Record<ModelRole, string>> = {};
  if (raw === undefined) return result;
  for (const role of MODEL_ROLES) {
    const value = raw[role]?.trim();
    if (value) {
      result[role] = value;
    }
  }
  return result;
}

function readMetadataText(
  metadata: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

function isNetworkOrTimeoutError(error: unknown): boolean {
  if (error instanceof DeepSeekProviderError && error.kind === "network") {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /network|fetch failed|econnrefused|econnreset|enotfound|etimedout|timeout|超时|断网/iu.test(
    message,
  );
}
