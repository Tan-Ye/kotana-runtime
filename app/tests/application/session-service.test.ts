import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileSessionStore } from "../../src/adapters/persistence/file-session-store.js";
import { SessionService } from "../../src/application/session-service.js";
import { createMessage } from "../../src/domain/message.js";
import {
  COMPANION_SESSION_ID,
  createSession,
} from "../../src/domain/session.js";
import type { ActiveSessionStore } from "../../src/ports/active-session-store.js";
import { InMemorySessionStore } from "../fixtures/in-memory-session-store.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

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

  it("KRT-204：伴侣会话直读固定 ID，无关历史文件损坏不阻断 getOrCreateCompanion 和 getActive", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-companion-direct-"));
    tempDirs.push(dataDir);
    const fileStore = new FileSessionStore({ dataDir });
    const activeStore = new InMemoryActiveSessionStore();
    const service = new SessionService({
      sessionStore: fileStore,
      activeSessionStore: activeStore,
      now: () => "2026-12-29T00:00:00.000Z",
    });

    // 先创建固定 ID 伴侣会话，再向 sessions/ 写入一份损坏的历史 JSON。
    const created = await service.getOrCreateCompanion();
    expect(created.id).toBe(COMPANION_SESSION_ID);
    await writeFile(
      join(dataDir, "sessions", "corrupted-legacy.json"),
      "{not-valid-json",
      "utf8",
    );

    const direct = await service.getOrCreateCompanion();
    const active = await service.getActive();
    expect(direct.id).toBe(COMPANION_SESSION_ID);
    expect(active.id).toBe(COMPANION_SESSION_ID);
  });

  it("KRT-204：固定 ID 不存在时迁移旧非固定 ID 伴侣会话且保留旧文件", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-companion-migrate-"));
    tempDirs.push(dataDir);
    const fileStore = new FileSessionStore({ dataDir });
    const legacy = createSession({
      id: "legacy-companion-123",
      title: "旧长期聊天",
      kind: "companion",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const legacyWithMsg = {
      ...legacy,
      messages: [
        createMessage({
          id: "legacy-msg-1",
          role: "user",
          content: "很久以前的对话",
          createdAt: "2026-01-01T00:01:00.000Z",
        }),
      ],
    };
    await fileStore.create(legacyWithMsg);

    const service = new SessionService({
      sessionStore: fileStore,
      activeSessionStore: new InMemoryActiveSessionStore(),
      now: () => "2026-12-29T00:00:00.000Z",
    });

    const migrated = await service.getOrCreateCompanion();
    expect(migrated.id).toBe(COMPANION_SESSION_ID);
    expect(migrated.kind).toBe("companion");
    expect(migrated.title).toBe("旧长期聊天");
    expect(migrated.messages.map((m) => m.content)).toEqual(["很久以前的对话"]);
    expect(migrated.metadata).toMatchObject({
      migratedFromSessionId: "legacy-companion-123",
    });
    // 旧文件绝不删除。
    expect(await fileStore.get("legacy-companion-123")).not.toBeNull();
  });

  it("KRT-201：并发 appendMessage 串行合并且同 message.id 幂等不丢消息", async () => {
    const store = new InMemorySessionStore();
    const service = createService(store);
    const companion = await service.getOrCreateCompanion();

    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        service.appendMessage(
          companion.id,
          createMessage({
            id: `msg-${index}`,
            role: index % 2 === 0 ? "user" : "assistant",
            content: `并发消息 ${index}`,
            createdAt: "2026-12-29T00:00:00.000Z",
          }),
        ),
      ),
    );
    // 重复投递相同 message.id 保持幂等。
    await service.appendMessage(
      companion.id,
      createMessage({
        id: "msg-0",
        role: "user",
        content: "并发消息 0",
        createdAt: "2026-12-29T00:00:00.000Z",
      }),
    );

    const loaded = await service.get(companion.id);
    expect(loaded?.messages).toHaveLength(10);
  });

  it("KRT-203：appendMessage 与 updateSummary 不会覆写已关闭会话", async () => {
    const store = new InMemorySessionStore();
    const service = createService(store);
    const standard = await service.create({ id: "work-close-test" });
    await service.close(standard.id);

    await expect(
      service.appendMessage(
        standard.id,
        createMessage({
          id: "late-msg",
          role: "assistant",
          content: "迟到回复",
          createdAt: "2026-12-29T00:00:00.000Z",
        }),
      ),
    ).rejects.toThrow("已关闭的会话不能追加消息");

    const updated = await service.updateSummary(standard.id, {
      text: "迟到摘要",
      throughMessageId: "none",
      updatedAt: "2026-12-29T00:00:00.000Z",
    });
    expect(updated).toBeNull();
    expect((await service.get(standard.id))?.status).toBe("closed");
    expect((await service.get(standard.id))?.messages).toHaveLength(0);
  });

  it("KRT-209：存在外部联系人 person-chat:* 会话时绝不误迁移为主伴侣会话", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-companion-contact-"));
    tempDirs.push(dataDir);
    const fileStore = new FileSessionStore({ dataDir });
    const contactSession = {
      ...createSession({
        id: "person-chat:contact-001",
        title: "社交：张三",
        kind: "companion",
        createdAt: "2026-12-01T00:00:00.000Z",
      }),
      messages: [
        createMessage({
          id: "contact-msg-1",
          role: "user",
          content: "这是外部联系人的私聊消息",
          createdAt: "2026-12-01T00:01:00.000Z",
        }),
      ],
    };
    await fileStore.create(contactSession);

    const service = new SessionService({
      sessionStore: fileStore,
      activeSessionStore: new InMemoryActiveSessionStore(),
      now: () => "2026-12-30T00:00:00.000Z",
    });

    const companion = await service.getOrCreateCompanion();
    expect(companion.id).toBe(COMPANION_SESSION_ID);
    expect(companion.messages).toHaveLength(0);
    expect(companion.metadata?.migratedFromSessionId).toBeUndefined();
    expect((await fileStore.get("person-chat:contact-001"))?.messages).toHaveLength(1);
  });

  it("KRT-209：多份旧主伴侣会话确定性迁移最新活跃份，告警并保留全部旧文件", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-companion-multi-"));
    tempDirs.push(dataDir);
    const fileStore = new FileSessionStore({ dataDir });
    const older = {
      ...createSession({
        id: "legacy-older",
        kind: "companion",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
      updatedAt: "2026-01-02T00:00:00.000Z",
      messages: [
        createMessage({
          id: "old-m1",
          role: "user",
          content: "旧消息",
          createdAt: "2026-01-02T00:00:00.000Z",
        }),
      ],
    };
    const newer = {
      ...createSession({
        id: "legacy-newer",
        kind: "companion",
        createdAt: "2026-02-01T00:00:00.000Z",
      }),
      updatedAt: "2026-02-05T00:00:00.000Z",
      messages: [
        createMessage({
          id: "new-m1",
          role: "user",
          content: "较新主伴侣消息",
          createdAt: "2026-02-05T00:00:00.000Z",
        }),
      ],
    };
    await fileStore.create(older);
    await fileStore.create(newer);

    const warnings: string[] = [];
    const service = new SessionService({
      sessionStore: fileStore,
      activeSessionStore: new InMemoryActiveSessionStore(),
      now: () => "2026-12-30T00:00:00.000Z",
      onWarning: (msg) => warnings.push(msg),
    });

    const migrated = await service.getOrCreateCompanion();
    expect(migrated.id).toBe(COMPANION_SESSION_ID);
    expect(migrated.messages.map((m) => m.content)).toEqual(["较新主伴侣消息"]);
    expect(migrated.metadata).toMatchObject({
      migratedFromSessionId: "legacy-newer",
      duplicateCompanionSessionIds: ["legacy-older"],
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("legacy-older");
    // 全部旧文件均保留。
    expect(await fileStore.get("legacy-older")).not.toBeNull();
    expect(await fileStore.get("legacy-newer")).not.toBeNull();
  });

  it("KRT-209：禁止直接 create 主 companion 会话，但放行 person-chat:* 外部联系人会话", async () => {
    const store = new InMemorySessionStore();
    const service = createService(store);

    await expect(service.create({ kind: "companion" })).rejects.toThrow(
      "主长期聊天会话唯一",
    );
    await expect(
      service.create({ id: "custom-companion-2", kind: "companion" }),
    ).rejects.toThrow("主长期聊天会话唯一");
    await expect(
      service.create({ id: COMPANION_SESSION_ID }),
    ).rejects.toThrow("主长期聊天会话唯一");

    const contact = await service.create({
      id: "person-chat:p1",
      title: "社交：联系人",
      kind: "companion",
    });
    expect(contact.id).toBe("person-chat:p1");
    expect(contact.kind).toBe("companion");
  });
});
