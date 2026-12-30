import { CompanionPresenceError } from "../domain/errors.js";
import {
  DEFAULT_PROACTIVE_SETTINGS,
  isProactiveChannelId,
  updateProactiveSettings,
  type ProactiveChannelId,
  type ProactiveDeliveryRecord,
  type ProactiveSettings,
  type UpdateProactiveSettingsInput,
} from "../domain/proactive.js";
import type { ProactiveActivityStore } from "../ports/proactive-activity-store.js";
import type { ProactiveMessageModel } from "../ports/proactive-message-model.js";
import type { ProactiveSettingsStore } from "../ports/proactive-settings-store.js";
import type { PersonaService } from "./persona-service.js";
import {
  ProactiveDeliveryError,
  type ProactiveDeliveryService,
} from "./proactive-delivery-service.js";

/** 主动关心的运行状态。 */
export interface ProactiveStatus {
  /** 当前设置。 */
  readonly settings: ProactiveSettings;
  /** 当前进程是否已经启动定时器。 */
  readonly running: boolean;
}

/** 活动摘要的最小依赖；没有采集数据时可以不提供。 */
export interface ProactiveActivityContext {
  /** 读取今天的活动摘要。 */
  getDigest(): Promise<string | null | undefined>;
  /** 把今天的活动摘要补写成记忆。 */
  syncDailyMemory(): Promise<void>;
}

/** 主动发起服务的依赖。 */
export interface ProactiveServiceOptions {
  /** 设置持久化端口。 */
  readonly store: ProactiveSettingsStore;
  /** 文本生成端口。 */
  readonly model: ProactiveMessageModel;
  /** 多渠道投递服务。 */
  readonly delivery: Pick<ProactiveDeliveryService, "deliver">;
  /** 人格服务；主动关心沿用同一套人格。 */
  readonly personaService?: Pick<PersonaService, "get">;
  /** 活动摘要；有采集数据时可以自然地提一句。 */
  readonly activityContext?: ProactiveActivityContext;
  /** 最近活跃渠道记录；用于把问候送回用户刚用过的入口。 */
  readonly activityStore?: ProactiveActivityStore;
  /** 可选：投递前门禁（如停聊、免打扰、频次上限与急停校验）。 */
  readonly deliveryGuard?: (input: {
    readonly nowIso: string;
    readonly manual: boolean;
  }) => Promise<{ readonly allowed: boolean; readonly reason?: string }>;
  /** 可选：投递成功后回调（供上层统一计入每日主动联系次数）。 */
  readonly onDelivered?: (record: ProactiveDeliveryRecord) => Promise<void> | void;
  /** 当前时间（毫秒）。 */
  readonly now?: () => number;
  /** 定时器实现，测试时可以注入。 */
  readonly setTimeoutImpl?: typeof setTimeout;
  /** 清除定时器实现。 */
  readonly clearTimeoutImpl?: typeof clearTimeout;
  /** 诊断回调。 */
  readonly onError?: (error: unknown) => void;
}

/**
 * 主动关心服务。
 *
 * 默认关闭；开启后按固定间隔让模型用当前人格发起一句关心。主动行为
 * 必须可控：设置写入本地文件，`stop()` 立即取消定时器，重启后按设置恢复。
 * 问候的落点由投递服务决定，本服务只负责生成内容与记录最终渠道。
 */
export class ProactiveService {
  private readonly options: ProactiveServiceOptions;
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active = false;
  private firing = false;

  /** 创建主动关心服务。 */
  constructor(options: ProactiveServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
  }

  /** 读取设置与运行状态。 */
  async status(): Promise<ProactiveStatus> {
    return {
      settings: await this.options.store.load(),
      running: this.timer !== undefined,
    };
  }

  /** 修改设置；关闭时立即停止定时器。 */
  async configure(
    input: UpdateProactiveSettingsInput,
  ): Promise<ProactiveStatus> {
    const current = await this.options.store.load();
    const settings = updateProactiveSettings(current, input);
    await this.options.store.save(settings);

    if (settings.enabled) {
      this.active = true;
      this.schedule(settings);
    } else {
      this.stop();
    }

    return { settings, running: this.timer !== undefined };
  }

  /** 记录用户最近活跃的渠道，供下一次主动问候优先选择。 */
  async recordActivity(channel: ProactiveChannelId): Promise<void> {
    if (!isProactiveChannelId(channel)) {
      throw new CompanionPresenceError(
        "INVALID_CHANNEL",
        `不支持的投递渠道：${String(channel)}`,
      );
    }

    await this.options.activityStore?.touch(channel, this.nowIso());
  }

  /** 按已保存的设置启动；默认关闭时什么也不做。 */
  async start(): Promise<ProactiveStatus> {
    const settings = await this.options.store.load();

    if (settings.enabled) {
      this.active = true;
      this.schedule(settings);
    } else {
      this.stop();
    }

    return { settings, running: this.timer !== undefined };
  }

  /** 立即停止当前进程内的定时器；不修改持久化设置。 */
  stop(): void {
    this.active = false;
    this.clearTimer();
  }

