import { mkdtemp, readFile, rm } from "node:fs/promises";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DispatchJournalError,
  FileDispatchRecordStore,
} from "../../../src/adapters/persistence/file-dispatch-record-store.js";

const dirs: string[] = [];

async function createStore(): Promise<{
  dataDir: string;
  store: FileDispatchRecordStore;
}> {
  const dataDir = await mkdtemp(join(tmpdir(), "kotana-dispatch-"));
  dirs.push(dataDir);

  return { dataDir, store: new FileDispatchRecordStore({ dataDir }) };
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("FileDispatchRecordStore", () => {
  it("归并生命周期事件并保留最新状态", async () => {
    const { store } = await createStore();

    await store.append({
      schemaVersion: 1,
      id: "dispatch-1",
      status: "submitted",
      at: "2026-12-03T00:00:00.000Z",
      text: "修复登录页",
    });
    await store.append({
      schemaVersion: 1,
      id: "dispatch-1",
      status: "running",
      at: "2026-12-03T00:00:01.000Z",
      text: "修复登录页",
      agentId: "dsh",
      cwd: "D:/work",
    });
    await store.append({
      schemaVersion: 1,
      id: "dispatch-1",
      status: "completed",
      at: "2026-12-03T00:00:02.000Z",
      text: "修复登录页",
      exitCode: 0,
      conclusion: "已修好登录页",
    });

    const record = await store.get("dispatch-1");

    expect(record?.status).toBe("completed");
    expect(record?.agentId).toBe("dsh");
    expect(record?.cwd).toBe("D:/work");
    expect(record?.exitCode).toBe(0);
    expect(record?.conclusion).toBe("已修好登录页");
    expect(record?.events).toHaveLength(3);
  });

  it("limit=0 返回空列表，不会隐式改成 1", async () => {
    const { store } = await createStore();

    await store.append({
      schemaVersion: 1,
      id: "dispatch-limit",
      status: "completed",
      at: "2026-12-03T00:00:00.000Z",
      text: "任务",
    });

    expect(await store.list(0)).toEqual([]);
    await expect(store.list(-1)).rejects.toThrow(RangeError);
  });

  it("JSONL 损坏时抛出带文件和行号的稳定错误", async () => {
    const { dataDir, store } = await createStore();
    const filePath = join(dataDir, "steward", "dispatch-events.jsonl");

    await store.append({
      schemaVersion: 1,
      id: "dispatch-good",
      status: "completed",
      at: "2026-12-03T00:00:00.000Z",
      text: "正常任务",
    });
    await fs.promises.appendFile(filePath, "{坏 JSON\n", "utf8");

    await expect(store.list()).rejects.toMatchObject({
      name: "DispatchJournalError",
      code: "CORRUPT",
      lineNumber: 2,
    } satisfies Partial<DispatchJournalError>);
  });

  it("步骤上限跨 Runtime 实例保持为 200 条", async () => {
    const { dataDir, store } = await createStore();
    const step = (index: number) => ({
      schemaVersion: 1 as const,
      dispatchId: "dispatch-step-cap",
      at: new Date(2026, 11, 3, 0, 0, index).toISOString(),
      kind: "status" as const,
      title: "步骤 " + index,
    });

    for (let index = 0; index < 200; index += 1) {
      await store.appendStep(step(index));
    }

    const restarted = new FileDispatchRecordStore({ dataDir });
    await restarted.appendStep(step(200));

    expect(await restarted.getSteps("dispatch-step-cap")).toHaveLength(200);
  });

  it("取消请求与终态在写队列中仲裁，完成结果不能覆盖取消", async () => {
    const { store } = await createStore();

    await store.append({
      schemaVersion: 1,
      id: "dispatch-race",
      status: "running",
      at: "2026-12-03T00:00:00.000Z",
      text: "跑长任务",
    });

    await expect(
      store.requestCancellation({
        schemaVersion: 1,
        id: "dispatch-race",
        status: "cancellation-requested",
        at: "2026-12-03T00:00:01.000Z",
        text: "跑长任务",
        message: "用户取消",
      }),
    ).resolves.toMatchObject({ accepted: true, status: "cancellation-requested" });

    await expect(
      store.tryAppendTerminal({
        schemaVersion: 1,
        id: "dispatch-race",
        status: "completed",
        at: "2026-12-03T00:00:02.000Z",
        text: "跑长任务",
      }),
    ).resolves.toEqual({ applied: false, status: "cancellation-requested" });

    await expect(
      store.tryAppendTerminal({
        schemaVersion: 1,
        id: "dispatch-race",
        status: "cancelled",
        at: "2026-12-03T00:00:03.000Z",
        text: "跑长任务",
        message: "用户取消",
      }),
    ).resolves.toEqual({ applied: true, status: "cancelled" });

    await expect(store.get("dispatch-race")).resolves.toMatchObject({ status: "cancelled" });
  });
  it("把重启前未完成的派活标记为失败", async () => {
    const { store } = await createStore();

    await store.append({
      schemaVersion: 1,
      id: "dispatch-running",
      status: "submitted",
      at: "2026-12-03T00:00:00.000Z",
      text: "跑长任务",
    });
    await store.append({
      schemaVersion: 1,
      id: "dispatch-running",
      status: "running",
      at: "2026-12-03T00:00:01.000Z",
      text: "跑长任务",
    });
    await store.append({
      schemaVersion: 1,
      id: "dispatch-done",
      status: "completed",
      at: "2026-12-03T00:00:02.000Z",
      text: "已完成",
    });

    expect(await store.recoverInterrupted()).toBe(1);

    const recovered = await store.get("dispatch-running");
    expect(recovered?.status).toBe("failed");
    expect(recovered?.message).toContain("Runtime 已重启");

    const done = await store.get("dispatch-done");
    expect(done?.status).toBe("completed");
    expect(await store.recoverInterrupted()).toBe(0);
  });

  it("验收报告单独写入主界面使用的 JSONL", async () => {
    const { dataDir, store } = await createStore();

    await store.appendReport("2026-12-03T00:00:00.000Z", {
      outcome: "done",
      speech: "干完了",
    });

    const content = await readFile(
      join(dataDir, "steward", "dispatches.jsonl"),
      "utf8",
    );
    const lines = content.trim().split(/\r?\n/u);

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({
      at: "2026-12-03T00:00:00.000Z",
      report: { outcome: "done", speech: "干完了" },
    });
  });

  it("列出最近的派活，最新在前", async () => {
    const { store } = await createStore();

    await store.append({
      schemaVersion: 1,
      id: "older",
      status: "completed",
      at: "2026-12-03T00:00:00.000Z",
      text: "旧任务",
    });
    await store.append({
      schemaVersion: 1,
      id: "newer",
      status: "running",
      at: "2026-12-03T00:00:05.000Z",
      text: "新任务",
    });

    const records = await store.list(10);

    expect(records.map((record) => record.id)).toEqual(["newer", "older"]);
  });

  it("保存中间步骤并在 get 时合并，list 不读步骤", async () => {
    const { store } = await createStore();

    await store.append({
      schemaVersion: 1,
      id: "dispatch-steps",
      status: "running",
      at: "2026-12-03T00:00:00.000Z",
      text: "跑长任务",
    });
    await store.appendStep({
      schemaVersion: 1,
      dispatchId: "dispatch-steps",
      at: "2026-12-03T00:00:01.000Z",
      kind: "tool_call",
      title: "工具调用：read_file",
      toolName: "read_file",
      toolCallId: "call-1",
    });
    await store.appendStep({
      schemaVersion: 1,
      dispatchId: "dispatch-steps",
      at: "2026-12-03T00:00:02.000Z",
      kind: "tool_result",
      title: "工具结果：read_file",
      detail: "读取成功",
    });

    const record = await store.get("dispatch-steps");
    expect(record?.steps?.map((step) => step.kind)).toEqual([
      "tool_call",
      "tool_result",
    ]);

    const [listed] = await store.list(10);
    expect(listed?.steps).toBeUndefined();

    const batch = await store.listSteps(["dispatch-steps", "missing"]);
    expect(batch).toHaveLength(2);
  });

  it("保存可操作错误、耗时、产物与重试来源", async () => {
    const { store } = await createStore();

    await store.append({
      schemaVersion: 1,
      id: "dispatch-error",
      status: "failed",
      at: "2026-12-03T00:00:00.000Z",
      text: "修复登录页",
      durationMs: 12_000,
      retryOf: "dispatch-old",
      artifacts: [
        { label: "login.ts", path: "D:/work/login.ts", kind: "file" },
      ],
      error: {
        code: "EXECUTION_FAILED",
        title: "任务没有完成",
        message: "下游执行失败",
        retryable: true,
        actions: [
          { kind: "retry-dispatch", dispatchId: "dispatch-error" },
        ],
      },
    });

    const record = await store.get("dispatch-error");

    expect(record?.durationMs).toBe(12_000);
    expect(record?.retryOf).toBe("dispatch-old");
    expect(record?.artifacts?.[0]?.path).toBe("D:/work/login.ts");
    expect(record?.error?.code).toBe("EXECUTION_FAILED");
    expect(record?.error?.actions[0]?.kind).toBe("retry-dispatch");
  });
});
