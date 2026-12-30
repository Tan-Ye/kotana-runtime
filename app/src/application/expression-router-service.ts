import {
  EXPRESSION_CHANNEL_IDS,
  EXPRESSION_CHANNEL_LABELS,
  buildExpressionFallbackOrder,
  resolvePetExpressionFromLifeState,
  selectPreferredExpressionChannel,
  type ExpressionChannelAvailability,
  type ExpressionChannelId,
  type ExpressionChannelSnapshot,
  type ExpressionRouteAttempt,
  type ExpressionRouteResult,
  type ExpressionStatusSnapshot,
  type PetExpressionHint,
  type PetExpressionSyncRecord,
  type PetExpressionWorkState,
} from "../domain/expression.js";
import type { LifeState } from "../domain/life.js";

/** 单个表达渠道探针返回值。 */
export interface ExpressionChannelProbeResult {
  readonly availability: ExpressionChannelAvailability;
  readonly degraded?: boolean;
  readonly lastError?: string;
  readonly detail?: string;
}

/** 表达渠道注册项。 */
export interface ExpressionChannelRegistration {
  readonly id: ExpressionChannelId;
  readonly label?: string;
  /** 探测当前渠道状态；抛出异常时会自动隔离为 `degraded`。 */
  readonly probe: () =>
    | ExpressionChannelProbeResult
    | Promise<ExpressionChannelProbeResult>;
  /** 可选：主动发送纯文本提示。 */
  readonly deliverText?: (text: string) => void | Promise<void>;
}

/** 桌宠状态同步目标接口（只读探测 + 轻状态写入）。 */
export interface PetExpressionSink {
  readonly isAvailable: () => boolean;
  readonly setState: (state: PetExpressionWorkState, label?: string) => void;
}

/** ExpressionRouterService 构造选项。 */
export interface ExpressionRouterServiceOptions {
  readonly now?: () => string;
}

/** LifeState 同步到桌宠的结果。 */
export interface PetExpressionSyncOutcome {
  readonly synced: boolean;
  readonly hint: PetExpressionHint;
  readonly reason?: string;
}

/**
 * 统一表达路由服务。
 *
 * 职责：
 * 1. 聚合 cli / qq / pet / web / system 五个表达出口的健康状态，隔离单渠道异常；
 * 2. 提供首选渠道与自动回退的轻提示投递（绝不因单个出口故障中断主流程）；
 * 3. 将 LifeState 情绪/注意力变化安全同步至桌宠（连续相同状态去重，暂停与异常均静默保护）。
 */
export class ExpressionRouterService {
  private readonly now: () => string;
  private readonly registrations = new Map<
    ExpressionChannelId,
    ExpressionChannelRegistration
  >();
  private readonly lastActiveMap = new Map<ExpressionChannelId, string>();
  private recentChannel: ExpressionChannelId | undefined;
  private petSink: PetExpressionSink | undefined;
  private lastPetHintKey: string | undefined;
  private lastPetSyncRecord: PetExpressionSyncRecord | undefined;

