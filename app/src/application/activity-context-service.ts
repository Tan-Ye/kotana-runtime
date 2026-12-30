import type {
  ArchiveExpiredResult,
  MemoryService,
  MemoryWriter,
} from "persistent-memory";
import {
  guardExperienceWrite,
  withExperienceMetadata,
} from "../domain/experience.js";
import type { InsightReport, InsightSource } from "../ports/insight-source.js";

/** 活动摘要的默认刷新间隔。 */
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1_000;

/** 每日活动记忆的默认保留天数；过期后不再参与活跃召回并由定期清理归档。 */
const DEFAULT_MEMORY_TTL_DAYS = 30;

/** 定期归档过期记忆的默认最小触发间隔（6 小时）。 */
const DEFAULT_ARCHIVE_EXPIRED_INTERVAL_MS = 6 * 60 * 60 * 1_000;

/** 一天的毫秒数。 */
const DAY_MS = 24 * 60 * 60 * 1_000;

/** 分析失败后的冷却时间，避免每轮对话都去启动外部工具。 */
const FAILURE_COOLDOWN_MS = 60 * 1_000;

/** 写进提示词的最大长度。 */
const MAX_DIGEST_CHARS = 500;

/** 活动上下文服务依赖。 */
export interface ActivityContextServiceOptions {
  /** butler 分析端口；未配置时所有方法返回空。 */
  readonly insightSource?: InsightSource;
  /** 记忆写入器；提供时可以把每日活动写成记忆。 */
  readonly memoryWriter?: MemoryWriter;
  /** 记忆应用服务；提供时会按固定间隔定期归档已过期的活跃记忆。 */
  readonly memoryService?: MemoryService;
  /** 当前时间函数。 */
  readonly now?: () => number;
  /** 摘要缓存时间。 */
  readonly cacheTtlMs?: number;
  /** 每日活动记忆过期天数，默认 30 天；设为 <= 0 时不设置 expiresAt。 */
  readonly memoryTtlDays?: number;
  /** 定期归档过期记忆的最小间隔（毫秒），默认 6 小时。 */
  readonly archiveExpiredIntervalMs?: number;
  /** 诊断回调；外部工具不可用时只记录，不影响聊天。 */
  readonly onError?: (error: unknown) => void;
}

/**
 * 把采集器 / butler 的数据变成对话上下文与记忆来源。
 *
 * 主界面的「今日采集」只是展示；这里负责两件对话侧的事：
 * 1. 生成一段很短的当日活动摘要，进入系统提示作为背景；
 * 2. 按天写入一条 `activity:<日期>` 记忆，供长期检索。
 *
 * 外部工具可能没安装或启动很慢，所以结果按日期缓存，失败后冷却一段时间，
 * 绝不让采集链路拖住一轮聊天。
 */
export class ActivityContextService {
  private readonly insightSource: InsightSource | undefined;
  private readonly memoryWriter: MemoryWriter | undefined;
  private readonly memoryService: MemoryService | undefined;
  private readonly now: () => number;
  private readonly cacheTtlMs: number;
  private readonly memoryTtlDays: number;
  private readonly archiveExpiredIntervalMs: number;
  private readonly onError: (error: unknown) => void;
  private readonly cache = new Map<
    string,
    {
      readonly report: InsightReport | undefined;
      readonly digest: string | undefined;
      readonly at: number;
    }
  >();
  private failureUntil = 0;
  private lastArchiveCheckAt: number | undefined;
  private archivingExpired = false;

  /** 创建活动上下文服务。 */
  constructor(options: ActivityContextServiceOptions = {}) {
    this.insightSource = options.insightSource;
    this.memoryWriter = options.memoryWriter;
    this.memoryService = options.memoryService;
    this.now = options.now ?? (() => Date.now());
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
    this.memoryTtlDays = options.memoryTtlDays ?? DEFAULT_MEMORY_TTL_DAYS;
    this.archiveExpiredIntervalMs = Math.max(
      0,
      options.archiveExpiredIntervalMs ?? DEFAULT_ARCHIVE_EXPIRED_INTERVAL_MS,
    );
    this.onError = options.onError ?? (() => undefined);
  }

  /** 读取当日活动摘要；不可用时返回 undefined，并顺带按间隔清理过期记忆。 */
  async getDigest(dateMs?: number): Promise<string | undefined> {
    await this.archiveExpiredIfDue();

    if (this.insightSource === undefined) {
      return undefined;
    }

    const key = localDateKey(dateMs ?? this.now());
    const cached = this.cache.get(key);

    if (cached !== undefined && this.now() - cached.at < this.cacheTtlMs) {
      return cached.digest;
    }

    if (this.now() < this.failureUntil) {
      return cached?.digest;
    }

    try {
      const report = await this.insightSource.daily(dateMs ?? this.now());
      const digest = renderDigest(report);
      this.cache.set(key, { report, digest, at: this.now() });
      return digest;
    } catch (error) {
      this.failureUntil = this.now() + FAILURE_COOLDOWN_MS;
      this.onError(error);
      return cached?.digest;
    }
  }

