import { describe, expect, it } from "vitest";
import {
  MAX_LINE_CHARS,
  redactJsonLine,
  redactSecretPatterns,
  redactTextLine,
  redactValue,
} from "../src/index.js";

describe("诊断包脱敏", () => {
  it("敏感字段整值替换", () => {
    const value = redactValue({
      apiKey: "very-secret-key",
      token: "abc",
      authorization: "Bearer xyz",
      password: "p",
      cookie: "c",
      credential: "cred",
    }) as Record<string, unknown>;

    expect(value["apiKey"]).toBe("[REDACTED]");
    expect(value["token"]).toBe("[REDACTED]");
    expect(value["authorization"]).toBe("[REDACTED]");
    expect(value["password"]).toBe("[REDACTED]");
    expect(value["cookie"]).toBe("[REDACTED]");
    expect(value["credential"]).toBe("[REDACTED]");
  });

  it("正文类字段替换为固定占位", () => {
    const value = redactValue({
      text: "用户消息正文",
      content: "文件内容",
      message: "消息",
      prompt: "提示词",
      reply: "回复",
      detail: "细节",
      params: "参数",
      result: "结果",
      stdout: "输出",
      stderr: "错误输出",
    }) as Record<string, unknown>;

    for (const key of Object.keys(value)) {
      expect(value[key]).toBe("[REDACTED_TEXT]");
    }
  });

  it("已知密钥形态被替换", () => {
    expect(redactSecretPatterns("key=sk-abcdefghijklmnopqrstuvwxyz")).toBe(
      "key=sk-***",
    );
    expect(redactSecretPatterns("Authorization: Bearer abcdefghijklmnop")).toBe(
      "Authorization: Bearer ***",
    );
    expect(redactSecretPatterns("api_key=1234567890")).toBe("api_key=***");
  });

  it("普通字符串与会话正文不保留全文", () => {
    const long = "a".repeat(500);
    const value = redactValue({ note: long }) as Record<string, unknown>;
    expect((value["note"] as string).length).toBeLessThanOrEqual(201);
  });

  it("JSONL 行被解析并脱敏", () => {
    const result = redactJsonLine(
      JSON.stringify({
        at: "2026-12-09T10:00:00.000Z",
        level: "info",
        payload: { apiKey: "sk-abcdefghijklmnopqrstuvwxyz", text: "正文" },
      }),
    );

    expect(result.corrupt).toBe(false);
    expect(result.text).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(result.text).not.toContain("正文");
    expect(result.text).toContain("[REDACTED]");
    expect(result.text).toContain("[REDACTED_TEXT]");
  });

  it("损坏 JSON 退回文本脱敏并标记", () => {
    const result = redactJsonLine('{"broken": "sk-abcdefghijklmnopqrstuvwxyz"');

    expect(result.corrupt).toBe(true);
    expect(result.text).toContain("sk-***");
  });

  it("普通文本行脱敏并截断", () => {
    const line = `[2026-12-09T10:00:00.000Z] [error] token=1234567890 ${"x".repeat(2000)}`;
    const result = redactTextLine(line);

    expect(result.text).toContain("token=***");
    expect(result.text.length).toBeLessThanOrEqual(MAX_LINE_CHARS);
    expect(result.text).toContain("[TRUNCATED]");
  });
});
