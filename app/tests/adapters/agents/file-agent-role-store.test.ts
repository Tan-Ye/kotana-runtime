import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileAgentRoleStore } from "../../../src/adapters/agents/file-agent-role-store.js";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-agent-roles-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("FileAgentRoleStore", () => {
  it("设置、读取和清除岗位", async () => {
    const dir = await createTempDir();
    const store = new FileAgentRoleStore({
      dataDir: dir,
      now: () => "2026-11-30T00:00:00.000Z",
    });

    expect(await store.list()).toEqual({});

    const assignment = await store.set("dsh", " 执行工程师 ");

    expect(assignment).toEqual({
      title: "执行工程师",
      updatedAt: "2026-11-30T00:00:00.000Z",
    });
    expect(await store.list()).toEqual({ dsh: assignment });

    const document = JSON.parse(
      await readFile(path.join(dir, "agents", "roles.json"), "utf8"),
    ) as {
      schemaVersion: number;
      type: string;
      roles: Record<string, unknown>;
    };

    expect(document.schemaVersion).toBe(1);
    expect(document.type).toBe("agent-roles");
    expect(document.roles["dsh"]).toEqual(assignment);

    expect(await store.clear("dsh")).toBe(true);
    expect(await store.clear("dsh")).toBe(false);
    expect(await store.list()).toEqual({});
  });

  it("拒绝空 id 和空岗位", async () => {
    const dir = await createTempDir();
    const store = new FileAgentRoleStore({ dataDir: dir });

    await expect(store.set(" ", "执行工程师")).rejects.toThrow("agent id 不能为空");
    await expect(store.set("dsh", "  ")).rejects.toThrow("岗位 不能为空");
  });

  it("损坏文件显式报错", async () => {
    const dir = await createTempDir();
    await mkdir(path.join(dir, "agents"), { recursive: true });
    await writeFile(path.join(dir, "agents", "roles.json"), "{bad", "utf8");

    const store = new FileAgentRoleStore({ dataDir: dir });

    await expect(store.list()).rejects.toThrow("不是有效 JSON");
  });

  it("拒绝空 dataDir 且不反向依赖 runtime/config", async () => {
    expect(() => new FileAgentRoleStore({ dataDir: "   " })).toThrow("dataDir 不能为空");
    const source = await readFile(
      path.resolve(
        path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
        "../../../src/adapters/agents/file-agent-role-store.ts",
      ),
      "utf8",
    );
    expect(source).not.toContain("runtime/config");
  });

  it("格式无效显式报错", async () => {
    const dir = await createTempDir();
    await mkdir(path.join(dir, "agents"), { recursive: true });
    await writeFile(
      path.join(dir, "agents", "roles.json"),
      JSON.stringify({ schemaVersion: 2, type: "agent-roles", roles: {} }),
      "utf8",
    );

    const store = new FileAgentRoleStore({ dataDir: dir });

    await expect(store.list()).rejects.toThrow("格式无效");
  });
});
