import { describe, expect, it } from "vitest";
import {
  AgentDesktopCliExecutor,
  buildAgentDesktopCommand,
} from "../../../src/adapters/desktop/agent-desktop-cli-executor.js";

const EXE = "C:\\fake\\agent-desktop-win32-x64.exe";

describe("buildAgentDesktopCommand", () => {
  it("把 snapshot 参数转成 CLI 开关", () => {
    const command = buildAgentDesktopCommand({
      name: "desktop_snapshot",
      arguments: {
        app: "Notepad",
        interactive_only: true,
        compact: false,
        max_depth: 4,
        timeout_ms: 8000,
      },
    });

    expect(command.args).toEqual([
      "snapshot",
      "--app",
      "Notepad",
      "--interactive-only",
      "--max-depth",
      "4",
      "--timeout-ms",
      "8000",
    ]);
    expect(command.input).toBeUndefined();
  });

  it("get 把 ref 放在位置参数", () => {
    const command = buildAgentDesktopCommand({
      name: "desktop_get",
      arguments: { ref_id: "@s8f3k2p9:e8", property: "value" },
    });

    expect(command.args).toEqual([
      "get",
      "--property",
      "value",
      "@s8f3k2p9:e8",
    ]);
  });

  it("set-value 通过 stdin 传值，避免进入进程参数", () => {
    const command = buildAgentDesktopCommand({
      name: "desktop_set_value",
      arguments: { ref_id: "@snap:e1", value: "sk-secret-value" },
    });

    expect(command.args).toEqual(["set-value", "--stdin", "@snap:e1"]);
    expect(command.input).toBe("sk-secret-value");
  });

  it("click、press、wait、screenshot 的位置参数", () => {
    expect(
      buildAgentDesktopCommand({
        name: "desktop_click",
        arguments: { ref_id: "@snap:e2" },
      }).args,
    ).toEqual(["click", "@snap:e2"]);

    expect(
      buildAgentDesktopCommand({
        name: "desktop_press",
        arguments: { combo: "ctrl+c" },
      }).args,
    ).toEqual(["press", "ctrl+c"]);

    expect(
      buildAgentDesktopCommand({
        name: "desktop_wait",
        arguments: { ms: 500 },
      }).args,
    ).toEqual(["wait", "500"]);

    expect(
      buildAgentDesktopCommand({
        name: "desktop_screenshot",
        arguments: { output_path: "C:\\tmp\\shot.png", app: "Notepad" },
      }).args,
    ).toEqual(["screenshot", "--app", "Notepad", "C:\\tmp\\shot.png"]);
  });

  it("忽略危险参数和未知工具", () => {
    const command = buildAgentDesktopCommand({
      name: "desktop_press",
      arguments: { combo: "alt+f4", force: true },
    });

    expect(command.args).toEqual(["press", "alt+f4"]);
    expect(() =>
      buildAgentDesktopCommand({ name: "desktop_shell", arguments: {} }),
    ).toThrow(/不支持的桌面工具/u);
  });
});

describe("AgentDesktopCliExecutor", () => {
  it("解析成功 envelope", async () => {
    const executor = new AgentDesktopCliExecutor({
      exePath: EXE,
      stateDir: "C:\\tmp\\state",
      prepareStateDir: async () => undefined,
      run: async () =>
        JSON.stringify({
          version: "2.7",
          ok: true,
          command: "snapshot",
          data: { snapshot_id: "snap", ref_count: 1 },
        }),
    });

    const result = await executor.call({
      name: "desktop_snapshot",
      arguments: { app: "Notepad" },
    });

    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ snapshot_id: "snap", ref_count: 1 });
    expect(result.text).toContain("snapshot_id");
  });

  it("业务失败时读取 stdout 里的 envelope，而不是报进程错误", async () => {
    const executor = new AgentDesktopCliExecutor({
      exePath: EXE,
      stateDir: "C:\\tmp\\state",
      prepareStateDir: async () => undefined,
      run: async () => {
        const error = new Error("Command failed with exit code 1") as Error & {
          stdout?: string;
        };
        error.stdout = JSON.stringify({
          version: "2.7",
          ok: false,
          command: "click",
          error: {
            code: "STALE_REF",
            message: "ref is stale",
            disposition: { retry: "snapshot-required" },
          },
        });
        throw error;
      },
    });

    const result = await executor.call({
      name: "desktop_click",
      arguments: { ref_id: "@old:e1" },
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("STALE_REF");
    expect(result.error?.retry).toBe("snapshot-required");
  });

  it("拒绝白名单以外的工具", async () => {
    const executor = new AgentDesktopCliExecutor({
      exePath: EXE,
      stateDir: "C:\\tmp\\state",
      prepareStateDir: async () => undefined,
      run: async () => "{}",
    });

    const result = await executor.call({
      name: "desktop_run_shell",
      arguments: {},
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("TOOL_NOT_ALLOWED");
  });

  it("取消后不再启动子进程", async () => {
    const executor = new AgentDesktopCliExecutor({
      exePath: EXE,
      stateDir: "C:\\tmp\\state",
      prepareStateDir: async () => undefined,
      run: async () => "{}",
    });
    const controller = new AbortController();
    controller.abort();

    const result = await executor.call(
      { name: "desktop_get", arguments: { ref_id: "@s:e1" } },
      { signal: controller.signal },
    );

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("CANCELLED");
  });

  it("内置二进制缺失时明确报错，不尝试启动子进程", async () => {
    const executor = new AgentDesktopCliExecutor({
      exePath: "C:\\missing\\agent-desktop-win32-x64.exe",
      stateDir: "C:\\tmp\\state",
      prepareStateDir: async () => undefined,
    });

    const result = await executor.call({
      name: "desktop_get",
      arguments: { ref_id: "@s:e1" },
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("EXECUTABLE_NOT_FOUND");
    expect(result.error?.message).toContain("KOTANA_AGENT_DESKTOP_EXE");
  });
});
