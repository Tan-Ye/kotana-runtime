import { describe, expect, it } from "vitest";
import { createMessage } from "../../src/domain/message.js";

describe("消息领域模型", () => {
  it("创建普通用户消息并规范化文本和时间", () => {
    const message = createMessage({
      role: "user",
      content: "  你好，Kotana  ",
      id: "message-001",
      createdAt: "2026-11-18T12:00:00+08:00",
    });

    expect(message).toEqual({
      id: "message-001",
      role: "user",
      content: "  你好，Kotana  ",
      createdAt: "2026-11-18T04:00:00.000Z",
    });
  });

  it("允许 tool 消息关联工具调用 ID", () => {
    const message = createMessage({
      role: "tool",
      content: "工具执行完成",
      toolCallId: "call-001",
      id: "message-002",
      createdAt: "2026-11-18T04:00:00.000Z",
    });

    expect(message.toolCallId).toBe("call-001");
  });

  it("拒绝空消息内容", () => {
    expect(() => createMessage({ role: "user", content: "   " })).toThrow(
      "消息内容不能为空",
    );
  });

  it("拒绝非 tool 消息设置 toolCallId", () => {
    expect(() =>
      createMessage({
        role: "assistant",
        content: "好的",
        toolCallId: "call-001",
      }),
    ).toThrow("只有 tool 角色的消息可以设置 toolCallId");
  });

  it("拒绝没有工具调用 ID 的 tool 消息", () => {
    expect(() =>
      createMessage({ role: "tool", content: "工具执行完成" }),
    ).toThrow("tool 角色的消息必须设置 toolCallId");
  });

  it("拒绝无效的创建时间", () => {
    expect(() =>
      createMessage({
        role: "system",
        content: "系统消息",
        createdAt: "不是时间",
      }),
    ).toThrow("消息创建时间无效");
  });
});

