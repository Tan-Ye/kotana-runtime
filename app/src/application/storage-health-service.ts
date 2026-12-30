import {
  DEFAULT_STORAGE_HEALTH_THRESHOLDS,
  FACT_LOG_SPECS,
  evaluateStorageHealth,
  findFactLogSpec,
  formatStorageHealthNotification,
  isFactLogId,
  shouldSendStorageAlert,
  type FactLogId,
  type FactLogStat,
  type StorageHealthReport,
  type StorageHealthThresholds,
} from "../domain/storage-health.js";
import type {
  FactLogProbe,
  StorageAlertStateStore,
} from "../ports/fact-log-store.js";

/** 默认巡检周期：60 分钟。 */
export const DEFAULT_STORAGE_CHECK_INTERVAL_MS = 60 * 60 * 1_000;

/** 默认同批超阈值告警冷却时长：24 小时。 */
export const DEFAULT_STORAGE_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1_000;

/** 告警投递端口（复用 companion-presence 的 ProactiveDeliveryService）。 */
export interface StorageAlertDelivery {
  deliver(text: string): Promise<unknown>;
}

/** 选择性清理事实日志的返回结果。 */
export interface ClearFactLogsResult {
  readonly clearedIds: readonly FactLogId[];
  readonly freedBytes: number;
  readonly clearedLines: number;
  readonly report: StorageHealthReport;
}

/** 存储健康巡检服务依赖。 */
export interface StorageHealthServiceOptions {
  readonly probe: FactLogProbe;
  readonly alertStateStore: StorageAlertStateStore;
  readonly delivery?: StorageAlertDelivery;
  readonly thresholds?: Partial<StorageHealthThresholds>;
  readonly checkIntervalMs?: number;
  readonly cooldownMs?: number;
  readonly now?: () => string;
  readonly onError?: (error: unknown) => void;
}

/**
 * JSONL 事实日志容量阈值巡检与选择性清理服务。
 *
 * - 只主动通知建议前往主界面清理，绝不自动静默删数据；
 * - 清理接口只操作 `FACT_LOG_SPECS` 白名单内的 JSONL 文件；
 * - 状态变化时通知订阅者（供主界面推送刷新）。
 */
export class StorageHealthService {
  private readonly probe: FactLogProbe;
  private readonly alertStateStore: StorageAlertStateStore;
  private readonly delivery: StorageAlertDelivery | undefined;
  private readonly thresholds: StorageHealthThresholds;
  private readonly checkIntervalMs: number;
  private readonly cooldownMs: number;
  private readonly now: () => string;
  private readonly onError: (error: unknown) => void;
  private readonly listeners = new Set<(report: StorageHealthReport) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastReport: StorageHealthReport | null = null;
  private lastSignature: string | null = null;

  constructor(options: StorageHealthServiceOptions) {
    this.probe = options.probe;
    this.alertStateStore = options.alertStateStore;
    this.delivery = options.delivery;
    this.thresholds = normalizeThresholds(options.thresholds);
    this.checkIntervalMs = positiveOrDefault(
      options.checkIntervalMs,
      DEFAULT_STORAGE_CHECK_INTERVAL_MS,
      "checkIntervalMs",
    );
    this.cooldownMs = positiveOrDefault(
      options.cooldownMs,
      DEFAULT_STORAGE_ALERT_COOLDOWN_MS,
      "cooldownMs",
    );
    this.now = options.now ?? (() => new Date().toISOString());
    this.onError = options.onError ?? (() => undefined);
  }

  /** 读取最近一次缓存报告；从未巡检时为 null。 */
  getLastReport(): StorageHealthReport | null {
    return this.lastReport;
  }

