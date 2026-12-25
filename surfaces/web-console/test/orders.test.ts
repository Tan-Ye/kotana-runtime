import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canCancelOrder,
  canRetryOrder,
  dispatchToOrder,
  filterOrders,
  mergeDispatchOrder,
  resolveSelectedOrder,
} from "../web/src/lib/orders.ts";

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

test("工单状态筛选、关键词检索与右侧详情同步回退", () => {
  const running = dispatchToOrder({
    id: "dispatch-run",
    status: "running",
    text: "修复登录页样式",
    agentId: "dsh",
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:01:00.000Z",
  });
  const done = dispatchToOrder({
    id: "dispatch-done",
    status: "completed",
    text: "整理周报文档",
    agentId: "doubao",
    createdAt: "2026-12-25T09:00:00.000Z",
    updatedAt: "2026-12-25T09:05:00.000Z",
  });
  const failed = dispatchToOrder({
    id: "dispatch-fail",
    status: "failed",
    text: "部署测试环境",
    agentId: "dsh",
    createdAt: "2026-12-25T08:00:00.000Z",
    updatedAt: "2026-12-25T08:02:00.000Z",
  });
  const orders = [running, done, failed];

  const onlyFailed = filterOrders(orders, "failed");
  assert.deepEqual(
    onlyFailed.map((item) => item.id),
    ["dispatch-fail"],
  );
  // 原先选中 done，切到 failed 筛选后必须同步回退到当前筛选第一项，不再停留在 done。
  assert.equal(resolveSelectedOrder(onlyFailed, "dispatch-done")?.id, "dispatch-fail");

  const emptyApproval = filterOrders(orders, "approval");
  assert.equal(resolveSelectedOrder(emptyApproval, "dispatch-done"), null);

  const byAgent = filterOrders(orders, "all", "DOUBAO");
  assert.deepEqual(
    byAgent.map((item) => item.id),
    ["dispatch-done"],
  );
});

test("取消与重试按钮可用性严格遵循状态机边界", () => {
  const running = dispatchToOrder({
    id: "d-1",
    status: "running",
    text: "运行中",
    createdAt: "2026-12-25T08:00:00.000Z",
    updatedAt: "2026-12-25T08:00:00.000Z",
  });
  const cancelling = dispatchToOrder({
    id: "d-2",
    status: "cancellation-requested",
    text: "取消中",
    createdAt: "2026-12-25T08:00:00.000Z",
    updatedAt: "2026-12-25T08:00:00.000Z",
  });
  const failed = dispatchToOrder({
    id: "d-3",
    status: "failed",
    text: "已失败",
    createdAt: "2026-12-25T08:00:00.000Z",
    updatedAt: "2026-12-25T08:00:00.000Z",
  });
  const completed = dispatchToOrder({
    id: "d-4",
    status: "completed",
    text: "已完成",
    createdAt: "2026-12-25T08:00:00.000Z",
    updatedAt: "2026-12-25T08:00:00.000Z",
  });

  assert.equal(canCancelOrder(running), true);
  assert.equal(canRetryOrder(running), false);

  assert.equal(canCancelOrder(cancelling), false);
  assert.equal(canRetryOrder(cancelling), false);

  assert.equal(canCancelOrder(failed), false);
  assert.equal(canRetryOrder(failed), true);

  assert.equal(canCancelOrder(completed), false);
  assert.equal(canRetryOrder(completed), false);
});
