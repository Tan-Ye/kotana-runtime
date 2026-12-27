/**
 * 只增不减 JSONL 事实日志的容量健康模型与阈值规则。
 *
 * 领域层不依赖文件系统或通知渠道，只定义日志清单、阈值评估、
 * 防打扰冷却判断与告警文案格式化。
 */

/** 一项受监控 JSONL 事实日志的稳定标识。 */
export type FactLogId =
  | "dispatch-events"
  | "dispatch-steps"
  | "dispatches"
  | "approvals"
  | "control-audit"
  | "blocked-actions"
  | "watch-records";

/** 单个受监控 JSONL 事实日志的定义。 */
export interface FactLogSpec {
  readonly id: FactLogId;
  /** 面向用户的中文名称。 */
  readonly label: string;
  /** 相对 Kotana 数据目录的 POSIX 路径。 */
  readonly relativePath: string;
  /** 文件作用说明。 */
  readonly description: string;
}

/** 受监控的 7 个只增不减 JSONL 事实日志。 */
export const FACT_LOG_SPECS: readonly FactLogSpec[] = [
  {
    id: "dispatch-events",
    label: "派活状态事实日志",
    relativePath: "steward/dispatch-events.jsonl",
    description: "记录工单生命周期状态迁移，清理后历史工单状态将不再展示。",
  },
  {
    id: "dispatch-steps",
    label: "派活中间步骤日志",
    relativePath: "steward/dispatch-steps.jsonl",
    description: "记录执行者工具调用与过程步骤，通常增长最快。",
  },
  {
    id: "dispatches",
    label: "派活验收报告日志",
    relativePath: "steward/dispatches.jsonl",
    description: "记录已完成派活的验收报告摘要。",
  },
  {
    id: "approvals",
    label: "审批审计日志",
    relativePath: "approvals/approvals.jsonl",
    description: "记录桌面写操作审批的请求、答复与过期事实。",
  },
  {
    id: "control-audit",
    label: "控制面审计日志",
    relativePath: "control/audit.jsonl",
    description: "记录值班台与控制接口的写操作、限流与拒绝事实。",
  },
  {
    id: "blocked-actions",
    label: "风险阻断审计日志",
    relativePath: "risk/blocked-actions.jsonl",
    description: "记录被领域规则或风险模型拦截的高风险操作。",
  },
  {
    id: "watch-records",
    label: "自动派单触发记录",
    relativePath: "watch/records.jsonl",
    description: "记录目录监听触发的自动派单历史。",
  },
];

const FACT_LOG_BY_ID = new Map<FactLogId, FactLogSpec>(
  FACT_LOG_SPECS.map((spec) => [spec.id, spec] as const),
);

/** 判断未知值是否为合法的事实日志标识。 */
export function isFactLogId(value: unknown): value is FactLogId {
  return typeof value === "string" && FACT_LOG_BY_ID.has(value as FactLogId);
}

/** 按标识查找事实日志定义。 */
export function findFactLogSpec(id: FactLogId): FactLogSpec | undefined {
  return FACT_LOG_BY_ID.get(id);
}

/** 触发超阈值的原因。 */
export type ThresholdReason = "bytes" | "lines";

/** 容量阈值配置。 */
export interface StorageHealthThresholds {
  /** 单个文件字节上限。 */
  readonly maxFileBytes: number;
  /** 单个文件非空行数上限。 */
  readonly maxFileLines: number;
  /** 全部受监控文件总字节上限。 */
  readonly maxTotalBytes: number;
  /** 全部受监控文件总非空行数上限。 */
  readonly maxTotalLines: number;
}

/** 默认容量阈值：单文件 10 MiB / 10,000 条，总计 50 MiB / 50,000 条。 */
export const DEFAULT_STORAGE_HEALTH_THRESHOLDS: StorageHealthThresholds = {
  maxFileBytes: 10 * 1024 * 1024,
  maxFileLines: 10_000,
  maxTotalBytes: 50 * 1024 * 1024,
  maxTotalLines: 50_000,
};

