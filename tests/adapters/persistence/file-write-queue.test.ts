import { describe, expect, it } from "vitest";
import { FileWriteQueue } from "../../../src/adapters/persistence/file-write-queue.js";

describe("FileWriteQueue", () => {
  it("按提交顺序执行文件写入操作", async () => {
    const queue = new FileWriteQueue();
    const order: string[] = [];

    const first = queue.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push("first");
    });
    const second = queue.enqueue(async () => {
      order.push("second");
    });

    await Promise.all([first, second]);
    expect(order).toEqual(["first", "second"]);
  });

  it("单个写入失败后不会阻塞后续操作", async () => {
    const queue = new FileWriteQueue();
    const order: string[] = [];

    const failed = queue.enqueue(async () => {
      order.push("failed");
      throw new Error("写入失败");
    });
    const succeeded = queue.enqueue(async () => {
      order.push("succeeded");
    });

    await expect(failed).rejects.toThrow("写入失败");
    await expect(succeeded).resolves.toBeUndefined();
    await expect(queue.drain()).resolves.toBeUndefined();
    expect(order).toEqual(["failed", "succeeded"]);
  });
});
