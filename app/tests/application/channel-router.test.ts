import { describe, expect, it } from "vitest";
import { ChannelRouter, splitMessage } from "../../src/application/channel-router.js";
import type {
  ChatChannel,
  ChatChannelStatus,
  ChatMessageHandler,
  InboundChatMessage,
  OutboundChatMessage,
} from "../../src/ports/chat-channel.js";
import type { RuntimeService } from "../../src/application/runtime-service.js";
import type { SessionService } from "../../src/application/session-service.js";

class FakeChannel implements ChatChannel {
  readonly name = "qq";
  readonly sent: OutboundChatMessage[] = [];
  private handler: ChatMessageHandler | undefined;

  onMessage(handler: ChatMessageHandler): void {
    this.handler = handler;
  }

  async start(): Promise<void> {}

  async stop(): Promise<void> {}

  async send(message: OutboundChatMessage): Promise<void> {
    this.sent.push(message);
  }

  status(): ChatChannelStatus {
    return { name: this.name, state: "connected" };
  }

  async emit(message: InboundChatMessage): Promise<void> {
    await this.handler?.(message);
  }
}

function createRouter(
  channel: FakeChannel,
  options: {
    readonly reply?: (content: string) => string;
    readonly onRun?: (input: { sessionId?: string; content: string }) => void;
  } = {},
): { router: ChannelRouter; runtimeService: { runStream: RuntimeService["runStream"] }; sessionService: SessionService } {
  const reply = options.reply ?? ((content: string) => `回复：${content}`);

  const runtimeService = {
    async *runStream(input: { sessionId?: string; content: string }) {
      options.onRun?.(input);
      yield { type: "text.delta" as const, text: reply(input.content) };
      yield { type: "completed" as const, result: {} as never };
    },
  } as unknown as { runStream: RuntimeService["runStream"] };

  const sessionService = {
    async getOrCreateCompanion() {
      return { id: "kotana-companion" };
    },
  } as unknown as SessionService;

  const router = new ChannelRouter({
    channel,
    runtimeService,
    sessionService,
  });

  return { router, runtimeService: runtimeService as never, sessionService };
}

function inbound(overrides: Partial<InboundChatMessage> = {}): InboundChatMessage {
  return {
    channel: "qq",
    messageId: "m1",
    scope: "c2c",
    senderId: "user-1",
    text: "你好",
    receivedAt: Date.now(),
    ...overrides,
  };
}

describe("ChannelRouter", () => {
  it("把私聊消息接到长期聊天会话，并回复同一目标", async () => {
    const channel = new FakeChannel();
    let sessionId: string | undefined;
    const { router } = createRouter(channel, {
      onRun: (input) => {
        sessionId = input.sessionId;
      },
    });

    await router.start();
    await channel.emit(inbound({ text: "今天过得怎么样" }));
    await router.drain();

    expect(sessionId).toBe("kotana-companion");
    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]).toMatchObject({
      scope: "c2c",
      targetId: "user-1",
      replyToMessageId: "m1",
      text: "回复：今天过得怎么样",
    });
  });

  it("同一条消息重复投递只处理一次", async () => {
    const channel = new FakeChannel();
    const { router } = createRouter(channel);

    await router.start();
    await channel.emit(inbound());
    await channel.emit(inbound());
    await router.drain();

    expect(channel.sent).toHaveLength(1);
  });

  it("长回复按上限切段发送", async () => {
    const channel = new FakeChannel();
    const { router } = createRouter(channel, {
      reply: (content) => `${content}。`.repeat(1000),
    });

    await router.start();
    await channel.emit(inbound({ text: "长" }));
    await router.drain();

    expect(channel.sent.length).toBeGreaterThan(1);

    for (const message of channel.sent) {
      expect(message.text.length).toBeLessThanOrEqual(1200);
    }
  });

  it("忽略群聊消息", async () => {
    const channel = new FakeChannel();
    const { router } = createRouter(channel);

    await router.start();
    await channel.emit(inbound({ scope: "group" }));
    await router.drain();

    expect(channel.sent).toHaveLength(0);
  });

  it("生成失败时回一句兜底话术", async () => {
    const channel = new FakeChannel();
    const runtimeService = {
      async *runStream() {
        throw new Error("模型挂了");
        yield { type: "text.delta" as const, text: "" };
      },
    } as unknown as { runStream: RuntimeService["runStream"] };
    const sessionService = {
      async getOrCreateCompanion() {
        return { id: "kotana-companion" };
      },
    } as unknown as SessionService;
    const router = new ChannelRouter({
      channel,
      runtimeService,
      sessionService,
    });

    await router.start();
    await channel.emit(inbound());
    await router.drain();

    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]?.text).toContain("没答上来");
  });
});

describe("splitMessage", () => {
  it("短文本原样返回", () => {
    expect(splitMessage("  你好  ", 100)).toEqual(["你好"]);
  });

  it("在长度上限内优先取靠后的句号断点", () => {
    const parts = splitMessage("第一句话。第二句话。第三句话。", 10);

    expect(parts).toEqual(["第一句话。第二句话。", "第三句话。"]);
  });

  it("没有断点时硬切", () => {
    const parts = splitMessage("a".repeat(25), 10);

    expect(parts).toEqual(["aaaaaaaaaa", "aaaaaaaaaa", "aaaaa"]);
  });

  it("空文本返回空数组", () => {
    expect(splitMessage("   \n ", 100)).toEqual([]);
  });
});