  /** 读取当日结构化分析报告（复用同日缓存与失败冷却，不额外拉起分析工具）。 */
  async getLatestReport(dateMs?: number): Promise<InsightReport | undefined> {
    if (this.insightSource === undefined) {
      return undefined;
    }

    const targetMs = dateMs ?? this.now();
    const key = localDateKey(targetMs);
    const cached = this.cache.get(key);

    if (cached !== undefined && this.now() - cached.at < this.cacheTtlMs) {
      return cached.report;
    }

    if (this.now() < this.failureUntil) {
      return cached?.report;
    }

    try {
      const report = await this.insightSource.daily(targetMs);
      const digest = renderDigest(report);
      this.cache.set(key, { report, digest, at: this.now() });
      return report;
    } catch (error) {
      this.failureUntil = this.now() + FAILURE_COOLDOWN_MS;
      this.onError(error);
      return cached?.report;
    }
  }

  /**
   * 把某天的活动写成一条带过期时间的短期记忆。
   *
   * 主题键固定为 `activity:<日期>`，同一天重复调用不会追加多条；
   * 没有采集数据时什么都不写。同步完成后会顺带按间隔清理已过期记忆。
   */
  async syncDailyMemory(dateMs?: number): Promise<void> {
    await this.archiveExpiredIfDue();

    if (this.memoryWriter === undefined) {
      return;
    }

    const day = dateMs ?? this.now();
    const digest = await this.getDigest(day);

    if (!digest) {
      return;
    }

    const dateKey = localDateKey(day);
    const expiresAt =
      this.memoryTtlDays > 0
        ? new Date(day + this.memoryTtlDays * DAY_MS).toISOString()
        : undefined;

    try {
      const content = `${dateKey} 的本机活动：${digest}`;
      const guarded = guardExperienceWrite({
        content,
        type: "event",
        channelSource: "collector",
        subjectType: "owner",
        subjectId: "owner",
        source: "observed",
        confidence: 0.9,
        importance: 0.45,
        occurredAt: new Date(day).toISOString(),
        evidenceIds: [`collector:${dateKey}`],
        privacy: "private",
        verification: "confirmed",
      });
      await this.memoryWriter.remember({
        type: "event",
        content,
        tags: ["采集", "日常"],
        topicKey: `activity:${dateKey}`,
        ...(expiresAt === undefined ? {} : { expiresAt }),
        source: "collector",
        sessionKind: "companion",
        metadata: withExperienceMetadata(undefined, guarded.metadata),
      });
    } catch (error) {
      this.onError(error);
    }
  }

  /**
   * 按最小时间间隔定期归档已过期的活跃记忆。
   *
   * 不创建后台定时器，避免影响测试与进程退出；在日常读取摘要、同步每日活动
   * 或宿主显式调用时触发。失败时只回调诊断，绝不阻断聊天主流程。
   */
  async archiveExpiredIfDue(
    force = false,
  ): Promise<ArchiveExpiredResult | undefined> {
    if (this.memoryService === undefined || this.archivingExpired) {
      return undefined;
    }

    const currentMs = this.now();
    if (
      !force &&
      this.lastArchiveCheckAt !== undefined &&
      currentMs - this.lastArchiveCheckAt < this.archiveExpiredIntervalMs
    ) {
      return undefined;
    }

    this.archivingExpired = true;
    this.lastArchiveCheckAt = currentMs;

    try {
      return await this.memoryService.archiveExpired({
        now: new Date(currentMs).toISOString(),
      });
    } catch (error) {
      this.onError(error);
      return undefined;
    } finally {
      this.archivingExpired = false;
    }
  }
}

/** 把 butler 的分析结果压成一段短摘要。 */
function renderDigest(report: InsightReport): string {
  const analysis = report.analysis;
  const activeMinutes = Math.round(analysis.activeMs / 60_000);
  const apps = [...analysis.apps]
    .sort((left, right) => right.ms - left.ms)
    .slice(0, 3)
    .map((app) => `${app.name} ${Math.round(app.ms / 60_000)} 分钟`);
  const searches = analysis.searches
    .slice(-3)
    .map((search) => search.query.trim())
    .filter(Boolean);
  const lines = [
    `活跃约 ${activeMinutes} 分钟，切换 ${analysis.switches} 次。`,
    apps.length > 0 ? `主要使用：${apps.join("、")}。` : "",
    analysis.categories?.length
      ? `用途分布：${analysis.categories
          .slice(0, 3)
          .map((item) => `${item.category} ${Math.round(item.ms / 60_000)} 分钟`)
          .join("、")}。`
      : "",
    searches.length > 0 ? `最近的搜索：${searches.join("；")}。` : "",
  ].filter(Boolean);

  return clip(lines.join(""), MAX_DIGEST_CHARS);
}

/** 把毫秒时间戳转成本地日期键。 */
function localDateKey(ms: number): string {
  const date = new Date(ms);
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** 截断摘要。 */
function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
