import { describe, expect, it } from "vitest";
import { normalizeIsoTimestamp } from "../../src/domain/time.js";

describe("时间工具函数", () => {
  it("将带时区的时间转换为 ISO 8601 UTC 字符串", () => {
    expect(
      normalizeIsoTimestamp("2026-11-19T12:00:00+08:00", "测试时间"),
    ).toBe("2026-11-19T04:00:00.000Z");
  });

  it("拒绝无法解析的时间", () => {
    expect(() => normalizeIsoTimestamp("不是时间", "测试时间")).toThrow(
      "测试时间无效",
    );
  });
});
