import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QqBotChannel } from "../src/qqbot-channel.js";

function createFakeBot(options = {}) {
  const handlers = new Map();
  const sent = [];

  const bot = {
    on(event, handler) {
      handlers.set(event, handler);
      return bot;
    },
    async sendText(target, content) {
      sent.push({ target, content });
    },
    start() {
      if (options.failStart) {
        return Promise.reject(new Error("凭据无效"));
      }

      if (options.connect !== false) {
        handlers.get("connection")?.("connected");
      }

      // 真实 SDK 的 start() 会挂到连接结束。
      return new Promise(() => {});
    },
    stop() {},
  };

  return {
    bot,
    sent,
    emitMessage(message) {
      handlers.get("message")?.({}, message);
    },
  };
}

function createChannel(fake, options = {}) {
  const received = [];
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

    assert.equal(received.length, 1);
    assert.deepEqual(
      {
        channel: received[0].channel,
        messageId: received[0].messageId,
        scope: received[0].scope,
        senderId: received[0].senderId,
        senderName: received[0].senderName,
        text: received[0].text,
      },
      {
        channel: "qq",
        messageId: "m1",
        scope: "c2c",
        senderId: "user-1",
        senderName: "小明",
        text: "你好",
      },
    );
  });

  it("忽略群聊与频道消息", async () => {
    const fake = createFakeBot();
    const { channel, received } = createChannel(fake);

    await channel.start();
    fake.emitMessage({ kind: "group", messageId: "g1", content: "群消息", senderId: "u1" });
    fake.emitMessage({ kind: "guild", messageId: "v1", content: "频道消息", senderId: "u1" });

    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(received.length, 0);
  });

  it("白名单外的私聊消息被忽略", async () => {
    const fake = createFakeBot();
    const { channel, received } = createChannel(fake, { allowOpenid: "owner" });

    await channel.start();
    fake.emitMessage({ kind: "c2c", messageId: "m1", content: "hi", author: { id: "stranger" } });
    fake.emitMessage({ kind: "c2c", messageId: "m2", content: "hi", author: { id: "owner" } });

    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(
      received.map((message) => message.messageId),
      ["m2"],
    );
  });

  it("支持动态更新额外允许的白名单并始终保留绑定人", async () => {
    const fake = createFakeBot();
    const { channel, received } = createChannel(fake, { allowOpenid: "owner" });

    await channel.start();
    channel.setAllowedOpenids(["friend-1"]);
    fake.emitMessage({ kind: "c2c", messageId: "m1", content: "hi", author: { id: "stranger" } });
    fake.emitMessage({ kind: "c2c", messageId: "m2", content: "hi", author: { id: "friend-1" } });
    fake.emitMessage({ kind: "c2c", messageId: "m3", content: "hi", author: { id: "owner" } });

    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(
      received.map((message) => message.messageId),
      ["m2", "m3"],
    );

    channel.setAllowedOpenids([]);
    fake.emitMessage({ kind: "c2c", messageId: "m4", content: "hi", author: { id: "friend-1" } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(
      received.map((message) => message.messageId),
      ["m2", "m3"],
    );
  });

  it("发送时带上会话范围、目标与回复的消息 ID", async () => {
    const fake = createFakeBot();
    const { channel } = createChannel(fake);

    await channel.start();

    await channel.send({
      channel: "qq",
      scope: "c2c",
      targetId: "user-1",
      text: "回复内容",
      replyToMessageId: "m1",
    });

    assert.deepEqual(fake.sent, [
      { target: { scope: "c2c", targetId: "user-1", msgId: "m1" }, content: "回复内容" },
    ]);
  });

  it("主动推送发给绑定人，且不带消息 ID", async () => {
    const fake = createFakeBot();
    const { channel } = createChannel(fake, { allowOpenid: "owner-openid" });

    await channel.start();
    await channel.sendToOwner("今天过得怎么样？");

    assert.deepEqual(fake.sent, [
      { target: { scope: "c2c", targetId: "owner-openid" }, content: "今天过得怎么样？" },
    ]);
  });

  it("没有绑定人时主动推送直接报错", async () => {
    const fake = createFakeBot();
    const { channel } = createChannel(fake);

    await channel.start();

    await assert.rejects(channel.sendToOwner("hi"), /openid/);
    assert.equal(fake.sent.length, 0);
  });

  it("连接失败时 start 抛错并记录错误", async () => {
    const fake = createFakeBot({ failStart: true });
    const { channel } = createChannel(fake);

    await assert.rejects(channel.start());
    assert.equal(channel.status().state, "failed");
  });

  it("连接成功后状态变为 connected", async () => {
    const fake = createFakeBot();
    const { channel } = createChannel(fake);

    await channel.start();

    assert.deepEqual(channel.status(), { name: "qq", state: "connected" });
  });
});
