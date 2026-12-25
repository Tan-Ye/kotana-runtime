import { describe, expect, it, vi } from "vitest";
import {
  createExecutionControlState,
  type ExecutionControlState,
} from "../../src/domain/execution-control.js";
import type { ExecutionControlStore } from "../../src/ports/execution-control-store.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";

/** 内存存储；记录保存次数。 */
class MemoryStore implements ExecutionControlStore {
  state: ExecutionControlState;
  saves: ExecutionControlState[] = [];

  constructor(initial: ExecutionControlState = createExecutionControlState()) {
    this.state = initial;
  }

  load(): ExecutionControlState {
    return this.state;
  }

  async save(state: ExecutionControlState): Promise<void> {
    this.state = state;
    this.saves.push(state);
  }
}

describe("执行控制应用服务", () => {
  it("急停会持久化、中止已登记运行并调用停止逻辑", async () => {
    const store = new MemoryStore();
    const service = new ExecutionControlService({
      store,
      now: () => "2026-12-08T02:00:00.000Z",
    });
    const controller = new AbortController();
    service.registerRun(controller);
    const stop = vi.fn(async () => 2);
    service.registerStopHandler(stop);

    const result = await service.pause("用户急停");

    expect(result.paused).toBe(true);
    expect(result.stopped).toBe(3);
    expect(controller.signal.aborted).toBe(true);
    expect(stop).toHaveBeenCalledWith("用户急停");
    expect(store.state).toMatchObject({
      paused: true,
      reason: "用户急停",
    });
    expect(store.saves).toHaveLength(1);
  });

  it("重复急停是幂等的，不会重复统计停止数", async () => {
    const store = new MemoryStore();
    const service = new ExecutionControlService({ store });
    const stop = vi.fn(async () => 1);
    service.registerStopHandler(stop);

    expect((await service.pause()).stopped).toBe(1);
    expect((await service.pause()).stopped).toBe(0);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("恢复后重新可接受任务，并持久化", async () => {
    const store = new MemoryStore();
    const service = new ExecutionControlService({ store });

    await service.pause();
    expect(service.isPaused()).toBe(true);

    const status = await service.resume();

    expect(status.paused).toBe(false);
    expect(service.isPaused()).toBe(false);
    expect(store.state).toEqual({ paused: false });
  });

  it("启动时从存储恢复急停状态", () => {
    const store = new MemoryStore({
      paused: true,
      pausedAt: "2026-12-08T02:00:00.000Z",
      reason: "上次急停",
    });
    const service = new ExecutionControlService({ store });

    expect(service.status()).toEqual({
      paused: true,
      pausedAt: "2026-12-08T02:00:00.000Z",
      reason: "上次急停",
    });
  });
});
