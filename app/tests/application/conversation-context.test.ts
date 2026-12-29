import { describe, expect, it } from "vitest";
import {
  ConversationContextService,
  ProviderConversationSummarizer,
  type ConversationSummarizer,
} from "../../src/application/conversation-context.js";
import { createMessage } from "../../src/domain/message.js";
import {
  appendMessage,
  createSession,
  type Session,
} from "../../src/domain/session.js";
import type { Provider, ProviderRequest, ProviderResponse } from "../../src/ports/provider.js";

/** 记录系统提示并返回固定摘要的假 Provider。 */
class CapturingProvider implements Provider {
  readonly name = "capture";
  readonly systems: string[] = [];
  private readonly reply: string;

  constructor(reply: string) {
    this.reply = reply;
  }

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    if (request.system !== undefined) this.systems.push(request.system);
    return { content: this.reply, toolCalls: [], finishReason: "stop" };
  }
}

/** 往会话里追加若干条用户消息。 */
function sessionWithMessages(count: number): Session {
  let session = createSession({
    id: "session-context",
    createdAt: "2026-12-08T00:00:00.000Z",
  });

  for (let index = 0; index < count; index += 1) {
    session = appendMessage(
      session,
      createMessage({
        id: `message-${index}`,
        role: index % 2 === 0 ? "user" : "assistant",
        content: `第 ${index} 条消息`,
        createdAt: "2026-12-08T00:00:00.000Z",
      }),
      "2026-12-08T00:00:00.000Z",
    );
  }

  return session;
}

/** 记录摘要请求的假摘要器。 */
class FakeSummarizer implements ConversationSummarizer {
  readonly calls: { readonly count: number; readonly previous?: string }[] = [];

  async summarize(input: {
    readonly messages: readonly { readonly id: string }[];
    readonly previous?: { readonly text: string };
  }): Promise<string> {
    this.calls.push({
      count: input.messages.length,
      ...(input.previous === undefined ? {} : { previous: input.previous.text }),
    });
    return `摘要 ${this.calls.length}`;
  }
}

describe("ConversationContextService", () => {
  it("摘要生成后只把保留窗口发给 Provider，旧消息不再整段发送", async () => {
    const context = new ConversationContextService({
      windowSize: 4,
      summaryBatch: 4,
    });
    const summarized = await context.summarizeIfNeeded(
      sessionWithMessages(10),
      new FakeSummarizer(),
    );
    const window = context.buildWindow(summarized as Session);

    expect(window.messages.map((message) => message.id)).toEqual([
      "message-6",
      "message-7",
      "message-8",
      "message-9",
    ]);
    expect(window.summaryText).toBe("摘要 1");
  });

  it("历史超过窗口与批量阈值后生成摘要，摘要只覆盖窗口之前的部分", async () => {
    const context = new ConversationContextService({
      windowSize: 4,
      summaryBatch: 4,
      now: () => "2026-12-08T08:00:00.000Z",
    });
    const summarizer = new FakeSummarizer();
    const summarized = await context.summarizeIfNeeded(
      sessionWithMessages(10),
      summarizer,
    );

    expect(summarizer.calls).toHaveLength(1);
    expect(summarizer.calls[0]).toEqual({ count: 6 });
    expect(summarized?.summary).toMatchObject({
      text: "摘要 1",
      throughMessageId: "message-5",
      updatedAt: "2026-12-08T08:00:00.000Z",
    });
  });

  it("未超过窗口加批量阈值时不调用摘要模型", async () => {
    const context = new ConversationContextService({
      windowSize: 4,
      summaryBatch: 4,
    });
    const summarizer = new FakeSummarizer();

    await expect(
      context.summarizeIfNeeded(sessionWithMessages(6), summarizer),
    ).resolves.toBeNull();
    expect(summarizer.calls).toHaveLength(0);
  });

  it("摘要落后于窗口时不会重复把同一段摘要发给 Provider", async () => {
    const context = new ConversationContextService({ windowSize: 4 });
    const session = sessionWithMessages(6);

    expect(context.buildWindow(session).summaryText).toBeUndefined();
  });

  it("检索查询带当前句与最近几轮，而不是只看最后一句", () => {
    const context = new ConversationContextService({ retrievalRecent: 3 });
    const query = context.buildRetrievalQuery(
      "那它呢？",
      sessionWithMessages(6).messages,
    );

    expect(query).toContain("第 3 条消息");
    expect(query).toContain("第 4 条消息");
    expect(query).toContain("第 5 条消息");
    expect(query).not.toContain("第 0 条消息");
    expect(query.endsWith("那它呢？")).toBe(true);
  });

  it("KRT-202：无摘要或摘要失败时仍严格按条数和 token 硬预算裁剪，不发全量历史", () => {
    const context = new ConversationContextService({
      windowSize: 4,
      summaryBatch: 4,
      maxWindowTokens: 120,
      maxMessageTokens: 40,
      maxLatestMessageTokens: 60,
    });
    const longSession = sessionWithMessages(50);
    const window = context.buildWindow(longSession);

    expect(window.truncated).toBe(true);
    expect(window.messages.length).toBeLessThanOrEqual(8);
    expect(window.estimatedTokens).toBeLessThanOrEqual(120);
    expect(window.messages.at(-1)?.id).toBe("message-49");
  });

  it("KRT-202：超长单条最新消息会被截断至预算上限", () => {
    const context = new ConversationContextService({
      maxWindowTokens: 200,
      maxLatestMessageTokens: 80,
    });
    const session = appendMessage(
      createSession({
        id: "huge-msg",
        createdAt: "2026-12-08T00:00:00.000Z",
      }),
      createMessage({
        id: "m-huge",
        role: "user",
        content: "超长内容".repeat(500),
        createdAt: "2026-12-08T00:00:00.000Z",
      }),
      "2026-12-08T00:00:00.000Z",
    );

    const window = context.buildWindow(session);
    expect(window.truncated).toBe(true);
    expect(window.messages).toHaveLength(1);
    expect(window.messages[0]?.content).toContain("内容过长已截断");
    expect(window.messages[0]!.content.length).toBeLessThan(200);
  });
});