/** 单个事实日志的原始探测统计。 */
export interface FactLogStat {
  readonly id: FactLogId;
  readonly exists: boolean;
  readonly bytes: number;
  readonly lines: number;
}

/** 评估后的单个事实日志健康状态。 */
export interface FactLogEntryHealth {
  readonly id: FactLogId;
  readonly label: string;
  readonly relativePath: string;
  readonly description: string;
  readonly exists: boolean;
  readonly bytes: number;
  readonly lines: number;
  readonly exceeded: boolean;
  readonly reasons: readonly ThresholdReason[];
  readonly byteRatio: number;
  readonly lineRatio: number;
}

/** 事实日志容量健康巡检报告。 */
export interface StorageHealthReport {
  readonly schemaVersion: 1;
  readonly checkedAt: string;
  readonly status: "ok" | "warn";
  readonly thresholds: StorageHealthThresholds;
  readonly totalBytes: number;
  readonly totalLines: number;
  readonly totalExceeded: boolean;
  readonly totalReasons: readonly ThresholdReason[];
  readonly entries: readonly FactLogEntryHealth[];
  readonly exceededIds: readonly FactLogId[];
  readonly summary: string;
}

/** 告警防打扰冷却状态（持久化在 `<dataDir>/runtime/storage-health-alert.json`）。 */
export interface StorageAlertState {
  readonly schemaVersion: 1;
  readonly lastNotifiedAt?: string;
  readonly lastExceededIds?: readonly FactLogId[];
  readonly lastTotalBytes?: number;
  readonly lastTotalLines?: number;
}

/** 评估全部受监控 JSONL 的容量健康状况。 */
export function evaluateStorageHealth(
  stats: readonly FactLogStat[],
  thresholds: StorageHealthThresholds = DEFAULT_STORAGE_HEALTH_THRESHOLDS,
  checkedAt = new Date().toISOString(),
): StorageHealthReport {
  const byId = new Map<FactLogId, FactLogStat>(
    stats.map((item) => [item.id, item] as const),
  );

  let totalBytes = 0;
  let totalLines = 0;
  const entries: FactLogEntryHealth[] = [];
  const exceededIds: FactLogId[] = [];

  for (const spec of FACT_LOG_SPECS) {
    const raw = byId.get(spec.id);
    const exists = raw?.exists ?? false;
    const bytes = exists ? Math.max(0, raw?.bytes ?? 0) : 0;
    const lines = exists ? Math.max(0, raw?.lines ?? 0) : 0;
    totalBytes += bytes;
    totalLines += lines;

    const reasons: ThresholdReason[] = [];
    if (bytes >= thresholds.maxFileBytes) reasons.push("bytes");
    if (lines >= thresholds.maxFileLines) reasons.push("lines");
    const exceeded = reasons.length > 0;
    if (exceeded) exceededIds.push(spec.id);

    entries.push({
      id: spec.id,
      label: spec.label,
      relativePath: spec.relativePath,
      description: spec.description,
      exists,
      bytes,
      lines,
      exceeded,
      reasons,
      byteRatio: ratio(bytes, thresholds.maxFileBytes),
      lineRatio: ratio(lines, thresholds.maxFileLines),
    });
  }

  const totalReasons: ThresholdReason[] = [];
  if (totalBytes >= thresholds.maxTotalBytes) totalReasons.push("bytes");
  if (totalLines >= thresholds.maxTotalLines) totalReasons.push("lines");
  const totalExceeded = totalReasons.length > 0;
  const status = exceededIds.length > 0 || totalExceeded ? "warn" : "ok";

  const summary = buildSummary({
    status,
    exceededIds,
    totalBytes,
    totalLines,
    totalExceeded,
    totalReasons,
    entries,
  });

  return {
    schemaVersion: 1,
    checkedAt,
    status,
    thresholds,
    totalBytes,
    totalLines,
    totalExceeded,
    totalReasons,
    entries,
    exceededIds,
    summary,
  };
}

