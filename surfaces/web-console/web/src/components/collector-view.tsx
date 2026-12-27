import { useEffect, useMemo, useState } from "react";
import { Loader2, Pause, Play, RefreshCw, Square } from "lucide-react";
import type { CollectorStatus, InsightAnalysis, InsightReport } from "../lib/types";
import { ActivityLegend, ActivityTrack, AppBars } from "@/components/activity";
import {
  EmptyState,
  NoticeBanner,
  StatusBadge,
  StatusChip,
} from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import {
  createLauncherTransport,
  type CollectorStatusView,
} from "@/lib/launcher-transport";
import { useStore } from "@/lib/store-context";
import { formatClock, formatDuration, formatHour, formatTime } from "@/lib/format";

/** 采集视图：采集器状态、启停控制与今日活动分析。 */
export function CollectorView({
  insight,
  collector,
}: {
  insight: InsightReport | null;
  collector: CollectorStatus | null;
}) {
  const store = useStore();
  const launcher = useMemo(() => createLauncherTransport(), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);

  // 采集器是独立外部进程（无推送事件）：仅在采集页打开时低频拉取状态与今日分析。
  useEffect(() => {
    void store.refreshCollector();
    void store.refreshInsight();

    const statusTimer = window.setInterval(() => {
      void store.refreshCollector();
    }, 3_000);
    const insightTimer = window.setInterval(() => {
      void store.refreshInsight();
    }, 10_000);

    return () => {
      window.clearInterval(statusTimer);
      window.clearInterval(insightTimer);
    };
  }, [store]);

  /** 执行一次采集器控制；成功后直接把返回状态写入 store。 */
  async function control(
    label: string,
    action: () => Promise<CollectorStatusView>,
  ): Promise<void> {
    setBusy(label);
    setControlError(null);

    try {
      store.applyCollector(await action());
    } catch (error) {
      setControlError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  const analysis = insight?.analysis ?? null;
  const hasActivity =
    analysis !== null && (analysis.activeMs > 0 || analysis.firstActivity != null);
  const primary =
    collector?.running !== true
      ? {
          label: "启动采集",
          busy: "启动采集",
          icon: Play,
          run: () => launcher.collectorStart(),
        }
      : collector.paused
        ? {
            label: "继续采集",
            busy: "继续采集",
            icon: Play,
            run: () => launcher.collectorResume(),
          }
        : {
            label: "暂停采集",
            busy: "暂停采集",
            icon: Pause,
            run: () => launcher.collectorPause(),
          };
  const PrimaryIcon = primary.icon;

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        group="运行"
        title="采集"
        summary="采集器只记录窗口与操作，不做判断；活动分析只读取这些记录生成。"
        status={
          <>
            <StatusChip
              tone={
                collector === null
                  ? "neutral"
                  : collector.running
                    ? collector.paused
                      ? "warn"
                      : "live"
                    : "neutral"
              }
            >
              {collector === null
                ? "采集器状态未知"
                : collector.running
                  ? collector.paused
                    ? "采集器已暂停"
                    : "采集器运行中"
                  : "采集器未运行"}
            </StatusChip>
            <StatusChip tone="neutral">
              今日 {(collector?.todayTotal ?? 0).toLocaleString("zh-CN")} 条
            </StatusChip>
            <StatusChip tone="neutral">
              最后事件 {formatTime(collector?.lastEventAt)}
            </StatusChip>
          </>
        }
        actions={
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void control(primary.busy, primary.run)}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy === primary.busy ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <PrimaryIcon className="size-3.5" aria-hidden="true" />
            )}
            {primary.label}
          </button>
        }
        meta={
          <>
            <span className="break-all">数据目录 {collector?.dataDir ?? "—"}</span>
            <span>历史 {(collector?.totalEvents ?? 0).toLocaleString("zh-CN")} 条</span>
          </>
        }
      />

      {controlError !== null ? (
        <NoticeBanner tone="error">{controlError}</NoticeBanner>
      ) : null}

      <div
        className="grid grid-cols-1 items-start gap-5 rounded-2xl border border-desk-line bg-desk-surface p-5 min-[1180px]:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.65fr)]"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <div className="min-w-0">
          {analysis && hasActivity ? (
            <>
              <ActivityTrack analysis={analysis} big />
              <ActivityLegend />
              {analysis.categories && analysis.categories.length > 0 ? (
                <div className="mt-4">
                  <CategoryBars analysis={analysis} />
                </div>
              ) : null}
              <div className="mt-4 border-t border-desk-line pt-3.5">
                <h3 className="mb-2 text-[12.5px] font-semibold text-desk-ink">
                  今日数字
                </h3>
                <dl className="grid grid-cols-[88px_1fr] gap-x-3 gap-y-2 text-[12px]">
                  <dt className="text-desk-muted">活动 / 空闲</dt>
                  <dd className="text-desk-ink">
                    {formatDuration(analysis.activeMs)} /{" "}
                    {formatDuration(analysis.idleMs)}
                  </dd>
                  <dt className="text-desk-muted">最长专注</dt>
                  <dd className="text-desk-ink">
                    {analysis.focus
                      ? `${formatDuration(analysis.focus.longestMs)} · ${analysis.focus.longestApp ?? "未知应用"}`
                      : "—"}
                  </dd>
                  <dt className="text-desk-muted">切换 / 点击</dt>
                  <dd className="text-desk-ink-2">
                    {analysis.switches.toLocaleString("zh-CN")} 次 /{" "}
                    {analysis.clickCount.toLocaleString("zh-CN")} 次
                  </dd>
                  <dt className="text-desk-muted">首次 / 最后</dt>
                  <dd className="font-mono text-desk-ink-2">
                    {formatClock(analysis.firstActivity)} /{" "}
                    {formatClock(analysis.lastActivity)}
                  </dd>
                  <dt className="text-desk-muted">分析时段</dt>
                  <dd className="text-desk-ink-2">
                    {formatClock(analysis.from)}–{formatClock(analysis.to)} · 跨度{" "}
                    {formatDuration(analysis.spanMs)}
                  </dd>
                  <dt className="text-desk-muted">未记录</dt>
                  <dd className="text-desk-ink-2">
                    {formatDuration(analysis.unrecordedMs)} 不在窗口记录内
                  </dd>
                  <dt className="text-desk-muted">空档</dt>
                  <dd className="text-desk-ink-2">
                    {analysis.gaps.length === 0
                      ? "今天没有 8 分钟以上的空档"
                      : analysis.gaps
                          .map(
                            (gap) =>
                              `${formatHour(gap.from)}–${formatHour(gap.to)} · ${formatDuration(gap.ms)}`,
                          )
                          .join("；")}
                  </dd>
                </dl>
              </div>
              {insight?.text ? (
                <div className="mt-4 border-t border-desk-line pt-3.5">
                  <h3 className="mb-2 text-[12.5px] font-semibold text-desk-ink">
                    分析摘录
                  </h3>
                  <p className="whitespace-pre-wrap rounded-xl border border-desk-line bg-desk-surface-2 px-3.5 py-3 text-[12px] leading-[1.75] text-desk-ink-2">
                    {insight.text}
                  </p>
                </div>
              ) : null}
            </>
          ) : (
            <EmptyState
              title="今天还没有分析结果"
              hint="采集器记录事件后，活动分析会按天生成；如果采集器没在运行，点上方「启动采集」。"
            />
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-3.5 border-l border-desk-line pl-5 max-[1180px]:border-l-0 max-[1180px]:border-t max-[1180px]:pl-0 max-[1180px]:pt-4">
          <section className="rounded-xl border border-desk-line bg-desk-surface-2 p-3.5">
            <h3 className="mb-2 text-[12.5px] font-semibold text-desk-ink">
              采集器
            </h3>
            <dl className="grid grid-cols-[72px_1fr] gap-x-2.5 gap-y-2 text-[11.5px]">
              <dt className="text-desk-muted">状态</dt>
              <dd>
                {collector === null ? (
                  <span className="text-desk-muted">读取中</span>
                ) : (
                  <StatusBadge
                    tone={collector.running && !collector.paused ? "running" : "idle"}
                    label={
                      collector.running
                        ? collector.paused
                          ? "已暂停"
                          : "运行中"
                        : "未运行"
                    }
                  />
                )}
              </dd>
              <dt className="text-desk-muted">今日事件</dt>
              <dd className="tabular-nums text-desk-ink">
                {(collector?.todayTotal ?? 0).toLocaleString("zh-CN")} 条
              </dd>
              <dt className="text-desk-muted">历史总数</dt>
              <dd className="tabular-nums text-desk-ink-2">
                {(collector?.totalEvents ?? 0).toLocaleString("zh-CN")} 条
              </dd>
              <dt className="text-desk-muted">最后事件</dt>
              <dd className="font-mono text-desk-ink-2">
                {formatTime(collector?.lastEventAt)}
              </dd>
              <dt className="text-desk-muted">数据目录</dt>
              <dd className="break-all font-mono text-[11px] text-desk-ink-2">
                {collector?.dataDir ?? "—"}
              </dd>
            </dl>

            <div className="mt-3 flex flex-wrap gap-2">
              {collector?.running === true ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() =>
                    void control("停止采集", () => launcher.collectorStop())
                  }
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-red/40 bg-desk-surface px-3 text-[11.5px] font-medium text-desk-red transition-colors hover:bg-desk-red-soft disabled:opacity-50"
                >
                  {busy === "停止采集" ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Square className="size-3.5" aria-hidden="true" />
                  )}
                  停止采集
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void store.refreshCollector()}
                title="立即刷新采集器状态"
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-2.5 text-[11.5px] text-desk-muted transition-colors hover:text-desk-ink disabled:opacity-40"
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                刷新
              </button>
            </div>
          </section>

          <section className="rounded-xl border border-desk-line bg-desk-surface-2 p-3.5">
            <h3 className="mb-2 text-[12.5px] font-semibold text-desk-ink">
              常用应用
            </h3>
            {analysis ? (
              <AppBars apps={analysis.apps} limit={5} />
            ) : (
              <p className="text-[11.5px] text-desk-muted">
                今天还没有应用使用记录；启动采集后会出现在这里。
              </p>
            )}
          </section>

          <section className="rounded-xl border border-desk-line bg-desk-surface-2 p-3.5">
            <h3 className="mb-2 text-[12.5px] font-semibold text-desk-ink">
              站点与搜索
            </h3>
            <dl className="grid grid-cols-[44px_1fr] gap-x-2.5 gap-y-2 text-[11.5px]">
              <dt className="text-desk-muted">站点</dt>
              <dd className="break-words text-desk-ink-2">
                {analysis?.sites && analysis.sites.length > 0
                  ? analysis.sites
                      .slice(0, 4)
                      .map((site) => `${site.host} ${site.count}`)
                      .join(" · ")
                  : "—"}
              </dd>
              <dt className="text-desk-muted">搜索</dt>
              <dd className="break-words text-desk-ink-2">
                {analysis?.searches && analysis.searches.length > 0
                  ? analysis.searches
                      .slice(0, 4)
                      .map((search) => search.query)
                      .join("；")
                  : "—"}
              </dd>
            </dl>
          </section>
        </div>
      </div>
    </section>
  );
}

/** 用途分布条。 */
function CategoryBars({ analysis }: { analysis: InsightAnalysis }) {
  const categories = analysis.categories ?? [];
  const max = Math.max(...categories.map((item) => item.ms), 1);

  return (
    <div className="space-y-1">
      {categories.map((item) => (
        <div
          key={item.category}
          className="grid grid-cols-[60px_1fr_68px] items-center gap-2.5 py-0.5 text-[11.5px]"
        >
          <span className="truncate text-desk-ink-2">{item.category}</span>
          <span className="h-[7px] overflow-hidden rounded-full bg-desk-surface-2">
            <i
              className="block h-full rounded-full bg-desk-teal/75"
              style={{ width: `${(item.ms / max) * 100}%` }}
            />
          </span>
          <span className="text-right font-mono text-[11px] text-desk-muted">
            {formatDuration(item.ms)}
          </span>
        </div>
      ))}
    </div>
  );
}
