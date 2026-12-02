// butler 的唯一公共入口：Butler 类的类型声明。数据查询由 BehaviorCollector 提供，butler 只负责分析。

export interface ButlerEvent {
  ts: number;
  kind: string;
  source: string | null;
  pid: number | null;
  hwnd: number | null;
  app: string | null;
  title: string | null;
  url: string | null;
  session: number | null;
  data: Record<string, unknown>;
}

export interface CollectorStats {
  total: number;
  minTs: number | null;
  maxTs: number | null;
  kinds: { kind: string; count: number }[];
}

/** 构造函数选项：采集器路径和数据目录都必须由调用方显式提供。 */
export interface ButlerOptions {
  collector: string;
  /** BehaviorCollector 的绝对数据目录（含 events.db）。 */
  dataDir: string;
}

/** queryEvents 的附加过滤条件；采集器路径固定在构造时提供。 */
export interface QueryOptions {
  kinds?: string[] | null;
  app?: string | null;
}

/** 一段前台占用（同一应用同一标题同一 URL 连续）。 */
export interface Segment {
  from: number;
  to: number;
  app: string | null;
  title: string | null;
  url: string | null;
  fullscreen: boolean;
  lastConfirm: number;
}

export interface IdleSpan {
  from: number;
  to: number;
  idleMs: number;
  thresholdS: number;
}

export interface Click {
  ts: number;
  app: string | null;
}

export interface Wheel {
  ts: number;
  direction: string;
}

export interface Nav {
  ts: number;
  phase: string;
  url: string;
  title: string;
  host: string;
}

export interface Lifecycle {
  ts: number;
  phase: string;
  app: string | null;
}

export interface Gap {
  from: number;
  to: number;
  ms: number;
}

export interface Timeline {
  /** 结果结构版本，当前为 1。 */
  schemaVersion: number;
  from: number;
  to: number;
  events: ButlerEvent[];
  segments: Segment[];
  idles: IdleSpan[];
  clicks: Click[];
  wheels: Wheel[];
  navs: Nav[];
  lifecycles: Lifecycle[];
  gaps: Gap[];
}

export interface AppBucket {
  name: string;
  apps: string[];
  category: string;
  ms: number;
}

export interface SearchHit {
  ts: number;
  engine: string;
  query: string;
}

export interface SiteBucket {
  host: string;
  count: number;
  category: string;
}

export interface HourlySwitch {
  hour: number;
  count: number;
}

export interface RangeAnalysis {
  /** 结果结构版本，当前为 1。 */
  schemaVersion: number;
  from: number;
  to: number;
  spanMs: number;
  activeMs: number;
  idleMs: number;
  unrecordedMs: number;
  appList: AppBucket[];
  switches: number;
  clickCount: number;
  searches: SearchHit[];
  gaps: Gap[];
  segments: Segment[];
  navs: Nav[];
}

export interface DailyAnalysis extends RangeAnalysis {
  categories: { category: string; ms: number }[];
  sites: SiteBucket[];
  focus: {
    longestMs: number;
    longestApp: string | null;
    avgSegmentMs: number;
    hourlySwitches: HourlySwitch[];
  };
  firstActivity: number | null;
  lastActivity: number | null;
}

/** butler 的唯一公共入口；构造时完成采集器路径校验。 */
export class Butler {
  constructor(options: ButlerOptions);
  queryEvents(from: number, to: number, options?: QueryOptions): Promise<ButlerEvent[]>;
  collectorStats(): Promise<CollectorStats>;
  buildTimeline(events: ButlerEvent[], range: { from: number; to: number }): Timeline;
  analyzeRange(
    timeline: Timeline,
    options?: { appFilter?: string | null },
  ): RangeAnalysis;
  analyzeDaily(timeline: Timeline): DailyAnalysis;
  formatRange(
    result: RangeAnalysis,
    options?: { appFilter?: string | null; showAll?: boolean },
  ): string;
  formatDaily(result: DailyAnalysis, options?: { dateMs?: number }): string;
}
