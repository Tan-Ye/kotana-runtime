import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatchToOrder, mergeDispatchOrder } from "../web/src/lib/orders.ts";

test("派活列表能展示取消请求中的状态", () => {
  const order = dispatchToOrder({
    id: "dispatch-1",
    status: "cancellation-requested",
    text: "跑长任务",
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:01.000Z",
  });

  assert.equal(order.statusLabel, "取消中");
  assert.equal(order.tone, "running");
});

test("打开详情后用完整步骤覆盖列表摘要且保留验收话术", () => {
  const summary = dispatchToOrder({
    id: "dispatch-1",
    status: "running",
    text: "修改项目",
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:01.000Z",
  });
  const merged = mergeDispatchOrder(summary, {
    id: "dispatch-1",
    status: "completed",
    text: "修改项目",
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:02.000Z",
    conclusion: "已完成并通过验证",
    steps: [
      {
        schemaVersion: 1,
        dispatchId: "dispatch-1",
        at: "2026-12-06T00:00:01.500Z",
        kind: "tool_call",
        title: "工具调用：read_file",
      },
    ],
    events: [],
  });

  assert.equal(merged.statusLabel, "已完成");
  assert.equal(merged.reportText, "已完成并通过验证");
  assert.equal(merged.speech, null);
  assert.equal(merged.steps.length, 1);
});