/**
 * 判断本次超阈值报告是否应当主动推送告警通知。
 *
 * 抑制规则：
 * - 状态正常时永远不推；
 * - 无历史告警记录，或距上次提醒 >= `cooldownMs` 时推送；
 * - 出现上次未超阈值的新日志项时推送；
 * - 总字节或总行数相对上次提醒翻倍（>= 2x 且 > 0）时推送。
 */
export function shouldSendStorageAlert(
  report: StorageHealthReport,
  state: StorageAlertState | null,
  cooldownMs: number,
  nowMs: number,
): boolean {
  if (report.status !== "warn") {
    return false;
  }

  if (state === null || state.lastNotifiedAt === undefined) {
    return true;
  }

  const lastMs = Date.parse(state.lastNotifiedAt);
  if (Number.isNaN(lastMs) || nowMs - lastMs >= cooldownMs) {
    return true;
  }

  const previousIds = new Set<FactLogId>(state.lastExceededIds ?? []);
  if (report.exceededIds.some((id) => !previousIds.has(id))) {
    return true;
  }

  if (
    typeof state.lastTotalBytes === "number" &&
    state.lastTotalBytes > 0 &&
    report.totalBytes >= state.lastTotalBytes * 2
  ) {
    return true;
  }

  if (
    typeof state.lastTotalLines === "number" &&
    state.lastTotalLines > 0 &&
    report.totalLines >= state.lastTotalLines * 2
  ) {
    return true;
  }

  return false;
}

/** 生成面向用户的主动预警通知文本；明确声明不会自动删除数据。 */
export function formatStorageHealthNotification(
  report: StorageHealthReport,
): string {
  const lines: string[] = [
    "【存储容量提醒】JSONL 事实日志已超过预警阈值（不会自动删除数据）：",
  ];

  const exceededEntries = report.entries.filter((entry) => entry.exceeded);
  for (const entry of exceededEntries) {
    lines.push(
      `- ${entry.label}（${entry.relativePath}）：${formatBytes(entry.bytes)} / ${entry.lines.toLocaleString("zh-CN")} 条`,
    );
  }

  if (report.totalExceeded) {
    lines.push(
      `- 全部事实日志总计：${formatBytes(report.totalBytes)} / ${report.totalLines.toLocaleString("zh-CN")} 条（阈值 ${formatBytes(report.thresholds.maxTotalBytes)} / ${report.thresholds.maxTotalLines.toLocaleString("zh-CN")} 条）`,
    );
  }

  lines.push(
    "建议前往「值班台 → 系统 → 数据与备份」查看明细并按需清理；清理前可先导出备份。",
  );

  return lines.join("\n");
}

/** 构建单行可读摘要。 */
function buildSummary(input: {
  readonly status: "ok" | "warn";
  readonly exceededIds: readonly FactLogId[];
  readonly totalBytes: number;
  readonly totalLines: number;
  readonly totalExceeded: boolean;
  readonly totalReasons: readonly ThresholdReason[];
  readonly entries: readonly FactLogEntryHealth[];
}): string {
  if (input.status === "ok") {
    return `事实日志共 ${formatBytes(input.totalBytes)} / ${input.totalLines.toLocaleString("zh-CN")} 条，均在阈值内。`;
  }

  const parts: string[] = [];
  if (input.exceededIds.length > 0) {
    const names = input.entries
      .filter((entry) => entry.exceeded)
      .map((entry) => entry.label)
      .join("、");
    parts.push(`${input.exceededIds.length} 个文件超阈值（${names}）`);
  }
  if (input.totalExceeded) {
    const reasons = input.totalReasons
      .map((reason) => (reason === "bytes" ? "体积" : "条数"))
      .join("/");
    parts.push(`总${reasons}超阈值`);
  }
  parts.push(
    `当前总计 ${formatBytes(input.totalBytes)} / ${input.totalLines.toLocaleString("zh-CN")} 条`,
  );

  return `${parts.join("；")}，建议前往值班台清理。`;
}

/** 计算占阈值比例，避免除零。 */
function ratio(value: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) {
    return 0;
  }
  return Math.round((value / limit) * 1000) / 1000;
}

/** 格式化字节数供中文提示使用。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
