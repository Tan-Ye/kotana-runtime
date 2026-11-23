import { describe, expect, it } from "vitest";
import { createSession } from "../../src/domain/session.js";
import { InMemorySessionStore } from "../fixtures/in-memory-session-store.js";

describe("SessionStore 端口", () => {
  it("支持创建、读取、保存、列出和删除会话", async () => {
    const store = new InMemorySessionStore();
    const session = createSession({
      id: "session-001",
      title: "测试会话",
      createdAt: "2026-11-19T04:00:00.000Z",
    });

    await store.create(session);
    await expect(store.get(session.id)).resolves.toEqual(session);
    await expect(store.list()).resolves.toEqual([session]);

    const updated = { ...session, title: "更新后的测试会话" };
    await store.save(updated);
    await expect(store.get(session.id)).resolves.toEqual(updated);

    await expect(store.delete(session.id)).resolves.toBe(true);
    await expect(store.get(session.id)).resolves.toBeNull();
    await expect(store.delete(session.id)).resolves.toBe(false);
  });

  it("创建重复 ID 的会话时拒绝覆盖", async () => {
    const store = new InMemorySessionStore();
    const session = createSession({
      id: "session-001",
      createdAt: "2026-11-19T04:00:00.000Z",
    });

    await store.create(session);

    await expect(store.create(session)).rejects.toThrow(
      "会话已存在：session-001",
    );
  });

  it("读取不存在的会话时返回 null", async () => {
    const store = new InMemorySessionStore();

    await expect(store.get("missing-session")).resolves.toBeNull();
  });
});
