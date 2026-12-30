import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "../src/main.ts";
import { SCHEMA_VERSION } from "../src/types.ts";
import type { DnsLookupFn, FetchFn } from "../src/types.ts";

const MAIN_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/main.ts");
const publicDns: DnsLookupFn = async () => [{ address: "93.184.216.34", family: 4 }];
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
});

function invokeSubprocess(args: readonly string[], cwd: string) {
  return spawnSync(process.execPath, [MAIN_PATH, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 15_000,
  });
}

function invokeSubprocessAsync(
  args: readonly string[],
  cwd: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN_PATH, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

async function invokeInProcess(
  args: readonly string[],
  io?: { fetchImpl?: FetchFn; dnsLookup?: DnsLookupFn; now?: () => number },
) {
  let stdout = "";
  let stderr = "";
  const exitCode = await runCli(args, {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
    fetchImpl: io?.fetchImpl,
    dnsLookup: io?.dnsLookup ?? publicDns,
    now: io?.now,
  });
  return { exitCode, stdout, stderr };
}

describe("CLI 子进程集成测试（cwd = tmpdir）", () => {
  it("--help 应在任意工作目录下正常输出用法并以 0 退出", () => {
    const res = invokeSubprocess(["--help"], os.tmpdir());
    assert.equal(res.status, 0);
    assert.ok(res.stdout.includes("web-explorer"));
    assert.equal(res.stderr, "");
  });

  it("inspect 在 cwd = tmpdir 下应输出单个 schemaVersion: 1 JSON 并拦截 SSRF", () => {
    const ok = invokeSubprocess(["inspect", "--url", "https://93.184.216.34/"], os.tmpdir());
    assert.equal(ok.status, 0);
    assert.equal(ok.stderr, "");
    const parsedOk = JSON.parse(ok.stdout) as Record<string, unknown>;
    assert.equal(parsedOk["schemaVersion"], SCHEMA_VERSION);
    assert.equal(parsedOk["allowed"], true);

    const blocked = invokeSubprocess(["inspect", "--url", "http://127.0.0.1/"], os.tmpdir());
    assert.equal(blocked.status, 1);
    assert.equal(blocked.stdout, "");
    const parsedErr = JSON.parse(blocked.stderr) as { error: { code: string } };
    assert.equal(parsedErr.error.code, "SSRF_BLOCKED");
  });

  it("相对 --cache-dir 应以退出码 2 报错且不创建目录", () => {
    const relName = `must-not-exist-${Date.now()}`;
    const res = invokeSubprocess(
      ["read", "--url", "https://93.184.216.34/", "--cache-dir", `./${relName}`],
      os.tmpdir(),
    );
    assert.equal(res.status, 2);
    assert.equal(res.stdout, "");
    const parsedErr = JSON.parse(res.stderr) as { error: { code: string } };
    assert.equal(parsedErr.error.code, "INVALID_CONFIG");
    assert.equal(existsSync(path.join(os.tmpdir(), relName)), false);
  });

  it("search 缺参或非法 endpoint 应以退出码 2 报错且绝不泄漏 --api-key", () => {
    const missing = invokeSubprocess(["search", "--query", "hello", "--provider", "brave"], os.tmpdir());
    assert.equal(missing.status, 2);
    assert.equal(missing.stdout, "");
    assert.equal(
      (JSON.parse(missing.stderr) as { error: { code: string } }).error.code,
      "INVALID_CONFIG",
    );

    const secret = "cli-secret-token-xyz-999";
    const badEndpoint = invokeSubprocess(
      ["search", "--query", "hello", "--provider", "brave", "--api-key", secret, "--endpoint", "ftp://bad"],
      os.tmpdir(),
    );
    assert.equal(badEndpoint.status, 2);
    assert.equal(badEndpoint.stdout, "");
    assert.equal(badEndpoint.stderr.includes(secret), false);
    assert.equal(
      (JSON.parse(badEndpoint.stderr) as { error: { code: string } }).error.code,
      "INVALID_CONFIG",
    );
  });

  it("子进程 search --provider searxng 对接本地回环桩服务应返回 schemaVersion: 1 JSON", async () => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (reqUrl.pathname !== "/search") {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(
        JSON.stringify({
          results: [
            {
              title: "Kotana Docs",
              url: "https://example.com/kotana",
              content: "Read-only web explorer",
              engine: "test-engine",
            },
            {
              title: "Second",
              url: "https://example.org/second",
              content: "Second hit",
            },
          ],
        }),
      );
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const addr = server.address() as AddressInfo;
      const endpoint = `http://127.0.0.1:${addr.port}`;
      // 使用异步 spawn 避免阻塞父进程事件循环导致本地桩 HTTP 服务无法响应。
      const res = await invokeSubprocessAsync(
        ["search", "--query", "kotana", "--provider", "searxng", "--endpoint", endpoint, "--limit", "2"],
        os.tmpdir(),
      );
      assert.equal(res.status, 0, `stderr=${res.stderr}`);
      assert.equal(res.stderr, "");
      const payload = JSON.parse(res.stdout) as {
        schemaVersion: number;
        provider: string;
        items: { rank: number; title: string; url: string }[];
      };
      assert.equal(payload.schemaVersion, SCHEMA_VERSION);
      assert.equal(payload.provider, "searxng");
      assert.equal(payload.items.length, 2);
      assert.equal(payload.items[0]?.title, "Kotana Docs");
      assert.equal(payload.items[0]?.rank, 1);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });
});

describe("CLI runCli 全命令离线测试", () => {
  it("read / links / feed / gate 应返回契合契约的 JSON 与退出码", async () => {
    const cacheDir = await makeTempDir("web-explorer-cli-cache-");
    const fetchImpl: FetchFn = async (input) => {
      const url = String(input);
      if (url.endsWith("/feed.xml")) {
        return new Response(
          '<rss version="2.0"><channel><title>CLI Feed</title><link>https://example.com/</link><item><title>E1</title><link>/e1</link></item><item><title>E2</title><link>/e2</link></item></channel></rss>',
          { status: 200, headers: { "content-type": "application/rss+xml" } },
        );
      }
      if (url.endsWith("/gate")) {
        return new Response(
          '<html><title>Just a moment...</title><body><div class="cf-turnstile"></div></body></html>',
          { status: 403, headers: { "content-type": "text/html" } },
        );
      }
      return new Response(
        '<!doctype html><html><head><title>CLI Article</title></head><body><article><h1>CLI Article</h1><p>这是一段正文用于验证 CLI read 和 links 命令输出，包含 <a href="/inner">站内</a> 与 <a href="https://other.org/out">站外</a>。</p></article></body></html>',
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
      );
    };

    const read1 = await invokeInProcess(
      ["read", "--url", "https://example.com/a", "--max-chars", "500", "--cache-dir", cacheDir, "--min-domain-interval-ms", "0"],
      { fetchImpl },
    );
    assert.equal(read1.exitCode, 0);
    assert.equal(read1.stderr, "");
    const p1 = JSON.parse(read1.stdout) as { schemaVersion: number; fromCache: boolean; title: string };
    assert.equal(p1.schemaVersion, SCHEMA_VERSION);
    assert.equal(p1.fromCache, false);
    assert.equal(p1.title, "CLI Article");

    const read2 = await invokeInProcess(
      ["read", "--url", "https://example.com/a", "--max-chars", "500", "--cache-dir", cacheDir, "--min-domain-interval-ms", "0"],
      { fetchImpl },
    );
    assert.equal(read2.exitCode, 0);
    const p2 = JSON.parse(read2.stdout) as { fromCache: boolean };
    assert.equal(p2.fromCache, true);

    const links = await invokeInProcess(
      ["links", "--url", "https://example.com/a", "--same-origin-only", "--min-domain-interval-ms", "0"],
      { fetchImpl },
    );
    assert.equal(links.exitCode, 0);
    const linksJson = JSON.parse(links.stdout) as { schemaVersion: number; total: number };
    assert.equal(linksJson.schemaVersion, SCHEMA_VERSION);
    assert.equal(linksJson.total, 1);

    const feed = await invokeInProcess(
      ["feed", "--url", "https://example.com/feed.xml", "--limit", "1", "--min-domain-interval-ms", "0"],
      { fetchImpl },
    );
    assert.equal(feed.exitCode, 0);
    const feedJson = JSON.parse(feed.stdout) as { schemaVersion: number; items: unknown[] };
    assert.equal(feedJson.schemaVersion, SCHEMA_VERSION);
    assert.equal(feedJson.items.length, 1);

    const gate = await invokeInProcess(
      ["read", "--url", "https://example.com/gate", "--min-domain-interval-ms", "0"],
      { fetchImpl },
    );
    assert.equal(gate.exitCode, 1);
    assert.equal(gate.stdout, "");
    assert.equal(
      (JSON.parse(gate.stderr) as { error: { code: string } }).error.code,
      "BLOCKED_BY_GATE",
    );
  });

  it("search --provider brave 与 tavily 应返回 schemaVersion: 1 JSON 且不泄漏密钥", async () => {
    const braveKey = "brave-cli-secret-111";
    const braveRes = await invokeInProcess(
      ["search", "--query", "node", "--provider", "brave", "--api-key", braveKey, "--limit", "2"],
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              web: { results: [{ title: "Node", url: "https://nodejs.org/", description: "JS runtime" }] },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
    );
    assert.equal(braveRes.exitCode, 0);
    assert.equal(braveRes.stdout.includes(braveKey), false);
    assert.equal((JSON.parse(braveRes.stdout) as { schemaVersion: number }).schemaVersion, SCHEMA_VERSION);

    const tavilyKey = "tavily-cli-secret-222";
    const tavilyRes = await invokeInProcess(
      ["search", "--query", "ts", "--provider", "tavily", "--api-key", tavilyKey, "--search-depth", "advanced"],
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              results: [{ title: "TS", url: "https://www.typescriptlang.org/", content: "Typed JS" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
    );
    assert.equal(tavilyRes.exitCode, 0);
    assert.equal(tavilyRes.stdout.includes(tavilyKey), false);
    assert.equal((JSON.parse(tavilyRes.stdout) as { provider: string }).provider, "tavily");
  });

  it("--allow-proxy-fake-ip 默认关闭，开启后在 inspect/read/links/feed 放行 Fake-IP DNS 但仍拦截字面量 IP", async () => {
    const fakeIpDns: DnsLookupFn = async () => [{ address: "198.18.0.87", family: 4 }];
    const fetchImpl: FetchFn = async (input) => {
      const url = String(input);
      if (url.endsWith("/feed.xml")) {
        return new Response(
          '<rss version="2.0"><channel><title>FakeIP Feed</title><link>https://example.com/</link><item><title>F1</title><link>/f1</link></item></channel></rss>',
          { status: 200, headers: { "content-type": "application/rss+xml" } },
        );
      }
      return new Response(
        '<!doctype html><html><head><title>FakeIP Page</title></head><body><article><h1>FakeIP Page</h1><p>正文内容包含 <a href="/doc">文档</a>。</p></article></body></html>',
        { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
      );
    };

    const blocked = await invokeInProcess(["inspect", "--url", "https://example.com/"], {
      dnsLookup: fakeIpDns,
    });
    assert.equal(blocked.exitCode, 1);
    assert.equal(
      (JSON.parse(blocked.stderr) as { error: { code: string } }).error.code,
      "SSRF_BLOCKED",
    );

    const inspectOk = await invokeInProcess(
      ["inspect", "--url", "https://example.com/", "--allow-proxy-fake-ip"],
      { dnsLookup: fakeIpDns },
    );
    assert.equal(inspectOk.exitCode, 0);
    assert.equal((JSON.parse(inspectOk.stdout) as { allowed: boolean }).allowed, true);

    const readOk = await invokeInProcess(
      ["read", "--url", "https://example.com/a", "--allow-proxy-fake-ip", "--min-domain-interval-ms", "0"],
      { dnsLookup: fakeIpDns, fetchImpl },
    );
    assert.equal(readOk.exitCode, 0);
    assert.equal((JSON.parse(readOk.stdout) as { title: string }).title, "FakeIP Page");

    const linksOk = await invokeInProcess(
      ["links", "--url", "https://example.com/a", "--allow-proxy-fake-ip", "--min-domain-interval-ms", "0"],
      { dnsLookup: fakeIpDns, fetchImpl },
    );
    assert.equal(linksOk.exitCode, 0);
    assert.equal((JSON.parse(linksOk.stdout) as { total: number }).total, 1);

    const feedOk = await invokeInProcess(
      ["feed", "--url", "https://example.com/feed.xml", "--allow-proxy-fake-ip", "--min-domain-interval-ms", "0"],
      { dnsLookup: fakeIpDns, fetchImpl },
    );
    assert.equal(feedOk.exitCode, 0);
    assert.equal((JSON.parse(feedOk.stdout) as { feedTitle: string }).feedTitle, "FakeIP Feed");

    const literalBlocked = await invokeInProcess(
      ["inspect", "--url", "http://198.18.0.1/", "--allow-proxy-fake-ip"],
      { dnsLookup: fakeIpDns },
    );
    assert.equal(literalBlocked.exitCode, 1);
    assert.equal(
      (JSON.parse(literalBlocked.stderr) as { error: { code: string } }).error.code,
      "SSRF_BLOCKED",
    );
  });
});
