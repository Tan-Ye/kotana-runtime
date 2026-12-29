import { describe, expect, it } from "vitest";
import { CliArgumentError, parseCliArgs } from "../src/cli/options.js";
import { consumeRuntimeStream } from "../src/cli/format.js";
import type { RuntimeStreamEvent } from "../src/application/runtime-service.js";

describe("本地 CLI 参数", () => {
  it("解析会话、帮助和 .env 文件参数", () => {
    expect(parseCliArgs(["--session", "session-001", "--env-file", "config.env"])).toEqual({
      sessionId: "session-001",
      envFile: "config.env",
      help: false,
    });
    expect(parseCliArgs(["--help"]).help).toBe(true);
    expect(parseCliArgs(["--no-pet"]).noPet).toBe(true);
    expect(parseCliArgs(["--headless"]).mode).toBe("headless");
    expect(parseCliArgs(["--mode", "desktop"]).mode).toBe("desktop");
    expect(parseCliArgs(["--mode=development"]).mode).toBe("development");
    expect(() => parseCliArgs(["--mode", "invalid"])).toThrow(CliArgumentError);
    expect(parseCliArgs(["--work-dir", "D:/code-tasks"]).workDir).toBe("D:/code-tasks");
    expect(parseCliArgs(["--work-dir=D:/code-tasks"]).workDir).toBe("D:/code-tasks");
  });

  it("拒绝未知参数和缺少参数值", () => {
    expect(() => parseCliArgs(["--unknown"])).toThrow(CliArgumentError);
    expect(() => parseCliArgs(["--session"])).toThrow("需要一个值");
  });
});


describe("CLI 流式输出", () => {
  it("按事件顺序输出文本增量并返回完成结果", async () => {
    const result = {
      session: { id: "session-001" },
      response: { content: "你好，Kotana", toolCalls: [], finishReason: "stop" },
      toolResults: [],
      commandResults: [],
      memoryResults: [],
    } as never;
    const events: RuntimeStreamEvent[] = [
      { type: "text.delta", text: "你好" },
      { type: "text.delta", text: "，Kotana" },
      { type: "completed", result },
    ];
    const output: string[] = [];

    async function* stream(): AsyncIterable<RuntimeStreamEvent> {
      yield* events;
    }

    const actual = await consumeRuntimeStream(stream(), (text) => output.push(text));

    expect(output).toEqual(["你好", "，Kotana", "\n"]);
    expect(actual).toBe(result);
  });
});
