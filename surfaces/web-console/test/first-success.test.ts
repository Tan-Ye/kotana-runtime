import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildDispatchResult,
  executionStage,
  fallbackDispatchError,
  firstSuccessScenarios,
  memoryHintText,
  scenarioForText,
  scenarioRunText,
} from "../web/src/lib/first-success.ts";
import type {
  CapabilitiesView,
  CapabilityScenarioView,
  DispatchRecord,
} from "../web/src/lib/types.ts";

const scenario = (
  overrides: Partial<CapabilityScenarioView> = {},
): CapabilityScenarioView => ({
  id: "app.launch",
  title: "打开一个本机软件",
  prompt: "打开计算器",
  capability: "app.launch",
  capabilityLabel: "启动软件",
  executorId: "kotana",
  executorName: "Kotana 自己做",
  etaLabel: "通常几秒内",
  recommended: true,
  ...overrides,
});

const capabilityView = (
  overrides: Record<string, unknown>,
): CapabilitiesView =>
  ({
    schemaVersion: 1,
    scannedAt: "2026-12-08T00:00:00.000Z",
    self: { id: "kotana", name: "Kotana", capabilities: [] },
    executors: [],
    rules: [],
    examples: [],
    software: { scanned: true, callableCount: 0 },
    ...overrides,
  }) as unknown as CapabilitiesView;

const failedRecord = (
  overrides: Partial<DispatchRecord> = {},
): DispatchRecord => ({
  id: "dispatch-1",
  status: "failed",
  text: "写一个函数",
  createdAt: "2026-12-08T00:00:00.000Z",
  updatedAt: "2026-12-08T00:00:05.000Z",
  ...overrides,
});

test("默认场景按真实可用能力过滤，Provider 未就绪时不展示", () => {
  const capabilities = capabilityView({
    examples: [
      {
        id: "app.launch:calculator",
        text: "打开计算器",
        capability: "app.launch",
        capabilityLabel: "启动软件",
        executorId: "kotana",
        executorName: "Kotana 自己做",
        available: true,
        statusLabel: "可执行",
        reason: "直接执行",
      },
      {
        id: "doc.process",
        text: "整理文档",
        capability: "doc.process",
        capabilityLabel: "文档处理",
        executorId: "doubao",
        executorName: "豆包",
        available: false,
        statusLabel: "未登录",
        reason: "需要登录",
      },
    ],
  });

  const visible = firstSuccessScenarios(capabilities, true);
  assert.deepEqual(
    visible.map((item) => item.id),
    ["app.launch:calculator", "chat.intro"],
  );
  assert.equal(visible[0]?.recommended, true);
  assert.equal(visible[1]?.recommended, false);
  assert.deepEqual(firstSuccessScenarios(capabilities, false), []);
});

test("点击场景执行的就是该场景的提示语", () => {
  const scenarios = [scenario(), scenario({ id: "chat.intro", prompt: "你好" })];

  assert.equal(scenarioRunText(scenarios[0]!), "打开计算器");
  assert.equal(scenarioForText("  打开计算器  ", scenarios)?.id, "app.launch");
  assert.equal(scenarioForText("自己随便说一句", scenarios), null);
});

test("阶段反馈给出正在做什么、派给谁和预计耗时", () => {
  const routing = executionStage(scenario(), 500);
  assert.equal(routing.phase, "routing");
  assert.equal(routing.action, "正在识别任务与执行者");
  assert.equal(routing.executor, "Kotana 自己做");
  assert.equal(routing.eta, "通常几秒内");

  const running = executionStage(
    scenario({
      executorId: "dsh",
      executorName: "dsh",
      capabilityLabel: "代码开发",
      etaLabel: "通常 1–3 分钟",
    }),
    3_000,
  );
  assert.equal(running.phase, "running");
  assert.equal(running.action, "正在代码开发");
  assert.equal(running.executor, "派活给 dsh");
  assert.equal(running.eta, "通常 1–3 分钟");

  const approval = executionStage(null, 5_000, true);
  assert.equal(approval.phase, "approval");
  assert.equal(approval.eta, "确认后继续");
});

test("失败记录没有 error 时也给出可操作错误与重试入口", () => {
  const error = fallbackDispatchError(
    failedRecord({ message: "下游连接被重置" }),
  );

  assert.ok(error);
  assert.equal(error?.title, "任务没有完成");
  assert.equal(error?.message, "下游连接被重置");
  assert.equal(error?.retryable, true);
  assert.deepEqual(error?.actions[0], {
    kind: "retry-dispatch",
    dispatchId: "dispatch-1",
  });
  assert.equal(error?.actions[1]?.kind, "open-view");

  const timedOut = fallbackDispatchError(
    failedRecord({ status: "timed-out" }),
  );
  assert.equal(timedOut?.code, "EXECUTION_TIMEOUT");

  assert.equal(
    fallbackDispatchError(failedRecord({ status: "running" })),
    undefined,
  );
});

test("成功结果包含正文、产物、耗时与记忆提示", () => {
  const result = buildDispatchResult(
    {
      id: "dispatch-2",
      status: "completed",
      text: "写一个函数",
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:03.500Z",
      conclusion: "已生成 add.ts",
      artifacts: [
        { label: "add.ts", path: "C:/work/add.ts", kind: "file" },
      ],
    },
    [{ id: "memory-1", type: "event", content: "派活「写一个函数」已完成" }],
  );

  assert.equal(result.body, "已生成 add.ts");
  assert.equal(result.artifacts.length, 1);
  assert.equal(result.artifacts[0]?.path, "C:/work/add.ts");
  assert.equal(result.durationMs, 3_500);
  assert.equal(result.error, undefined);
  assert.equal(result.memories.length, 1);
  assert.equal(memoryHintText(result.memories[0]!), "派活「写一个函数」已完成");
});

test("有 durationMs 时优先使用后端耗时", () => {
  const result = buildDispatchResult(
    {
      id: "dispatch-3",
      status: "completed",
      text: "打开网页",
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:30.000Z",
      durationMs: 1_200,
    },
  );

  assert.equal(result.durationMs, 1_200);
});
