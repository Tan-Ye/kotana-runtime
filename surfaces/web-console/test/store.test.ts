import assert from "node:assert/strict";
import { test } from "node:test";
import { KotanaStore } from "../web/src/lib/store.ts";

function bridgeWithDetail(
  getDispatch: (id: string) => Promise<unknown>,
) {
  return { getDispatch } as never;
}

test("同一工单的并发详情读取只发一个请求并写入缓存", async () => {
  let calls = 0;
  let resolve: ((value: unknown) => void) | undefined;
  const pending = new Promise((accept) => {
    resolve = accept;
  });
  const detail = {
    id: "dispatch-1",
    status: "running",
    text: "跑长任务",
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:01.000Z",
  };
  const store = new KotanaStore(
    bridgeWithDetail(async () => {
      calls += 1;
      return pending;
    }),
  );

  const first = store.refreshDispatchDetail("dispatch-1");
  const second = store.refreshDispatchDetail("dispatch-1");
  resolve?.(detail);

  assert.equal(await first, detail);
  assert.equal(await second, detail);
  assert.equal(calls, 1);
  assert.equal(store.getSnapshot().dispatchDetails["dispatch-1"], detail);
});

test("记忆编辑、归档、删除与导出转发到 Runtime，并返回结果", async () => {
  const memory = {
    id: "memory-1",
    type: "fact" as const,
    content: "用户常住上海",
    status: "active" as const,
    createdAt: "2026-12-08T00:00:00.000Z",
    updatedAt: "2026-12-08T00:00:00.000Z",
  };
  const calls: string[] = [];
  const store = new KotanaStore({
    updateMemory: async () => {
      calls.push("update");
      return { ...memory, content: "用户搬到杭州" };
    },
    archiveMemory: async () => {
      calls.push("archive");
      return { ...memory, status: "archived" as const };
    },
    deleteMemory: async () => {
      calls.push("delete");
      return true;
    },
    exportMemories: async () => {
      calls.push("export");
      return '{"schemaVersion":1,"count":1}';
    },
  } as never);

  await assert.doesNotReject(async () => {
    assert.equal(
      (await store.updateMemory("memory-1", { content: "用户搬到杭州" })).content,
      "用户搬到杭州",
    );
    assert.equal((await store.archiveMemory("memory-1")).status, "archived");
    assert.equal(await store.deleteMemory("memory-1"), true);
    assert.equal(await store.exportMemories(), '{"schemaVersion":1,"count":1}');
  });
  assert.deepEqual(calls, ["update", "archive", "delete", "export"]);
});

test("详情读取失败会保留可读错误，不伪装成没有详情", async () => {
  const store = new KotanaStore(
    bridgeWithDetail(async () => {
      throw new Error("Runtime 暂时不可用");
    }),
  );

  await assert.rejects(
    store.refreshDispatchDetail("dispatch-2"),
    /Runtime 暂时不可用/u,
  );
  assert.equal(store.getSnapshot().dispatchDetails["dispatch-2"], null);
  assert.equal(
    store.getSnapshot().dispatchDetailErrors["dispatch-2"],
    "Runtime 暂时不可用",
  );
});

test("handlePushEvent 处理直推快照与失效刷新事件", async () => {
  let sessionCalls = 0;
  let dispatchCalls = 0;
  let detailCalls = 0;
  const store = new KotanaStore({
    listSessions: async () => {
      sessionCalls += 1;
      return [];
    },
    listDispatches: async () => {
      dispatchCalls += 1;
      return [];
    },
    getStewardHistory: async () => [],
    getDispatch: async (id: string) => {
      detailCalls += 1;
      return {
        id,
        status: "running",
        text: "task",
        createdAt: "2026-12-27T00:00:00.000Z",
        updatedAt: "2026-12-27T00:00:01.000Z",
      };
    },
  } as never);

  // 预填充详情缓存以便测试 dispatchId 定向刷新
  await store.refreshDispatchDetail("d-1");
  detailCalls = 0;

  store.handlePushEvent({
    kind: "event",
    schemaVersion: 1,
    topic: "approvals.changed",
    seq: 1,
    at: "2026-12-27T00:00:00.000Z",
    payload: { items: [{ id: "appr-1", status: "pending" }] },
  });
  assert.equal(store.getSnapshot().approvals.length, 1);

  store.handlePushEvent({
    kind: "event",
    schemaVersion: 1,
    topic: "execution-control.changed",
    seq: 2,
    at: "2026-12-27T00:00:00.000Z",
    payload: { status: { paused: true, reason: "测试急停" } },
  });
  assert.equal(store.getSnapshot().executionControl.paused, true);

  store.handlePushEvent({
    kind: "event",
    schemaVersion: 1,
    topic: "storage.warning",
    seq: 3,
    at: "2026-12-27T00:00:00.000Z",
    payload: {
      report: {
        schemaVersion: 1,
        checkedAt: "2026-12-27T00:00:00.000Z",
        status: "warn",
        thresholds: {
          maxFileBytes: 100,
          maxFileLines: 10,
          maxTotalBytes: 200,
          maxTotalLines: 20,
        },
        totalBytes: 150,
        totalLines: 15,
        totalExceeded: false,
        totalReasons: [],
        entries: [],
        exceededIds: ["dispatch-steps"],
        summary: "存在超阈值",
      },
    },
  });
  assert.equal(store.getSnapshot().storageHealth?.status, "warn");

  store.handlePushEvent({
    kind: "event",
    schemaVersion: 1,
    topic: "watch.changed",
    seq: 4,
    at: "2026-12-27T00:00:00.000Z",
    payload: {},
  });
  assert.equal(store.getSnapshot().watchRevision, 1);

  store.handlePushEvent({
    kind: "event",
    schemaVersion: 1,
    topic: "sessions.changed",
    seq: 5,
    at: "2026-12-27T00:00:00.000Z",
    payload: { activeSessionId: "s-next" },
  });
  assert.equal(store.getSnapshot().activeSessionId, "s-next");

  store.handlePushEvent({
    kind: "event",
    schemaVersion: 1,
    topic: "dispatches.changed",
    seq: 6,
    at: "2026-12-27T00:00:00.000Z",
    payload: { dispatchId: "d-1" },
  });

  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.equal(sessionCalls, 1);
  assert.equal(dispatchCalls, 1);
  assert.equal(detailCalls, 1);
});
