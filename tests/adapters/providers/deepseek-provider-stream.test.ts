import { describe, expect, it, vi } from "vitest";
import {
  DeepSeekProvider,
} from "../../../src/adapters/providers/deepseek-provider.js";
import type { ProviderStreamEvent } from "../../../src/ports/provider.js";

function createStreamResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });

  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("DeepSeekProvider 流式响应", () => {
  it("解析文本增量并发送完整响应事件", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      createStreamResponse([
        'data: {"choices":[{"delta":{"content":"你好"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{"content":"，Kotana"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    );
    const provider = new DeepSeekProvider({
      config: {
        provider: "deepseek",
        model: "deepseek-chat",
        apiKey: "test-key",
        timeoutMs: 1_000,
        maxRetries: 0,
        retryDelayMs: 0,
      },
      fetch,
    });

    const events: ProviderStreamEvent[] = [];
    for await (const event of provider.stream!({ messages: [] })) {
      events.push(event);
    }

    expect(events).toEqual([
      { type: "text.delta", text: "你好" },
      { type: "text.delta", text: "，Kotana" },
      {
        type: "completed",
        response: {
          content: "你好，Kotana",
          toolCalls: [],
          finishReason: "stop",
        },
      },
    ]);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      stream: true,
    });
  });

  it("解析工具调用增量并聚合 JSON 参数", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      createStreamResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"memory.create","arguments":"{\\"content\\":\\""}}]},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"hello\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    );
    const provider = new DeepSeekProvider({
      config: {
        provider: "deepseek",
        model: "deepseek-chat",
        apiKey: "test-key",
        timeoutMs: 1_000,
        maxRetries: 0,
        retryDelayMs: 0,
      },
      fetch,
    });

    const events: ProviderStreamEvent[] = [];
    for await (const event of provider.stream!({ messages: [] })) {
      events.push(event);
    }

    expect(events.at(-1)).toEqual({
      type: "completed",
      response: {
        content: "",
        toolCalls: [
          {
            id: "call-1",
            name: "memory.create",
            arguments: { content: "hello" },
          },
        ],
        finishReason: "tool_call",
      },
    });
  });
});
