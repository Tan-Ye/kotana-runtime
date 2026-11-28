import { describe, expect, it } from "vitest";
import { CollectorProcess, type CollectorRun } from "../../../src/adapters/activity/collector-process.js";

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

  it("exe 不存在时 start 不报错", async () => {
    const collector = new CollectorProcess({ exePath: "C:/definitely/missing/collector.exe" });
    await expect(collector.start()).resolves.toBeUndefined();
  });
});
