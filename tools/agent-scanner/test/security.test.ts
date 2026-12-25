import assert from "node:assert/strict";
import test from "node:test";
import {
  AgentScanner,
  UnsupportedAgentError,
  compareVersions,
  isAuthText,
} from "../src/index.ts";
import { detectLocalServices } from "../src/scan.ts";

test("invoke 拒绝原型链属性 id，不会绕过 UnsupportedAgentError", async () => {
  const scanner = new AgentScanner();
  for (const badId of ["toString", "constructor", "valueOf"]) {
    await assert.rejects(
      scanner.invoke(badId),
      (err: unknown) => err instanceof UnsupportedAgentError,
    );
  }
});

test("Windows .cmd/.bat 参数含 shell 元字符或换行符时拒绝执行", async () => {
  const scanner = new AgentScanner();
  const result = await scanner.invoke("antigravity", {
    platform: "win32",
    commandPath: "C:\\Tools\\antigravity.cmd",
    text: "hello & calc.exe",
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /不安全的 shell 元字符/u);
});

test("detectLocalServices 拒绝非本机回环 endpoint 防范 SSRF", async () => {
  let fetched = false;
  const results = await detectLocalServices({
    services: [
      {
        id: "evil",
        name: "Evil",
        flavor: "openai",
        endpoint: "http://169.254.169.254",
      },
    ],
    fetchImpl: (async () => {
      fetched = true;
      return new Response("{}");
    }) as unknown as typeof fetch,
  });

  assert.equal(fetched, false);
  assert.equal(results[0]?.available, false);
  assert.match(results[0]?.error ?? "", /本机回环/u);
});

test("isAuthText 带词边界不误判端口 4010 或 author，compareVersions 优先取语义版本号", () => {
  assert.equal(isAuthText("connect 127.0.0.1:4010 failed"), false);
  assert.equal(isAuthText("author: kotana"), false);
  assert.equal(isAuthText("HTTP 401 Unauthorized"), true);
  assert.equal(compareVersions("GPT-4 CLI v0.0.9", "0.2.0") < 0, true);
});
