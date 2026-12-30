import { describe, expect, it } from "vitest";
import { ProactiveDeliveryService } from "companion-presence";
import type { ProactiveChannel } from "companion-presence";
import {
  TaskResultNotifier,
  formatTaskResultNotification,
  type TaskNotificationDelivery,
} from "../../src/application/task-result-notifier.js";

/** 记录投递文本的假投递端口。 */
class FakeDelivery implements TaskNotificationDelivery {
  readonly sent: string[] = [];

  async deliver(text: string): Promise<void> {
    this.sent.push(text);
  }
}

/** 记录发送内容的假渠道。 */
function channel(
  id: ProactiveChannel["id"],
  options: { available: boolean; fail?: boolean },
): ProactiveChannel & { readonly sent: string[] } {
  const sent: string[] = [];

  return {
    id,
    sent,
    isAvailable: async () => options.available,
    send: async (text: string) => {
      if (options.fail === true) {
        throw new Error(`${id} 发送失败`);
      }

      sent.push(text);
    },
  };
}

/** 构造只读取最近渠道的活动记录。 */
function activityStore(channelId: ProactiveChannel["id"]) {
  return {
    load: async () => ({ channel: channelId, at: "2026-12-08T08:00:00.000Z" }),
    touch: async () => undefined,
  };
}

describe("TaskResultNotifier", () => {
  it("同一条派活只通知一次", async () => {
    const delivery = new FakeDelivery();
    const notifier = new TaskResultNotifier({ delivery });
    const input = {
      id: "dispatch-1",
      status: "completed" as const,
      text: "整理项目文档",
      speech: "文档已经整理好了。",
    };

    expect(await notifier.notify(input)).toBe(true);
    expect(await notifier.notify(input)).toBe(false);
    expect(delivery.sent).toEqual(["【工单完成】整理项目文档：文档已经整理好了。"]);
  });

  it("按最近活跃渠道投递，且只投一个渠道", async () => {
    const qq = channel("qq", { available: true });
    const web = channel("web", { available: true });
    const pet = channel("pet", { available: true });
    const delivery = new ProactiveDeliveryService({
      channels: [qq, web, pet],
      activityStore: activityStore("web"),
    });
    const notifier = new TaskResultNotifier({ delivery });

    await notifier.notify({
      id: "dispatch-2",
      status: "failed",
      text: "部署测试环境",
      error: "端口被占用",
    });

    // 主界面是最近活跃渠道：站内消息收到，QQ 与桌宠不重复收。
    expect(web.sent).toEqual(["【工单失败】部署测试环境：端口被占用"]);
    expect(qq.sent).toEqual([]);
    expect(pet.sent).toEqual([]);
  });

  it("最近渠道不可用时按固定顺序降级，仍然只投一次", async () => {
    const qq = channel("qq", { available: false });
    const web = channel("web", { available: true });
    const delivery = new ProactiveDeliveryService({
      channels: [qq, web],
      activityStore: activityStore("qq"),
    });
    const notifier = new TaskResultNotifier({ delivery });

    await notifier.notify({
      id: "dispatch-3",
      status: "cancelled",
      text: "长时间扫描",
    });

    expect(web.sent).toEqual(["【工单已取消】长时间扫描"]);
  });

  it("非终态不通知", async () => {
    const delivery = new FakeDelivery();
    const notifier = new TaskResultNotifier({ delivery });

    expect(
      await notifier.notify({
        id: "dispatch-4",
        status: "needs-approval",
        text: "等待授权",
      }),
    ).toBe(false);
    expect(delivery.sent).toEqual([]);
  });
});

describe("formatTaskResultNotification", () => {
  it("超时与失败都会带上原因", () => {
    expect(
      formatTaskResultNotification({
        id: "1",
        status: "timed-out",
        text: "跑全量测试",
        error: "超过 120 秒",
      }),
    ).toBe("【工单超时】跑全量测试：超过 120 秒");

    expect(
      formatTaskResultNotification({
        id: "2",
        status: "failed",
        text: "生成报告",
        conclusion: "模板缺失",
      }),
    ).toBe("【工单失败】生成报告：模板缺失");
  });
});
