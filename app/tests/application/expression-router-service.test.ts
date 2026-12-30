import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExpressionRouterService } from "../../src/application/expression-router-service.js";
import { resolvePetExpressionFromLifeState } from "../../src/domain/expression.js";
import { createInitialLifeState, transitionAttention } from "../../src/domain/life.js";
import { createRuntime } from "../../src/runtime/create-runtime.js";
import { createWebConsoleService } from "../../src/runtime/web-console-service.js";

describe("ExpressionRouterService", () => {
  it("聚合多渠道状态并隔离单个探针异常为 degraded", async () => {
    const router = new ExpressionRouterService({
      now: () => "2026-12-30T10:00:00.000Z",
    });

    router.registerChannel({
      id: "qq",
      probe: () => ({ availability: "online" }),
      deliverText: async () => undefined,
    });
    router.registerChannel({
      id: "pet",
      probe: () => {
        throw new Error("桌宠管道中断");
      },
      deliverText: () => undefined,
    });
    router.registerChannel({
      id: "system",
      probe: () => ({ availability: "online" }),
    });

    const status = await router.getStatus();
    expect(status.channels).toHaveLength(5);
    expect(status.preferredChannel).toBe("qq");
    expect(status.activeChannelsCount).toBe(2);
    expect(status.degradedChannels).toEqual(["pet"]);

    const pet = status.channels.find((c) => c.id === "pet");
    expect(pet?.availability).toBe("degraded");
    expect(pet?.degraded).toBe(true);
    expect(pet?.lastError).toContain("桌宠管道中断");

    const cli = status.channels.find((c) => c.id === "cli");
    expect(cli?.availability).toBe("offline");
  });

  it("按首选渠道发送并在失败后自动回退到下一个可用渠道", async () => {
    const router = new ExpressionRouterService({
      now: () => "2026-12-30T10:00:00.000Z",
    });

    const qqSend = vi.fn(async () => {
      throw new Error("QQ 临时断线");
    });
    const webSend = vi.fn(async () => undefined);

    router.registerChannel({
      id: "qq",
      probe: () => ({ availability: "online" }),
      deliverText: qqSend,
    });
    router.registerChannel({
      id: "pet",
      probe: () => ({ availability: "offline" }),
      deliverText: () => undefined,
    });
    router.registerChannel({
      id: "web",
      probe: () => ({ availability: "online" }),
      deliverText: webSend,
    });

    const result = await router.routeNotice({
      text: "午安，刚读完一章书",
      preferredChannel: "qq",
    });

    expect(result.delivered).toBe(true);
    expect(result.channel).toBe("web");
    expect(qqSend).toHaveBeenCalledTimes(1);
    expect(webSend).toHaveBeenCalledTimes(1);
    expect(result.attempts).toEqual([
      { channel: "qq", ok: false, reason: "QQ 临时断线" },
      { channel: "pet", ok: false, reason: "channel_offline" },
      { channel: "web", ok: true },
    ]);
  });

  it("将 LifeState 情绪/活动/暂停态映射为桌宠状态并去重", () => {
    const base = createInitialLifeState("2026-12-30T10:00:00.000Z");

    expect(resolvePetExpressionFromLifeState(base, true)).toEqual({
      workState: "waiting",
      label: "已暂停",
      moodTag: "paused",
    });

    const reading = transitionAttention(base, {
      focus: "active_autonomous_activity",
      activityId: "act-1",
      activityKind: "read_book",
      nowIso: "2026-12-30T10:01:00.000Z",
    });
    expect(resolvePetExpressionFromLifeState(reading, false)).toEqual({
      workState: "busy",
      label: "专心看书",
      moodTag: "read_book",
    });

    const tired = { ...base, energy: 0.15 };
    expect(resolvePetExpressionFromLifeState(tired, false).moodTag).toBe("fatigued");

    const router = new ExpressionRouterService({
      now: () => "2026-12-30T10:02:00.000Z",
    });
    const setState = vi.fn();
    router.attachPetSink({
      isAvailable: () => true,
      setState,
    });

    const first = router.syncLifeStateToPet(reading, { paused: false });
    const duplicate = router.syncLifeStateToPet(reading, { paused: false });
    expect(first.synced).toBe(true);
    expect(duplicate.synced).toBe(false);
    expect(duplicate.reason).toBe("unchanged");
    expect(setState).toHaveBeenCalledTimes(1);
    expect(setState).toHaveBeenCalledWith("busy", "专心看书");
  });

  it("在 WebConsoleService 中通过 expression.status 只读查询状态", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kotana-expr-"));
    try {
      const runtime = createRuntime({
        config: {
          environment: "development",
          mode: "headless",
          dataDir: dir,
          installDir: dir,
        },
        providerConfig: {
          provider: "fake",
          model: "fake-model",
          baseUrl: "http://localhost",
          timeoutMs: 5_000,
        },
      });
      const consoleService = createWebConsoleService(runtime);
      const status = (await consoleService.handle("expression.status", {})) as {
        channels: Array<{ id: string }>;
        activeChannelsCount: number;
      };

      expect(status.channels.map((c) => c.id)).toEqual([
        "cli",
        "qq",
        "pet",
        "web",
        "system",
      ]);
      expect(status.activeChannelsCount).toBeGreaterThanOrEqual(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
