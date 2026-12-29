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
});
