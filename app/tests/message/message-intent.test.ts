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

  it("解析桌面操作意图", () => {
    const intent = parseMessageIntent(
      JSON.stringify({
        intent: "desktop",
        task: "在记事本里查看当前内容",
        keywords: [],
        memory: "",
        memoryType: "note",
      }),
    );

    expect(intent.kind).toBe("desktop");
    expect(intent.task).toBe("在记事本里查看当前内容");
  });

  it("未知记忆分类退回 note", () => {
    const intent = parseMessageIntent(
      '{"intent":"chat","task":"","keywords":[],"memory":"","memoryType":"unknown"}',
    );

    expect(intent.memoryType).toBe("note");
  });

  it("intent 非法时抛错", () => {
    expect(() =>
      parseMessageIntent(
        '{"intent":"other","task":"","keywords":[],"memory":""}',
      ),
    ).toThrow("intent 必须是 chat、task 或 desktop");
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
  });

  it("把桌面操作交给桌面任务而不是派活", async () => {
    const provider = new FakeProvider({
      responses: [
        {
          content:
            '{"intent":"desktop","task":"点击记事本里的保存按钮","keywords":[],"memory":"","memoryType":"note"}',
          toolCalls: [],
          finishReason: "stop",
        },
      ],
    });
    const classifier = new ModelMessageIntentClassifier({ provider });

    const intent = await classifier.classify("帮我点一下记事本里的保存按钮");

    expect(intent.kind).toBe("desktop");
    expect(intent.task).toBe("点击记事本里的保存按钮");
  });
});