  /** 订阅容量状态变化；返回取消订阅函数。 */
  onChange(listener: (report: StorageHealthReport) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 并发探测全部受监控 JSONL 并返回最新健康报告。 */
  async inspect(): Promise<StorageHealthReport> {
    const stats = await Promise.all(
      FACT_LOG_SPECS.map(async (spec): Promise<FactLogStat> => {
        const result = await this.probe.inspect(spec.relativePath);
        return {
          id: spec.id,
          exists: result.exists,
          bytes: result.bytes,
          lines: result.lines,
        };
      }),
    );

    const report = evaluateStorageHealth(stats, this.thresholds, this.now());
    this.recordReport(report);
    return report;
  }

  /**
   * 执行一次巡检，并在满足防打扰规则时主动推送容量预警。
   *
   * 达标后自动清除冷却记录，保证下次再超阈值可以重新提醒。
   */
  async checkAndNotify(): Promise<StorageHealthReport> {
    const report = await this.inspect();

    if (report.status === "ok") {
      await this.alertStateStore.clear().catch((error: unknown) => {
        this.onError(error);
      });
      return report;
    }

    if (this.delivery === undefined) {
      return report;
    }

    let previousState = null;
    try {
      previousState = await this.alertStateStore.load();
    } catch (error) {
      // 告警冷却文件损坏时不吞错上报，同时按无冷却记录处理以确保用户能收到提醒。
      this.onError(error);
    }

    const checkedMs = Date.parse(report.checkedAt);
    const nowMs = Number.isNaN(checkedMs) ? Date.now() : checkedMs;

    if (!shouldSendStorageAlert(report, previousState, this.cooldownMs, nowMs)) {
      return report;
    }

    try {
      await this.delivery.deliver(formatStorageHealthNotification(report));
      await this.alertStateStore.save({
        schemaVersion: 1,
        lastNotifiedAt: report.checkedAt,
        lastExceededIds: report.exceededIds,
        lastTotalBytes: report.totalBytes,
        lastTotalLines: report.totalLines,
      });
    } catch (error) {
      this.onError(error);
    }

    return report;
  }

  /**
   * 按白名单标识选择性清理 JSONL 事实日志。
   *
   * 清理完成后立即复检并通知订阅者；若容量已回落阈值以内则复位冷却状态。
   */
  async clearLogs(rawIds: readonly string[]): Promise<ClearFactLogsResult> {
    const uniqueIds: FactLogId[] = [];
    const seen = new Set<FactLogId>();

    for (const raw of rawIds) {
      if (!isFactLogId(raw)) {
        throw new Error(`不支持清理的事实日志标识：${String(raw)}`);
      }
      if (!seen.has(raw)) {
        seen.add(raw);
        uniqueIds.push(raw);
      }
    }

    if (uniqueIds.length === 0) {
      throw new Error("请至少选择一项要清理的事实日志");
    }

    const clearedIds: FactLogId[] = [];
    let freedBytes = 0;
    let clearedLines = 0;

    for (const id of uniqueIds) {
      const spec = findFactLogSpec(id);
      if (spec === undefined) continue;
      const result = await this.probe.clear(spec.relativePath);
      if (result.cleared) {
        clearedIds.push(id);
        freedBytes += result.freedBytes;
        clearedLines += result.clearedLines;
      }
    }

    const report = await this.inspect();
    if (report.status === "ok") {
      await this.alertStateStore.clear().catch((error: unknown) => {
        this.onError(error);
      });
    }
    this.emit(report);

    return { clearedIds, freedBytes, clearedLines, report };
  }

  /** 启动常驻定时巡检（立即异步执行一次）。 */
  start(): void {
    if (this.timer !== null) {
      return;
    }

    void this.checkAndNotify().catch((error: unknown) => {
      this.onError(error);
    });

    this.timer = setInterval(() => {
      void this.checkAndNotify().catch((error: unknown) => {
        this.onError(error);
      });
    }, this.checkIntervalMs);
    this.timer.unref?.();
  }

  /** 停止定时巡检。 */
  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** 更新缓存报告；仅在健康状态、超阈值集合或容量数值变化时触发推送。 */
  private recordReport(report: StorageHealthReport): void {
    const signature = JSON.stringify({
      status: report.status,
      exceededIds: report.exceededIds,
      totalExceeded: report.totalExceeded,
      totalBytes: report.totalBytes,
      totalLines: report.totalLines,
    });
    const changed = this.lastSignature !== signature;
    this.lastReport = report;
    this.lastSignature = signature;

    if (changed) {
      this.emit(report);
    }
  }

  /** 安全通知订阅者；单个监听者异常不阻断其它逻辑。 */
  private emit(report: StorageHealthReport): void {
    for (const listener of this.listeners) {
      try {
        listener(report);
      } catch (error) {
        this.onError(error);
      }
    }
  }
}

/** 从环境变量解析可选的阈值与巡检参数；缺省回退默认值。 */
export function loadStorageHealthConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): {
  readonly thresholds: StorageHealthThresholds;
  readonly checkIntervalMs: number;
  readonly cooldownMs: number;
} {
  return {
    thresholds: {
      maxFileBytes: parsePositiveIntEnv(
        env["KOTANA_FACT_LOG_MAX_FILE_BYTES"],
        DEFAULT_STORAGE_HEALTH_THRESHOLDS.maxFileBytes,
      ),
      maxFileLines: parsePositiveIntEnv(
        env["KOTANA_FACT_LOG_MAX_FILE_LINES"],
        DEFAULT_STORAGE_HEALTH_THRESHOLDS.maxFileLines,
      ),
      maxTotalBytes: parsePositiveIntEnv(
        env["KOTANA_FACT_LOG_MAX_TOTAL_BYTES"],
        DEFAULT_STORAGE_HEALTH_THRESHOLDS.maxTotalBytes,
      ),
      maxTotalLines: parsePositiveIntEnv(
        env["KOTANA_FACT_LOG_MAX_TOTAL_LINES"],
        DEFAULT_STORAGE_HEALTH_THRESHOLDS.maxTotalLines,
      ),
    },
    checkIntervalMs:
      parsePositiveIntEnv(
        env["KOTANA_FACT_LOG_CHECK_INTERVAL_MINUTES"],
        DEFAULT_STORAGE_CHECK_INTERVAL_MS / 60_000,
      ) * 60_000,
    cooldownMs:
      parsePositiveIntEnv(
        env["KOTANA_FACT_LOG_COOLDOWN_HOURS"],
        DEFAULT_STORAGE_ALERT_COOLDOWN_MS / (60 * 60_000),
      ) *
      60 *
      60_000,
  };
}

