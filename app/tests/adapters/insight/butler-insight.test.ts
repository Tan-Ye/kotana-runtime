import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ButlerInsight } from "../../../src/adapters/insight/butler-insight.js";

/** 假 butler 用全局记录器暴露构造函数参数和调用顺序，避免测试依赖真实采集器。 */
interface ButlerRecorder {
  readonly options: { readonly collector: string; readonly dataDir: string };
  readonly calls: unknown[][];
}

interface RecorderHost {
  __kotanaButlerRecorder?: ButlerRecorder;
}

function recorder(): ButlerRecorder {
  const value = (globalThis as unknown as RecorderHost).__kotanaButlerRecorder;
  if (value === undefined) {
    throw new Error("假 butler 没有被构造");
  }
  return value;
}

function clearRecorder(): void {
  delete (globalThis as unknown as RecorderHost).__kotanaButlerRecorder;
}

/**
 * 假 butler 入口：只实现 Butler 类，按新契约通过实例方法返回固定结构。
 * 记录构造函数参数和每次调用，供测试断言适配器传参是否正确。
 */
const FAKE_BUTLER_LIB = `export class Butler {
  constructor(options) {
    globalThis.__kotanaButlerRecorder = { options, calls: [] };
  }

  async queryEvents(from, to) {
    globalThis.__kotanaButlerRecorder.calls.push(["queryEvents", from, to]);
    return [{ ts: from, kind: "input.click" }];
  }

  buildTimeline(events, range) {
    globalThis.__kotanaButlerRecorder.calls.push(["buildTimeline", range, events.length]);
    return { events, range };
  }

  analyzeRange(timeline) {
    globalThis.__kotanaButlerRecorder.calls.push(["analyzeRange"]);
    return {
      from: timeline.range.from,
      to: timeline.range.to,
      spanMs: 60000,
      activeMs: 42000,
      idleMs: 18000,
      unrecordedMs: 0,
      appList: [{ name: "Windows Terminal", apps: ["WindowsTerminal.exe"], category: "开发", ms: 42000 }],
      switches: 3,
      clickCount: 5,
      searches: [{ ts: timeline.range.from + 1000, engine: "google", query: "butler" }],
      gaps: [{ from: timeline.range.from, to: timeline.range.from + 1000, ms: 1000 }],
    };
  }

  analyzeDaily(timeline) {
    globalThis.__kotanaButlerRecorder.calls.push(["analyzeDaily"]);
    return {
      from: timeline.range.from,
      to: timeline.range.to,
      spanMs: 60000,
      activeMs: 42000,
      idleMs: 18000,
      unrecordedMs: 0,
      appList: [{ name: "Windows Terminal", apps: ["WindowsTerminal.exe"], category: "开发", ms: 42000 }],
      switches: 3,
      clickCount: 5,
      searches: [{ ts: timeline.range.from + 1000, engine: "google", query: "butler" }],
      gaps: [{ from: timeline.range.from, to: timeline.range.from + 1000, ms: 1000 }],
      categories: [{ category: "开发", ms: 42000 }],
      sites: [{ host: "github.com", count: 2, category: "开发" }],
      focus: { longestMs: 18000, longestApp: "Windows Terminal", avgSegmentMs: 6000 },
      firstActivity: timeline.range.from + 5000,
      lastActivity: timeline.range.to - 5000,
    };
  }

  formatRange(result) {
    globalThis.__kotanaButlerRecorder.calls.push(["formatRange", result.from, result.to]);
    return "RANGE_TEXT";
  }

  formatDaily(result, options) {
    globalThis.__kotanaButlerRecorder.calls.push(["formatDaily", options]);
    void result;
    return "DAILY_TEXT";
  }
}
`;

const ENV_KEYS = [
  "KOTANA_BUTLER_LIB",
  "KOTANA_COLLECTOR_EXE",
  "KOTANA_COLLECTOR_DATA_DIR",
] as const;

let tempDir: string;
let libPath: string;
let collectorPath: string;
let collectorDataDir: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(os.tmpdir(), "kotana-butler-insight-"));
  libPath = path.join(tempDir, "lib.js");
  writeFileSync(libPath, FAKE_BUTLER_LIB, "utf8");
  collectorPath = path.join(tempDir, "BehaviorCollector.exe");
  writeFileSync(collectorPath, "fake", "utf8");
  collectorDataDir = path.join(tempDir, "data-v2");
  clearRecorder();

  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  rmSync(tempDir, { recursive: true, force: true });
  clearRecorder();
});

