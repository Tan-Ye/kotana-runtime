import { describe, expect, it } from "vitest";
import {
  AgentScanner,
  parseAgentInvokeResult,
  parseAgentScanResult,
} from "../../../src/adapters/agents/agent-scanner.js";

function payload() {
  return {
    schemaVersion: 1,
    scannedAt: "2026-11-30T12:00:00.000Z",
    platform: "win32",
    items: [
      {
        id: "dsh",
        name: "dsh (DeepSeek Harness)",
        kind: "cli",
        available: true,
        command: "dsh",
        path: "C:/bin/dsh.cmd",
        version: "0.2.2",
        connection: { status: "ok" },
      },
      {
        id: "claude",
        name: "Claude Code",
        kind: "cli",
        available: false,
        commands: ["claude"],
        connection: { status: "skipped", reason: "未安装" },
      },
      {
        id: "ollama",
        name: "Ollama",
        kind: "service",
        available: true,
        endpoint: "http://127.0.0.1:11434",
        version: "0.5.7",
        models: ["llama3.2:latest"],
        methods: ["POST /api/chat", "POST /v1/chat/completions"],
        connection: { status: "ok" },
      },
      {
        id: "gemini-desktop",
        name: "Gemini 桌面版",
        kind: "app",
        available: true,
        path: "C:/Gemini/Gemini.exe",
        version: "1.21.1",
        connection: {
          status: "skipped",
          reason: "仅桌面客户端，没有 CLI 或本地 API 入口",
        },
      },
    ],
  };
}

describe("AgentScanner", () => {
  it("解析工具返回的 CLI 与服务条目", async () => {
    const scanner = new AgentScanner({ run: async () => JSON.stringify(payload()) });

    const result = await scanner.scan();

    expect(result.items).toHaveLength(4);
    expect(result.items[0]).toMatchObject({
      id: "dsh",
      kind: "cli",
      available: true,
      version: "0.2.2",
      connection: { status: "ok" },
    });
    expect(result.items[2]).toMatchObject({
      id: "ollama",
      kind: "service",
      models: ["llama3.2:latest"],
      methods: ["POST /api/chat", "POST /v1/chat/completions"],
      connection: { status: "ok" },
    });
    expect(result.items[3]).toMatchObject({
      id: "gemini-desktop",
      kind: "app",
      available: true,
      version: "1.21.1",
      connection: {
        status: "skipped",
        reason: "仅桌面客户端，没有 CLI 或本地 API 入口",
      },
    });
  });

  it("解析连接失败的报错与可能原因", () => {
    const result = parseAgentScanResult(
      JSON.stringify({
        schemaVersion: 1,
        scannedAt: "2026-11-30T12:00:00.000Z",
        platform: "win32",
        items: [
          {
            id: "dsh",
            name: "dsh",
            kind: "cli",
            available: true,
            connection: {
              status: "failed",
              error: "spawn EACCES",
              hints: ["命令没有执行权限"],
            },
          },
        ],
      }),
    );

    expect(result.items[0]?.connection).toEqual({
      status: "failed",
      error: "spawn EACCES",
      hints: ["命令没有执行权限"],
    });
  });

  it("输出不是 JSON 时明确报错", async () => {
    const scanner = new AgentScanner({ run: async () => "not json" });

    await expect(scanner.scan()).rejects.toThrow("不是有效 JSON");
  });

  it("schemaVersion 不匹配时明确报错", async () => {
    const scanner = new AgentScanner({
      run: async () => JSON.stringify({ ...payload(), schemaVersion: 2 }),
    });

    await expect(scanner.scan()).rejects.toThrow("schemaVersion=1");
  });

  it("条目缺字段时明确报错", () => {
    expect(() =>
      parseAgentScanResult(
        JSON.stringify({
          schemaVersion: 1,
          scannedAt: "2026-11-30T12:00:00.000Z",
          platform: "win32",
          items: [{ id: "broken", name: "Broken" }],
        }),
      ),
    ).toThrow("id/name/kind/available");
  });
});

describe("AgentScanner.invoke", () => {
  it("把 id 与默认短提示交给工具并解析结果", async () => {
    const calls: Array<{ id: string; text: string }> = [];
    const scanner = new AgentScanner({
      runInvoke: async (id, text) => {
        calls.push({ id, text });
        return JSON.stringify({
          schemaVersion: 1,
          invokedAt: "2026-12-01T02:00:00.000Z",
          id,
          name: "dsh (DeepSeek Harness)",
          ok: true,
          command: "C:/bin/dsh.cmd",
          exitCode: 0,
          durationMs: 1_250,
          text: "ok",
        });
      },
    });

    const result = await scanner.invoke("dsh");

    expect(calls).toEqual([{ id: "dsh", text: "回复 ok" }]);
    expect(result).toMatchObject({
      id: "dsh",
      ok: true,
      text: "ok",
      exitCode: 0,
      durationMs: 1_250,
    });
  });

  it("保留自定义文本与失败原因", async () => {
    const scanner = new AgentScanner({
      runInvoke: async (id, text) =>
        JSON.stringify({
          schemaVersion: 1,
          invokedAt: "2026-12-01T02:00:00.000Z",
          id,
          name: "Claude Code",
          ok: false,
          command: "C:/bin/claude.cmd",
          exitCode: 3,
          durationMs: 900,
          text: "",
          error: "login required",
          hints: ["需要先登录或配置 API Key"],
        }),
    });

    const result = await scanner.invoke("claude", { text: "只回复 ok" });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("login required");
    expect(result.hints).toEqual(["需要先登录或配置 API Key"]);
  });

  it("调用结果缺字段时明确报错", () => {
    expect(() => parseAgentInvokeResult(JSON.stringify({ schemaVersion: 1 }))).toThrow(
      "id/name/ok/command/exitCode/durationMs/text",
    );
  });
});
