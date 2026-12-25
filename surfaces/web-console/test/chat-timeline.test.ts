import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EXECUTOR_STATUS_META,
  MEMORY_TYPE_LABELS,
  STEP_KIND_BADGES,
  approvalOriginLabel,
  buildChatTimeline,
  createDispatchChatEvent,
  createErrorChatEvent,
  createMemoryChatEvent,
  createOutputChatEvent,
  messageOriginLabel,
  syncDispatchEvents,
} from "../web/src/lib/chat-timeline.ts";
import type {
  ApprovalOrigin,
  CapabilityExecutorStatus,
  DispatchStepKind,
  MemoryType,
} from "../web/src/lib/types.ts";

test("记忆分类、步骤类型、执行者状态与审批来源的所有领域枚举均有对应映射", () => {
  const memoryTypes: readonly MemoryType[] = [
    "fact",
    "preference",
    "instruction",
    "event",
    "note",
  ];
  for (const type of memoryTypes) {
    assert.ok(MEMORY_TYPE_LABELS[type].length > 0);
  }

  const stepKinds: readonly DispatchStepKind[] = [
    "status",
    "thinking",
    "tool_call",
    "tool_result",
    "text",
    "final",
  ];
  for (const kind of stepKinds) {
    assert.ok(kind in STEP_KIND_BADGES);
  }

  const executorStatuses: readonly CapabilityExecutorStatus[] = [
    "available",
    "needs_login",
    "not_invokable",
    "missing",
    "error",
  ];
  for (const status of executorStatuses) {
    assert.ok(EXECUTOR_STATUS_META[status].dotColor.startsWith("var("));
  }

  const origins: readonly ApprovalOrigin[] = ["cli", "qq", "web"];
  assert.deepEqual(
    origins.map((origin) => approvalOriginLabel(origin)),
    ["CLI", "QQ 私聊", "值班台"],
  );
  assert.equal(messageOriginLabel({ origin: "qq" }), "来自 QQ 私聊");
  assert.equal(messageOriginLabel({ origin: "cli" }), "来自 CLI");
  assert.equal(messageOriginLabel({ origin: "web" }), "来自 值班台");
});

test("buildChatTimeline 与 syncDispatchEvents 精确生成五种时间线项并同步最新派活状态", () => {
  const dispatchEvent = createDispatchChatEvent(
    {
      id: "dsp-1",
      status: "running",
      text: "检查类型",
      capabilityLabel: "代码开发",
      agentId: "dsh",
      agentName: "dsh headless",
      createdAt: "2026-12-24T08:00:01.000Z",
      updatedAt: "2026-12-24T08:00:02.000Z",
    },
    "检查类型",
    "已派给 dsh",
    [{ id: "mem-1", type: "event", content: "执行类型检查" }],
  );
  const memoryEvent = createMemoryChatEvent(
    [{ id: "mem-2", type: "preference", content: "偏好简洁界面" }],
    "2026-12-24T08:00:03.000Z",
  );
  const outputEvent = createOutputChatEvent(
    "系统帮助文本",
    "2026-12-24T08:00:04.000Z",
  );
  const errEvent = createErrorChatEvent(
    "连接超时",
    null,
    "2026-12-24T08:00:05.000Z",
  );

  const synced = syncDispatchEvents(
    [dispatchEvent, memoryEvent, outputEvent, errEvent],
    [],
    {
      "dsp-1": {
        id: "dsp-1",
        status: "completed",
        text: "检查类型",
        capabilityLabel: "代码开发",
        agentId: "dsh",
        agentName: "dsh headless",
        durationMs: 4200,
        createdAt: "2026-12-24T08:00:01.000Z",
        updatedAt: "2026-12-24T08:00:06.000Z",
        steps: [
          {
            schemaVersion: 1,
            dispatchId: "dsp-1",
            at: "2026-12-24T08:00:04.000Z",
            kind: "tool_call",
            title: "运行 pnpm typecheck",
          },
        ],
        artifacts: [
          { label: "tsconfig.json", path: "web/tsconfig.json", kind: "file" },
        ],
      },
    },
  );

  const timeline = buildChatTimeline(
    [
      {
        id: "u-1",
        role: "user",
        content: "帮我检查类型",
        metadata: { origin: "qq" },
        createdAt: "2026-12-24T08:00:00.000Z",
      },
      {
        id: "a-1",
        role: "assistant",
        content: "全部通过！",
        metadata: { proactive: true },
        createdAt: "2026-12-24T08:00:02.500Z",
      },
    ],
    synced,
  );

  assert.deepEqual(
    timeline.map((item) => item.kind),
    [
      "user-message",
      "dispatch-card",
      "assistant-message",
      "memory-card",
      "system-card",
      "system-card",
    ],
  );

  const card = timeline[1];
  assert.equal(card?.kind, "dispatch-card");
  if (card?.kind === "dispatch-card") {
    assert.equal(card.event.status, "completed");
    assert.equal(card.event.tone, "done");
    assert.equal(card.event.durationMs, 4200);
    assert.equal(card.event.steps.length, 1);
    assert.equal(card.event.artifacts.length, 1);
    assert.equal(card.event.memories.length, 1);
  }
});
