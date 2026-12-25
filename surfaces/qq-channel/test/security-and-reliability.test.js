import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, it } from "node:test";
import { runServer } from "../src/server.js";
import { QqBotChannel } from "../src/qqbot-channel.js";

/** @type {string[]} */
const tempDirs = [];

async function createTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-qq-sec-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("qq-channel 安全与可靠性回归", () => {
  it("拒绝原型链方法名（toString / constructor）且拒绝 outbox 等于 dataDir", async () => {
    const dataDir = await createTempDir();

    await assert.rejects(
      runServer({ dataDir, outboxPath: dataDir }),
      /outbox 必须位于 data-dir 内/,
    );

    const input = new PassThrough();
    const output = new PassThrough();
    /** @type {Array<Record<string, unknown>>} */
    const lines = [];
    output.on("data", (chunk) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (line.trim()) lines.push(JSON.parse(line));
      }
    });

    const serverDone = runServer({ dataDir, input, output, log: () => {} });
    input.write(`${JSON.stringify({ id: "p1", method: "toString" })}\n`);
    input.write(`${JSON.stringify({ id: "p2", method: "constructor" })}\n`);
    input.write(`${JSON.stringify({ id: "p3", method: "sendOwner", params: {} })}\n`);
    input.write(`${JSON.stringify({ id: "p4", method: "shutdown" })}\n`);
    await serverDone;

    const r1 = lines.find((item) => item.id === "p1");
    const r2 = lines.find((item) => item.id === "p2");
    const r3 = lines.find((item) => item.id === "p3");
    assert.equal(r1?.ok, false);
    assert.match(String(r1?.error), /未知方法/);
    assert.equal(r2?.ok, false);
    assert.match(String(r2?.error), /未知方法/);
    assert.equal(r3?.ok, false);
    assert.match(String(r3?.error), /缺少 text/);
  });

  it("QqBotChannel 启动超时会清理 bot 实例并调用 stop()", async () => {
    let stopCalled = 0;
    const channel = new QqBotChannel({
      appId: "app",
      appSecret: "sec",
      connectTimeoutMs: 80,
      createBot: () => ({
        on() {},
        async sendText() {},
        start: () => new Promise(() => {}),
        stop() {
          stopCalled += 1;
        },
      }),
    });
    channel.onMessage(() => {});

    await assert.rejects(channel.start(), /超时/);
    assert.equal(stopCalled, 1);
  });
});
