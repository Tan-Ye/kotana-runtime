import { describe, expect, it } from "vitest";
import * as rootApi from "../src/index.js";
import * as adaptersApi from "../src/adapters.js";

describe("公开导出边界", () => {
  it("根入口只导出领域、端口与应用服务，不泄露 I/O 或平台适配器", () => {
    expect(rootApi.CompanionPresenceError).toBeDefined();
    expect(rootApi.PersonaService).toBeDefined();
    expect(rootApi.ProactiveService).toBeDefined();
    expect(rootApi.ProactiveDeliveryService).toBeDefined();
    expect(rootApi.DEFAULT_PERSONA).toBeDefined();
    expect(rootApi.LEGACY_DAFEIYU_PERSONA).toBe(rootApi.DEFAULT_PERSONA);

    const deliveryError = new rootApi.ProactiveDeliveryError("失败", {
      deliveredAt: "2026-12-25T10:00:00.000Z",
      attempts: [],
    });
    expect(deliveryError).toBeInstanceOf(rootApi.CompanionPresenceError);
    expect(deliveryError.code).toBe("ALL_CHANNELS_FAILED");

    const leakedKeys = [
      "FilePersonaStore",
      "FileProactiveSettingsStore",
      "FileProactiveActivityStore",
      "CallbackProactiveChannel",
      "WebInboxChannel",
      "PetBubbleChannel",
      "SystemNotificationChannel",
    ];

    for (const key of leakedKeys) {
      expect(key in rootApi).toBe(false);
    }
  });

  it("adapters 入口集中导出持久化与投递渠道适配器", () => {
    expect(adaptersApi.FilePersonaStore).toBeDefined();
    expect(adaptersApi.FileProactiveSettingsStore).toBeDefined();
    expect(adaptersApi.FileProactiveActivityStore).toBeDefined();
    expect(adaptersApi.CallbackProactiveChannel).toBeDefined();
    expect(adaptersApi.WebInboxChannel).toBeDefined();
    expect(adaptersApi.PetBubbleChannel).toBeDefined();
    expect(adaptersApi.SystemNotificationChannel).toBeDefined();
  });

  it("ProactiveService deliveryGuard 可拦截主动投递并在放行后触发 onDelivered", async () => {
    let saved = rootApi.DEFAULT_PROACTIVE_SETTINGS;
    let deliveredCount = 0;
    let allowed = false;
    const errors: unknown[] = [];

    const service = new rootApi.ProactiveService({
      store: {
        load: async () => saved,
        save: async (next) => {
          saved = next;
        },
      },
      model: {
        complete: async () => ({ content: "今天别太累。" }),
      },
      delivery: {
        deliver: async () => ({
          deliveredAt: "2026-12-30T10:00:00.000Z",
          channel: "web",
          attempts: [{ channel: "web", status: "sent" }],
        }),
      },
      deliveryGuard: async () =>
        allowed ? { allowed: true } : { allowed: false, reason: "停聊保护中" },
      onDelivered: async () => {
        deliveredCount += 1;
      },
      onError: (err) => {
        errors.push(err);
      },
    });

    await expect(service.triggerNow({ manual: true })).rejects.toMatchObject({
      code: "BLOCKED_BY_GUARD",
    });
    expect(deliveredCount).toBe(0);

    const skipped = await service.triggerNow({ manual: false });
    expect(skipped).toBe("");
    expect(errors).toHaveLength(1);
    expect(deliveredCount).toBe(0);

    allowed = true;
    const sent = await service.triggerNow({ manual: true });
    expect(sent).toBe("今天别太累。");
    expect(deliveredCount).toBe(1);
  });
});
