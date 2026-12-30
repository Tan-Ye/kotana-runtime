import { describe, expect, it } from "vitest";
import { createScopedWriteQueues } from "../../src/runtime/write-queues.js";

describe("createScopedWriteQueues (KRT-206)", () => {
  it("创建 10 个彼此独立的存储域写入队列实例", () => {
    const queues = createScopedWriteQueues();
    const list = Object.values(queues);
    expect(list).toHaveLength(10);
    expect(new Set(list).size).toBe(10);
  });

  it("阻塞 factLogs 或 memory 域时，sessions.drain() 立即完成不被跨类型阻塞", async () => {
    const queues = createScopedWriteQueues();
    let releaseFactLogs!: () => void;
    let releaseMemory!: () => void;
    const factGate = new Promise<void>((resolve) => {
      releaseFactLogs = resolve;
    });
    const memoryGate = new Promise<void>((resolve) => {
      releaseMemory = resolve;
    });

    const factJob = queues.factLogs.enqueue(() => factGate);
    const memoryJob = queues.memory.enqueue(() => memoryGate);

    let sessionsDrained = false;
    await Promise.race([
      queues.sessions.drain().then(() => {
        sessionsDrained = true;
      }),
      new Promise<void>((_, reject) =>
        setTimeout(() => reject(new Error("sessions.drain() 被跨类型队列阻塞")), 200),
      ),
    ]);
    expect(sessionsDrained).toBe(true);

    releaseFactLogs();
    releaseMemory();
    await Promise.all([factJob, memoryJob]);
  });

  it("同一域队列保持严格串行且支持同异步链可重入不死锁", async () => {
    const queues = createScopedWriteQueues();
    const order: string[] = [];

    const first = queues.sessions.enqueue(async () => {
      order.push("outer-start");
      await queues.sessions.enqueue(async () => {
        order.push("inner");
      });
      await queues.sessions.drain();
      order.push("outer-end");
    });
    const second = queues.sessions.enqueue(async () => {
      order.push("second");
    });

    await Promise.all([first, second]);
    expect(order).toEqual(["outer-start", "inner", "outer-end", "second"]);
  });
});
