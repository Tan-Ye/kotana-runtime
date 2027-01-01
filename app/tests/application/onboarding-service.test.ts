import { describe, expect, it } from "vitest";
import { OnboardingService } from "../../src/application/onboarding-service.js";
import type { OnboardingStateDocument } from "../../src/domain/onboarding.js";
import type { OnboardingStateStore } from "../../src/ports/onboarding-state-store.js";

const NOW = "2026-01-01T00:00:00.000Z";

/** 内存版状态存储，避免测试碰文件系统。 */
class MemoryOnboardingStore implements OnboardingStateStore {
  document: OnboardingStateDocument | null = null;

  async read(): Promise<OnboardingStateDocument | null> {
    return this.document;
  }

  async write(state: OnboardingStateDocument): Promise<void> {
    this.document = state;
  }
}

/** 检测项既可以是固定值，也可以是一个会抛错的函数。 */
type Detector = boolean | (() => boolean | Promise<boolean>);

/** 构造服务；默认所有检测都不通过。 */
function makeService(
  store: OnboardingStateStore,
  detected: Partial<Record<"provider" | "agent" | "firstChat", Detector>> = {},
): OnboardingService {
  const detector = (value: Detector | undefined) => (): boolean | Promise<boolean> =>
    typeof value === "function" ? value() : (value ?? false);

  return new OnboardingService({
    store,
    providerConfigured: detector(detected.provider),
    agentAvailable: detector(detected.agent),
    firstChatDone: detector(detected.firstChat),
    now: () => NOW,
  });
}

describe("OnboardingService", () => {
  it("全新状态是未开始、三步待完成", async () => {
    const store = new MemoryOnboardingStore();
    const status = await makeService(store).getStatus();

    expect(status.started).toBe(false);
    expect(status.completed).toBe(false);
    expect(status.steps).toEqual({
      provider: "pending",
      agent: "pending",
      firstChat: "pending",
    });
    expect(store.document).toBeNull();
  });

  it("真实检测把 Provider 与第一句标为完成，且不写回文件", async () => {
    const store = new MemoryOnboardingStore();
    const status = await makeService(store, {
      provider: true,
      firstChat: true,
    }).getStatus();

    expect(status.steps.provider).toBe("done");
    expect(status.steps.firstChat).toBe("done");
    expect(status.completed).toBe(true);
    expect(store.document).toBeNull();
  });

  it("真实检测可以覆盖已保存的跳过状态", async () => {
    const store = new MemoryOnboardingStore();
    store.document = {
      schemaVersion: 1,
      steps: {
        provider: "pending",
        agent: "skipped",
        firstChat: "pending",
      },
      dismissed: false,
      updatedAt: NOW,
    };

    const status = await makeService(store, { agent: true }).getStatus();

    expect(status.steps.agent).toBe("done");
    expect(status.detected.agent).toBe(true);
  });

  it("兼容读取包含旧 qq 字段的 onboarding.json 并忽略该步骤", async () => {
    const store = new MemoryOnboardingStore();
    store.document = {
      schemaVersion: 1,
      steps: {
        provider: "pending",
        agent: "skipped",
        qq: "skipped",
        firstChat: "pending",
      },
      dismissed: false,
      updatedAt: NOW,
    } as OnboardingStateDocument;

    const status = await makeService(store, { provider: true }).getStatus();

    expect(status.steps).toEqual({
      provider: "done",
      agent: "skipped",
      firstChat: "pending",
    });
    expect("qq" in status.steps).toBe(false);
  });

  it("只允许手动跳过可选步骤，不能伪造完成", async () => {
    const store = new MemoryOnboardingStore();
    const service = makeService(store);

    await expect(service.markStep("provider", "skipped")).rejects.toThrow();
    await expect(service.markStep("firstChat", "skipped")).rejects.toThrow();
    await expect(service.markStep("agent", "done")).rejects.toThrow();

    await service.markStep("agent", "skipped");

    expect(store.document?.steps.agent).toBe("skipped");
    expect(store.document).not.toBeNull();
  });

  it("开始、稍后再说与重置都会落盘", async () => {
    const store = new MemoryOnboardingStore();
    const service = makeService(store);

    const started = await service.start();
    expect(started.started).toBe(true);
    expect(store.document).not.toBeNull();

    const dismissed = await service.dismiss();
    expect(dismissed.dismissed).toBe(true);
    expect(store.document?.dismissed).toBe(true);

    await service.markStep("agent", "skipped");
    const reset = await service.reset();
    expect(reset.dismissed).toBe(false);
    expect(reset.steps.agent).toBe("pending");
    expect(store.document?.dismissed).toBe(false);
  });

  it("重启后保留关闭与跳过状态", async () => {
    const store = new MemoryOnboardingStore();

    await makeService(store).dismiss();
    await makeService(store).markStep("agent", "skipped");

    const status = await makeService(store).getStatus();
    expect(status.started).toBe(true);
    expect(status.dismissed).toBe(true);
    expect(status.steps.agent).toBe("skipped");
  });

  it("单个检测失败按未完成处理，不影响其它步骤", async () => {
    const store = new MemoryOnboardingStore();
    const service = makeService(store, {
      provider: () => {
        throw new Error("探测失败");
      },
      firstChat: true,
    });

    const status = await service.getStatus();

    expect(status.steps.provider).toBe("pending");
    expect(status.steps.firstChat).toBe("done");
  });
});
