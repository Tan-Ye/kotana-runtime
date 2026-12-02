/**
 * 用 butler（独立分析项目）的 Butler 类做洞察的适配器。
 *
 * butler 0.3.0 起只导出 `Butler` 类：构造时必须显式给出采集器路径和采集器实例数据目录，
 * 事件由 butler 通过采集器的 query 接口读取，butler 不再打开 SQLite。
 * 三个路径都按「显式参数 > 环境变量 > `<dataDir>/tools/…`」解析，Kotana 不猜兄弟仓库的位置。
 * 找不到入口时给出明确错误，而不是冒泡 import 失败。
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  InsightAnalysis,
  InsightReport,
  InsightSource,
} from "../../ports/insight-source.js";

interface ButlerEvent {
  readonly ts: number;
  readonly kind: string;
  readonly [field: string]: unknown;
}

interface ButlerSearchHit {
  readonly ts?: number;
  readonly engine: string;
  readonly query: string;
}

/** butler 构造函数要求的采集器路径与采集器数据目录；两者都必须是绝对路径。 */
interface ButlerConstructorOptions {
  readonly collector: string;
  readonly dataDir: string;
}

/** butler 实例；所有分析能力都通过实例调用。 */
interface ButlerInstance {
  queryEvents(
    from: number,
    to: number,
    options?: { kinds?: readonly string[] | null; app?: string | null },
  ): readonly ButlerEvent[] | Promise<readonly ButlerEvent[]>;
  buildTimeline(
    events: readonly ButlerEvent[],
    range: { from: number; to: number },
  ): unknown;
  analyzeRange(
    timeline: unknown,
    options?: { appFilter?: string | null },
  ): ButlerRangeAnalysis;
  analyzeDaily(timeline: unknown): ButlerDailyAnalysis;
  formatRange(
    result: ButlerRangeAnalysis,
    options?: { appFilter?: string | null; showAll?: boolean },
  ): string;
  formatDaily(result: ButlerDailyAnalysis, options?: { dateMs?: number }): string;
}

/** butler 的 `lib.js` 只导出 Butler 类。 */
interface ButlerModule {
  readonly Butler: new (options: ButlerConstructorOptions) => ButlerInstance;
}

interface ButlerRangeAnalysis {
  readonly from: number;
  readonly to: number;
  readonly spanMs: number;
  readonly activeMs: number;
  readonly idleMs: number;
  readonly unrecordedMs: number;
  readonly appList: readonly { name: string; apps: string[]; category: string; ms: number }[];
  readonly switches: number;
  readonly clickCount: number;
  readonly searches: readonly ButlerSearchHit[];
  readonly gaps: readonly { from: number; to: number; ms: number }[];
}

interface ButlerDailyAnalysis extends ButlerRangeAnalysis {
  readonly categories: readonly { category: string; ms: number }[];
  readonly sites: readonly { host: string; count: number; category: string }[];
  readonly focus: { longestMs: number; longestApp: string | null; avgSegmentMs: number };
  readonly firstActivity: number | null;
  readonly lastActivity: number | null;
}

export interface ButlerInsightOptions {
  /** butler 的 lib.js 路径；不传时按 KOTANA_BUTLER_LIB → `<dataDir>/tools/butler/` 解析。 */
  readonly libPath?: string;
  /** 采集器路径（butler 构造参数）；不传时按 KOTANA_COLLECTOR_EXE → `<dataDir>/tools/collector/BehaviorCollector.exe` 解析。 */
  readonly collectorPath?: string;
  /** 采集器实例数据目录（含 events.db）；不传时按 KOTANA_COLLECTOR_DATA_DIR → `<dataDir>/tools/collector/data-v2` 解析。 */
  readonly collectorDataDir?: string;
  /** 数据目录；用于定位 `<dataDir>/tools/butler/lib.js` 和采集器默认路径。 */
  readonly dataDir?: string;
  /** 诊断日志。 */
  readonly log?: (level: "info" | "warn", message: string) => void;
}

/**
 * 解析 butler 入口路径。
 *
 * 优先级：显式 libPath > KOTANA_BUTLER_LIB > `<dataDir>/tools/butler/lib.js`。
 */
function resolveLibPath(options: ButlerInsightOptions): string {
  const explicit = options.libPath?.trim() || process.env.KOTANA_BUTLER_LIB?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  if (options.dataDir !== undefined) {
    return path.join(options.dataDir, "tools", "butler", "lib.js");
  }
  throw new Error("butler 入口未配置：请提供 libPath、KOTANA_BUTLER_LIB 或 dataDir。");
}

/**
 * 解析采集器路径。
 *
 * 优先级：显式 collectorPath > KOTANA_COLLECTOR_EXE > `<dataDir>/tools/collector/BehaviorCollector.exe`。
 * 与 CollectorProcess 使用同一套约定，保证「控制」和「分析」指向同一个采集器。
 */
function resolveCollectorPath(options: ButlerInsightOptions): string {
  const explicit =
    options.collectorPath?.trim() || process.env.KOTANA_COLLECTOR_EXE?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  if (options.dataDir !== undefined) {
    return path.join(options.dataDir, "tools", "collector", "BehaviorCollector.exe");
  }
  throw new Error("采集器路径未配置：请提供 collectorPath、KOTANA_COLLECTOR_EXE 或 dataDir。");
}