describe("ButlerInsight", () => {
  it("daily 先取事件再分析，把结构映射成端口形状", async () => {
    const insight = new ButlerInsight({ libPath, collectorPath, collectorDataDir });
    const dateMs = new Date(2026, 10, 20, 10, 30).getTime();
    const from = new Date(2026, 10, 20).getTime();
    const to = from + 86_400_000;

    const report = await insight.daily(dateMs);

    expect(report).toEqual({
      from,
      to,
      text: "DAILY_TEXT",
      analysis: {
        from,
        to,
        spanMs: 60000,
        activeMs: 42000,
        idleMs: 18000,
        unrecordedMs: 0,
        switches: 3,
        clickCount: 5,
        apps: [{ name: "Windows Terminal", apps: ["WindowsTerminal.exe"], category: "开发", ms: 42000 }],
        categories: [{ category: "开发", ms: 42000 }],
        sites: [{ host: "github.com", count: 2, category: "开发" }],
        focus: { longestMs: 18000, longestApp: "Windows Terminal", avgSegmentMs: 6000 },
        firstActivity: from + 5000,
        lastActivity: to - 5000,
        searches: [{ ts: from + 1000, engine: "google", query: "butler" }],
        gaps: [{ from, to: from + 1000, ms: 1000 }],
      },
    });

    const rec = recorder();
    expect(rec.options).toEqual({ collector: collectorPath, dataDir: collectorDataDir });
    expect(rec.calls).toEqual([
      ["queryEvents", from, to],
      ["buildTimeline", { from, to }, 1],
      ["analyzeDaily"],
      ["formatDaily", { dateMs: from }],
    ]);
  });

  it("daily 拒绝未来日期", async () => {
    const insight = new ButlerInsight({ libPath, collectorPath, collectorDataDir });
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);

    await expect(insight.daily(tomorrow.getTime())).rejects.toThrow("不能分析未来日期");
  });

  it("range 使用 analyzeRange / formatRange，不带日报字段", async () => {
    const insight = new ButlerInsight({ libPath, collectorPath, collectorDataDir });
    const from = new Date(2026, 10, 20, 9, 0).getTime();
    const to = from + 3_600_000;

    const report = await insight.range(from, to);

    expect(report.text).toBe("RANGE_TEXT");
    expect(report.analysis).not.toHaveProperty("categories");
    expect(report.analysis.apps).toHaveLength(1);
    expect(recorder().calls).toEqual([
      ["queryEvents", from, to],
      ["buildTimeline", { from, to }, 1],
      ["analyzeRange"],
      ["formatRange", from, to],
    ]);
  });

  it("没有显式路径时按环境变量解析，相对路径转成绝对路径", async () => {
    process.env.KOTANA_BUTLER_LIB = libPath;
    process.env.KOTANA_COLLECTOR_EXE = collectorPath;
    process.env.KOTANA_COLLECTOR_DATA_DIR = path.join("relative", "butler-data");

    const insight = new ButlerInsight();
    await insight.range(Date.now() - 60_000, Date.now());

    expect(recorder().options).toEqual({
      collector: collectorPath,
      dataDir: path.resolve("relative", "butler-data"),
    });
  });

  it("只给 dataDir 时按 <dataDir>/tools 约定找 butler、采集器和采集器数据目录", async () => {
    const butlerDir = path.join(tempDir, "tools", "butler");
    const collectorDir = path.join(tempDir, "tools", "collector");
    mkdirSync(butlerDir, { recursive: true });
    mkdirSync(collectorDir, { recursive: true });
    writeFileSync(path.join(butlerDir, "lib.js"), FAKE_BUTLER_LIB, "utf8");
    writeFileSync(path.join(collectorDir, "BehaviorCollector.exe"), "fake", "utf8");

    const insight = new ButlerInsight({ dataDir: tempDir });
    await insight.range(Date.now() - 60_000, Date.now());

    expect(recorder().options).toEqual({
      collector: path.join(collectorDir, "BehaviorCollector.exe"),
      dataDir: path.join(collectorDir, "data-v2"),
    });
  });

  it("butler 入口不存在时报明确错误", async () => {
    const insight = new ButlerInsight({
      libPath: path.join(tempDir, "missing-lib.js"),
      collectorPath,
      collectorDataDir,
    });

    await expect(insight.range(Date.now() - 60_000, Date.now())).rejects.toThrow(
      "未找到 butler 分析入口",
    );
  });

  it("butler 入口没有导出 Butler 类时报明确错误", async () => {
    const badLib = path.join(tempDir, "bad-lib.js");
    writeFileSync(badLib, "export const other = 1;\n", "utf8");
    const insight = new ButlerInsight({ libPath: badLib, collectorPath, collectorDataDir });

    await expect(insight.range(Date.now() - 60_000, Date.now())).rejects.toThrow(
      "未导出 Butler 类",
    );
  });

  it("采集器缺失时报错，补齐后同一实例可以重试成功", async () => {
    const missingCollector = path.join(tempDir, "missing", "BehaviorCollector.exe");
    const insight = new ButlerInsight({
      libPath,
      collectorPath: missingCollector,
      collectorDataDir,
    });

    await expect(insight.range(Date.now() - 60_000, Date.now())).rejects.toThrow(
      "未找到采集器",
    );

    mkdirSync(path.dirname(missingCollector), { recursive: true });
    writeFileSync(missingCollector, "fake", "utf8");

    const report = await insight.range(Date.now() - 60_000, Date.now());
    expect(report.text).toBe("RANGE_TEXT");
  });
});
