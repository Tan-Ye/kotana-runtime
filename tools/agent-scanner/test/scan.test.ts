import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  detectCliAgents,
  detectDesktopApps,
  detectLocalServices,
  findExecutable,
  formatScanReport,
} from "../src/scan.ts";

/** 与工具内部探测用模型名保持一致。 */
const PROBE_MODEL = "__kotana_probe__";

const tempDirs: string[] = [];
const servers: Server[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-agent-scan-"));
  tempDirs.push(dir);
  return dir;
}

async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

/** Windows 文件系统大小写不敏感，路径比较忽略大小写。 */
function assertSamePath(actual: unknown, expected: string): void {
  assert.equal(typeof actual, "string");
  const normalize = (value: string): string =>
    process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  assert.equal(normalize(actual as string), normalize(expected));
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("findExecutable", () => {
  it("Windows 下按 PATHEXT 找到 .cmd 包装", async () => {
    const dir = await createTempDir();
    const commandPath = path.join(dir, "codex.cmd");
    await writeFile(commandPath, "@echo off\n", "utf8");

    const found = findExecutable("codex", {
      env: { PATH: dir, PATHEXT: ".EXE;.CMD" },
      platform: "win32",
    });

    assertSamePath(found, commandPath);
  });

  it("POSIX 下直接查找可执行文件", { skip: process.platform === "win32" }, async () => {
    const dir = await createTempDir();
    const commandPath = path.join(dir, "claude");
    await writeFile(commandPath, "#!/bin/sh\n", "utf8");

    const found = findExecutable("claude", {
      env: { PATH: dir },
      platform: "linux",
    });

    assert.equal(found, commandPath);
  });

  it("找不到时返回 undefined", () => {
    assert.equal(
      findExecutable("definitely-not-installed", {
        env: { PATH: "" },
        platform: "win32",
      }),
      undefined,
    );
  });
});

describe("detectCliAgents", () => {
  it("找到命令后读取版本", async () => {
    const dir = await createTempDir();
    const commandPath = path.join(dir, "fake.cmd");
    await writeFile(commandPath, "@echo off\n", "utf8");

    const items = await detectCliAgents({
      agents: [{ id: "fake", name: "Fake CLI", commands: ["fake"], versionArgs: ["--version"] }],
      env: { PATH: dir, PATHEXT: ".CMD" },
      platform: "win32",
      runVersion: async () => "1.2.3",
    });

    assert.equal(items[0].available, true);
    assert.equal(items[0].version, "1.2.3");
    assertSamePath(items[0].path, commandPath);
    assert.deepEqual(
      { ...items[0], path: undefined },
      {
        id: "fake",
        name: "Fake CLI",
        kind: "cli",
        available: true,
        command: "fake",
        path: undefined,
        invokable: false,
        version: "1.2.3",
        connection: { status: "ok" },
      },
    );
  });

  it("未安装时标记 available:false", async () => {
    const items = await detectCliAgents({
      agents: [{ id: "ghost", name: "Ghost", commands: ["ghost"], versionArgs: ["--version"] }],
      env: { PATH: "" },
      platform: "win32",
      runVersion: async () => "ignored",
    });

    assert.deepEqual(items[0], {
      id: "ghost",
      name: "Ghost",
      kind: "cli",
      available: false,
      invokable: false,
      commands: ["ghost"],
      connection: { status: "skipped", reason: "未安装" },
    });
  });

  it("带上已知的调用方式", async () => {
    const dir = await createTempDir();
    await writeFile(path.join(dir, "fake.exe"), "", "utf8");

    const items = await detectCliAgents({
      agents: [
        {
          id: "fake",
          name: "Fake",
          commands: ["fake"],
          versionArgs: ["--version"],
          methods: ["headless", "web"],
        },
      ],
      env: { PATH: dir, PATHEXT: ".EXE" },
      platform: "win32",
      runVersion: async () => "1.2.3",
    });

    assert.deepEqual(items[0].methods, ["headless", "web"]);
  });

  it("PATH 找不到时可用注入的解析器兜底", async () => {
    const items = await detectCliAgents({
      agents: [{ id: "fake", name: "Fake", commands: ["fake"], versionArgs: ["--version"] }],
      env: { PATH: "" },
      platform: "win32",
      resolveCommand: async () => "C:\\Apps\\Fake\\bin\\fake.cmd",
      runVersion: async () => "1.2.3",
    });

    assert.equal(items[0].available, true);
    assert.equal(items[0].path, "C:\\Apps\\Fake\\bin\\fake.cmd");
  });

  it("PATH 找不到时可以使用定义里的 Windows 已知路径", async () => {
    const dir = await createTempDir();
    const exePath = path.join(dir, "language_server.exe");
    await writeFile(exePath, "", "utf8");

    const items = await detectCliAgents({
      agents: [
        {
          id: "antigravity",
          name: "Antigravity",
          commands: ["antigravity"],
          connectionArgs: ["agentapi", "--help"],
          methods: ["agentapi new-conversation"],
          windowsPaths: ["%LOCALAPPDATA%\\language_server.exe"],
        },
      ],
      env: { PATH: "", LOCALAPPDATA: dir },
      platform: "win32",
      runVersion: async () => "Usage: agentapi <command> [args]",
    });

    assert.equal(items[0].available, true);
    assertSamePath(items[0].path, exePath);
    assert.equal(items[0].version, undefined);
    assert.deepEqual(items[0].methods, ["agentapi new-conversation"]);
    assert.deepEqual(items[0].connection, { status: "ok" });
  });

  it("版本读取失败不影响 available", async () => {
    const dir = await createTempDir();
    await writeFile(path.join(dir, "fake.exe"), "", "utf8");

    const items = await detectCliAgents({
      agents: [{ id: "fake", name: "Fake", commands: ["fake"], versionArgs: ["--version"] }],
      env: { PATH: dir, PATHEXT: ".EXE" },
      platform: "win32",
      runVersion: async () => {
        throw new Error("版本参数不支持");
      },
    });

    assert.equal(items[0].available, true);
    assert.equal(items[0].error, "版本参数不支持");
    assert.equal(items[0].version, undefined);
    assert.equal(items[0].connection.status, "failed");
    assert.equal(items[0].connection.error, "版本参数不支持");
    assert.ok(items[0].connection.hints!.length > 0);
  });
});

describe("detectDesktopApps", () => {
  it("找到已知 Windows 客户端路径", async () => {
    const dir = await createTempDir();
    const exePath = path.join(dir, "Gemini.exe");
    await writeFile(exePath, "", "utf8");

    const items = await detectDesktopApps({
      apps: [
        {
          id: "gemini-desktop",
          name: "Gemini 桌面版",
          windowsPaths: ["%LOCALAPPDATA%\\Gemini.exe"],
        },
      ],
      env: { LOCALAPPDATA: dir },
      platform: "win32",
    });

    assert.equal(items[0].kind, "app");
    assert.equal(items[0].available, true);
    assertSamePath(items[0].path, exePath);
    assert.equal(items[0].connection.status, "skipped");
    assert.match(items[0].connection.reason!, /仅桌面客户端/);
  });

  it("未安装时标记 available:false", async () => {
    const dir = await createTempDir();
    const items = await detectDesktopApps({
      apps: [
        {
          id: "gemini-desktop",
          name: "Gemini 桌面版",
          windowsPaths: ["%LOCALAPPDATA%\\missing.exe"],
        },
      ],
      env: { LOCALAPPDATA: dir },
      platform: "win32",
    });

    assert.deepEqual(items[0], {
      id: "gemini-desktop",
      name: "Gemini 桌面版",
      kind: "app",
      available: false,
      connection: { status: "skipped", reason: "未安装" },
    });
  });
});

describe("detectLocalServices", () => {
  it("识别 Ollama 的版本、模型与调用方法", async () => {
    const endpoint = await listen((request, response) => {
      request.resume();
      response.setHeader("content-type", "application/json");

      if (request.method === "GET" && request.url === "/api/version") {
        response.end(JSON.stringify({ version: "0.5.7" }));
        return;
      }

      if (request.method === "GET" && request.url === "/api/tags") {
        response.end(JSON.stringify({ models: [{ name: "llama3.2:latest" }, { name: "qwen3:8b" }] }));
        return;
      }

      if (request.method === "GET" && request.url === "/api/ps") {
        response.end(JSON.stringify({ models: [] }));
        return;
      }

      if (request.method === "GET" && request.url === "/v1/models") {
        response.end(JSON.stringify({ object: "list", data: [] }));
        return;
      }

      if (request.method === "POST" && request.url === "/api/embed") {
        // 模拟路由不存在：框架默认 404 文本页。
        response.statusCode = 404;
        response.end("404 page not found");
        return;
      }

      if (request.method === "POST") {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: `model "${PROBE_MODEL}" not found` }));
        return;
      }

      response.statusCode = 404;
      response.end("{}");
    });

    const [service] = await detectLocalServices({
      services: [{ id: "ollama", name: "Ollama", endpoint, flavor: "ollama" }],
      timeoutMs: 500,
    });

    assert.equal(service.available, true);
    assert.equal(service.version, "0.5.7");
    assert.equal(service.connection.status, "ok");
    assert.deepEqual(service.models, ["llama3.2:latest", "qwen3:8b"]);
    assert.deepEqual(service.methods, [
      "GET /api/version",
      "GET /api/tags",
      "GET /api/ps",
      "POST /api/show",
      "POST /api/chat",
      "POST /api/generate",
      "POST /api/embeddings",
      "GET /v1/models",
      "POST /v1/chat/completions",
      "POST /v1/completions",
      "POST /v1/embeddings",
    ]);
  });

  it("识别 OpenAI 兼容服务的模型列表与调用方法", async () => {
    const endpoint = await listen((request, response) => {
      request.resume();
      response.setHeader("content-type", "application/json");

      if (request.method === "GET" && request.url === "/v1/models") {
        response.end(JSON.stringify({ data: [{ id: "gpt-4o-mini" }] }));
        return;
      }

      if (request.url === "/v1/responses") {
        response.statusCode = 404;
        response.end("404 page not found");
        return;
      }

      if (request.url === "/v1/chat/completions") {
        response.statusCode = 400;
        response.end(JSON.stringify({ error: { message: "model not found" } }));
        return;
      }

      response.statusCode = 404;
      response.end(JSON.stringify({ error: { message: "unknown model" } }));
    });

    const [service] = await detectLocalServices({
      services: [{ id: "lmstudio", name: "LM Studio", endpoint, flavor: "openai" }],
      timeoutMs: 500,
    });

    assert.equal(service.available, true);
    assert.equal(service.connection.status, "ok");
    assert.deepEqual(service.models, ["gpt-4o-mini"]);
    assert.deepEqual(service.methods, [
      "GET /v1/models",
      "POST /v1/chat/completions",
      "POST /v1/completions",
      "POST /v1/embeddings",
    ]);
  });

  it("服务在运行但未加载模型时仍标记可用", async () => {
    const endpoint = await listen((request, response) => {
      request.resume();
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ object: "list", data: [] }));
    });

    const [service] = await detectLocalServices({
      services: [{ id: "lmstudio", name: "LM Studio", endpoint, flavor: "openai" }],
      timeoutMs: 500,
    });

    assert.equal(service.available, true);
    assert.deepEqual(service.models, []);
  });

  it("服务没开时返回 available:false", async () => {
    const [service] = await detectLocalServices({
      services: [{ id: "lmstudio", name: "LM Studio", endpoint: "http://127.0.0.1:1", flavor: "openai" }],
      timeoutMs: 500,
    });

    assert.equal(service.available, false);
    assert.equal(typeof service.error, "string");
    assert.equal(service.connection.status, "failed");
    assert.equal(service.connection.error, service.error);
    assert.ok(service.connection.hints!.length > 0);
  });
});

