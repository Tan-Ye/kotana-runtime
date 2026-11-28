import { describe, expect, it } from "vitest";
import { SessionService } from "../../src/application/session-service.js";
import { createSession } from "../../src/domain/session.js";
import { InMemorySessionStore } from "../fixtures/in-memory-session-store.js";

describe("SessionService", () => {
  it("首次获取时创建并持久化唯一的长期聊天会话", async () => {
    const store = new InMemorySessionStore();
    const service = new SessionService({
      sessionStore: store,
      now: () => "2026-11-24T00:00:00.000Z",
    });

    const first = await service.getOrCreateCompanion();
    const second = await service.getOrCreateCompanion();

    expect(first).toEqual(second);
    expect(await store.list()).toEqual([first]);
  });

  it("长期聊天会话不能被关闭，普通会话仍可关闭", async () => {
    const store = new InMemorySessionStore();
    const service = new SessionService({
      sessionStore: store,
      now: () => "2026-11-24T00:00:00.000Z",
    });
    const companion = await service.getOrCreateCompanion();
    const standard = createSession({ id: "work-1", createdAt: "2026-11-24T00:00:00.000Z" });
    await store.create(standard);

    await expect(service.close(companion.id)).rejects.toThrow("长期聊天会话不能关闭");
    await expect(service.close(standard.id)).resolves.toMatchObject({ status: "closed" });
  });
});
