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
