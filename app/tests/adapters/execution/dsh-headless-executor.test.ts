import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyHeadlessResult,
  parseHeadlessEvent,
  readDshCredential,
  resolveHeadlessEnv,
} from "../../../src/adapters/execution/dsh-headless-executor.js";
import { evaluateExecutionResult } from "../../../src/adapters/execution/result-classification.js";

describe("parseHeadlessEvent", () => {
  it("解析 final 事件", () => {
    const event = parseHeadlessEvent(
      '{"type":"final","sessionId":"s1","reason":{"kind":"completed"},"text":"2"}',
      () => "2026-11-27T13:00:00.000Z",
    );

    expect(event?.kind).toBe("final");
    expect(event?.raw["text"]).toBe("2");
    expect(event?.at).toBe("2026-11-27T13:00:00.000Z");
  });

  it("解析状态与工具事件", () => {
    expect(
      parseHeadlessEvent('{"type":"status","phase":"turn_start","turn":1}')?.kind,
    ).toBe("status");
    expect(
      parseHeadlessEvent('{"type":"tool_call","callId":"c1","tool":"bash","input":{}}')
        ?.kind,
    ).toBe("tool_call");
  });

  it("忽略空行、非 JSON 与未知结构", () => {
    expect(parseHeadlessEvent("")).toBeNull();
    expect(parseHeadlessEvent("[llm-deepseek-api-key] noise")).toBeNull();
    expect(parseHeadlessEvent("[1,2,3]")).toBeNull();
  });

  it("未知 type 归为 status", () => {
    const event = parseHeadlessEvent('{"type":"something-new"}');
    expect(event?.kind).toBe("status");
  });
});

describe("classifyHeadlessResult", () => {
  it("按回传格式判定", () => {
    expect(
      classifyHeadlessResult({
        timedOut: false,
        text: "完成：查完了\n- 14:00 到 16:00 在写代码",
        reasonKind: "completed",
        exitCode: 0,
      }),
    ).toBe("done");

    expect(
      classifyHeadlessResult({
        timedOut: false,
        text: "未完成：缺 events.db 读取权限",
        reasonKind: "completed",
        exitCode: 0,
      }),
    ).toBe("failed");

    expect(
      classifyHeadlessResult({
        timedOut: false,
        text: "需要授权：写入 D:/other/a.txt",
        reasonKind: "completed",
        exitCode: 0,
      }),
    ).toBe("needs-approval");
  });

  it("没按格式但正常结束时按完成算", () => {
    expect(
      classifyHeadlessResult({
        timedOut: false,
        text: "14:00 到 16:00 在写代码。",
        reasonKind: "completed",
        exitCode: 0,
      }),
    ).toBe("done");
  });

  it("超时优先", () => {
    expect(
      classifyHeadlessResult({
        timedOut: true,
        text: "完成：其实还没完",
        reasonKind: "completed",
        exitCode: 1,
      }),
    ).toBe("timed-out");
  });

  it("异常结束判失败", () => {
    expect(
      classifyHeadlessResult({
        timedOut: false,
        text: "",
        reasonKind: "error",
        exitCode: 1,
      }),
    ).toBe("failed");
  });

  it("KRT-219：三层结果区分进程退出、自述与验收（非零退出即使自述完成也判失败）", () => {
    expect(
      evaluateExecutionResult({
        timedOut: false,
        exitCode: 1,
        text: "完成：其实进程崩了",
      }),
    ).toEqual({
      processExit: "exited-nonzero",
      selfReport: "done",
      acceptance: "failed",
    });
    expect(
      evaluateExecutionResult({
        timedOut: false,
        exitCode: 0,
        text: "无格式但正常结束",
        acceptUnformattedOnCompleted: true,
      }),
    ).toEqual({
      processExit: "exited-zero",
      selfReport: "unformatted",
      acceptance: "done",
    });
  });
});

describe("readDshCredential / resolveHeadlessEnv", () => {
  function writeCredentials(content: string): string {
    const home = mkdtempSync(join(tmpdir(), "kotana-dsh-home-"));
    mkdirSync(join(home, ".dsh"), { recursive: true });
    writeFileSync(join(home, ".dsh", ".credentials.yaml"), content, "utf8");
    return home;
  }

  it("从 refs 段读取带引号的凭据", () => {
    const home = writeCredentials(
      ['version: 1', 'refs:', '  DEEPSEEK_API_KEY: "sk-test-123"', '  OTHER: plain'].join("\n"),
    );

    expect(readDshCredential("DEEPSEEK_API_KEY", home)).toBe("sk-test-123");
    expect(readDshCredential("OTHER", home)).toBe("plain");
    expect(readDshCredential("MISSING", home)).toBeUndefined();
  });

  it("凭据文件不存在时返回 undefined", () => {
    expect(readDshCredential("DEEPSEEK_API_KEY", join(tmpdir(), "kotana-no-such-home"))).toBeUndefined();
  });

  it("已有 DEEPSEEK_API_KEY 时原样返回", () => {
    const env = resolveHeadlessEnv({ DEEPSEEK_API_KEY: "sk-env", KOTANA_API_KEY: "k" });
    expect(env["DEEPSEEK_API_KEY"]).toBe("sk-env");
  });

  it("缺 DEEPSEEK_API_KEY 时用 KOTANA_API_KEY 兜底", () => {
    const emptyHome = join(tmpdir(), "kotana-no-such-home-2");
    const env = resolveHeadlessEnv({ KOTANA_API_KEY: "k-fallback" }, emptyHome);
    expect(env["DEEPSEEK_API_KEY"]).toBe("k-fallback");
  });
});
