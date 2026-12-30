import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import {
  HostActionExecutor,
  parseHostAction,
  parseRegDefaultValue,
  TargetResolver,
} from "../src/index.ts";

const execFileAsync = promisify(execFile);
const mainEntry = fileURLToPath(new URL("../src/main.ts", import.meta.url));

test("browser.open 与 app.launch 拒绝危险 URL 协议、参数注入与 UNC 路径", () => {
  for (const badUrl of [
    "cmd.exe",
    "file:///C:/Windows/System32/calc.exe",
    "javascript:alert(1)",
    "ms-msdt:/id PCWDiagnostic",
    "--gpu-launcher=calc.exe",
    "https://example.com\ncalc.exe",
  ]) {
    assert.throws(
      () => parseHostAction({ action: "browser.open", target: "default", url: badUrl }),
      (err: unknown) => (err as { code?: string })?.code === "INVALID_ACTION",
    );
    assert.throws(
      () =>
        parseHostAction({
          action: "app.launch",
          target: "chrome",
          args: { url: badUrl },
        }),
      (err: unknown) => (err as { code?: string })?.code === "INVALID_ACTION",
    );
  }

  for (const badPath of [
    "\\\\attacker\\share\\evil.exe",
    "C:\\Apps\\..\\Windows\\System32\\cmd.exe",
    "relative\\app.exe",
  ]) {
    assert.throws(
      () =>
        parseHostAction({
          action: "app.launch",
          target: "custom",
          path: badPath,
        }),
      (err: unknown) => (err as { code?: string })?.code === "INVALID_ACTION",
    );
  }
});

test("浏览器与 app.launch 传参使用 -- 分隔符，且超时错误正确映射 ACTION_TIMEOUT", async () => {
  const launched: { executable: string; args: readonly string[] }[] = [];
  const executor = new HostActionExecutor({
    platform: "win32",
    waitMs: 0,
    isProcessAlive: () => true,
    resolver: new TargetResolver({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files" },
      fileExists: (p) => p.endsWith("chrome.exe"),
      readAppPath: async () => undefined,
    }),
    startProcess: async (input) => {
      launched.push(input);
      return { pid: 1234 };
    },
  });

  const openRes = await executor.run(
    parseHostAction({
      action: "browser.open",
      target: "chrome",
      url: "https://example.com",
    }),
  );
  assert.equal(openRes.ok, true);
  assert.deepEqual(launched[0]?.args, ["--", "https://example.com"]);

  const timeoutExec = new HostActionExecutor({
    platform: "win32",
    waitMs: 0,
    openWithShell: async () => {
      const err = new Error("Command timed out") as NodeJS.ErrnoException & {
        killed?: boolean;
        signal?: string;
      };
      err.killed = true;
      err.signal = "SIGTERM";
      throw err;
    },
  });
  const timeoutRes = await timeoutExec.run(
    parseHostAction({
      action: "browser.open",
      target: "default",
      url: "https://example.com",
    }),
  );
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.error?.code, "ACTION_TIMEOUT");
});

test("parseRegDefaultValue 同时支持 REG_SZ 与 REG_EXPAND_SZ", () => {
  assert.equal(
    parseRegDefaultValue(
      '    (Default)    REG_EXPAND_SZ    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"',
    ),
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  );
});

test("CLI list-targets 返回带 schemaVersion: 1 的 JSON 且 --file 拒绝相对路径", async () => {
  const { stdout } = await execFileAsync(process.execPath, [
    mainEntry,
    "list-targets",
  ]);
  const parsed = JSON.parse(stdout) as {
    schemaVersion?: number;
    targets?: unknown[];
  };
  assert.equal(parsed.schemaVersion, 1);
  assert.ok(Array.isArray(parsed.targets) && parsed.targets.length >= 2);

  await assert.rejects(
    execFileAsync(process.execPath, [mainEntry, "run", "--file", "./rel.json"]),
    (err: { code?: number; stderr?: string }) =>
      err.code === 2 && String(err.stderr).includes("绝对路径"),
  );
});
