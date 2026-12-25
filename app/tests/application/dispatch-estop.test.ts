import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DispatchService } from "../../src/application/dispatch-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import {
  createExecutionControlState,
  ExecutionPausedError,
} from "../../src/domain/execution-control.js";
import type { ExecutionControlStore } from "../../src/ports/execution-control-store.js";
import type { ExecutionControlState } from "../../src/domain/execution-control.js";
import { FileDispatchRecordStore } from "../../src/adapters/persistence/file-dispatch-record-store.js";
import type { StewardService } from "../../src/application/steward-service.js";
import type { HostActionExecutor } from "../../src/ports/host-action-executor.js";

const dirs: string[] = [];

/** 内存急停存储。 */
class MemoryControlStore implements ExecutionControlStore {
  state: ExecutionControlState = createExecutionControlState();

  load(): ExecutionControlState {
    return this.state;
  }

  async save(state: ExecutionControlState): Promise<void> {
    this.state = state;
  }
}

/** 构造一个正在等待 signal 的派活执行器。 */
async function createService(options: {
  readonly stewardBehavior?: "wait-abort" | "instant";
} = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "kotana-estop-"));
  dirs.push(dataDir);
  const journal = new FileDispatchRecordStore({ dataDir });
  const control = new ExecutionControlService({ store: new MemoryControlStore() });
  const hostCalls: string[] = [];

  const hostActions: HostActionExecutor = {
    async run(action) {
      hostCalls.push(action.action);
      return {
        ok: true,
        action: action.action,
        target: "target",
        durationMs: 1,
      };
    },
  };

  const steward = {
    submit(input: { text: string; context?: Record<string, string> }) {
      return {
        id: "task-1",
        text: input.text,
        context: input.context ?? {},
        createdAt: "2026-12-08T00:00:00.000Z",
      };
    },
    async dispatch(
      _task: unknown,
      dispatchOptions: { signal?: AbortSignal },
    ) {
      if (options.stewardBehavior === "instant") {
        return doneResult();
      }

      return new Promise((resolve) => {
        const finish = (): void => {
          resolve({
            task: { id: "task-1", text: "", context: {}, createdAt: "" },
            outcome: "cancelled",
            text: "已取消",
            speech: "已停止",
            durationMs: 1,
            eventCount: 0,
            exitCode: null,
            stdout: "",
            stderr: "",
            toolCalls: [],
            conclusion: "已取消",
          });
        };

        if (dispatchOptions.signal?.aborted === true) {
          finish();
          return;
        }

        dispatchOptions.signal?.addEventListener("abort", finish, { once: true });
      });
    },
  } as unknown as StewardService;

  const service = new DispatchService({
    hostActions,
    steward,
    journal,
    cwd: "D:/work",
    control,
    prepareAgentJob: async () => ({
      kind: "agent",
      capability: "code.dev",
      capabilityLabel: "代码开发",
      agentId: "dsh",
      agentName: "dsh",
      toolCatalog: "## 可调用工具",
    }),
    runDesktopTask: async (input) => {
      input.notify?.(`[桌面] ${input.text}\n`);
      return {
        status: "done",
        text: `桌面完成：${input.text}`,
        rounds: 1,
        toolCalls: 0,
      };
    },
    now: () => "2026-12-08T00:00:00.000Z",
  });

  return { service, journal, control, hostCalls };
}

/** 一条成功的验收结果。 */
function doneResult() {
  return {
    task: { id: "task-1", text: "", context: {}, createdAt: "" },
    outcome: "done",
    text: "完成",
    speech: "干完了",
    durationMs: 5,
    eventCount: 0,
    exitCode: 0,
    stdout: "ok",
    stderr: "",
    toolCalls: [],
    conclusion: "完成",
  };
}

/** 轮询直到派活进入指定条件。 */
async function waitFor(
  journal: FileDispatchRecordStore,
  id: string,
  predicate: (status: string) => boolean,
): Promise<void> {
  for (let index = 0; index < 200; index += 1) {
    const record = await journal.get(id);
    if (record !== null && predicate(record.status)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error(`等待派活 ${id} 状态超时`);
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("全局急停与派活终态", () => {
  it("急停把运行中的任务落到 cancelled，并保留已完成步骤", async () => {
    const { service, journal, control } = await createService();
    const handle = await service.start("写一个脚本");
    await waitFor(journal, handle.id, (status) => status === "running");

    const result = await control.pause("用户急停");

    expect(result.paused).toBe(true);
    expect(result.stopped).toBeGreaterThanOrEqual(1);
    await waitFor(journal, handle.id, (status) => status === "cancelled");

    const record = await journal.get(handle.id);
    expect(record?.status).toBe("cancelled");
    expect(record?.message).toBe("用户急停");
    expect((record?.steps ?? []).length).toBeGreaterThan(0);
  });

  it("急停会补齐排队中（非终态）任务的终态，不留僵尸记录", async () => {
    const { service, journal, control } = await createService();
    await journal.append({
      schemaVersion: 1,
      id: "queued-1",
      status: "submitted",
      at: "2026-12-08T00:00:00.000Z",
      text: "排队中的任务",
    });

    await control.pause();

    const record = await journal.get("queued-1");
    expect(record?.status).toBe("cancelled");
    expect(record?.message).toBe("用户急停");
    expect(service).toBeDefined();
  });

  it("急停期间拒绝新任务，恢复后重新接受", async () => {
    const { service, control } = await createService({ stewardBehavior: "instant" });

    await control.pause();
    await expect(service.run("新任务")).rejects.toBeInstanceOf(
      ExecutionPausedError,
    );

    await control.resume();
    const outcome = await service.run("新任务");

    expect(outcome.status).toBe("completed");
  });

  it("对外动作的预览先展示目标与地址，拒绝时不执行", async () => {
    const { service, journal, hostCalls } = await createService();
    const steps: string[] = [];
    const outcome = await service.run("打开 https://example.com/docs", {
      approveDesktopWrite: async (input) => {
        steps.push(input.preview?.summary ?? "");
        return false;
      },
    });

    expect(outcome.status).toBe("cancelled");
    expect(hostCalls).toEqual([]);
    expect(steps[0]).toContain("https://example.com/docs");
  });

  it("预览与实际执行一致：批准后按同一目标打开地址", async () => {
    const { service, hostCalls } = await createService();
    let approvedTarget = "";
    const outcome = await service.run("打开 https://example.com/docs", {
      approveDesktopWrite: async (input) => {
        approvedTarget = input.preview?.address ?? "";
        return true;
      },
    });

    expect(outcome.status).toBe("completed");
    expect(hostCalls).toEqual(["browser.open"]);
    expect(approvedTarget).toBe("https://example.com/docs");
  });
});
