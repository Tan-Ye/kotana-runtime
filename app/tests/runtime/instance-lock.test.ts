import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acquireInstanceLock,
  KotanaAlreadyRunningError,
} from "../../src/runtime/instance-lock.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("Runtime 单实例锁", () => {
  it("同一数据目录只能获取一次锁", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-lock-"));
    temporaryDirectories.push(dataDir);

    const lock = await acquireInstanceLock({
      dataDir,
      pid: process.pid,
      now: () => "2026-12-02T00:00:00.000Z",
    });

    expect(JSON.parse(await readFile(lock.filePath, "utf8"))).toMatchObject({
      schemaVersion: 1,
      pid: process.pid,
      startedAt: "2026-12-02T00:00:00.000Z",
    });

    await expect(
      acquireInstanceLock({ dataDir, pid: process.pid + 1 }),
    ).rejects.toBeInstanceOf(KotanaAlreadyRunningError);

    await lock.release();
    await expect(readFile(lock.filePath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });

    const again = await acquireInstanceLock({ dataDir, pid: process.pid });
    expect(again.pid).toBe(process.pid);
    await again.release();
  });

  it("清理已退出进程留下的僵尸锁", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-lock-"));
    temporaryDirectories.push(dataDir);
    await writeFile(
      join(dataDir, "runtime.lock"),
      `${JSON.stringify({
        schemaVersion: 1,
        pid: 999_999_999,
        startedAt: "2026-01-01T00:00:00.000Z",
      })}\n`,
      "utf8",
    );

    const lock = await acquireInstanceLock({ dataDir, pid: process.pid });
    expect(lock.pid).toBe(process.pid);
    await lock.release();
  });

  it("释放时不删除已经被其它进程接管的锁", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-lock-"));
    temporaryDirectories.push(dataDir);

    const lock = await acquireInstanceLock({
      dataDir,
      pid: 999_999_999,
      now: () => "2026-12-02T00:00:00.000Z",
    });
    // 模拟锁文件已经被另一个存活进程重写。
    await writeFile(
      lock.filePath,
      `${JSON.stringify({
        schemaVersion: 1,
        pid: process.pid + 1,
        startedAt: "2026-12-02T00:00:00.000Z",
      })}\n`,
      "utf8",
    );

    await lock.release();
    const remaining = JSON.parse(
      await readFile(lock.filePath, "utf8"),
    ) as { pid: number };
    expect(remaining.pid).toBe(process.pid + 1);
  });
});