/**
 * 解析采集器实例数据目录。
 *
 * 优先级：显式 collectorDataDir > KOTANA_COLLECTOR_DATA_DIR >
 * `<dataDir>/tools/collector/data-v2`（采集器程序级配置的默认实例目录）。
 * 采集器把数据目录写在自己的程序级 config.json 里；如果那里改过，必须显式传这里。
 */
function resolveCollectorDataDir(options: ButlerInsightOptions): string {
  const explicit =
    options.collectorDataDir?.trim() || process.env.KOTANA_COLLECTOR_DATA_DIR?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  if (options.dataDir !== undefined) {
    return path.join(options.dataDir, "tools", "collector", "data-v2");
  }
  throw new Error(
    "采集器数据目录未配置：请提供 collectorDataDir、KOTANA_COLLECTOR_DATA_DIR 或 dataDir。",
  );
}

export class ButlerInsight implements InsightSource {
  private readonly libPath: string;
  private readonly collectorPath: string;
  private readonly collectorDataDir: string;
  private readonly log: (level: "info" | "warn", message: string) => void;
  private butlerPromise: Promise<ButlerInstance> | undefined;

  constructor(options: ButlerInsightOptions = {}) {
    this.libPath = resolveLibPath(options);
    this.collectorPath = resolveCollectorPath(options);
    this.collectorDataDir = resolveCollectorDataDir(options);
    this.log = options.log ?? (() => undefined);
  }

  async daily(dateMs: number): Promise<InsightReport> {
    const from = startOfDayLocal(dateMs);
    const now = Date.now();
    if (from > now) {
      throw new Error(`不能分析未来日期：${new Date(from).toLocaleDateString("zh-CN")}`);
    }
    const to = Math.min(from + 86_400_000, now);
    return this.analyze(from, to, "daily");
  }

  async range(from: number, to: number): Promise<InsightReport> {
    return this.analyze(from, to, "range");
  }

  private async analyze(
    from: number,
    to: number,
    mode: "daily" | "range",
  ): Promise<InsightReport> {
    const butler = await this.load();
    // await 同时兼容 butler 0.3.x 的同步查询和之后改成异步的查询实现。
    const events = await butler.queryEvents(from, to);
    const timeline = butler.buildTimeline(events, { from, to });

    if (mode === "daily") {
      const daily = butler.analyzeDaily(timeline);
      return {
        from,
        to,
        analysis: toAnalysis(daily),
        text: butler.formatDaily(daily, { dateMs: from }),
      };
    }

    const range = butler.analyzeRange(timeline);
    return {
      from,
      to,
      analysis: toAnalysis(range),
      text: butler.formatRange(range),
    };
  }

  private load(): Promise<ButlerInstance> {
    this.butlerPromise ??= this.create().catch((error: unknown) => {
      // 失败不缓存，下次调用可以重新尝试（例如外部工具刚部署好）。
      this.butlerPromise = undefined;
      throw error;
    });
    return this.butlerPromise;
  }

  private async create(): Promise<ButlerInstance> {
    const module = await importButler(this.libPath, this.log);
    if (typeof module.Butler !== "function") {
      throw new Error(`butler 入口未导出 Butler 类：${this.libPath}`);
    }
    if (!existsSync(this.collectorPath)) {
      throw new Error(`未找到采集器：${this.collectorPath}`);
    }
    const butler = new module.Butler({
      collector: this.collectorPath,
      dataDir: this.collectorDataDir,
    });
    this.log(
      "info",
      `已连接 butler：采集器 ${this.collectorPath}，数据目录 ${this.collectorDataDir}`,
    );
    return butler;
  }
}

async function importButler(
  libPath: string,
  log: (level: "info" | "warn", message: string) => void,
): Promise<ButlerModule> {
  if (!existsSync(libPath)) {
    throw new Error(`未找到 butler 分析入口：${libPath}`);
  }
  const module = await import(pathToFileURL(libPath).href);
  log("info", `已加载 butler 分析入口：${libPath}`);
  return module as unknown as ButlerModule;
}

function startOfDayLocal(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function toAnalysis(result: ButlerRangeAnalysis | ButlerDailyAnalysis): InsightAnalysis {
  const daily = "categories" in result ? result : null;

  return {
    from: result.from,
    to: result.to,
    spanMs: result.spanMs,
    activeMs: result.activeMs,
    idleMs: result.idleMs,
    unrecordedMs: result.unrecordedMs,
    switches: result.switches,
    clickCount: result.clickCount,
    apps: result.appList.map((app) => ({
      name: app.name,
      apps: app.apps,
      category: app.category,
      ms: app.ms,
    })),
    ...(daily === null
      ? {}
      : {
          categories: daily.categories,
          sites: daily.sites,
          focus: daily.focus,
          firstActivity: daily.firstActivity,
          lastActivity: daily.lastActivity,
        }),
    searches: result.searches.map((search) => ({
      ...(search.ts === undefined ? {} : { ts: search.ts }),
      engine: search.engine,
      query: search.query,
    })),
    gaps: result.gaps,
  };
}
