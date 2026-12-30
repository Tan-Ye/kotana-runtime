import { describe, expect, it, vi } from "vitest";
import {
  QqChannelProcess,
  StdioQqToolClient,
  type QqToolClient,
  type QqToolStatus,
} from "../../../src/adapters/channels/qq-channel-process.js";
import type {
  ChatChannelStatus,
  ChatMessageHandler,
  OutboundChatMessage,
} from "../../../src/ports/chat-channel.js";

/** 内存版工具客户端，用来验证适配器的协议映射。 */
class FakeQqToolClient implements QqToolClient {
  status: QqToolStatus = { bound: false, state: "idle" };
  messageHandler: ChatMessageHandler | undefined;
  stateHandler: ((status: ChatChannelStatus) => void) | undefined;
  readonly sentMessages: OutboundChatMessage[] = [];
  readonly sentOwner: string[] = [];
  readonly calls: string[] = [];

  async ensureReady(): Promise<QqToolStatus> {
    this.calls.push("ensureReady");
    return this.status;
  }

  async start(): Promise<QqToolStatus> {
    this.calls.push("start");
    return this.status;
  }

  async stop(): Promise<void> {
    this.calls.push("stop");
  }

  async bind(onQr: (url: string) => void | Promise<void>): Promise<QqToolStatus> {
    this.calls.push("bind");
    await onQr("https://qq.example/bind");
    this.status = { ...this.status, bound: true, state: "connected" };
    return this.status;
  }

  async off(): Promise<boolean> {
    this.calls.push("off");
    this.status = { bound: false, state: "idle" };
    return true;
  }

  async describe(): Promise<QqToolStatus> {
    this.calls.push("describe");
    return this.status;
  }

  async send(message: OutboundChatMessage): Promise<void> {
    this.sentMessages.push(message);
  }

  async sendOwner(text: string): Promise<void> {
    this.sentOwner.push(text);
  }

  async dispose(): Promise<void> {
    this.calls.push("dispose");
  }

  onMessage(handler: ChatMessageHandler): void {
    this.messageHandler = handler;
  }

  onStateChange(handler: (status: ChatChannelStatus) => void): void {
    this.stateHandler = handler;
  }
}

function createChannel(): { channel: QqChannelProcess; client: FakeQqToolClient } {
  const client = new FakeQqToolClient();
  const channel = new QqChannelProcess({ dataDir: "C:/data", client });
  return { channel, client };
}

describe("QqChannelProcess", () => {
  it("未绑定时 start 抛明确错误", async () => {
    const { channel } = createChannel();

    await expect(channel.start()).rejects.toThrow("未绑定");
  });

  it("已绑定后 start 把状态映射成 connected", async () => {
    const { channel, client } = createChannel();
    client.status = { bound: true, state: "connected" };

    await channel.start();

    expect(channel.status()).toEqual({ name: "qq", state: "connected" });
  });

  it("连接状态事件会更新渠道快照", () => {
    const { channel, client } = createChannel();

    client.stateHandler?.({ name: "qq", state: "failed", lastError: "断网" });

    expect(channel.status()).toEqual({ name: "qq", state: "failed", lastError: "断网" });
  });

  it("send 透传消息字段", async () => {
    const { channel, client } = createChannel();

    await channel.send({
      channel: "qq",
      scope: "c2c",
      targetId: "user-1",
      text: "回复",
      replyToMessageId: "m1",
    });

    expect(client.sentMessages).toEqual([
      {
        channel: "qq",
        scope: "c2c",
        targetId: "user-1",
        text: "回复",
        replyToMessageId: "m1",
      },
    ]);
  });

  it("sendOwner 透传给工具", async () => {
    const { channel, client } = createChannel();

    await channel.sendOwner("早上好");

    expect(client.sentOwner).toEqual(["早上好"]);
  });

  it("工具的入站事件交给已注册处理器", async () => {
    const { channel, client } = createChannel();
    const received = vi.fn();
    channel.onMessage(received);

    await client.messageHandler?.({
      channel: "qq",
      messageId: "m1",
      scope: "c2c",
      senderId: "u1",
      text: "hi",
      receivedAt: 1,
    });

    expect(received).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "qq", messageId: "m1" }),
    );
  });

  it("bind 把二维码交给调用方并返回最新状态", async () => {
    const { channel, client } = createChannel();
    const urls: string[] = [];

    const status = await channel.bind((url) => {
      urls.push(url);
    });

    expect(urls).toEqual(["https://qq.example/bind"]);
    expect(status).toMatchObject({ bound: true, state: "connected" });
    expect(client.calls).toContain("bind");
  });

  it("off 返回删除结果并通知工具", async () => {
    const { channel, client } = createChannel();

    await expect(channel.off()).resolves.toBe(true);
    expect(client.calls).toContain("off");
  });

  it("KRT-221：dispose 清理 pending 请求并拒绝挂起 Promise", async () => {
    const client = new StdioQqToolClient({
      dataDir: "C:/data",
      outboxPath: "C:/data/outbox.jsonl",
      entryPath: "C:/nonexistent-qq-entry.mjs",
    });
    const internal = client as unknown as {
      child: { kill: () => void } | undefined;
      pending: Map<
        string,
        {
          resolve: (value: unknown) => void;
          reject: (error: Error) => void;
          timer: ReturnType<typeof setTimeout>;
        }
      >;
      request: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>;
    };
    let rejected: Error | undefined;
    const pendingPromise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timer leaked")), 60_000);
      internal.pending.set("1", { resolve, reject, timer });
    }).catch((err: unknown) => {
      rejected = err as Error;
    });

    internal.child = { kill: () => undefined };
    vi.spyOn(internal, "request").mockRejectedValueOnce(new Error("skip shutdown"));

    await client.dispose();
    await pendingPromise;

    expect(internal.pending.size).toBe(0);
    expect(rejected?.message).toBe("QQ 工具已停止");
  });

  it("KRT-222：describe 总超时包含 ensureReady 等待时间", async () => {
    const client = new StdioQqToolClient({
      dataDir: "C:/data",
      outboxPath: "C:/data/outbox.jsonl",
      entryPath: "C:/nonexistent-qq-entry.mjs",
    });
    vi.spyOn(client, "ensureReady").mockImplementation(
      () => new Promise<QqToolStatus>(() => undefined),
    );

    const startedAt = Date.now();
    await expect(client.describe()).rejects.toThrow("QQ 工具请求超时：status");
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });
});
