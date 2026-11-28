/**
 * 用 butler（ty-toolbox/butler）的分析函数做洞察的适配器。
 *
 * butler 是独立项目，这里通过它的函数入口 `src/lib.js` 动态加载，
 * 运行时路径按「KOTANA_BUTLER_LIB → 仓库内相对位置」解析，
 * 开发态与打包后（resources/butler）都走同一套逻辑。
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  InsightAnalysis,
  InsightReport,
  InsightSource,
} from "../../ports/insight-source.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 仓库内默认位置：`D:\code-tasks\ty-toolbox\butler\src\lib.js`。 */
const DEFAULT_LIB = path.resolve(HERE, "../../../../ty-toolbox/butler/src/lib.js");

interface ButlerEvent {
  readonly id: number;
  readonly ts: number;
  readonly kind: string;
}

interface ButlerLib {
  openDb(dbPath?: string): ButlerDb;
  eventsInRange(db: ButlerDb, from: number, to: number): ButlerEvent[];
  buildTimeline(events: ButlerEvent[], range: { from: number; to: number }): unknown;
  analyzeRange(timeline: unknown): ButlerRangeAnalysis;
  analyzeDaily(timeline: unknown): ButlerDailyAnalysis;
  formatRange(result: unknown): string;
  formatDaily(result: unknown, options?: { dateMs?: number }): string;
}

interface ButlerDb {
  close(): void;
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
  readonly searches: readonly { engine: string; query: string }[];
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
  /** butler 的 lib.js 路径；默认 KOTANA_BUTLER_LIB 或仓库内相对位置。 */
  readonly libPath?: string;
  /** 事件库路径；默认交给 butler 自己按采集器 config.json 解析。 */
  readonly dbPath?: string;
  /** 诊断日志。 */
  readonly log?: (level: "info" | "warn", message: string) => void;
}

export class ButlerInsight implements InsightSource {
  private readonly libPath: string;
  private readonly dbPath: string | undefined;
  private readonly log: (level: "info" | "warn", message: string) => void;
  private libPromise: Promise<ButlerLib> | undefined;

  constructor(options: ButlerInsightOptions = {}) {
    this.libPath = options.libPath ?? process.env.KOTANA_BUTLER_LIB?.trim() ?? DEFAULT_LIB;
    this.dbPath = options.dbPath;
    this.log = options.log ?? (() => undefined);
  }

  async daily(dateMs: number): Promise<InsightReport> {
    const from = startOfDayLocal(dateMs);
    const to = Math.min(from + 86_400_000, Date.now());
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
    const lib = await this.load();
    const db = lib.openDb(this.dbPath);
    try {
      const events = lib.eventsInRange(db, from, to);
      const timeline = lib.buildTimeline(events, { from, to });

      if (mode === "daily") {
        const daily = lib.analyzeDaily(timeline);
        return {
          from,
          to,
          analysis: toAnalysis(daily),
          text: lib.formatDaily(daily, { dateMs: from }),
        };
      }

      const range = lib.analyzeRange(timeline);
      return {
        from,
        to,
        analysis: toAnalysis(range),
        text: lib.formatRange(range),
      };
    } finally {
      db.close();
    }
  }

  private load(): Promise<ButlerLib> {
    this.libPromise ??= import(pathToFileURL(this.libPath).href).then((module) => {
      this.log("info", `已加载 butler 分析入口：${this.libPath}`);
      return module as unknown as ButlerLib;
    });
    return this.libPromise;
  }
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
      engine: search.engine,
      query: search.query,
    })),
    gaps: result.gaps,
  };
}