  constructor(options: ExpressionRouterServiceOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 注册或覆盖一个表达渠道；返回的清理函数仅在仍是同一注册项时移除。 */
  registerChannel(registration: ExpressionChannelRegistration): () => void {
    this.registrations.set(registration.id, registration);
    return () => {
      if (this.registrations.get(registration.id) === registration) {
        this.registrations.delete(registration.id);
      }
    };
  }

  /** 挂载桌宠状态同步目标；返回的清理函数仅在仍是同一目标时解除。 */
  attachPetSink(sink: PetExpressionSink): () => void {
    this.petSink = sink;
    this.lastPetHintKey = undefined;
    return () => {
      if (this.petSink === sink) {
        this.petSink = undefined;
        this.lastPetHintKey = undefined;
      }
    };
  }

  /** 记录某表达渠道最近一次活跃时间，供首选渠道决策使用。 */
  markChannelActive(channelId: ExpressionChannelId, at?: string): void {
    const timestamp = at ?? this.now();
    this.lastActiveMap.set(channelId, timestamp);
    this.recentChannel = channelId;
  }

  /** 探测全部标准表达渠道并返回统一健康快照。 */
  async getStatus(): Promise<ExpressionStatusSnapshot> {
    const checkedAt = this.now();
    const channels: ExpressionChannelSnapshot[] = [];

    for (const id of EXPRESSION_CHANNEL_IDS) {
      channels.push(await this.probeOne(id, checkedAt));
    }

    const preferredChannel = selectPreferredExpressionChannel(
      channels,
      this.recentChannel,
    );
    const degradedChannels = channels
      .filter((item) => item.degraded)
      .map((item) => item.id);
    const activeChannelsCount = channels.filter(
      (item) => item.availability === "online",
    ).length;

    return {
      channels,
      ...(preferredChannel === undefined ? {} : { preferredChannel }),
      activeChannelsCount,
      degradedChannels,
      ...(this.lastPetSyncRecord === undefined
        ? {}
        : { lastPetSync: this.lastPetSyncRecord }),
      updatedAt: checkedAt,
    };
  }

  /**
   * 按首选渠道 + 固定回退顺序路由一条轻提示。
   *
   * 仅尝试在线且具备 `deliverText` 能力的渠道；单渠道失败记录原因并继续尝试下一渠道。
   */
  async routeNotice(input: {
    readonly text: string;
    readonly preferredChannel?: ExpressionChannelId;
  }): Promise<ExpressionRouteResult> {
    const attempts: ExpressionRouteAttempt[] = [];
    const order = buildExpressionFallbackOrder(
      input.preferredChannel ?? this.recentChannel,
    );
    const checkedAt = this.now();

    for (const channelId of order) {
      const registration = this.registrations.get(channelId);
      if (!registration || !registration.deliverText) {
        continue;
      }

      const snapshot = await this.probeOne(channelId, checkedAt);
      if (snapshot.availability !== "online") {
        attempts.push({
          channel: channelId,
          ok: false,
          reason: snapshot.lastError ?? `channel_${snapshot.availability}`,
        });
        continue;
      }

      try {
        await registration.deliverText(input.text);
        this.markChannelActive(channelId, checkedAt);
        attempts.push({ channel: channelId, ok: true });
        return {
          delivered: true,
          channel: channelId,
          attempts,
        };
      } catch (error) {
        attempts.push({
          channel: channelId,
          ok: false,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return {
      delivered: false,
      attempts,
    };
  }

  /**
   * 将 LifeState 情绪/注意力变化同步到桌宠。
   *
   * 连续相同提示自动去重；桌宠未启动或抛出异常时静默返回原因，不影响主流程。
   */
  syncLifeStateToPet(
    state: LifeState,
    options?: { readonly paused?: boolean },
  ): PetExpressionSyncOutcome {
    const paused = options?.paused ?? false;
    const hint = resolvePetExpressionFromLifeState(state, paused);
    const sink = this.petSink;
    if (!sink || !sink.isAvailable()) {
      return {
        synced: false,
        hint,
        reason: "pet_unavailable",
      };
    }

    const hintKey = `${hint.workState}:${hint.label}`;
    if (this.lastPetHintKey === hintKey) {
      return {
        synced: false,
        hint,
        reason: "unchanged",
      };
    }

    try {
      sink.setState(hint.workState, hint.label);
      this.lastPetHintKey = hintKey;
      this.lastPetSyncRecord = {
        mood: state.mood.current,
        attention: state.attention.focus,
        workState: hint.workState,
        label: hint.label,
        syncedAt: this.now(),
      };
      return {
        synced: true,
        hint,
      };
    } catch (error) {
      return {
        synced: false,
        hint,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** 探测单个渠道状态，异常时隔离为 `degraded`。 */
  private async probeOne(
    id: ExpressionChannelId,
    checkedAt: string,
  ): Promise<ExpressionChannelSnapshot> {
    const registration = this.registrations.get(id);
    const lastActiveAt = this.lastActiveMap.get(id);

    if (!registration) {
      return {
        id,
        label: EXPRESSION_CHANNEL_LABELS[id],
        availability: "offline",
        degraded: false,
        canDeliver: false,
        ...(lastActiveAt === undefined ? {} : { lastActiveAt }),
        updatedAt: checkedAt,
      };
    }

    try {
      const result = await registration.probe();
      const degraded =
        result.degraded === true || result.availability === "degraded";
      return {
        id,
        label: registration.label ?? EXPRESSION_CHANNEL_LABELS[id],
        availability: result.availability,
        degraded,
        canDeliver: registration.deliverText !== undefined,
        ...(lastActiveAt === undefined ? {} : { lastActiveAt }),
        ...(result.lastError === undefined ? {} : { lastError: result.lastError }),
        ...(result.detail === undefined ? {} : { detail: result.detail }),
        updatedAt: checkedAt,
      };
    } catch (error) {
      return {
        id,
        label: registration.label ?? EXPRESSION_CHANNEL_LABELS[id],
        availability: "degraded",
        degraded: true,
        canDeliver: registration.deliverText !== undefined,
        ...(lastActiveAt === undefined ? {} : { lastActiveAt }),
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: checkedAt,
      };
    }
  }
}
