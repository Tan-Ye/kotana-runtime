import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  QQ_CREDENTIALS_FILE,
  deleteQqCredentials,
  readQqCredentials,
  writeQqCredentials,
} from "../src/credentials.js";

/** @type {string[]} */
const tempDirs = [];

async function createDataDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-qq-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("qq credentials", () => {
  it("写入后能读回，字段保持一致", async () => {
    const dataDir = await createDataDir();
    const filePath = await writeQqCredentials(dataDir, {
      appId: "app-1",
      appSecret: "secret-1",
      allowOpenid: "openid-1",
    });

    assert.equal(filePath, path.join(dataDir, QQ_CREDENTIALS_FILE));

    const credentials = await readQqCredentials(dataDir);
    assert.deepEqual(credentials, {
      appId: "app-1",
      appSecret: "secret-1",
      allowOpenid: "openid-1",
    });
  });

  it("没有绑定文件时返回 null", async () => {
    const dataDir = await createDataDir();
    assert.equal(await readQqCredentials(dataDir), null);
  });

  it("文件内容损坏时返回 null，不抛异常", async () => {
    const dataDir = await createDataDir();
    const filePath = path.join(dataDir, QQ_CREDENTIALS_FILE);
    await writeFileIn(filePath, "{ 不是 JSON");

    assert.equal(await readQqCredentials(dataDir), null);
  });

  it("缺少 appSecret 时返回 null", async () => {
    const dataDir = await createDataDir();
    const filePath = path.join(dataDir, QQ_CREDENTIALS_FILE);
    await writeFileIn(filePath, JSON.stringify({ appId: "app-1" }));

    assert.equal(await readQqCredentials(dataDir), null);
  });

  it("删除后读回 null", async () => {
    const dataDir = await createDataDir();
    await writeQqCredentials(dataDir, { appId: "a", appSecret: "s" });

    assert.equal(await deleteQqCredentials(dataDir), true);
    assert.equal(await readQqCredentials(dataDir), null);
    assert.equal(await deleteQqCredentials(dataDir), false);
  });

  it("落盘文件不包含多余字段", async () => {
    const dataDir = await createDataDir();
    const filePath = await writeQqCredentials(dataDir, { appId: "a", appSecret: "s" });
    const parsed = JSON.parse(await readFile(filePath, "utf8"));

    assert.deepEqual(parsed, {
      schemaVersion: 1,
      type: "qq-credentials",
      appId: "a",
      appSecret: "s",
    });
  });
});

async function writeFileIn(filePath, content) {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}
