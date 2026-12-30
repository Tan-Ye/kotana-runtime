import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileSessionStore } from "../../../src/adapters/persistence/file-session-store.js";
import { createSession } from "../../../src/domain/session.js";

// 记录测试创建的临时目录，确保测试结束后不残留文件。
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

/** 创建一个独立的临时数据目录。 */
async function createTemporaryDataDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "kotana-session-store-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("FileSessionStore", () => {
  it("支持创建、读取、保存、列出和删除会话", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileSessionStore({ dataDir });
    const session = createSession({
      id: "session-001",
      title: "测试会话",
      createdAt: "2026-11-20T04:00:00.000Z",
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

  it("保存并恢复早前对话摘要", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileSessionStore({ dataDir });
    const session = createSession({
      id: "session-summary",
      createdAt: "2026-11-20T04:00:00.000Z",
    });
    const withSummary = {
      ...session,
      summary: {
        text: "用户在聊旅行计划",
        throughMessageId: "message-4",
        updatedAt: "2026-11-20T05:00:00.000Z",
      },
    };

    await store.create(withSummary);

    await expect(store.get(session.id)).resolves.toEqual(withSummary);
  });

  it("重新创建存储实例后仍然可以恢复会话", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const session = createSession({
      id: "session-001",
      createdAt: "2026-11-20T04:00:00.000Z",
    });

    await new FileSessionStore({ dataDir }).create(session);

    await expect(
      new FileSessionStore({ dataDir }).get(session.id),
    ).resolves.toEqual(session);
  });

  it("创建重复 ID 的会话时拒绝覆盖", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileSessionStore({ dataDir });
    const session = createSession({
      id: "session-001",
      createdAt: "2026-11-20T04:00:00.000Z",
    });

    await store.create(session);

    await expect(store.create(session)).rejects.toThrow(
      "会话已存在：session-001",
    );
  });

  it("会话不存在时读取返回 null", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileSessionStore({ dataDir });

    await expect(store.get("missing-session")).resolves.toBeNull();
  });

  it("会话 ID 含路径字符时不会逃逸出存储目录", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileSessionStore({ dataDir });
    const session = createSession({
      id: "nested/session\\001",
      createdAt: "2026-11-20T04:00:00.000Z",
    });

    await store.create(session);

    await expect(store.get(session.id)).resolves.toEqual(session);
    await expect(store.list()).resolves.toEqual([session]);
  });

  it("发现损坏的 JSON 文件时抛出错误", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const sessionsDir = join(dataDir, "sessions");
    await new FileSessionStore({ dataDir }).list();
    await writeFile(join(sessionsDir, "broken.json"), "不是 JSON", "utf8");

    await expect(new FileSessionStore({ dataDir }).list()).rejects.toThrow(
      "会话文件不是有效 JSON",
    );
  });

  it("KRT-210：messages[] 任一项结构损坏时 get() 与 list() 均显式报错", async () => {
    const validBase = createSession({
      id: "valid-base",
      createdAt: "2026-11-20T04:00:00.000Z",
    });
    const invalidCases: Array<{ label: string; session: Record<string, unknown> }> = [
      {
        label: "非法 role",
        session: {
          ...validBase,
          messages: [{ id: "m1", role: "hacker", content: "hi", createdAt: "2026-11-20T04:00:00.000Z" }],
        },
      },
      {
        label: "缺少 id",
        session: {
          ...validBase,
          messages: [{ role: "user", content: "hi", createdAt: "2026-11-20T04:00:00.000Z" }],
        },
      },
      {
        label: "缺少 createdAt",
        session: {
          ...validBase,
          messages: [{ id: "m1", role: "user", content: "hi" }],
        },
      },
      {
        label: "非字符串 content",
        session: {
          ...validBase,
          messages: [{ id: "m1", role: "user", content: 123, createdAt: "2026-11-20T04:00:00.000Z" }],
        },
      },
      {
        label: "非法 toolCalls 条目",
        session: {
          ...validBase,
          messages: [
            {
              id: "m1",
              role: "assistant",
              content: "",
              toolCalls: [{ id: "tc1", name: "run", arguments: "not-an-object" }],
              createdAt: "2026-11-20T04:00:00.000Z",
            },
          ],
        },
      },
      {
        label: "非对象 metadata",
        session: {
          ...validBase,
          messages: [
            {
              id: "m1",
              role: "user",
              content: "hi",
              metadata: ["bad"],
              createdAt: "2026-11-20T04:00:00.000Z",
            },
          ],
        },
      },
    ];

    for (const item of invalidCases) {
      const dataDir = await createTemporaryDataDirectory();
      const store = new FileSessionStore({ dataDir });
      await store.list();
      await writeFile(
        join(dataDir, "sessions", "bad-msg.json"),
        JSON.stringify({ schemaVersion: 1, type: "session", session: item.session }),
        "utf8",
      );

      await expect(store.get("bad-msg"), item.label).rejects.toThrow("会话文件格式无效");
      await expect(store.list(), item.label).rejects.toThrow("会话文件格式无效");
    }
  });

  it("使用带版本的会话文件格式", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const store = new FileSessionStore({ dataDir });
    const session = createSession({
      id: "session-001",
      createdAt: "2026-11-20T04:00:00.000Z",
    });

    await store.create(session);
    const content = await readFile(
      join(dataDir, "sessions", "session-001.json"),
      "utf8",
    );

    expect(JSON.parse(content)).toEqual({
      schemaVersion: 1,
      type: "session",
      session,
    });
  });
});
