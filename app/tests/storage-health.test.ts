import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_STORAGE_HEALTH_THRESHOLDS,
  evaluateStorageHealth,
  formatStorageHealthNotification,
  shouldSendStorageAlert,
} from "../src/domain/storage-health.js";
import {
  FileFactLogProbe,
  FileStorageAlertStateStore,
} from "../src/adapters/persistence/file-fact-log-store.js";
import {
  StorageHealthService,
  loadStorageHealthConfigFromEnv,
} from "../src/application/storage-health-service.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kotana-storage-health-"));
  tempDirs.push(dir);
  return dir;
}

describe("JSONL 事实日志容量健康巡检", () => {
  it("流式统计非空行数与字节数，并拒绝越界路径", async () => {
    const dataDir = await makeDataDir();
    await mkdir(join(dataDir, "steward"), { recursive: true });
    await writeFile(
      join(dataDir, "steward", "dispatch-steps.jsonl"),
      '{"a":1}\n\n   \r\n{"a":2}\n{"a":3}',
      "utf8",
    );

    const probe = new FileFactLogProbe({ dataDir });
    const stat = await probe.inspect("steward/dispatch-steps.jsonl");
    expect(stat.exists).toBe(true);
    expect(stat.lines).toBe(3);
    expect(stat.bytes).toBeGreaterThan(0);

    const missing = await probe.inspect("watch/records.jsonl");
    expect(missing).toEqual({ exists: false, bytes: 0, lines: 0 });

    await expect(probe.inspect("../outside.jsonl")).rejects.toThrow("越界");
    await expect(probe.inspect("C:\\Windows\\win.ini")).rejects.toThrow(
      "相对路径",
    );
  });

  it("正确判定单文件与总计超阈值，并格式化主动通知文案", () => {
    const report = evaluateStorageHealth(
      [
        {
          id: "dispatch-steps",
          exists: true,
          bytes: 12 * 1024 * 1024,
          lines: 12_000,
        },
        {
          id: "approvals",
          exists: true,
          bytes: 500,
          lines: 10,
        },
      ],
      DEFAULT_STORAGE_HEALTH_THRESHOLDS,
      "2026-12-27T08:00:00.000Z",
    );

    expect(report.status).toBe("warn");
    expect(report.exceededIds).toEqual(["dispatch-steps"]);
    expect(report.totalExceeded).toBe(false);

    const notice = formatStorageHealthNotification(report);
    expect(notice).toContain("派活中间步骤日志");
    expect(notice).toContain("不会自动删除数据");
    expect(notice).toContain("数据与备份");
  });

  it("遵循 24h 冷却，新增超阈值文件或占用翻倍时重新提醒", () => {
    const baseMs = Date.parse("2026-12-27T08:00:00.000Z");
    const warnReport = evaluateStorageHealth(
      [{ id: "dispatch-steps", exists: true, bytes: 1000, lines: 200 }],
      { maxFileBytes: 500, maxFileLines: 1000, maxTotalBytes: 5000, maxTotalLines: 5000 },
      new Date(baseMs).toISOString(),
    );
    const state = {
      schemaVersion: 1 as const,
      lastNotifiedAt: new Date(baseMs).toISOString(),
      lastExceededIds: ["dispatch-steps"] as const,
      lastTotalBytes: 1000,
      lastTotalLines: 200,
    };

    // 冷却期内同批项、未翻倍 -> 抑制
    expect(
      shouldSendStorageAlert(warnReport, state, 24 * 3600_000, baseMs + 3600_000),
    ).toBe(false);

    // 超过冷却期 -> 发送
    expect(
      shouldSendStorageAlert(
        warnReport,
        state,
        24 * 3600_000,
        baseMs + 24 * 3600_000,
      ),
    ).toBe(true);

    // 冷却期内新增超阈值项 -> 发送
    const newItemReport = evaluateStorageHealth(
      [
        { id: "dispatch-steps", exists: true, bytes: 1000, lines: 200 },
        { id: "approvals", exists: true, bytes: 600, lines: 10 },
      ],
      { maxFileBytes: 500, maxFileLines: 1000, maxTotalBytes: 5000, maxTotalLines: 5000 },
      new Date(baseMs + 1000).toISOString(),
    );
    expect(
      shouldSendStorageAlert(newItemReport, state, 24 * 3600_000, baseMs + 1000),
    ).toBe(true);

    // 冷却期内体积翻倍 -> 发送
    const doubledReport = evaluateStorageHealth(
      [{ id: "dispatch-steps", exists: true, bytes: 2100, lines: 200 }],
      { maxFileBytes: 500, maxFileLines: 1000, maxTotalBytes: 5000, maxTotalLines: 5000 },
      new Date(baseMs + 1000).toISOString(),
    );
    expect(
      shouldSendStorageAlert(doubledReport, state, 24 * 3600_000, baseMs + 1000),
    ).toBe(true);
  });

  it("选择性清理仅删除指定 JSONL，不动会话/记忆，且复位告警冷却", async () => {
    const dataDir = await makeDataDir();
    await mkdir(join(dataDir, "steward"), { recursive: true });
    await mkdir(join(dataDir, "sessions"), { recursive: true });
    await writeFile(
      join(dataDir, "steward", "dispatch-steps.jsonl"),
      '{"step":1}\n{"step":2}\n{"step":3}\n',
      "utf8",
    );
    await writeFile(
      join(dataDir, "sessions", "kotana-companion.json"),
      '{"id":"kotana-companion"}',
      "utf8",
    );

    const deliver = vi.fn(async () => undefined);
    const changes: string[] = [];
    const alertStateStore = new FileStorageAlertStateStore({ dataDir });
    const service = new StorageHealthService({
      probe: new FileFactLogProbe({ dataDir }),
      alertStateStore,
      delivery: { deliver },
      thresholds: {
        maxFileBytes: 1024 * 1024,
        maxFileLines: 2,
        maxTotalBytes: 10 * 1024 * 1024,
        maxTotalLines: 100,
      },
      now: () => "2026-12-27T08:00:00.000Z",
    });
    service.onChange((report) => changes.push(report.status));

    const first = await service.checkAndNotify();
    expect(first.status).toBe("warn");
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(await alertStateStore.load()).not.toBeNull();

    // 第二次在冷却期内不再重复通知
    await service.checkAndNotify();
    expect(deliver).toHaveBeenCalledTimes(1);

    // 非法标识拒绝
    await expect(service.clearLogs(["unknown"])).rejects.toThrow("不支持清理");

    // 清理指定日志
    const cleared = await service.clearLogs(["dispatch-steps"]);
    expect(cleared.clearedIds).toEqual(["dispatch-steps"]);
    expect(cleared.clearedLines).toBe(3);
    expect(cleared.freedBytes).toBeGreaterThan(0);
    expect(cleared.report.status).toBe("ok");
    expect(await alertStateStore.load()).toBeNull();
    expect(changes).toContain("warn");
    expect(changes).toContain("ok");

    // 会话文件完好无损
    const sessionContent = await readFile(
      join(dataDir, "sessions", "kotana-companion.json"),
      "utf8",
    );
    expect(sessionContent).toContain("kotana-companion");
  });

  it("支持从环境变量覆盖阈值与周期", () => {
    const cfg = loadStorageHealthConfigFromEnv({
      KOTANA_FACT_LOG_MAX_FILE_BYTES: "2048",
      KOTANA_FACT_LOG_MAX_FILE_LINES: "50",
      KOTANA_FACT_LOG_MAX_TOTAL_BYTES: "8192",
      KOTANA_FACT_LOG_MAX_TOTAL_LINES: "200",
      KOTANA_FACT_LOG_CHECK_INTERVAL_MINUTES: "15",
      KOTANA_FACT_LOG_COOLDOWN_HOURS: "6",
    });

    expect(cfg.thresholds).toEqual({
      maxFileBytes: 2048,
      maxFileLines: 50,
      maxTotalBytes: 8192,
      maxTotalLines: 200,
    });
    expect(cfg.checkIntervalMs).toBe(15 * 60_000);
    expect(cfg.cooldownMs).toBe(6 * 3600_000);
  });
});
