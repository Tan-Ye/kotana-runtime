import { describe, expect, it } from "vitest";
import {
  parseDesktopEnvelope,
  redactSensitiveText,
  truncateText,
} from "../../../src/adapters/desktop/desktop-result.js";

describe("parseDesktopEnvelope", () => {
  it("解析成功结果并保留 data", () => {
    const result = parseDesktopEnvelope(
      JSON.stringify({
        version: "2.7",
        ok: true,
        command: "snapshot",
        data: { snapshot_id: "s1", ref_count: 3 },
      }),
      "desktop_snapshot",
      { startedAt: 0 },
    );

    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ snapshot_id: "s1", ref_count: 3 });
    expect(result.text).toContain("ref_count");
  });

  it("解析业务错误和 retry 建议", () => {
    const result = parseDesktopEnvelope(
      JSON.stringify({
        ok: false,
        error: {
          code: "STALE_REF",
          message: "ref is stale",
          disposition: { retry: "snapshot-required" },
        },
      }),
      "desktop_click",
    );

    expect(result.ok).toBe(false);
    expect(result.error).toEqual({
      code: "STALE_REF",
      message: "ref is stale",
      retry: "snapshot-required",
    });
  });

  it("多行输出取最后一个 JSON 对象", () => {
    const result = parseDesktopEnvelope(
      `${JSON.stringify({ ok: true, data: { step: 1 } })}\n${JSON.stringify({
        ok: true,
        data: { step: 2 },
      })}`,
      "desktop_wait",
    );

    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ step: 2 });
  });

  it("无效输出返回结构化失败", () => {
    const result = parseDesktopEnvelope("not json", "desktop_get");

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("INVALID_OUTPUT");
  });
});

describe("redactSensitiveText", () => {
  it("遮盖常见密钥形态", () => {
    const text =
      "key=sk-1234567890abcdefghij token=abcd1234efgh5678 password: hunter2hunter2";
    const redacted = redactSensitiveText(text);

    expect(redacted).not.toContain("sk-1234567890abcdefghij");
    expect(redacted).not.toContain("hunter2hunter2");
    expect(redacted).toContain("sk-***");
  });
});

describe("truncateText", () => {
  it("截断后提示原始长度", () => {
    const text = "x".repeat(100);
    const truncated = truncateText(text, 20);

    expect(truncated.length).toBeGreaterThan(20);
    expect(truncated).toContain("原始长度 100");
  });

  it("短文本保持不变", () => {
    expect(truncateText("hello", 20)).toBe("hello");
  });
});
