import { describe, expect, it } from "vitest";
import {
  BASE_TIME,
  buildMessages,
  checkAnswer,
  checkPrompt,
  classifyScenarioStatus,
  computeSummaryStats,
  statusLabel,
} from "../../scripts/eval-dialog.js";

describe("eval-dialog (EVAL-001~004)", () => {
  it("EVAL-001：无断言场景标记 checked=false，不冒充已通过", () => {
    expect(checkPrompt({}, "任意提示")).toEqual({
      checked: false,
      passed: true,
      misses: [],
    });
    expect(checkAnswer({}, "任意回答")).toEqual({
      checked: false,
      passed: true,
      hits: [],
      misses: [],
    });

    const stats = computeSummaryStats([
      {
        id: "s1",
        title: "无断言",
        category: "测试",
        note: "",
        promptChecked: false,
        promptPassed: true,
        promptMisses: [],
      },
      {
        id: "s2",
        title: "有断言",
        category: "测试",
        note: "",
        promptChecked: true,
        promptPassed: true,
        promptMisses: [],
        answer: "ok",
        answerChecked: true,
        answerPassed: true,
      },
      {
        id: "s3",
        title: "出错",
        category: "测试",
        note: "",
        promptChecked: true,
        promptPassed: true,
        promptMisses: [],
        error: "timeout",
      },
    ]);

    expect(stats.promptChecked).toBe(2);
    expect(stats.promptSkipped).toBe(1);
    expect(stats.promptPassed).toBe(2);
    expect(stats.answerChecked).toBe(1);
    expect(stats.answerPassed).toBe(1);
    expect(stats.errors).toBe(1);
  });

  it("EVAL-002：历史消息时间戳严格早于 BASE_TIME 且单调递增", () => {
    const messages = buildMessages({
      history: [
        { role: "user", content: "第一句" },
        { role: "assistant", content: "第二句" },
      ],
      input: "当前输入",
    });

    expect(messages).toHaveLength(3);
    const times = messages.map((m) => Date.parse(m.createdAt));
    expect(times[0]!).toBeLessThan(times[1]!);
    expect(times[1]!).toBeLessThan(times[2]!);
    expect(messages[2]!.createdAt).toBe(BASE_TIME);
  });

  it("EVAL-003：classifyScenarioStatus 与 statusLabel 判定完全一致", () => {
    const promptOnlyPass = {
      id: "s1",
      title: "部分通过",
      category: "测试",
      note: "",
      promptChecked: true,
      promptPassed: true,
      promptMisses: [],
      answer: "答偏了",
      answerChecked: true,
      answerPassed: false,
    };
    expect(classifyScenarioStatus(promptOnlyPass)).toBe("PARTIAL");
    expect(statusLabel(promptOnlyPass)).toBe("PARTIAL");

    const skippedPrompt = {
      id: "s2",
      title: "跳过提示",
      category: "测试",
      note: "",
      promptChecked: false,
      promptPassed: true,
      promptMisses: [],
      answer: "答对了",
      answerChecked: true,
      answerPassed: true,
    };
    expect(classifyScenarioStatus(skippedPrompt)).toBe("PASS");
    expect(statusLabel(skippedPrompt)).toBe("PASS");
  });
});