/** 校验并补齐阈值配置。 */
function normalizeThresholds(
  input: Partial<StorageHealthThresholds> | undefined,
): StorageHealthThresholds {
  return {
    maxFileBytes: positiveOrDefault(
      input?.maxFileBytes,
      DEFAULT_STORAGE_HEALTH_THRESHOLDS.maxFileBytes,
      "maxFileBytes",
    ),
    maxFileLines: positiveOrDefault(
      input?.maxFileLines,
      DEFAULT_STORAGE_HEALTH_THRESHOLDS.maxFileLines,
      "maxFileLines",
    ),
    maxTotalBytes: positiveOrDefault(
      input?.maxTotalBytes,
      DEFAULT_STORAGE_HEALTH_THRESHOLDS.maxTotalBytes,
      "maxTotalBytes",
    ),
    maxTotalLines: positiveOrDefault(
      input?.maxTotalLines,
      DEFAULT_STORAGE_HEALTH_THRESHOLDS.maxTotalLines,
      "maxTotalLines",
    ),
  };
}

/** 校验正整数参数；缺省返回默认值。 */
function positiveOrDefault(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`存储健康配置 ${name} 必须是正数`);
  }
  return Math.floor(value);
}

/** 读取正整数环境变量，非法值时回退默认值。 */
function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw.trim());
  if (!Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.floor(value);
}
