import { describe, expect, it } from "vitest";
import { createMessage } from "../../src/domain/message.js";
import {
  appendMessage,
  closeSession,
  createCompanionSession,
  createSession,
  isCompanionSession,
} from "../../src/domain/session.js";

describe("会话领域模型", () => {
  it("创建一个空的 active 会话", () => {
    const session = createSession({
      id: "session-001",
      title: "第一次对话",
      createdAt: "2026-11-18T04:00:00.000Z",
    });

    expect(session).toEqual({
      id: "session-001",
      title: "第一次对话",
      status: "active",
      messages: [],
      createdAt: "2026-11-18T04:00:00.000Z",
      updatedAt: "2026-11-18T04:00:00.000Z",
    });
  });

  it("向 active 会话追加消息并返回新会话", () => {
    const session = createSession({
      id: "session-001",
      createdAt: "2026-11-18T04:00:00.000Z",
    });
    const message = createMessage({
      id: "message-001",
      role: "user",
      content: "你好",
      createdAt: "2026-11-18T04:01:00.000Z",
    });

    const updated = appendMessage(
      session,
      message,
      "2026-11-18T04:01:00.000Z",
    );

    expect(session.messages).toHaveLength(0);
    expect(updated.messages).toEqual([message]);
    expect(updated.updatedAt).toBe("2026-11-18T04:01:00.000Z");
  });

  it("关闭会话后不能继续追加消息", () => {
    const session = createSession({
      id: "session-001",
      createdAt: "2026-11-18T04:00:00.000Z",
    });
    const closed = closeSession(session, "2026-11-18T04:02:00.000Z");
    const message = createMessage({
      role: "assistant",
      content: "你好",
      createdAt: "2026-11-18T04:03:00.000Z",
    });

    expect(closed.status).toBe("closed");
    expect(closed.updatedAt).toBe("2026-11-18T04:02:00.000Z");
    expect(() => appendMessage(closed, message)).toThrow(
      "已关闭的会话不能追加消息",
    );
  });

  it("重复关闭会话时保持幂等", () => {
    const session = createSession({
      id: "session-001",
      createdAt: "2026-11-18T04:00:00.000Z",
    });
    const closed = closeSession(session, "2026-11-18T04:02:00.000Z");

    expect(closeSession(closed, "2026-11-18T05:00:00.000Z")).toBe(closed);
  });

  it("创建固定 ID 的长期聊天会话", () => {
    const session = createCompanionSession({
      createdAt: "2026-11-18T04:00:00.000Z",
    });

    expect(session).toMatchObject({
      id: "kotana-companion",
      title: "聊天",
      kind: "companion",
      status: "active",
    });
    expect(isCompanionSession(session)).toBe(true);
  });

  it("旧版固定 ID 会话也能识别为长期聊天", () => {
    const session = createSession({
      id: "kotana-companion",
      createdAt: "2026-11-18T04:00:00.000Z",
    });

    expect(isCompanionSession(session)).toBe(true);
  });

  it("拒绝无效的会话创建时间", () => {
    expect(() => createSession({ createdAt: "不是时间" })).toThrow(
      "会话创建时间无效",
    );
  });
});
