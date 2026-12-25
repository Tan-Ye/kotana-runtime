import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HostActionExecutor } from "../src/executor.ts";
import type { StartProcessInput } from "../src/executor.ts";
import type { ResolvedTarget } from "../src/targets.ts";

const chrome: ResolvedTarget = {
  id: "chrome",
  name: "Google Chrome",
  path: "C:\\Chrome\\chrome.exe",
};

/** 构造一个只解析 chrome 的执行器。 */
function executor(overrides: {
  readonly resolve?: (target: string, path?: string) => Promise<ResolvedTarget | undefined>;
  readonly startProcess?: (input: StartProcessInput) => Promise<{ pid?: number }>;
  readonly openWithShell?: (url: string) => Promise<{ pid?: number }>;
  readonly platform?: NodeJS.Platform;
} = {}): HostActionExecutor {
  return new HostActionExecutor({
    platform: overrides.platform ?? "win32",
    resolver: {
      resolve: overrides.resolve ?? (async (target) => (target === "chrome" ? chrome : undefined)),
      findDefinition: (target: string) =>
        target === "chrome"
          ? {
              id: "chrome",
              name: "Google Chrome",
              supportsUrl: true,
              windowsPaths: [],
              appPathExecutables: [],
            }
          : undefined,
    },
    startProcess: overrides.startProcess ?? (async () => ({ pid: 1234 })),
    openWithShell: overrides.openWithShell ?? (async () => ({ pid: 99 })),
    isProcessAlive: () => true,
    waitMs: 0,
  });
}

describe("HostActionExecutor", () => {
  it("打开指定浏览器时返回程序、路径与 PID", async () => {
    const calls: StartProcessInput[] = [];
    const result = await executor({
      startProcess: async (input) => {
        calls.push(input);
        return { pid: 4321 };
      },
    }).run({
      action: "browser.open",
      target: "chrome",
      url: "https://example.com",
      risk: "low",
    });

    assert.equal(result.ok, true);
    assert.equal(result.schemaVersion, 1);
    assert.equal(result.program, "Google Chrome");
    assert.equal(result.path, chrome.path);
    assert.equal(result.pid, 4321);
    assert.equal(result.pidAlive, true);
    assert.deepEqual(calls, [
      { executable: chrome.path, args: ["--", "https://example.com"] },
    ]);
  });

  it("默认浏览器走系统 ShellExecute", async () => {
    const urls: string[] = [];
    const result = await executor({
      openWithShell: async (url) => {
        urls.push(url);
        return { pid: 88 };
      },
    }).run({
      action: "browser.open",
      target: "default",
      url: "https://example.com",
      risk: "low",
    });

    assert.equal(result.ok, true);
    assert.equal(result.program, "系统默认浏览器");
    assert.deepEqual(urls, ["https://example.com"]);
  });

  it("目标不存在时返回明确错误", async () => {
    const result = await executor({ resolve: async () => undefined }).run({
      action: "browser.open",
      target: "chrome",
      risk: "low",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "TARGET_NOT_FOUND");
  });

  it("启动失败时带回真实系统错误码", async () => {
    const error = new Error("spawn C:\\Chrome\\chrome.exe ENOENT") as NodeJS.ErrnoException;
    error.code = "ENOENT";
    error.errno = -4058;
    const result = await executor({
      startProcess: async () => {
        throw error;
      },
    }).run({
      action: "browser.open",
      target: "chrome",
      risk: "low",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "LAUNCH_FAILED");
    assert.equal(result.error?.nativeCode, -4058);
    assert.match(result.error?.message ?? "", /ENOENT/);
  });

  it("未实现的动作明确返回不支持", async () => {
    const result = await executor().run({
      action: "office.export-pdf",
      inputPath: "C:\\in.docx",
      outputPath: "C:\\out.pdf",
      risk: "high",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "UNSUPPORTED_ACTION");
  });

  it("非 Windows 平台明确返回不支持", async () => {
    const result = await executor({ platform: "linux" }).run({
      action: "browser.open",
      target: "chrome",
      risk: "low",
    });

    assert.equal(result.ok, false);
    assert.equal(result.error?.code, "UNSUPPORTED_PLATFORM");
  });
});
