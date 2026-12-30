import { describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import {
  ModelMessageIntentClassifier,
  detectExplicitTaskIntent,
  parseMessageIntent,
} from "../../src/message/message-intent.js";

describe("parseMessageIntent", () => {
  it("解析聊天意图并保留空字段", () => {
    const intent = parseMessageIntent(
      '{"intent":"chat","task":"","keywords":[],"memory":"","memoryType":"note"}',
    );

    expect(intent).toEqual({
      kind: "chat",
      task: "",
      keywords: [],
      memory: "",
      memoryType: "note",
    });
  });

  it("解析任务意图、关键词与记忆分类", () => {
    const intent = parseMessageIntent(
      [
        "```json",
        JSON.stringify({
          intent: "task",
          task: "修复登录页并补测试",
          keywords: ["登录", "测试"],
          memory: "用户要求修复登录页时同步补测试",
          memoryType: "instruction",
        }),
        "```",
      ].join("\n"),
    );

    expect(intent.kind).toBe("task");
    expect(intent.task).toBe("修复登录页并补测试");
    expect(intent.keywords).toEqual(["登录", "测试"]);
    expect(intent.memoryType).toBe("instruction");
  });

  it("未知记忆分类退回 note", () => {
    const intent = parseMessageIntent(
      '{"intent":"chat","task":"","keywords":[],"memory":"","memoryType":"unknown"}',
    );

    expect(intent.memoryType).toBe("note");
  });

  it("intent 非法时抛错（不再接受 desktop）", () => {
    expect(() =>
      parseMessageIntent(
        '{"intent":"desktop","task":"","keywords":[],"memory":""}',
      ),
    ).toThrow("intent 必须是 chat 或 task");
  });

  it("缺少 JSON 时抛错", () => {
    expect(() => parseMessageIntent("我觉得这是聊天")).toThrow("缺少 JSON 对象");
  });
});

describe("detectExplicitTaskIntent", () => {
  it.each([
    "写一个 TypeScript 函数，计算两个数的和",
    "把这份会议记录整理成一段摘要",
    "打开 https://example.com",
    "打开计算器",
    "帮我修复登录页",
  ])("把明确的祈使句判为任务：%s", (text) => {
    const intent = detectExplicitTaskIntent(text);

    expect(intent?.kind).toBe("task");
    expect(intent?.task).toBe(text);
  });

  it.each([
    "帮我看下今天有什么安排",
    "写一个函数难吗",
    "我刚才整理了一下房间",
    "你可以操作我的电脑，用你的QQ号自己去找人聊天玩",
    "你好",
  ])("疑问、回顾或闲聊不直接判为任务：%s", (text) => {
    expect(detectExplicitTaskIntent(text)).toBeNull();
  });
});

describe("ModelMessageIntentClassifier", () => {
  it("用 Provider 判断输入并解析返回的 JSON", async () => {
    const provider = new FakeProvider({
      responses: [
        {
          content:
            '{"intent":"task","task":"整理今天的会议纪要","keywords":["会议纪要"],"memory":"用户需要整理会议纪要","memoryType":"event"}',
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const classifier = new ModelMessageIntentClassifier({
      provider,
      now: () => "2026-12-04T00:00:00.000Z",
    });

    const intent = await classifier.classify("帮我整理今天的会议纪要");

    expect(intent.kind).toBe("task");
    expect(intent.task).toBe("整理今天的会议纪要");
    expect(provider.requests[0]?.messages[0]?.content).toBe(
      "帮我整理今天的会议纪要",
    );
    expect(provider.requests[0]?.temperature).toBe(0);
    expect(provider.requests[0]?.system).toContain("自主生活");
    expect(provider.requests[0]?.system).toContain("边界探讨与设想");
    expect(provider.requests[0]?.system).toContain("只读扫描");
  });

  it("把最近对话历史透传给分类器以理解承接上文的回复", async () => {
    const provider = new FakeProvider({
      responses: [
        {
          content:
            '{"intent":"chat","task":"","keywords":[],"memory":"","memoryType":"note"}',
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const classifier = new ModelMessageIntentClassifier({
      provider,
      now: () => "2026-12-30T09:00:00.000Z",
    });

    await classifier.classify("QQ客户端有，你可以扫描一下，网络也有", {
      channel: "web",
      recentMessages: [
        { role: "user", content: "你可以用自己的QQ号聊天吗" },
        { role: "assistant", content: "本机有没有装 QQ 客户端？" },
      ],
    });

    expect(provider.requests[0]?.messages).toHaveLength(3);
    expect(provider.requests[0]?.messages[0]?.content).toBe(
      "你可以用自己的QQ号聊天吗",
    );
    expect(provider.requests[0]?.messages[2]?.content).toBe(
      "QQ客户端有，你可以扫描一下，网络也有",
    );
  });
});
