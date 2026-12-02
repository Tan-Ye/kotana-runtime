import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWebConsoleService } from "../src/runtime/web-console-service.js";
import type { RuntimeComponents } from "../src/runtime/create-runtime.js";

/** 测试期间的临时数据目录。 */
const tempDirs: string[] = [];

/** 创建一个带 steward 目录的临时数据目录。 */
function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kotana-web-console-"));
  mkdirSync(join(dir, "steward"), { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Provider 的脱敏视图。 */
const providerView = {
  provider: "deepseek",
  model: "deepseek-chat",
  baseUrl: "https://api.example.com",
  timeoutMs: 30000,
  hasApiKey: true,
  maxRetries: 2,
  rateLimitMaxRequests: 0,
  rateLimitWindowMs: 0,
};

/** 一份最小的运行状态。 */
const runtimeState = {
  mode: { id: "mode-1", mode: "leisure" as const, changedAt: "2026-01-01T00:00:00.000Z" },
  tasks: [],
  updatedAt: "2026-01-01T00:00:00.000Z",
};

/** 一份最小的分析报告。 */
const insightReport = {
  from: 0,
  to: 1,
  analysis: {
    from: 0,
    to: 1,
    spanMs: 1,
    activeMs: 1,
    idleMs: 0,
    unrecordedMs: 0,
    switches: 0,
    clickCount: 0,
    apps: [],
    searches: [],
    gaps: [],
  },
  text: "今天的采集摘要",
};

/** 一份最小的采集器状态。 */
const collectorStatus = {
  running: true,
  paused: false,
  dataDir: "D:/collector",
  dbPath: "D:/collector/data.db",
  todayTotal: 1,
  totalEvents: 2,
};

/** 一份最小的软件扫描结果。 */
const softwareResult = {
  schemaVersion: 1 as const,
  scannedAt: "2026-01-01T00:00:00.000Z",
  platform: "win32",
  items: [],
};

/** 构造一个只带只读方法所需字段的假 Runtime。 */
function fakeRuntime(dataDir: string): {
  runtime: RuntimeComponents;
  facade: Record<string, ReturnType<typeof vi.fn>>;
  softwareScanner: { scan: ReturnType<typeof vi.fn> };
  insightSource: { daily: ReturnType<typeof vi.fn>; range: ReturnType<typeof vi.fn> };
} {
  const facade = {
    getProviderConfig: vi.fn(() => providerView),
    getSession: vi.fn(async () => null),
    listSessions: vi.fn(async () => []),
    getMemory: vi.fn(async () => null),
    listMemories: vi.fn(async () => []),
    searchMemories: vi.fn(async () => []),
    getState: vi.fn(async () => runtimeState),
    getTask: vi.fn(async () => ({ id: "task-1" })),
    listTasks: vi.fn(async () => []),
    queryLogs: vi.fn(async () => []),
  };
  const insightSource = {
    daily: vi.fn(async () => insightReport),
    range: vi.fn(async () => insightReport),
  };
  const softwareScanner = { scan: vi.fn(async () => softwareResult) };
  const runtime = {
    config: { dataDir },
    facade,
    insightSource,
    activityCollector: { status: vi.fn(async () => collectorStatus) },
    softwareScanner,
  } as unknown as RuntimeComponents;

  return { runtime, facade, softwareScanner, insightSource };
}

describe("createWebConsoleService", () => {
  it("拒绝写入方法", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("chat.start", null)).rejects.toThrow(
      "桌面端只读，拒绝写入请求：chat.start",
    );
  });

  it("返回 Provider 的脱敏视图", async () => {
    const { runtime } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("metadata.get", null)).resolves.toEqual({
      provider: providerView,
    });
  });

  it("把任务与日志查询转给 Runtime 门面", async () => {
    const { runtime, facade } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await service.handle("task.list", null);
    await service.handle("logs.query", { runId: "run-1" });

    expect(facade.listTasks).toHaveBeenCalledOnce();
    expect(facade.queryLogs).toHaveBeenCalledWith({ runId: "run-1" });
  });

  it("insight.daily 接受空 payload 并按今天计算", async () => {
    const { runtime, insightSource } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("insight.daily", null)).resolves.toBe(insightReport);
    expect(insightSource.daily).toHaveBeenCalledOnce();
  });

  it("缓存软件扫描结果", async () => {
    const { runtime, softwareScanner } = fakeRuntime(makeDataDir());
    const service = createWebConsoleService(runtime);

    await expect(service.handle("software.list", null)).resolves.toBeNull();
    await expect(service.handle("software.scan", { includeAll: true })).resolves.toBe(
      softwareResult,
    );
    await expect(service.handle("software.list", null)).resolves.toBe(softwareResult);
    expect(softwareScanner.scan).toHaveBeenCalledWith({ includeAll: true });
  });

  it("读取派发记录并按最新在前返回", async () => {
    const dataDir = makeDataDir();
    writeFileSync(
      join(dataDir, "steward", "dispatches.jsonl"),
      [
        JSON.stringify({ at: "2026-01-01T00:00:00.000Z", report: { id: 1 } }),
        "不是 JSON 的坏行",
        JSON.stringify({ at: "2026-01-02T00:00:00.000Z", report: { id: 2 } }),
      ].join("\n"),
    );
    const { runtime } = fakeRuntime(dataDir);
    const service = createWebConsoleService(runtime);

    await expect(service.handle("steward.history", null)).resolves.toEqual([
      { at: "2026-01-02T00:00:00.000Z", report: { id: 2 } },
      { at: "2026-01-01T00:00:00.000Z", report: { id: 1 } },
    ]);
  });
});
