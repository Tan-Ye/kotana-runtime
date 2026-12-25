import { describe, expect, it } from "vitest";
import { SessionService } from "../../src/application/session-service.js";
import { createSession } from "../../src/domain/session.js";
import type { ActiveSessionStore } from "../../src/ports/active-session-store.js";
import { InMemorySessionStore } from "../fixtures/in-memory-session-store.js";

/** 仅供测试的活动会话指针存储。 */
class InMemoryActiveSessionStore implements ActiveSessionStore {
  private sessionId: string | null = null;

  async read(): Promise<string | null> {
    return this.sessionId;
  }

  async write(sessionId: string | null): Promise<void> {
    this.sessionId = sessionId;
  }
}

/** 创建一个使用内存存储的会话服务。 */
function createService(
  store: InMemorySessionStore,
  activeStore: ActiveSessionStore = new InMemoryActiveSessionStore(),
): SessionService {
  return new SessionService({
    sessionStore: store,
    activeSessionStore: activeStore,
    now: () => "2026-11-24T00:00:00.000Z",
  });
}

describe("SessionService", () => {
  it("首次获取时创建并持久化唯一的长期聊天会话", async () => {
    const store = new InMemorySessionStore();
    const service = createService(store);

    const first = await service.getOrCreateCompanion();
    const second = await service.getOrCreateCompanion();

    expect(first).toEqual(second);
    expect(await store.list()).toEqual([first]);
  });

  it("长期聊天会话不能被关闭，普通会话仍可关闭", async () => {
    const store = new InMemorySessionStore();
    const service = createService(store);
    const companion = await service.getOrCreateCompanion();
    const standard = createSession({ id: "work-1", createdAt: "2026-11-24T00:00:00.000Z" });
    await store.create(standard);

    await expect(service.close(companion.id)).rejects.toThrow("长期聊天会话不能关闭");
    await expect(service.close(standard.id)).resolves.toMatchObject({ status: "closed" });
  });

  it("没有指针时回退 companion 并写入活动会话", async () => {
    const store = new InMemorySessionStore();
    const activeStore = new InMemoryActiveSessionStore();
    const service = createService(store, activeStore);

    const active = await service.getActive();

    expect(active.id).toBe("kotana-companion");
    expect(await activeStore.read()).toBe("kotana-companion");
  });

  it("activate 切换活动会话，getActive 跟随", async () => {
    const store = new InMemorySessionStore();
    const activeStore = new InMemoryActiveSessionStore();
    const service = createService(store, activeStore);
    const companion = await service.getOrCreateCompanion();
    const session = await service.createAndActivate();

    await service.activate(companion.id);
    expect((await service.getActive()).id).toBe(companion.id);

    await service.activate(session.id);
    expect((await service.getActive()).id).toBe(session.id);
  });

  it("createAndActivate 创建普通会话并立即切换", async () => {
    const store = new InMemorySessionStore();
    const activeStore = new InMemoryActiveSessionStore();
    const service = createService(store, activeStore);

    const created = await service.createAndActivate();

    expect(created.kind).toBeUndefined();
    expect(await activeStore.read()).toBe(created.id);
  });

  it("关闭活动会话后回退 companion 并写回指针", async () => {
    const store = new InMemorySessionStore();
    const activeStore = new InMemoryActiveSessionStore();
    const service = createService(store, activeStore);
    const created = await service.createAndActivate();

    const companion = await service.closeAndFallback(created.id);

    expect(companion.id).toBe("kotana-companion");
    expect(await activeStore.read()).toBe("kotana-companion");
    expect((await store.get(created.id))?.status).toBe("closed");
  });

  it("指针指向已关闭会话时回退 companion", async () => {
    const store = new InMemorySessionStore();
    const activeStore = new InMemoryActiveSessionStore();
    const service = createService(store, activeStore);
    const created = await service.createAndActivate();
    await service.close(created.id);

    const active = await service.getActive();

    expect(active.id).toBe("kotana-companion");
    expect(await activeStore.read()).toBe("kotana-companion");
  });

  it("activate 拒绝不存在或已关闭的会话", async () => {
    const store = new InMemorySessionStore();
    const service = createService(store);
    const created = await service.createAndActivate();
    await service.close(created.id);

    await expect(service.activate("missing-session")).rejects.toThrow(
      "会话不存在：missing-session",
    );
    await expect(service.activate(created.id)).rejects.toThrow(
      "会话已关闭，不能切换",
    );
  });
});
