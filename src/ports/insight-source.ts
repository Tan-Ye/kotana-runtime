/**
 * 行为分析端口：把采集器写的事件库变成「今天干了什么」。
 *
 * 实现方是独立项目 butler（ty-toolbox/butler），它只读采集器的事件库，
 * 输出结构化指标 + 人话报告。Kotana 只依赖这里的形状，不依赖它的实现。
 */
export interface InsightApp {
  readonly name: string;
  readonly apps: readonly string[];
  readonly category: string;
  readonly ms: number;
}

export interface InsightCategory {
  readonly category: string;
  readonly ms: number;
}

export interface InsightSite {
  readonly host: string;
  readonly count: number;
  readonly category?: string;
}

export interface InsightSearch {
  readonly ts?: number;
  readonly engine: string;
  readonly query: string;
}

export interface InsightFocus {
  readonly longestMs: number;
  readonly longestApp: string | null;
  readonly avgSegmentMs: number;
}

export interface InsightGap {
  readonly from: number;
  readonly to: number;
  readonly ms: number;
}

/** 一次分析的结构化结果。 */
export interface InsightAnalysis {
  readonly from: number;
  readonly to: number;
  readonly spanMs: number;
  readonly activeMs: number;
  readonly idleMs: number;
  readonly unrecordedMs: number;
  readonly switches: number;
  readonly clickCount: number;
  readonly apps: readonly InsightApp[];
  /** 日报才有：用途分布。 */
  readonly categories?: readonly InsightCategory[];
  /** 日报才有：站点分布。 */
  readonly sites?: readonly InsightSite[];
  readonly searches: readonly InsightSearch[];
  /** 日报才有：最长连续专注。 */
  readonly focus?: InsightFocus;
  readonly gaps: readonly InsightGap[];
  /** 日报才有：首次/最后活动时间（毫秒时间戳）。 */
  readonly firstActivity?: number | null;
  readonly lastActivity?: number | null;
}

/** 一次分析输出：结构化结果 + 人话报告。 */
export interface InsightReport {
  readonly from: number;
  readonly to: number;
  readonly analysis: InsightAnalysis;
  /** markdown 文本（butler 的 formatDaily / formatRange）。 */
  readonly text: string;
}

/** 分析能力。 */
export interface InsightSource {
  /** 某一天的日报（本地时区 00:00 起）。 */
  daily(dateMs: number): Promise<InsightReport>;
  /** 任意区间回放。 */
  range(from: number, to: number): Promise<InsightReport>;
}
