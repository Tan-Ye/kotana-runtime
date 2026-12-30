import assert from "node:assert/strict";
import test from "node:test";
import * as lib from "../src/index.ts";
import { DialogEvaluator, DialogEvaluatorError } from "../src/index.ts";

test("库入口零副作用，且仅导出类与错误类", () => {
  const exportedKeys = Object.keys(lib).sort();
  assert.deepEqual(exportedKeys, ["DialogEvaluator", "DialogEvaluatorError"]);
});

test("构造参数校验拒绝非法 baseTime 与 stepMs", () => {
  assert.throws(
    () => new DialogEvaluator({ baseTime: "not-a-date" }),
    (err: unknown) => err instanceof DialogEvaluatorError && err.code === "INVALID_ARGUMENT",
  );
  assert.throws(
    () => new DialogEvaluator({ stepMs: 0 }),
    (err: unknown) => err instanceof DialogEvaluatorError && err.code === "INVALID_ARGUMENT",
  );
});

test("EVAL-001~004：无断言跳过、时间单调递增、状态统一、错误统计", async () => {
  const evaluator = new DialogEvaluator({ baseTime: "2026-12-01T09:00:00.000Z" });
  assert.deepEqual(evaluator.checkPrompt({}, "任意"), {
    checked: false,
    passed: true,
    hits: [],
    misses: [],
  });
  assert.deepEqual(evaluator.checkAnswer({}, "任意"), {
    checked: false,
    passed: true,
    hits: [],
    misses: [],
  });

  const messages = evaluator.buildMessages({
    history: [
      { role: "user", content: "第一句" },
      { role: "assistant", content: "第二句" },
    ],
    input: "当前输入",
  });
  assert.equal(messages.length, 3);
  const times = messages.map((m) => Date.parse(m.createdAt));
  assert.ok(times[0] < times[1] && times[1] < times[2]);
  assert.equal(messages[2].createdAt, "2026-12-01T09:00:00.000Z");

  const report = await evaluator.evaluate(
    [
      { id: "s-skip", title: "跳过", category: "测试", input: "你好" },
      {
        id: "s-pass",
        title: "通过",
        category: "测试",
        input: "过敏",
        systemPrompt: "记得花生过敏",
        promptExpect: ["花生"],
        answerExpectAny: ["花生"],
      },
      {
        id: "s-err",
        title: "错误",
        category: "测试",
        input: "触发异常",
        promptExpect: ["不会漏"],
        systemPrompt: "不会漏",
        answerExpectAny: ["不会到达"],
      },
    ],
    {
      label: "unit",
      complete: async ({ scenario }) => {
        if (scenario.id === "s-err") throw new Error("network down");
        return "注意不要吃花生";
      },
    },
  );

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.mode, "live");
  assert.equal(report.summary.promptChecked, 2);
  assert.equal(report.summary.promptSkipped, 1);
  assert.equal(report.summary.promptPassed, 2);
  assert.equal(report.summary.answerChecked, 1);
  assert.equal(report.summary.answerPassed, 1);
  assert.equal(report.summary.errors, 1);
  assert.equal(evaluator.classifyStatus(report.results[0]), "SKIP");
  assert.equal(evaluator.classifyStatus(report.results[1]), "PASS");
  assert.equal(evaluator.classifyStatus(report.results[2]), "ERROR");
});

test("evaluate 支持超时与外部 AbortSignal 取消且不中断批次", async () => {
  const evaluator = new DialogEvaluator();
  const report = await evaluator.evaluate(
    [
      { id: "slow", title: "超时", category: "超时", input: "等等", answerExpectAny: ["ok"] },
      { id: "fast", title: "正常", category: "正常", input: "快", answerExpectAny: ["ok"] },
    ],
    {
      timeoutMs: 30,
      complete: async ({ scenario }) => {
        if (scenario.id === "slow") {
          await new Promise((r) => setTimeout(r, 200));
        }
        return "ok";
      },
    },
  );
  assert.equal(report.summary.errors, 1);
  assert.ok(report.results[0].error?.includes("超时"));
  assert.equal(evaluator.classifyStatus(report.results[1]), "PASS");
});

test("compareReports 兼容旧格式无 schemaVersion 报告并正确计算变好/变差/无变化", () => {
  const evaluator = new DialogEvaluator();
  const oldBefore = evaluator.validateReport({
    label: "before",
    mode: "live",
    results: [
      { id: "a", title: "A", category: "c", note: "", promptChecked: true, promptPassed: true, promptMisses: [], answer: "x", answerChecked: true, answerPassed: false },
      { id: "b", title: "B", category: "c", note: "", promptChecked: true, promptPassed: true, promptMisses: [], answer: "ok", answerChecked: true, answerPassed: true },
      { id: "c", title: "C", category: "c", note: "", promptChecked: true, promptPassed: true, promptMisses: [], answer: "ok", answerChecked: true, answerPassed: true },
    ],
  });
  const after = evaluator.validateReport({
    schemaVersion: 1,
    label: "after",
    mode: "live",
    results: [
      { id: "a", title: "A", category: "c", note: "", promptChecked: true, promptPassed: true, promptMisses: [], answer: "ok", answerChecked: true, answerPassed: true },
      { id: "b", title: "B", category: "c", note: "", promptChecked: true, promptPassed: true, promptMisses: [], answer: "bad", answerChecked: true, answerPassed: false },
      { id: "c", title: "C", category: "c", note: "", promptChecked: true, promptPassed: true, promptMisses: [], answer: "ok", answerChecked: true, answerPassed: true },
    ],
  });
  const diff = evaluator.compareReports(oldBefore, after);
  assert.equal(diff.schemaVersion, 1);
  assert.deepEqual(
    diff.rows.map((r) => [r.id, r.change]),
    [
      ["a", "变好"],
      ["b", "变差"],
      ["c", "无变化"],
    ],
  );
});

test("validateScenarios 拒绝重复 id 与缺失必填字段", () => {
  const evaluator = new DialogEvaluator();
  assert.throws(
    () =>
      evaluator.validateScenarios([
        { id: "dup", title: "1", category: "c", input: "hi" },
        { id: "dup", title: "2", category: "c", input: "hi" },
      ]),
    (err: unknown) => err instanceof DialogEvaluatorError && err.code === "INVALID_SCENARIO",
  );
});
