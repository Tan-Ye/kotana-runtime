import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileMcpConfigStore } from "../../../src/adapters/mcp/file-mcp-config-store.js";

describe("FileMcpConfigStore", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "kotana-mcp-"));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("没有配置文件时返回空数组", () => {
    const store = new FileMcpConfigStore({ dataDir });

    expect(store.load()).toEqual([]);
  });

  it("保存后写入带版本的文档，并可重新读取", async () => {
    const store = new FileMcpConfigStore({ dataDir });

    await store.save([
      {
        id: "demo",
        enabled: true,
        transport: { kind: "http", url: "http://127.0.0.1:7331/mcp" },
        allowedPermissions: ["safe", "network"],
      },
    ]);

    const document = JSON.parse(
      await readFile(join(dataDir, "mcp", "servers.json"), "utf8"),
    );
    expect(document.schemaVersion).toBe(1);
    expect(document.type).toBe("mcp-config");
    expect(document.servers).toHaveLength(1);

    const loaded = store.load();
    expect(loaded[0]).toMatchObject({
      id: "demo",
      allowedPermissions: ["safe", "network"],
    });
  });

  it("损坏的文件直接报错，不静默跳过", async () => {
    await mkdir(join(dataDir, "mcp"), { recursive: true });
    await writeFile(join(dataDir, "mcp", "servers.json"), "{ 坏 JSON", "utf8");

    expect(() => new FileMcpConfigStore({ dataDir }).load()).toThrow(
      "不是有效 JSON",
    );
  });

  it("版本不符的文件直接报错", async () => {
    await mkdir(join(dataDir, "mcp"), { recursive: true });
    await writeFile(
      join(dataDir, "mcp", "servers.json"),
      JSON.stringify({ schemaVersion: 99, type: "mcp-config", servers: [] }),
      "utf8",
    );

    expect(() => new FileMcpConfigStore({ dataDir }).load()).toThrow(
      "配置文件格式无效",
    );
  });
});
