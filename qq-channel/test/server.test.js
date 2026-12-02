import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, it } from "node:test";
import { runServer } from "../src/server.js";
import { writeQqCredentials } from "../src/credentials.js";

/** @type {string[]} */
const tempDirs = [];

async function createDataDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "kotana-qq-server-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * 起一个假的 stdio 服务，写入请求并收集输出。
 */
async function callServer(dataDir, requests, createChannel = createFakeChannel) {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = "";

  output.on("data", (chunk) => {
    text += chunk.toString();
  });

  const done = runServer({
    dataDir,
    outboxPath: path.join(dataDir, "outbox", "qq.jsonl"),
    input,
    output,
    createChannel,
    log: () => {},
  });

  for (const request of requests) {
    input.write(`${JSON.stringify(request)}\n`);
  }

  input.end();
  await done;

  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function createFakeChannel(options = {}) {
  const channel = {
    state: "idle",
    async start() {
      this.state = "connected";
      this.onStateChange?.({ name: "qq", state: "connected" });
    },
    async stop() {
      this.state = "idle";
    },
    async send() {},
    async sendToOwner() {},
    onMessage(handler) {
      this.handler = handler;
    },
    status() {
      return { name: "qq", state: this.state };
    },
    ...options,
  };

  return channel;
}

describe("qq-channel stdio server", () => {
  it("启动后先发 ready，再按 id 应答 status", async () => {
    const dataDir = await createDataDir();
    const messages = await callServer(dataDir, [{ id: "1", method: "status" }]);

    assert.equal(messages[0].event, "ready");
    assert.equal(messages[0].bound, false);
    assert.equal(messages[0].protocolVersion, 1);

    const response = messages.find((message) => message.id === "1");
    assert.equal(response.ok, true);
    assert.equal(response.result.bound, false);
    assert.equal(response.result.state, "idle");
  });

  it("未绑定时 sendOwner 返回明确错误", async () => {
    const dataDir = await createDataDir();
    const messages = await callServer(dataDir, [
      { id: "1", method: "sendOwner", params: { text: "hi" } },
    ]);

    const response = messages.find((message) => message.id === "1");
    assert.equal(response.ok, false);
    assert.match(response.error, /未绑定/);
  });

  it("已绑定时 start 走渠道并回传连接状态", async () => {
    const dataDir = await createDataDir();
    await writeQqCredentials(dataDir, { appId: "a", appSecret: "s", allowOpenid: "owner" });

    const messages = await callServer(dataDir, [{ id: "1", method: "start" }]);
    const response = messages.find((message) => message.id === "1");

    assert.equal(response.ok, true);
    assert.equal(response.result.state, "connected");
    assert.ok(messages.some((message) => message.event === "connection"));
  });
});
