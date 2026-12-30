import { describe, expect, it } from "vitest";
import {
  DEFAULT_STDERR_TAIL_MAX_CHARS,
  appendTailText,
  pushBoundedTail,
  truncateTailText,
} from "../../../src/adapters/execution/output-retention.js";

describe("output-retention (KRT-220)", () => {
  it("appendTailText 始终保留真实尾部而非头部", () => {
    let buf = "";
    buf = appendTailText(buf, "A".repeat(10), 12);
    expect(buf).toBe("A".repeat(10));

    buf = appendTailText(buf, "B".repeat(6), 12);
    expect(buf.length).toBe(12);
    expect(buf).toBe("A".repeat(6) + "B".repeat(6));

    buf = appendTailText(buf, "ERROR:final", 12);
    expect(buf).toBe("BERROR:final");
  });

  it("truncateTailText 按默认上限截断尾部", () => {
    const head = "H".repeat(DEFAULT_STDERR_TAIL_MAX_CHARS);
    const tail = "TAIL_MARKER";
    const truncated = truncateTailText(head + tail, DEFAULT_STDERR_TAIL_MAX_CHARS);
    expect(truncated.length).toBe(DEFAULT_STDERR_TAIL_MAX_CHARS);
    expect(truncated.endsWith(tail)).toBe(true);
  });

  it("pushBoundedTail 仅保留最新 N 条", () => {
    const list: number[] = [];
    for (let i = 1; i <= 5; i += 1) {
      pushBoundedTail(list, i, 3);
    }
    expect(list).toEqual([3, 4, 5]);
  });
});
