import assert from "node:assert/strict";
import test from "node:test";
import * as lib from "../src/index.ts";
import { RetrievalEvaluator, RetrievalEvaluatorError } from "../src/index.ts";

test("库入口零副作用，且仅导出类与错误类", () => {
  assert.deepEqual(Object.keys(lib).sort(), [
    "RetrievalEvaluator",
    "RetrievalEvaluatorError",
  ]);
});

test("构造参数校验拒绝非法 ks", () => {
  assert.throws(
    () => new RetrievalEvaluator({ ks: [] }),
    (err: unknown) => err instanceof RetrievalEvaluatorError && err.code === "INVALID_ARGUMENT",
  );
  assert.throws(
    () => new RetrievalEvaluator({ ks: [0, 3] }),
    (err: unknown) => err instanceof RetrievalEvaluatorError && err.code === "INVALID_ARGUMENT",
  );
});

test("精确计算 Recall@K、Precision@K、NDCG@K、MRR 与违禁召回", async () => {
  const evaluator = new RetrievalEvaluator({ ks: [1, 2, 3] });
  const dataset = {
    name: "math-check",
    documents: [
      { id: "d1", text: "doc one" },
      { id: "d2", text: "doc two" },
      { id: "d3", text: "doc three" },
      { id: "secret", text: "private doc" },
    ],
    queries: [
      {
        id: "q1",
        query: "find one and two",
        expectedIds: ["d1", "d2"],
        forbiddenIds: ["secret"],
      },
    ],
  };

  const report = await evaluator.evaluate(
    dataset,
    [
      {
        name: "perfect",
        retrieve: () => [
          { id: "d1", score: 0.9 },
          { id: "d2", score: 0.8 },
          { id: "d3", score: 0.1 },
        ],
      },
      {
        name: "noisy",
        retrieve: () => [
          { id: "secret", score: 0.95 },
          { id: "d2", score: 0.7 },
          { id: "d3", score: 0.2 },
        ],
      },
    ],
    { label: "test-run", baselineStrategy: "perfect" },
  );

  assert.equal(report.schemaVersion, 1);
  const perfect = report.strategies[0];
  assert.equal(perfect.recallAtK["1"], 0.5);
  assert.equal(perfect.recallAtK["2"], 1);
  assert.equal(perfect.precisionAtK["2"], 1);
  assert.equal(perfect.ndcgAtK["2"], 1);
  assert.equal(perfect.mrr, 1);
  assert.equal(perfect.forbiddenViolations, 0);

  const noisy = report.strategies[1];
  assert.equal(noisy.recallAtK["1"], 0);
  assert.equal(noisy.recallAtK["2"], 0.5);
  assert.equal(noisy.mrr, 0.5);
  assert.equal(noisy.forbiddenViolations, 1);

  const noisyDelta = report.deltas.find((d) => d.strategy === "noisy");
  assert.equal(noisyDelta?.mrrDelta, -0.5);
  assert.equal(noisyDelta?.violationDelta, 1);
});

test("策略异常与超时会隔离到 errors，不中断其他查询", async () => {
  const evaluator = new RetrievalEvaluator({ ks: [1, 3] });
  const dataset = {
    documents: [{ id: "d1", text: "alpha" }],
    queries: [
      { id: "q-fail", query: "boom", expectedIds: ["d1"] },
      { id: "q-ok", query: "alpha", expectedIds: ["d1"] },
    ],
  };

  const report = await evaluator.evaluate(
    dataset,
    [
      {
        name: "flaky",
        retrieve: async (q) => {
          if (q.id === "q-fail") {
            await new Promise((r) => setTimeout(r, 150));
          }
          return [{ id: "d1", score: 1 }];
        },
      },
    ],
    { timeoutMs: 30 },
  );

  const s = report.strategies[0];
  assert.equal(s.errors, 1);
  assert.equal(s.scoredQueries, 1);
  assert.equal(s.mrr, 1);
});

test("compareReports 输出 Recall/MRR/违禁变化", async () => {
  const evaluator = new RetrievalEvaluator({ ks: [1, 3] });
  const dataset = {
    documents: [
      { id: "d1", text: "周报 进展" },
      { id: "d2", text: "错误 日志" },
    ],
    queries: [{ id: "q1", query: "周报", expectedIds: ["d1"] }],
  };
  const before = await evaluator.evaluate(
    dataset,
    [{ name: "s", retrieve: () => [{ id: "d2", score: 1 }, { id: "d1", score: 0.5 }] }],
    { label: "before" },
  );
  const after = await evaluator.evaluate(
    dataset,
    [{ name: "s", retrieve: () => [{ id: "d1", score: 1 }, { id: "d2", score: 0.5 }] }],
    { label: "after" },
  );
  const diff = evaluator.compareReports(before, after);
  assert.equal(diff.schemaVersion, 1);
  assert.equal(diff.rows[0].mrrDelta, 0.5);
  assert.equal(diff.rows[0].recallDeltaAtK["1"], 1);
});

test("validateReport 与 compareReports 拒绝残缺策略字段或非法 ks", () => {
  const evaluator = new RetrievalEvaluator();
  const valid = {
    schemaVersion: 1,
    ks: [1, 3],
    label: "ok",
    strategies: [
      {
        name: "s1",
        mrr: 0.5,
        forbiddenViolations: 0,
        recallAtK: { "1": 0.5, "3": 1 },
        latencyMs: { avg: 1.2 },
      },
    ],
  };

  assert.equal(evaluator.validateReport(valid).label, "ok");

  const invalidCases = [
    { ...valid, ks: [] },
    { ...valid, ks: [1, -2] },
    { ...valid, strategies: [{ name: "s1", mrr: "bad" }] },
    {
      ...valid,
      strategies: [
        {
          name: "s1",
          mrr: 0.5,
          forbiddenViolations: -1,
          recallAtK: { "1": 0.5 },
          latencyMs: { avg: 1 },
        },
      ],
    },
    {
      ...valid,
      strategies: [
        {
          name: "s1",
          mrr: 0.5,
          forbiddenViolations: 0,
          recallAtK: { "1": "nope" },
          latencyMs: { avg: 1 },
        },
      ],
    },
    {
      ...valid,
      strategies: [
        {
          name: "s1",
          mrr: 0.5,
          forbiddenViolations: 0,
          recallAtK: { "1": 1 },
          latencyMs: {},
        },
      ],
    },
  ];

  for (const bad of invalidCases) {
    assert.throws(
      () => evaluator.validateReport(bad),
      (err: unknown) => err instanceof RetrievalEvaluatorError && err.code === "INVALID_REPORT",
    );
    assert.throws(
      () => evaluator.compareReports(valid as never, bad as never),
      (err: unknown) => err instanceof RetrievalEvaluatorError && err.code === "INVALID_REPORT",
    );
  }
});
