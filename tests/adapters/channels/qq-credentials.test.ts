import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { QQ_CREDENTIALS_FILE, deleteQqCredentials, readQqCredentials, writeQqCredentials } from "../../../src/adapters/channels/qq-credentials.js";

const tempDirs: string[] = [];

async function createDataDir(): Promise<string> {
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

    expect(filePath).toBe(path.join(dataDir, QQ_CREDENTIALS_FILE));

    const credentials = await readQqCredentials(dataDir);
    expect(credentials).toEqual({
      appId: "app-1",
      appSecret: "secret-1",
      allowOpenid: "openid-1",
    });
  });

  it("没有绑定文件时返回 null", async () => {
    const dataDir = await createDataDir();
    expect(await readQqCredentials(dataDir)).toBeNull();
  });

  it("文件内容损坏时返回 null，不抛异常", async () => {
    const dataDir = await createDataDir();
    const filePath = path.join(dataDir, QQ_CREDENTIALS_FILE);
    const fs = await import("node:fs/promises");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, "{ 不是 JSON", "utf8");

    expect(await readQqCredentials(dataDir)).toBeNull();
  });

  it("缺少 appSecret 时返回 null", async () => {
    const dataDir = await createDataDir();
    const filePath = path.join(dataDir, QQ_CREDENTIALS_FILE);
    const fs = await import("node:fs/promises");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify({ appId: "app-1" }), "utf8");

    expect(await readQqCredentials(dataDir)).toBeNull();
  });

  it("删除后读回 null", async () => {
    const dataDir = await createDataDir();
    await writeQqCredentials(dataDir, { appId: "a", appSecret: "s" });

    expect(await deleteQqCredentials(dataDir)).toBe(true);
    expect(await readQqCredentials(dataDir)).toBeNull();
    expect(await deleteQqCredentials(dataDir)).toBe(false);
  });

  it("落盘文件不包含多余字段", async () => {
    const dataDir = await createDataDir();
    const filePath = await writeQqCredentials(dataDir, { appId: "a", appSecret: "s" });
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;

    expect(parsed).toEqual({
      schemaVersion: 1,
      type: "qq-credentials",
      appId: "a",
      appSecret: "s",
    });
  });
});
