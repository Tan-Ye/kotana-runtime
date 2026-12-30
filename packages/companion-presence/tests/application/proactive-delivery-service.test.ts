import { describe, expect, it } from "vitest";
import {
  ProactiveDeliveryError,
  ProactiveDeliveryService,
} from "../../src/application/proactive-delivery-service.js";
import type { ProactiveChannelId } from "../../src/domain/proactive.js";
import type {
  ProactiveActivityStore,
  ProactiveChannelActivity,
} from "../../src/ports/proactive-activity-store.js";
import type { ProactiveChannel } from "../../src/ports/proactive-channel.js";

/** 内存活跃记录，模拟宿主在收到消息时写入。 */
class MemoryActivityStore implements ProactiveActivityStore {
  private activity: ProactiveChannelActivity | null = null;

  /** 读取记录。 */
  async load(): Promise<ProactiveChannelActivity | null> {
    return this.activity;
  }

  /** 写入记录。 */
  async touch(channel: ProactiveChannelId, at: string): Promise<void> {
    this.activity = { channel, at };
  }
}

/** 构造一个可记录发送的假渠道。 */
function makeChannel(
  id: ProactiveChannelId,
  options: {
    readonly available?: boolean;
    readonly fail?: string;
    readonly sent: ProactiveChannelId[];
  },
): ProactiveChannel {
  return {
    id,
    isAvailable: () => options.available ?? true,
    send: async () => {
      if (options.fail) {
        throw new Error(options.fail);
      }
      options.sent.push(id);
    },
  };
}

describe("ProactiveDeliveryService", () => {
  it("按 QQ → 桌宠 → 主界面 → 系统通知兜底，只投递一次", async () => {
    const sent: ProactiveChannelId[] = [];
    const service = new ProactiveDeliveryService({
      channels: (["qq", "pet", "web", "system"] as const).map((id) =>
        makeChannel(id, { sent }),
      ),
      now: () => "2026-12-08T08:00:00.000Z",
    });

    const record = await service.deliver("记得喝水");

    expect(record.channel).toBe("qq");
    expect(sent).toEqual(["qq"]);
    expect(record.attempts).toEqual([{ channel: "qq", status: "sent" }]);
  });

  it("最近活跃渠道优先于固定顺序", async () => {
    const sent: ProactiveChannelId[] = [];
    const activityStore = new MemoryActivityStore();
    await activityStore.touch("web", "2026-12-08T09:00:00.000Z");
    const service = new ProactiveDeliveryService({
      channels: (["qq", "pet", "web", "system"] as const).map((id) =>
        makeChannel(id, { sent }),
      ),
      activityStore,
    });

    const record = await service.deliver("今天也辛苦了");

    expect(record.channel).toBe("web");
    expect(sent).toEqual(["web"]);
    expect(record.attempts).toEqual([{ channel: "web", status: "sent" }]);
  });

  it("不可用和发送失败都会降级到下一个渠道，并记录原因", async () => {
    const sent: ProactiveChannelId[] = [];
    const service = new ProactiveDeliveryService({
      channels: [
        makeChannel("qq", { sent, available: false }),
        makeChannel("pet", { sent, fail: "桌宠没有响应" }),
        makeChannel("web", { sent, available: false }),
        makeChannel("system", { sent }),
      ],
    });

    const record = await service.deliver("该休息一下了");

    expect(record.channel).toBe("system");
    expect(sent).toEqual(["system"]);
    expect(record.attempts).toEqual([
      { channel: "qq", status: "unavailable", error: "该渠道当前不可用" },
      { channel: "pet", status: "failed", error: "桌宠没有响应" },
      { channel: "web", status: "unavailable", error: "该渠道当前不可用" },
      { channel: "system", status: "sent" },
    ]);
  });

  it("QQ、桌宠、主界面都不可用时走系统通知", async () => {
    const sent: ProactiveChannelId[] = [];
    const service = new ProactiveDeliveryService({
      channels: [
        makeChannel("qq", { sent, available: false }),
        makeChannel("pet", { sent, available: false }),
        makeChannel("web", { sent, available: false }),
        makeChannel("system", { sent }),
      ],
    });

    const record = await service.deliver("在吗");

    expect(record.channel).toBe("system");
    expect(record.attempts.map((attempt) => attempt.status)).toEqual([
      "unavailable",
      "unavailable",
      "unavailable",
      "sent",
    ]);
  });

  it("所有渠道失败时抛错并带回完整尝试记录", async () => {
    const sent: ProactiveChannelId[] = [];
    const service = new ProactiveDeliveryService({
      channels: [
        makeChannel("qq", { sent, fail: "未绑定" }),
        makeChannel("pet", { sent, fail: "桌宠未启动" }),
        makeChannel("web", { sent, fail: "主界面未运行" }),
        makeChannel("system", { sent, fail: "通知被拒绝" }),
      ],
    });

    await expect(service.deliver("你好")).rejects.toMatchObject({
      name: "ProactiveDeliveryError",
      record: {
        attempts: [
          { channel: "qq", status: "failed", error: "未绑定" },
          { channel: "pet", status: "failed", error: "桌宠未启动" },
          { channel: "web", status: "failed", error: "主界面未运行" },
          { channel: "system", status: "failed", error: "通知被拒绝" },
        ],
      },
    });
    expect(sent).toEqual([]);

    const error = new ProactiveDeliveryError("失败", {
      deliveredAt: "2026-12-08T08:00:00.000Z",
      attempts: [],
    });
    expect(error).toBeInstanceOf(Error);
  });

  it("拒绝重复注册相同渠道 ID 与空白投递文本", async () => {
    const sent: ProactiveChannelId[] = [];
    expect(
      () =>
        new ProactiveDeliveryService({
          channels: [
            makeChannel("qq", { sent }),
            makeChannel("qq", { sent }),
          ],
        }),
    ).toThrow("重复注册了投递渠道：qq");

    const service = new ProactiveDeliveryService({
      channels: [makeChannel("qq", { sent })],
    });
    await expect(service.deliver("   ")).rejects.toThrow("投递内容不能为空");
  });
});
