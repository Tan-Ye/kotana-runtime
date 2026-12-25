import { describe, expect, it } from "vitest";
import { ChannelRouter, splitMessage } from "../../src/application/channel-router.js";
import { ApprovalService } from "../../src/application/approval-service.js";
import type {
  ApprovalAuditEvent,
  ApprovalRequest,
} from "../../src/domain/approval.js";
import type { ApprovalStore } from "../../src/ports/approval-store.js";
import type {
  ChatChannel,
  ChatChannelStatus,
  ChatMessageHandler,
  InboundChatMessage,
  OutboundChatMessage,
} from "../../src/ports/chat-channel.js";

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
    readonly onMessage?: (text: string) => void;
    readonly fail?: boolean;
  } = {},
): { router: ChannelRouter } {
  const reply = options.reply ?? ((content: string) => `回复：${content}`);
  const handleMessage = async (text: string): Promise<string> => {
    options.onMessage?.(text);

    if (options.fail === true) {
      throw new Error("模型挂了");
    }

    return reply(text);
  };

  const router = new ChannelRouter({
    channel,
    handleMessage,
  });

  return { router };
}

/** 内存审计存储。 */
class MemoryApprovalStore implements ApprovalStore {
  readonly events: ApprovalAuditEvent[] = [];

  async append(event: ApprovalAuditEvent): Promise<void> {
    this.events.push(event);
  }

  async readAll(): Promise<readonly ApprovalAuditEvent[]> {
    return [...this.events];
  }
}

/** 等待 pending 登记完成；比固定 sleep 更稳。 */
async function waitForPending(
  service: ApprovalService,
): Promise<ApprovalRequest> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const pending = service.list()[0];

    if (pending !== undefined) {
      return pending;
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  throw new Error("审批请求没有被登记");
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
  it("把私聊文本交给共享消息处理，并回复同一目标", async () => {
    const channel = new FakeChannel();
    const received: string[] = [];
    const { router } = createRouter(channel, {
      onMessage: (text) => received.push(text),
    });

    await router.start();
    await channel.emit(inbound({ text: "今天过得怎么样" }));
    await router.drain();

    expect(received).toEqual(["今天过得怎么样"]);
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

  it("处理失败时回一句兜底话术", async () => {
    const channel = new FakeChannel();
    const { router } = createRouter(channel, { fail: true });

    await router.start();
    await channel.emit(inbound());
    await router.drain();

    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]?.text).toContain("没答上来");
  });

  it("审批问题发出后，用下一条消息确认并继续处理", async () => {
    const channel = new FakeChannel();
    const approvals: boolean[] = [];
    const router = new ChannelRouter({
      channel,
      handleMessage: async (_text, context) => {
        const approved = await context.requestApproval?.("点击保存？");
        approvals.push(approved ?? false);
        return approved === true ? "已点击" : "已取消";
      },
    });

    await router.start();
    await channel.emit(inbound({ text: "点击保存", messageId: "m1" }));
    await channel.emit(inbound({ text: "是", messageId: "m2" }));
    await router.drain();

    expect(approvals).toEqual([true]);
    expect(channel.sent.some((message) => message.text.includes("点击保存？"))).toBe(
      true,
    );
    expect(channel.sent.at(-1)?.text).toBe("已点击");
  });

  it("QQ 发起的审批可以只在 Web 批准，任务拿到同一结果", async () => {
    const channel = new FakeChannel();
    const store = new MemoryApprovalStore();
    const approvals = new ApprovalService({ store });
    const results: boolean[] = [];
    const router = new ChannelRouter({
      channel,
      approvals,
      handleMessage: async (_text, context) => {
        const approved = await context.requestApproval?.({
          title: "桌面写操作：desktop_click",
          question: "点击保存？",
          toolName: "desktop_click",
        });
        results.push(approved ?? false);
        return approved === true ? "已点击" : "已取消";
      },
    });

    await router.start();
    await channel.emit(inbound({ text: "点击保存", messageId: "m1" }));
    const pending = await waitForPending(approvals);

    expect(pending).toMatchObject({
      origin: "qq",
      title: "桌面写操作：desktop_click",
      status: "pending",
    });
    expect(channel.sent.some((message) => message.text.includes("点击保存？"))).toBe(
      true,
    );

    await expect(
      approvals.respond(pending.id, true, { origin: "web" }),
    ).resolves.toMatchObject({ ok: true, status: "approved" });
    await router.drain();

    expect(results).toEqual([true]);
    expect(channel.sent.at(-1)?.text).toBe("已点击");
    expect(store.events.at(-1)).toMatchObject({
      kind: "resolved",
      responder: { origin: "web" },
    });
  });

  it("接入审批服务后，QQ 下一条消息仍可答复同一个 pending", async () => {
    const channel = new FakeChannel();
    const approvals = new ApprovalService({ store: new MemoryApprovalStore() });
    const results: boolean[] = [];
    const router = new ChannelRouter({
      channel,
      approvals,
      handleMessage: async (_text, context) => {
        const approved = await context.requestApproval?.("删除文件？");
        results.push(approved ?? false);
        return approved === true ? "已删除" : "已取消";
      },
    });

    await router.start();
    await channel.emit(inbound({ text: "删除文件", messageId: "m1" }));
    await waitForPending(approvals);
    await channel.emit(inbound({ text: "否", messageId: "m2" }));
    await router.drain();

    expect(results).toEqual([false]);
    expect(channel.sent.at(-1)?.text).toBe("已取消");
    expect(approvals.list()).toHaveLength(0);
  });

  it("审批被拒绝时任务收到否并结束", async () => {
    const channel = new FakeChannel();
    const approvals: boolean[] = [];
    const router = new ChannelRouter({
      channel,
      handleMessage: async (text, context) => {
        if (context.requestApproval === undefined) {
          return `回复：${text}`;
        }

        const approved = await context.requestApproval("删除文件？");
        approvals.push(approved ?? false);
        return approved === true ? "已删除" : "已取消";
      },
    });

    await router.start();
    await channel.emit(inbound({ text: "删除文件", messageId: "m1" }));
    await channel.emit(inbound({ text: "否", messageId: "m2" }));
    await router.drain();

    expect(approvals).toEqual([false]);
    expect(channel.sent.at(-1)?.text).toBe("已取消");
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