describe("ProviderConversationSummarizer", () => {
  it("KRT-202：待摘要消息积压超过 maxInputTokens 时只保留预算内的最新片段", async () => {
    let capturedPrompt = "";
    const provider: Provider = {
      name: "summary-cap",
      complete: async (request) => {
        capturedPrompt = request.messages[0]?.content ?? "";
        return { content: "压缩结果", toolCalls: [], finishReason: "stop" };
      },
    };
    const summarizer = new ProviderConversationSummarizer({
      provider,
      maxInputTokens: 80,
      now: () => "2026-12-08T08:00:00.000Z",
    });

    await summarizer.summarize({
      messages: sessionWithMessages(40).messages,
    });

    expect(capturedPrompt).toContain("第 39 条消息");
    expect(capturedPrompt).not.toContain("第 0 条消息");
    expect(capturedPrompt.length).toBeLessThanOrEqual(150);
  });
  it("摘要提示词要求保留决定、偏好、未完成事项和情绪线索", async () => {
    const provider = new CapturingProvider("用户决定周末去看海。");
    const summarizer = new ProviderConversationSummarizer({
      provider,
      now: () => "2026-12-08T08:00:00.000Z",
    });

    const text = await summarizer.summarize({
      messages: [
        createMessage({
          role: "user",
          content: "最近很累，周末想去海边。",
          createdAt: "2026-12-08T07:00:00.000Z",
        }),
        createMessage({
          role: "assistant",
          content: "那就去看海，我帮你记着。",
          createdAt: "2026-12-08T07:01:00.000Z",
        }),
      ],
    });

    const system = provider.systems[0] ?? "";
    expect(text).toBe("用户决定周末去看海。");
    expect(system).toContain("决定");
    expect(system).toContain("偏好");
    expect(system).toContain("未完成事项");
    expect(system).toContain("情绪状态");
    expect(system).toContain("不要编造");
  });

  it("续写摘要时把已有摘要一起交给摘要器", async () => {
    const provider = new CapturingProvider("续写后的摘要");
    const summarizer = new ProviderConversationSummarizer({
      provider,
      now: () => "2026-12-08T08:00:00.000Z",
    });

    await summarizer.summarize({
      messages: [
        createMessage({
          role: "user",
          content: "后来我们改到周日了。",
          createdAt: "2026-12-08T07:00:00.000Z",
        }),
      ],
      previous: {
        text: "用户原计划周六去看海。",
        throughMessageId: "message-0",
        updatedAt: "2026-12-07T00:00:00.000Z",
      },
    });

    expect(provider.systems[0]).toContain("用户原计划周六去看海。");
  });
});
