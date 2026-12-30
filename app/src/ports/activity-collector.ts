/**
 * 采集器状态探测结果类别。
 * 明确区分「确认未运行」与「探测失败」，避免探测异常误触发重复拉起。
 */
export type CollectorProbeState =
  | "running"
  | "stopped"
  | "unknown"
  | "unreachable"
  | "invalid-response";

/**
 * 行为采集器（tools/behavior-collector）的控制端口。
 *
 * Kotana 只通过进程级命令控制它：启动进程、发暂停/继续/退出信号、读 JSON 状态，
 * 不关心采集器内部实现。采集器写的事件库由 InsightSource 只读消费。
 */
export interface CollectorStatus {
  /** 采集器进程是否在运行。 */
  readonly running: boolean;
  /** 是否处于暂停状态（暂停时仍记窗口大致位置，但不写明细）。 */
  readonly paused: boolean;
  /** 事件库所在目录。 */
  readonly dataDir: string;
  /** 事件库文件路径。 */
  readonly dbPath: string;
  /** 今日事件数。 */
  readonly todayTotal: number;
  /** 历史事件总数。 */
  readonly totalEvents: number;
  /** 最后一条事件时间（ISO 字符串）。 */
  readonly lastEventAt?: string;
  /** 状态探测结论：区分已确认运行/停止与探测失败。 */
  readonly probeState?: CollectorProbeState;
  /** 探测失败或输出非法时的可读诊断信息。 */
  readonly probeError?: string;
}

/** 采集器控制操作类型。 */
export type CollectorControlAction = "stop" | "pause" | "resume";

/** 采集器控制操作的结构化结果。 */
export interface CollectorControlResult {
  readonly ok: boolean;
  readonly action: CollectorControlAction;
  readonly code: number;
  readonly error?: string;
}

/**
 * 采集器与宿主之间的生命周期边界模式（KRT-215）：
 * - `detached`（默认）：宿主可拉起，但退出时不停止采集器（独立托盘进程）。
 * - `managed`：由本宿主拉起时登记所有权，宿主退出 `dispose()` 时负责优雅停止；外部已运行的实例不误杀。
 * - `attached`：仅附着外部已运行采集器，宿主不自行拉起，退出时也不停止。
 */
export type CollectorLifecycleMode = "detached" | "managed" | "attached";

/** 采集器控制。 */
export interface ActivityCollector {
  /** 当前实例使用的生命周期模式；未声明时按 detached 对待。 */
  readonly lifecycleMode?: CollectorLifecycleMode;
  /** 拉起采集器进程；已在运行则什么都不做。 */
  start(): Promise<void>;
  /** 让采集器保存并退出。 */
  stop(): Promise<CollectorControlResult>;
  /** 暂停采集（保留进程与托盘）。 */
  pause(): Promise<CollectorControlResult>;
  /** 恢复采集。 */
  resume(): Promise<CollectorControlResult>;
  /** 读取当前状态；采集器没在运行时也能返回一份「未运行」状态。 */
  status(): Promise<CollectorStatus>;
  /** 宿主退出时的生命周期收口（仅 managed 且由本宿主拉起时触发 stop）。 */
  dispose?(): Promise<CollectorControlResult | void>;
}
