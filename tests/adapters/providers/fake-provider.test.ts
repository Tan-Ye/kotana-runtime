import { describe, expect, it } from "vitest";
import { FakeProvider } from "../../../src/adapters/providers/fake-provider.js";
import { createMessage } from "../../../src/domain/message.js";

describe("FakeProvider", () => {
  it("按预设顺序返回响应并记录请求", async () => {
    const provider = new FakeProvider({
      responses: [
        {
          content: "第一条响应",
          toolCalls: [],
          finishReason: "stop",
        },
        {
          content: "第二条响应",
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const request = {
      messages: [
        createMessage({
          role: "user",
          content: "你好",
          id: "message-001",
          createdAt: "2026-11-20T04:00:00.000Z",
        }),
      ],
    };

    await expect(provider.complete(request)).resolves.toMatchObject({
      content: "第一条响应",
    });
    await expect(provider.complete(request)).resolves.toMatchObject({
      content: "第二条响应",
    });

    expect(provider.requests).toEqual([request, request]);
  });

  it("并发调用时也会立即按调用顺序分配响应，不等待前一个请求", async () => {
    const provider = new FakeProvider({
      responses: [
        { content: "响应一", toolCalls: [], finishReason: "stop" },
        { content: "响应二", toolCalls: [], finishReason: "stop" },
      ],
    });

    const [first, second] = await Promise.all([
      provider.complete({ messages: [] }),
      provider.complete({ messages: [] }),
    ]);

    expect(first.content).toBe("响应一");
    expect(second.content).toBe("响应二");
    expect(provider.requests).toHaveLength(2);
  });

  it("预设响应耗尽后使用默认响应", async () => {
    const provider = new FakeProvider({
      defaultResponse: {
        content: "自定义默认响应",
        toolCalls: [],
        finishReason: "stop",
      },
    });

    await expect(provider.complete({ messages: [] })).resolves.toEqual({
      content: "自定义默认响应",
      toolCalls: [],
      finishReason: "stop",
    });
  });

  it("支持记录工具调用响应", async () => {
    const provider = new FakeProvider({
      responses: [
        {
          content: "",
          toolCalls: [
            {
              id: "call-001",
              name: "get_time",
              arguments: { timezone: "Asia/Shanghai" },
            },
          ],
          finishReason: "tool_call",
        },
      ],
    });

    await expect(provider.complete({ messages: [] })).resolves.toEqual({
      content: "",
      toolCalls: [
        {
          id: "call-001",
          name: "get_time",
          arguments: { timezone: "Asia/Shanghai" },
        },
      ],
      finishReason: "tool_call",
    });
  });

  it("可以追加响应并清空请求记录", async () => {
    const provider = new FakeProvider();
    provider.enqueueResponse({
      content: "追加响应",
      toolCalls: [],
      finishReason: "stop",
    });

    await provider.complete({ messages: [] });
    expect(provider.requests).toHaveLength(1);

    provider.clearRequests();
    expect(provider.requests).toHaveLength(0);
  });
});
