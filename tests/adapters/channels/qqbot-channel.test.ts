import { describe, expect, it } from "vitest";
import { QqBotChannel } from "../../../src/adapters/channels/qqbot-channel.js";
import type { QqBotLike } from "../../../src/adapters/channels/qqbot-channel.js";
import type { InboundChatMessage, OutboundChatMessage } from "../../../src/ports/chat-channel.js";

interface FakeBot {
  readonly bot: QqBotLike;
  readonly sent: Array<{ target: unknown; content: string }>;
  emitMessage(message: { kind?: string; messageId: string; content?: string; senderId?: string; author?: { id?: string; name?: string } }): void;
}

function createFakeBot(options: { failStart?: boolean; connect?: boolean } = {}): FakeBot {
  const handlers = new Map<string, (arg?: unknown) => void>();
  const sent: Array<{ target: unknown; content: string }> = [];

  const bot = {
    on(event: string, handler: (arg?: unknown) => void) {
      handlers.set(event, handler);
      return bot;
    },
    async sendText(target: unknown, content: string) {
      sent.push({ target, content });
    },
    start(): Promise<void> {
      if (options.failStart) {
        return Promise.reject(new Error("凭据无效"));
      }

      if (options.connect !== false) {
        handlers.get("connection")?.("connected");
      }

      // 真实 SDK 的 start() 会挂到连接结束。
      return new Promise<void>(() => {});
    },
    stop() {},
  } as unknown as QqBotLike;

  return {
    bot,
    sent,
    emitMessage(message) {
      const handler = handlers.get("message") as
        | ((ctx: unknown, msg: unknown) => void)
        | undefined;
      handler?.({}, message);
    },
  };
}

function createChannel(
  fake: FakeBot,
  options: { allowOpenid?: string } = {},
): { channel: QqBotChannel; received: InboundChatMessage[] } {
  const received: InboundChatMessage[] = [];
  const channel = new QqBotChannel({
    appId: "app-1",
    appSecret: "secret-1",
    ...options,
    connectTimeoutMs: 500,
    createBot: () => fake.bot,
  });

  channel.onMessage((message) => {
    received.push(message);
  });

  return { channel, received };
}

describe("QqBotChannel", () => {
  it("把 c2c 消息转换成入站消息", async () => {
    const fake = createFakeBot();
    const { channel, received } = createChannel(fake);

    await channel.start();
    fake.emitMessage({
      kind: "c2c",
      messageId: "m1",
      content: "你好",
      author: { id: "user-1", name: "小明" },
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      channel: "qq",
      messageId: "m1",
      scope: "c2c",
      senderId: "user-1",
      senderName: "小明",
      text: "你好",
    });
  });

  it("忽略群聊与频道消息", async () => {
    const fake = createFakeBot();
    const { channel, received } = createChannel(fake);

    await channel.start();
    fake.emitMessage({ kind: "group", messageId: "g1", content: "群消息", senderId: "u1" });
    fake.emitMessage({ kind: "guild", messageId: "v1", content: "频道消息", senderId: "u1" });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(received).toHaveLength(0);
  });

  it("白名单外的私聊消息被忽略", async () => {
    const fake = createFakeBot();
    const { channel, received } = createChannel(fake, { allowOpenid: "owner" });

    await channel.start();
    fake.emitMessage({ kind: "c2c", messageId: "m1", content: "hi", author: { id: "stranger" } });
    fake.emitMessage({ kind: "c2c", messageId: "m2", content: "hi", author: { id: "owner" } });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(received.map((message) => message.messageId)).toEqual(["m2"]);
  });

  it("发送时带上会话范围、目标与回复的消息 ID", async () => {
    const fake = createFakeBot();
    const { channel } = createChannel(fake);

    await channel.start();

    const message: OutboundChatMessage = {
      channel: "qq",
      scope: "c2c",
      targetId: "user-1",
      text: "回复内容",
      replyToMessageId: "m1",
    };
    await channel.send(message);

    expect(fake.sent).toEqual([
      { target: { scope: "c2c", targetId: "user-1", msgId: "m1" }, content: "回复内容" },
    ]);
  });

  it("主动推送发给绑定人，且不带消息 ID", async () => {
    const fake = createFakeBot();
    const { channel } = createChannel(fake, { allowOpenid: "owner-openid" });

    await channel.start();
    await channel.sendToOwner("今天过得怎么样？");

    expect(fake.sent).toEqual([
      { target: { scope: "c2c", targetId: "owner-openid" }, content: "今天过得怎么样？" },
    ]);
  });

  it("没有绑定人时主动推送直接报错", async () => {
    const fake = createFakeBot();
    const { channel } = createChannel(fake);

    await channel.start();

    await expect(channel.sendToOwner("hi")).rejects.toThrow(/openid/);
    expect(fake.sent).toHaveLength(0);
  });

  it("连接失败时 start 抛错并记录错误", async () => {    const fake = createFakeBot({ failStart: true });
    const { channel } = createChannel(fake);

    await expect(channel.start()).rejects.toThrow();

    expect(channel.status().state).toBe("failed");
  });

  it("连接成功后状态变为 connected", async () => {
    const fake = createFakeBot();
    const { channel } = createChannel(fake);

    await channel.start();

    expect(channel.status()).toMatchObject({ name: "qq", state: "connected" });
  });
});
