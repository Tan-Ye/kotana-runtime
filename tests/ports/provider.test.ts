import { describe, expect, it } from "vitest";
import type {
  Provider,
  ProviderRequest,
  ProviderResponse,
} from "../../src/ports/provider.js";
import { createMessage } from "../../src/domain/message.js";

/** 用于验证 Provider 端口形状的最小测试实现。 */
class TestProvider implements Provider {
  readonly name = "test";

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    return {
      content: `收到 ${request.messages.length} 条消息`,
      toolCalls: [],
      finishReason: "stop",
    };
  }
}

describe("Provider 端口", () => {
  it("可以用模型无关的消息请求生成响应", async () => {
    const provider = new TestProvider();
    const response = await provider.complete({
      messages: [
        createMessage({
          role: "user",
          content: "你好",
          id: "message-001",
          createdAt: "2026-11-20T04:00:00.000Z",
        }),
      ],
    });

    expect(provider.name).toBe("test");
    expect(response).toEqual({
      content: "收到 1 条消息",
      toolCalls: [],
      finishReason: "stop",
    });
  });

  it("可以返回结构化应用命令提案", async () => {
    const provider: Provider = {
      name: "command-test",
      async complete() {
        return {
          content: "我建议切换到工作模式。",
          toolCalls: [],
          commands: [
            {
              id: "command-001",
              kind: "mode.switch",
              mode: "work",
            },
          ],
          finishReason: "stop",
        };
      },
    };

    const response = await provider.complete({ messages: [] });

    expect(response.commands).toEqual([
      {
        id: "command-001",
        kind: "mode.switch",
        mode: "work",
      },
    ]);
  });
  it("可以表达工具定义和工具调用结果", async () => {
    const provider: Provider = {
      name: "tool-test",
      async complete() {
        return {
          content: "",
          toolCalls: [
            {
              id: "call-001",
              name: "get_time",
              arguments: { timezone: "Asia/Shanghai" },
            },
          ],
          finishReason: "tool_call",
          usage: {
            inputTokens: 10,
            outputTokens: 5,
            totalTokens: 15,
          },
        };
      },
    };

    const response = await provider.complete({
      messages: [],
      tools: [
        {
          name: "get_time",
          description: "获取当前时间",
          inputSchema: {
            type: "object",
            properties: { timezone: { type: "string" } },
          },
        },
      ],
    });

    expect(response.finishReason).toBe("tool_call");
    expect(response.toolCalls[0]).toEqual({
      id: "call-001",
      name: "get_time",
      arguments: { timezone: "Asia/Shanghai" },
    });
    expect(response.usage?.totalTokens).toBe(15);
  });
});

