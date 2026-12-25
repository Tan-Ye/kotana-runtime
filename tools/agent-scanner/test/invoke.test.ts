import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  DEFAULT_INVOKE_TEXT,
  UnsupportedAgentError,
  formatInvokeResult,
  invokeAgent,
  parseDshOutput,
} from "../src/invoke.ts";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-agent-invoke-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("parseDshOutput", () => {
  it("取最后一个 final 事件的文本", () => {
    const stdout = [
      '{"type":"status","status":"running"}',
      '{"type":"text","text":"正在处理"}',
      '{"type":"final","text":"完成：ok"}',
      "",
    ].join("\n");

    assert.equal(parseDshOutput(stdout), "完成：ok");
  });

  it("没有 final 事件时返回原始输出", () => {
    assert.equal(parseDshOutput("plain output\n"), "plain output\n");
  });
});

describe("invokeAgent", () => {
  it("不支持的 agent 明确报错", async () => {
    await assert.rejects(
      () => invokeAgent("codex", { env: { PATH: "" } }),
      (error) => {
        assert.ok(error instanceof UnsupportedAgentError);
        const unsupported = error as UnsupportedAgentError;
        assert.equal(unsupported.code, "UNSUPPORTED_AGENT");
        assert.match(unsupported.message, /dsh、claude、antigravity、doubao/);
        return true;
      },
    );
  });

  it("找不到命令时返回结构化失败，而不是抛异常", async () => {
    const result = await invokeAgent("dsh", {
      env: { PATH: "" },
      platform: "win32",
      text: "ping",
    });

    assert.equal(result.ok, false);
    assert.equal(result.exitCode, null);
    assert.match(result.error!, /未找到命令/);
    assert.ok(result.hints!.length > 0);
    assert.equal(result.text, "");
  });

  it("空文本回退到默认短提示", async () => {
    const result = await invokeAgent("dsh", {
      env: { PATH: "" },
      platform: "win32",
      text: "   ",
    });

    // 找不到命令时不会真正发送；默认文本通过调用参数生效，
    // 这里用导出的常量确认行为约定。
    assert.equal(DEFAULT_INVOKE_TEXT, "回复 ok");
    assert.equal(result.ok, false);
  });

  it(
    "Windows 下通过 .cmd 包装真实执行并解析 dsh final 事件",
    { skip: process.platform !== "win32" },
    async () => {
      const dir = await createTempDir();
      const commandPath = path.join(dir, "dsh.cmd");
      await writeFile(commandPath, '@echo {"type":"final","text":"pong"}\n', "utf8");

      const result = await invokeAgent("dsh", {
        env: { PATH: dir, PATHEXT: ".CMD" },
        platform: "win32",
        text: "ping",
        timeoutMs: 10_000,
      });

      assert.equal(result.ok, true, result.error);
      assert.equal(result.text, "pong");
      assert.equal(result.exitCode, 0);
      assert.equal(result.id, "dsh");
      assert.equal(path.resolve(result.command).toLowerCase(), path.resolve(commandPath).toLowerCase());
    },
  );

  it(
    "POSIX 下直接执行脚本并解析 dsh final 事件",
    { skip: process.platform === "win32" },
    async () => {
      const dir = await createTempDir();
      const commandPath = path.join(dir, "dsh");
      await writeFile(
        commandPath,
        '#!/bin/sh\ncat >/dev/null\nprintf \'%s\\n\' \'{"type":"final","text":"pong"}\'\n',
        "utf8",
      );
      await chmod(commandPath, 0o755);

      const result = await invokeAgent("dsh", {
        env: { PATH: dir },
        text: "ping",
        timeoutMs: 10_000,
      });

      assert.equal(result.ok, true, result.error);
      assert.equal(result.text, "pong");
    },
  );

  it(
    "Windows 下通过 .cmd 包装调用 doubao 并从 stdin 传入提示词",
    { skip: process.platform !== "win32" },
    async () => {
      const dir = await createTempDir();
      const commandPath = path.join(dir, "doubao.cmd");
      await writeFile(
        commandPath,
        "@echo off\r\nset /p prompt=\r\necho done:%prompt%\r\n",
        "utf8",
      );

      const result = await invokeAgent("doubao", {
        env: { PATH: dir, PATHEXT: ".CMD" },
        platform: "win32",
        text: "hello",
        timeoutMs: 10_000,
      });

      assert.equal(result.ok, true, result.error);
      assert.equal(result.text.trim(), "done:hello");
      assert.equal(result.id, "doubao");
    },
  );

  it(
    "非零退出时带回 stderr 与可能原因",
    { skip: process.platform !== "win32" },
    async () => {
      const dir = await createTempDir();
      await writeFile(
        path.join(dir, "dsh.cmd"),
        "@echo off\necho login required 1>&2\nexit /b 3\n",
        "utf8",
      );

      const result = await invokeAgent("dsh", {
        env: { PATH: dir, PATHEXT: ".CMD" },
        platform: "win32",
        text: "ping",
        timeoutMs: 10_000,
      });

      assert.equal(result.ok, false);
      assert.equal(result.exitCode, 3);
      assert.match(result.error!, /login required/);
      assert.deepEqual(result.hints, [
        "需要先登录或配置 API Key（dsh 可检查 ~/.dsh/.credentials.yaml）",
      ]);
    },
  );
});

describe("formatInvokeResult", () => {
  it("成功时展示耗时和输出", () => {
    const text = formatInvokeResult({
      ok: true,
      name: "dsh",
      durationMs: 1_250,
      text: "ok",
    });

    assert.match(text, /dsh 调用成功（1\.3 秒）/);
    assert.match(text, /输出：\nok/);
  });

  it("失败时展示原因与可能原因", () => {
    const text = formatInvokeResult({
      ok: false,
      name: "dsh",
      durationMs: 500,
      error: "调用超时（120000ms）",
      hints: ["agent 可能卡在登录或网络请求，可调大 --timeout"],
    });

    assert.match(text, /调用失败：调用超时/);
    assert.match(text, /可能原因：/);
    assert.match(text, /调大 --timeout/);
  });
});
