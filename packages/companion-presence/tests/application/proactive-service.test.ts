import { describe, expect, it } from "vitest";
import { ProactiveDeliveryError } from "../../src/application/proactive-delivery-service.js";
import { ProactiveService } from "../../src/application/proactive-service.js";
import {
  DEFAULT_PROACTIVE_SETTINGS,
  type ProactiveDeliveryRecord,
  type ProactiveSettings,
} from "../../src/domain/proactive.js";
import type { ProactiveMessageModel } from "../../src/ports/proactive-message-model.js";
import type { ProactiveSettingsStore } from "../../src/ports/proactive-settings-store.js";

/** 内存设置存储。 */
class MemorySettingsStore implements ProactiveSettingsStore {
  settings: ProactiveSettings = DEFAULT_PROACTIVE_SETTINGS;

  /** 读取设置。 */
  async load(): Promise<ProactiveSettings> {
    return this.settings;
  }

  /** 保存设置。 */
  async save(settings: ProactiveSettings): Promise<void> {
    this.settings = settings;
  }
}

/** 固定输出的假模型。 */
function makeModel(content = "记得起来走两步"): ProactiveMessageModel {
  return {
    complete: async () => ({ content }),
  };
}

/** 记录投递文本的假投递服务。 */
function makeDelivery(
  record: ProactiveDeliveryRecord = {
    deliveredAt: "2026-12-08T08:00:00.000Z",
    channel: "qq",
    attempts: [{ channel: "qq", status: "sent" }],
  },
  error?: Error,
): { readonly texts: string[]; readonly deliver: (text: string) => Promise<ProactiveDeliveryRecord> } {
  const texts: string[] = [];
  return {
    texts,
    deliver: async (text) => {
      texts.push(text);
      if (error) throw error;
      return record;
    },
  };
}

describe("ProactiveService", () => {
  it("默认关闭，设置可持久化并读写投递记录", async () => {
    const store = new MemorySettingsStore();
    const service = new ProactiveService({
      store,
      model: makeModel(),
      delivery: makeDelivery(),
    });

    await expect(service.status()).resolves.toMatchObject({
      settings: { enabled: false },
      running: false,
    });

    await expect(service.configure({ enabled: true, intervalMinutes: 30 })).resolves.toMatchObject({
      settings: { enabled: true, intervalMinutes: 30 },
    });
    expect(store.settings.enabled).toBe(true);
  });

  it("立即触发时只生成一次并交给投递服务", async () => {
    const store = new MemorySettingsStore();
    const delivery = makeDelivery();
    const service = new ProactiveService({
      store,
      model: makeModel(),
      delivery,
      now: () => Date.parse("2026-12-08T08:00:00.000Z"),
    });

    await expect(service.triggerNow()).resolves.toBe("记得起来走两步");

    expect(delivery.texts).toEqual(["记得起来走两步"]);
    expect(store.settings.lastTriggeredAt).toBe("2026-12-08T08:00:00.000Z");
    expect(store.settings.lastDelivery?.channel).toBe("qq");
  });

  it("模型没有生成内容时不投递", async () => {
    const delivery = makeDelivery();
    const service = new ProactiveService({
      store: new MemorySettingsStore(),
      model: makeModel("   "),
      delivery,
    });

    await expect(service.triggerNow()).rejects.toThrow("模型没有生成主动关心内容");
    expect(delivery.texts).toEqual([]);
  });

  it("全部渠道失败时保留失败记录并抛错", async () => {
    const store = new MemorySettingsStore();
    const failedRecord: ProactiveDeliveryRecord = {
      deliveredAt: "2026-12-08T08:00:00.000Z",
      attempts: [
        { channel: "qq", status: "failed", error: "未绑定" },
        { channel: "system", status: "failed", error: "通知被拒绝" },
      ],
    };
    const service = new ProactiveService({
      store,
      model: makeModel(),
      delivery: makeDelivery(
        failedRecord,
        new ProactiveDeliveryError("全部失败", failedRecord),
      ),
      now: () => Date.parse("2026-12-08T08:00:00.000Z"),
    });

    await expect(service.triggerNow()).rejects.toBeInstanceOf(ProactiveDeliveryError);
    expect(store.settings.lastTriggeredAt).toBeUndefined();
    expect(store.settings.lastDelivery).toEqual(failedRecord);
  });

  it("开启后安排定时器，关闭后立即清除", async () => {
    const schedule: Array<{ callback: () => void; delay: number }> = [];
    let cleared = 0;
    const service = new ProactiveService({
      store: new MemorySettingsStore(),
      model: makeModel(),
      delivery: makeDelivery(),
      setTimeoutImpl: ((callback: () => void, delay: number) => {
        schedule.push({ callback, delay });
        return 1;
      }) as unknown as typeof setTimeout,
      clearTimeoutImpl: (() => {
        cleared += 1;
      }) as unknown as typeof clearTimeout,
      now: () => Date.parse("2026-12-08T08:00:00.000Z"),
    });

    await service.configure({ enabled: true, intervalMinutes: 10 });
    expect(schedule).toHaveLength(1);
    expect(schedule[0]?.delay).toBe(10 * 60_000);

    await service.configure({ enabled: false });
    expect(cleared).toBe(1);
    await expect(service.status()).resolves.toMatchObject({ running: false });
  });

  it("定时触发执行期间调用 stop() 后，异步结束不会复活定时器", async () => {
    const schedule: Array<{ callback: () => void; delay: number }> = [];
    let releaseModel!: () => void;
    const modelGate = new Promise<void>((resolve) => {
      releaseModel = resolve;
    });
    const store = new MemorySettingsStore();
    const service = new ProactiveService({
      store,
      model: {
        complete: async () => {
          await modelGate;
          return { content: "记得喝水" };
        },
      },
      delivery: makeDelivery(),
      setTimeoutImpl: ((callback: () => void, delay: number) => {
        schedule.push({ callback, delay });
        return schedule.length;
      }) as unknown as typeof setTimeout,
      clearTimeoutImpl: (() => undefined) as unknown as typeof clearTimeout,
      now: () => Date.parse("2026-12-08T08:00:00.000Z"),
    });

    await service.configure({ enabled: true, intervalMinutes: 10 });
    expect(schedule).toHaveLength(1);

    // 触发定时回调后，在模型返回前调用 stop()。
    schedule[0]!.callback();
    service.stop();
    releaseModel();
    await new Promise((resolve) => setTimeout(resolve, 10));

    // 不会再次安排新的定时器。
    expect(schedule).toHaveLength(1);
    await expect(service.status()).resolves.toMatchObject({ running: false });
  });
});
