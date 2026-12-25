import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { SoftwareScanner } from "../src/index.ts";
import type { SoftwareDefinition } from "../src/index.ts";

/** @type {string[]} */
const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-software-api-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("SoftwareScanner 库 API", () => {
  it("导入后通过实例扫描，不执行进程入口", async () => {
    const dir = await createTempDir();
    const commandPath = path.join(dir, "fake.cmd");
    await writeFile(commandPath, "@echo off\n", "utf8");
    const catalog: SoftwareDefinition[] = [
      {
        id: "fake",
        name: "Fake Tool",
        kind: "cli",
        commands: ["fake"],
        versionArgs: ["--version"],
        capabilities: ["做假事"],
        tasks: ["执行示例任务"],
        methods: ["fake run"],
        alternatives: ["没有替代"],
      },
    ];

    const scanner = new SoftwareScanner();
    const result = await scanner.scan({
      catalog,
      env: { PATH: dir, PATHEXT: ".CMD" },
      platform: "win32",
      runVersion: async () => "9.9.9",
    });

    assert.equal(result.schemaVersion, 1);
    assert.equal(result.items[0]?.id, "fake");
    assert.equal(result.items[0]?.available, true);
    assert.equal(result.items[0]?.callable, true);
    assert.equal(result.items[0]?.version, "9.9.9");
    assert.deepEqual(result.items[0]?.connection, { status: "ok" });
  });

  it("实例可复用，每次扫描使用传入的选项", async () => {
    const dir = await createTempDir();
    await writeFile(path.join(dir, "fake.exe"), "", "utf8");
    const scanner = new SoftwareScanner();
    const catalog: SoftwareDefinition[] = [
      {
        id: "fake",
        name: "Fake",
        kind: "cli",
        commands: ["fake"],
        versionArgs: ["--version"],
        capabilities: ["用途"],
        tasks: ["执行示例任务"],
        methods: ["fake"],
        alternatives: ["替代"],
      },
    ];
    const baseOptions = {
      catalog,
      env: { PATH: dir, PATHEXT: ".EXE" },
      platform: "win32" as const,
    };

    const first = await scanner.scan({ ...baseOptions, runVersion: async () => "1.0.0" });
    const second = await scanner.scan({ ...baseOptions, runVersion: async () => "2.0.0" });

    assert.equal(first.items[0]?.version, "1.0.0");
    assert.equal(second.items[0]?.version, "2.0.0");
  });
});
