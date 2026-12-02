import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { CollectorProcess, type CollectorRun } from "../../../src/adapters/activity/collector-process.js";

// 环境变量会影响默认实例的选择，测试前统一清掉，避免机器上的配置干扰断言。
beforeEach(() => {
  delete process.env.KOTANA_COLLECTOR_DATA_DIR;
});

function fakeRun(
  handler: (args: readonly string[]) => { code: number; stdout?: string; stderr?: string },
): { run: CollectorRun; calls: string[][] } {
  const calls: string[][] = [];
  const run: CollectorRun = async (args) => {
    calls.push([...args]);
    const result = handler(args);
    return { code: result.code, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  return { run, calls };
}

describe("CollectorProcess", () => {
  it("解析 --status 的输出", async () => {
    const { run, calls } = fakeRun(() => ({
      code: 0,
      stdout: JSON.stringify({
        running: true,
        paused: true,
        dataDir: "D:/code-tasks/ty-toolbox/behavior-collector/data-v2",
        dbPath: "D:/code-tasks/ty-toolbox/behavior-collector/data-v2/events.db",
        todayTotal: 12,
        totalEvents: 34,
        lastEventAt: "2026-11-27T10:00:00.000Z",
      }),
    }));
    const collector = new CollectorProcess({ exePath: "C:/fake/collector.exe", run });

    await expect(collector.status()).resolves.toEqual({
      running: true,
      paused: true,
      dataDir: "D:/code-tasks/ty-toolbox/behavior-collector/data-v2",
      dbPath: "D:/code-tasks/ty-toolbox/behavior-collector/data-v2/events.db",
      todayTotal: 12,
      totalEvents: 34,
      lastEventAt: "2026-11-27T10:00:00.000Z",
    });
    expect(calls).toEqual([["--status"]]);
  });

  it("status 失败时返回未运行状态", async () => {
    const { run } = fakeRun(() => ({ code: 1, stderr: "BehaviorCollector 未在运行" }));
    const collector = new CollectorProcess({ exePath: "C:/fake/collector.exe", run });

    await expect(collector.status()).resolves.toEqual({
      running: false,
      paused: false,
      dataDir: "",
      dbPath: "",
      todayTotal: 0,
      totalEvents: 0,
    });
  });

  it("status 输出不是 JSON 时按未运行处理", async () => {
    const { run } = fakeRun(() => ({ code: 0, stdout: "not json" }));
    const collector = new CollectorProcess({ exePath: "C:/fake/collector.exe", run });

    await expect(collector.status()).resolves.toMatchObject({ running: false, paused: false });
  });

  it("pause / resume / stop 分别发对应命令", async () => {
    const { run, calls } = fakeRun(() => ({ code: 0 }));
    const collector = new CollectorProcess({ exePath: "C:/fake/collector.exe", run });

    await collector.pause();
    await collector.resume();
    await collector.stop();

    expect(calls).toEqual([["--pause"], ["--resume"], ["--quit"]]);
  });

  it("启动命令失败时只记日志，不抛异常", async () => {
    const logs: string[] = [];
    const { run } = fakeRun(() => ({ code: 1, stderr: "BehaviorCollector 未在运行" }));
    const collector = new CollectorProcess({
      exePath: "C:/fake/collector.exe",
      run,
      log: (level, message) => logs.push(`${level}:${message}`),
    });

    await expect(collector.pause()).resolves.toBeUndefined();
    expect(logs.join("\n")).toContain("采集器暂停失败");
  });

  it("exe 不存在时 start 报明确错误", async () => {
    const collector = new CollectorProcess({ exePath: "C:/definitely/missing/collector.exe" });
    await expect(collector.start()).rejects.toThrow("采集器不存在");
  });

  it("相对 exePath 会先转成绝对路径", async () => {
    const collector = new CollectorProcess({ exePath: path.join("relative", "collector.exe") });
    await expect(collector.start()).rejects.toThrow(path.resolve("relative", "collector.exe"));
  });

  it("spawn 失败时 start 抛错，而不是留下未捕获异常", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kotana-collector-"));
    const fakeExe = path.join(dir, "fake.exe");
    writeFileSync(fakeExe, "not an executable", "utf8");
    try {
      // 伪造 status，避免测试真的去执行这个假 exe。
      const { run } = fakeRun(() => ({ code: 1 }));
      const collector = new CollectorProcess({ exePath: fakeExe, run });
      await expect(collector.start()).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("配置采集器数据目录后，所有命令都带 --data-dir", async () => {
    const { run, calls } = fakeRun(() => ({ code: 0 }));
    const collector = new CollectorProcess({
      exePath: "C:/fake/collector.exe",
      collectorDataDir: "D:/fake/data-v2",
      run,
    });

    await collector.status();
    await collector.pause();
    await collector.resume();
    await collector.stop();

    const dataDir = path.resolve("D:/fake/data-v2");
    expect(calls).toEqual([
      ["--status", "--data-dir", dataDir],
      ["--pause", "--data-dir", dataDir],
      ["--resume", "--data-dir", dataDir],
      ["--quit", "--data-dir", dataDir],
    ]);
  });

  it("KOTANA_COLLECTOR_DATA_DIR 也能配置实例，相对路径转成绝对路径", async () => {
    process.env.KOTANA_COLLECTOR_DATA_DIR = path.join("relative", "collector-data");
    try {
      const { run, calls } = fakeRun(() => ({ code: 0 }));
      const collector = new CollectorProcess({ exePath: "C:/fake/collector.exe", run });

      await collector.pause();

      expect(calls).toEqual([
        ["--pause", "--data-dir", path.resolve("relative", "collector-data")],
      ]);
    } finally {
      delete process.env.KOTANA_COLLECTOR_DATA_DIR;
    }
  });
});
