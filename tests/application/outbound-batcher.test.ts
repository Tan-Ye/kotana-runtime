import { describe, expect, it } from "vitest";
import { OutboundBatcher } from "../../src/application/outbound-batcher.js";

/** 造一个固定时间点，避免测试依赖真实时钟。 */
function at(offsetMs: number): Date {
  return new Date(Date.UTC(2026, 10, 23, 8, 0, 0) + offsetMs);
}

describe("OutboundBatcher", () => {
  it("攒够一整句才发送，太短的片段先留着", () => {
    const batcher = new OutboundBatcher({ minIntervalMs: 0 });

    batcher.push("嗯。");
    expect(batcher.takeReady(at(0))).toEqual([]);

    batcher.push("我先把日志整理一下，");
    expect(batcher.takeReady(at(0))).toEqual(["嗯。我先把日志整理一下，"]);

    batcher.push("再给你结论。");
    // 不足 minLength（缺省 8 个字符）的整句要等流结束才由 flush() 发出。
    expect(batcher.takeReady(at(0))).toEqual([]);
    expect(batcher.flush()).toEqual(["再给你结论。"]);
    expect(batcher.buffered).toBe("");
  });

  it("两次发送之间遵守最小间隔", () => {
    const batcher = new OutboundBatcher({ minIntervalMs: 1_000 });

    batcher.push("第一句话已经够长了。");
    expect(batcher.takeReady(at(0))).toHaveLength(1);

    batcher.push("第二句话也够长了。");
    expect(batcher.takeReady(at(500))).toEqual([]);
    expect(batcher.takeReady(at(1_200))).toEqual(["第二句话也够长了。"]);
  });

  it("超过单条上限时强制切分", () => {
    const batcher = new OutboundBatcher({ minIntervalMs: 0, maxLength: 20 });
    batcher.push("一二三四五六七八九十一二三四五六七八九十一二三四五");

    const [first] = batcher.takeReady(at(0));
    expect(first).toHaveLength(20);
    expect(batcher.buffered).toHaveLength(5);
  });

  it("flush 会把剩下的内容全部取走", () => {
    const batcher = new OutboundBatcher({ minIntervalMs: 0 });
    batcher.push("这句还没结束");
    expect(batcher.takeReady(at(0))).toEqual([]);

    expect(batcher.flush()).toEqual(["这句还没结束"]);
    expect(batcher.buffered).toBe("");
  });

  it("空增量不会产生空消息", () => {
    const batcher = new OutboundBatcher({ minIntervalMs: 0 });
    batcher.push("");
    batcher.push("   ");

    expect(batcher.takeReady(at(0))).toEqual([]);
    expect(batcher.flush()).toEqual([]);
  });
});
