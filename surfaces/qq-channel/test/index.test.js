import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { QqChannelServer } from "../src/index.js";

describe("QqChannelServer 库 API", () => {
  it("构造不产生副作用，启动时先校验 dataDir", async () => {
    const server = new QqChannelServer({ dataDir: "relative-dir" });

    await assert.rejects(() => server.start(), /data-dir 必须是绝对路径/);
  });

  it("outbox 必须在 dataDir 内", async () => {
    const server = new QqChannelServer({
      dataDir: process.cwd(),
      outboxPath: path.join(os.tmpdir(), "kotana-qq-outbox.jsonl"),
    });

    await assert.rejects(() => server.start(), /outbox 必须位于 data-dir 内/);
  });
});