describe("formatScanReport", () => {
  it("同时列出可用与未安装项", () => {
    const report = formatScanReport({
      scannedAt: "2026-11-30T00:00:00.000Z",
      items: [
        {
          id: "codex",
          name: "Codex CLI",
          kind: "cli",
          available: true,
          path: "C:/bin/codex.cmd",
          version: "1.0.0",
          methods: ["headless"],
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
    });

    assert.match(report, /检测到 2 个可调用 agent，另有 1 个仅桌面客户端/);
    assert.match(report, /\[可用\] Codex CLI 1\.0\.0/);
    assert.match(report, /\[未安装\] Claude Code/);
    assert.match(report, /调用方式：headless/);
    assert.match(report, /调用方法：POST \/api\/chat/);
    assert.match(report, /连接：正常/);
    assert.match(report, /桌面客户端：/);
    assert.match(report, /\[仅桌面\] Gemini 桌面版 1\.21\.1/);
    assert.match(report, /不可通过 CLI 调用/);
    assert.match(report, /连接：跳过（仅桌面客户端/);
  });

  it("连接失败时显示报错和可能原因", () => {
    const report = formatScanReport({
      scannedAt: "2026-11-30T00:00:00.000Z",
      items: [
        {
          id: "dsh",
          name: "dsh",
          kind: "cli",
          available: true,
          path: "C:/bin/dsh.cmd",
          version: "0.2.2",
          connection: {
            status: "failed",
            error: "spawn EACCES",
            hints: ["命令没有执行权限"],
          },
        },
      ],
    });

    assert.match(report, /检测到 0 个可调用 agent，1 个已安装但连接失败/);
    assert.match(report, /\[已安装\] dsh 0\.2\.2/);
    assert.match(report, /连接失败：spawn EACCES/);
    assert.match(report, /可能原因/);
    assert.match(report, /命令没有执行权限/);
  });
});
