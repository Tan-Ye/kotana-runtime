import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileRuntimeStateStore } from "../../../src/adapters/persistence/file-runtime-state-store.js";
import { createModeState } from "../../../src/domain/mode.js";
import { createRuntimeState } from "../../../src/domain/runtime-state.js";
import { createTask } from "../../../src/domain/task.js";

// 记录测试创建的临时目录，确保测试结束后不残留状态文件。
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

/** 创建一个独立的临时数据目录。 */
async function createTemporaryDataDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "kotana-runtime-state-"));
  temporaryDirectories.push(directory);
  return directory;
}

/** 创建测试用的运行状态。 */
function createTestState() {
  return createRuntimeState({
    mode: createModeState({
      id: "mode-001",
      mode: "work",
      changedAt: "2026-11-20T03:00:00.000Z",
    }),
    tasks: [
      createTask({
        id: "task-001",
        title: "暂停中的任务",
        status: "paused",
        createdAt: "2026-11-20T03:30:00.000Z",
      }),
    ],
    updatedAt: "2026-11-20T04:00:00.000Z",
  });
}

describe("FileRuntimeStateStore", () => {
  it("支持保存、读取和重启后恢复运行状态", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const state = createTestState();

    await new FileRuntimeStateStore({ dataDir }).save(state);

    await expect(new FileRuntimeStateStore({ dataDir }).get()).resolves.toEqual(
      state,
    );
  });

  it("状态文件不存在时读取返回 null", async () => {
    const dataDir = await createTemporaryDataDirectory();

    await expect(new FileRuntimeStateStore({ dataDir }).get()).resolves.toBeNull();
  });

  it("使用带版本的运行状态文件格式", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const state = createTestState();
    const store = new FileRuntimeStateStore({ dataDir });

    await store.save(state);

    const content = await readFile(
      join(dataDir, "runtime", "state.json"),
      "utf8",
    );

    expect(JSON.parse(content)).toEqual({
      schemaVersion: 1,
      type: "runtime-state",
      state,
    });
  });

  it("发现损坏的 JSON 文件时抛出错误", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const runtimeDir = join(dataDir, "runtime");
    await mkdir(runtimeDir, { recursive: true });
    await writeFile(join(runtimeDir, "state.json"), "不是 JSON", "utf8");

    await expect(new FileRuntimeStateStore({ dataDir }).get()).rejects.toThrow(
      "运行状态文件不是有效 JSON",
    );
  });

  it("发现结构无效的 JSON 文件时抛出错误", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const runtimeDir = join(dataDir, "runtime");
    await mkdir(runtimeDir, { recursive: true });
    await writeFile(
      join(runtimeDir, "state.json"),
      JSON.stringify({ schemaVersion: 1, type: "runtime-state", state: {} }),
      "utf8",
    );

    await expect(new FileRuntimeStateStore({ dataDir }).get()).rejects.toThrow(
      "运行状态文件格式无效",
    );
  });
});