  /**
   * 立即发起一次关心。
   *
   * 手动触发不受 enabled 限制；生成一次文本后交给投递服务，
   * 只有第一个成功渠道会收到这条问候。投递记录写回设置。
   */
  async triggerNow(options?: { readonly manual?: boolean }): Promise<string> {
    if (this.firing) {
      throw new CompanionPresenceError(
        "ALREADY_FIRING",
        "上一次主动关心还在生成中",
      );
    }

    const manual = options?.manual ?? true;
    const nowIso = this.nowIso();

    if (this.options.deliveryGuard) {
      const verdict = await this.options.deliveryGuard({ nowIso, manual });
      if (!verdict.allowed) {
        const message = verdict.reason ?? "当前不满足主动关心发送条件";
        if (!manual) {
          this.options.onError?.(
            new CompanionPresenceError("BLOCKED_BY_GUARD", message),
          );
          return "";
        }
        throw new CompanionPresenceError("BLOCKED_BY_GUARD", message);
      }
    }

    this.firing = true;

    try {
      const text = await this.generateMessage();
      let record: ProactiveDeliveryRecord;

      try {
        record = await this.options.delivery.deliver(text);
      } catch (error) {
        const failed =
          error instanceof ProactiveDeliveryError
            ? error.record
            : {
                deliveredAt: this.nowIso(),
                attempts: [],
              };
        await this.saveDelivery(failed);
        throw error;
      }

      await this.saveDelivery(record, this.nowIso());
      if (this.options.onDelivered) {
        await Promise.resolve(this.options.onDelivered(record)).catch(
          (error: unknown) => {
            this.options.onError?.(error);
          },
        );
      }
      // 活动数据也是记忆来源：主动关心时顺带补一条当天记忆。
      await this.options.activityContext
        ?.syncDailyMemory()
        .catch((error: unknown) => {
          this.options.onError?.(error);
        });
      return text;
    } finally {
      this.firing = false;
    }
  }

  /** 让模型用当前人格生成一句主动关心。 */
  private async generateMessage(): Promise<string> {
    const persona = await this.options.personaService?.get();
    const digest = await this.options.activityContext
      ?.getDigest()
      .catch(() => undefined);
    const identity = persona
      ? `你现在的人格是「${persona.name}」：${persona.summary}\n${persona.description}`
      : "你是一个本地运行的独立数字个体。";
    const response = await this.options.model.complete({
      system: [
        identity,
        "现在由你主动发起一句关心，而不是等待用户开口。",
        "要求：不超过 60 字；自然、具体、不模板化；不要提定时任务或系统提醒；不要编造用户没说过的事。",
        "如果提供了电脑活动摘要，那属于用户本人的活动，绝不要说成是你自己做过的事；保持自然克制，不使用愧疚或催促语气。",
      ].join("\n"),
      messages: [
        {
          role: "user",
          content: digest
            ? `最近的电脑活动：${digest}\n请主动关心我一句。`
            : "请主动关心我一句。",
        },
      ],
      temperature: 0.7,
      maxTokens: 200,
    });
    const text = response.content.trim();

    if (!text) {
      throw new CompanionPresenceError(
        "EMPTY_MESSAGE",
        "模型没有生成主动关心内容",
      );
    }

    return text;
  }

  /** 保存投递记录；成功时同时记录触发时间。 */
  private async saveDelivery(
    record: ProactiveDeliveryRecord,
    triggeredAt?: string,
  ): Promise<void> {
    const current = await this.options.store.load();
    await this.options.store.save({
      ...current,
      ...(triggeredAt === undefined ? {} : { lastTriggeredAt: triggeredAt }),
      lastDelivery: record,
    });
  }

  /** 安排下一次触发；已有定时器时先清掉。 */
  private schedule(settings: ProactiveSettings): void {
    this.clearTimer();
    const intervalMs = settings.intervalMinutes * 60_000;
    const last = settings.lastTriggeredAt
      ? Date.parse(settings.lastTriggeredAt)
      : NaN;
    const elapsed = Number.isFinite(last) ? Math.max(0, this.now() - last) : 0;
    const delay = Math.max(5_000, intervalMs - elapsed);
    const timer = (this.options.setTimeoutImpl ?? setTimeout)(() => {
      this.timer = undefined;
      void this.triggerNow({ manual: false })
        .catch((error: unknown) => {
          this.options.onError?.(error);
        })
        .finally(() => {
          if (!this.active) {
            return;
          }

          void this.options.store
            .load()
            .then((latest) => {
              if (this.active && latest.enabled) {
                this.schedule(latest);
              }
            })
            .catch((error: unknown) => {
              this.options.onError?.(error);
            });
        });
    }, delay);

    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref: () => void }).unref();
    }

    this.timer = timer;
  }

  /** 清除当前进程内的挂起定时器。 */
  private clearTimer(): void {
    if (this.timer !== undefined) {
      (this.options.clearTimeoutImpl ?? clearTimeout)(this.timer);
      this.timer = undefined;
    }
  }

  /** 获取当前 ISO 时间。 */
  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }
}

/** 主动关心默认设置；供测试和文档复用。 */
export { DEFAULT_PROACTIVE_SETTINGS };
