import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AgentScanner, UnsupportedAgentError } from "../src/index.ts";

describe("AgentScanner 库 API", () => {
  it("导入后通过实例扫描，不执行进程入口", async () => {
    const scanner = new AgentScanner();
    const result = await scanner.scan({
      includeServices: false,
      env: { PATH: "" },
      platform: "win32",
      timeoutMs: 200,
    });

    assert.equal(result.schemaVersion, 1);
    assert.ok(result.items.length > 0);
    assert.ok(result.items.every((item) => typeof item.id === "string"));
  });

  it("找不到命令时返回结构化失败，不抛异常", async () => {
    const result = await new AgentScanner().invoke("dsh", {
      env: { PATH: "" },
      platform: "win32",
      text: "ping",
    });

    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /未找到命令/);
  });

  it("不支持的 agent 抛出可识别的错误", async () => {
    await assert.rejects(
      () => new AgentScanner().invoke("codex", { env: { PATH: "" }, platform: "win32" }),
      (error: unknown) =>
        error instanceof UnsupportedAgentError && error.code === "UNSUPPORTED_AGENT",
    );
  });
});
