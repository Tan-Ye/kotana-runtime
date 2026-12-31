import { describe, expect, it } from "vitest";
import {
  REDACTED_VALUE,
  redactControlText,
  redactControlValue,
  summarizeControlParams,
  summarizeControlResult,
} from "../../src/control-plane/redaction.js";

describe("控制面脱敏", () => {
  it("字段级的 API Key 与 token 整值替换", () => {
    expect(
      redactControlValue({
        apiKey: "sk-abcdefghijklmnop",
        token: "plain-token",
        nested: { authorization: "Bearer abcdefghijklmnop", secret: "s3cret" },
      }),
    ).toEqual({
      apiKey: REDACTED_VALUE,
      token: REDACTED_VALUE,
      nested: {
        authorization: REDACTED_VALUE,
        secret: REDACTED_VALUE,
      },
    });
  });

  it("正文类字段截断，长字符串也截断", () => {
    const text = "长".repeat(200);
    const result = redactControlValue({
      text,
      content: text,
      other: "x".repeat(300),
    }) as Record<string, string>;

    expect(result["text"]).not.toBe(text);
    expect(result["text"]?.length).toBeLessThan(text.length);
    expect(result["content"]?.length).toBeLessThan(text.length);
    expect(result["other"]?.length).toBeLessThan(300);
  });

  it("字符串里的已知密钥形态会被替换", () => {
    const redacted = redactControlText(
      "key=sk-abcdefghijklmnopqrstuvwx Authorization: Bearer abcdefghijklmnopqrstuvwx api_key=abcdefgh",
    );

    expect(redacted).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(redacted).not.toContain("Bearer abcdefghijklmnopqrstuvwx");
    expect(redacted).not.toContain("api_key=abcdefgh");
  });

  it("脱敏中文凭据与短口令", () => {
    const redacted = redactControlText(
      "密码：mySecret99 口令=abc12 password=1234",
    );

    expect(redacted).not.toContain("mySecret99");
    expect(redacted).not.toContain("abc12");
    expect(redacted).not.toContain("1234");
    expect(redacted).toContain("[已脱敏]");
  });

  it("参数摘要限制总长度，不会写入全文", () => {
    const summary = summarizeControlParams({ text: "正文".repeat(1000) });

    expect(summary.length).toBeLessThanOrEqual(1000);
    expect(summary).toContain("已截断");
  });

  it("chat.send 结果只记录长度与派活 ID", () => {
    const summary = summarizeControlResult("chat.send", {
      text: "回复".repeat(100),
      dispatch: { id: "dispatch-1" },
      error: null,
      memoryWritten: [{ id: "m1" }],
    });

    expect(summary).not.toContain("回复回复");
    expect(summary).toContain('"textLength":200');
    expect(summary).toContain('"dispatchId":"dispatch-1"');
  });
});
