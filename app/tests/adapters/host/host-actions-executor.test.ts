import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  HostActionsToolExecutor,
  parseHostActionResult,
} from "../../../src/adapters/host/host-actions-executor.js";

const ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../tools/host-actions/src/main.ts",
);

describe("HostActionsToolExecutor", () => {
  it("解析工具返回的结构化结果", async () => {
    const executor = new HostActionsToolExecutor({
      entryPath: ENTRY,
      run: async () =>
        JSON.stringify({
          schemaVersion: 1,
          ok: true,
          action: "browser.open chrome",
          target: "chrome",
          program: "Google Chrome",
          path: "C:\\Chrome\\chrome.exe",
          pid: 123,
          pidAlive: true,
          durationMs: 8,
        }),
    });

    const result = await executor.run({
      action: "browser.open",
      target: "chrome",
      risk: "low",
    });

    expect(result.ok).toBe(true);
    expect(result.schemaVersion).toBe(1);
    expect(result.pid).toBe(123);
    expect(result.program).toBe("Google Chrome");
  });

  it("缺少工具入口时返回部署错误", async () => {
    const executor = new HostActionsToolExecutor({
      entryPath: join(process.cwd(), "missing-host-actions.ts"),
    });

    const result = await executor.run({
      action: "browser.open",
      target: "default",
      risk: "low",
    });

    expect(result.ok).toBe(false);
    expect(result.schemaVersion).toBe(1);
    expect(result.error?.code).toBe("TOOL_NOT_FOUND");
  });

  it("工具超时返回稳定错误码", async () => {
    const error = Object.assign(new Error("process timed out"), {
      code: "ETIMEDOUT",
    });
    const executor = new HostActionsToolExecutor({
      entryPath: ENTRY,
      run: async () => {
        throw error;
      },
    });

    const result = await executor.run({
      action: "browser.open",
      target: "default",
      risk: "low",
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("TOOL_TIMEOUT");
    expect(result.error?.nativeCode).toBe("ETIMEDOUT");
  });

  it("输出不是 JSON 时给出结构化失败", () => {
    const result = parseHostActionResult(
      "not json",
      { action: "browser.open", target: "default", risk: "low" },
      0,
    );

    expect(result.ok).toBe(false);
    expect(result.schemaVersion).toBe(1);
    expect(result.error?.code).toBe("INVALID_OUTPUT");
  });

  it("取消后不再启动子进程", async () => {
    const executor = new HostActionsToolExecutor({ entryPath: ENTRY });
    const controller = new AbortController();
    controller.abort();

    const result = await executor.run(
      { action: "browser.open", target: "default", risk: "low" },
      { signal: controller.signal },
    );

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("CANCELLED");
  });

  it("真实入口对不存在的目标返回明确错误", async () => {
    const executor = new HostActionsToolExecutor({ entryPath: ENTRY });

    const result = await executor.run({
      action: "app.launch",
      target: "missing",
      path: "C:\\definitely-missing\\missing.exe",
      risk: "low",
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("TARGET_NOT_FOUND");
  });
});
