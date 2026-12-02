import type { CollectorStatus, InsightAnalysis, InsightReport } from "../lib/types";
import { ActivityLegend, ActivityTrack, AppBars } from "@/components/activity";
import { EmptyState, StatusBadge } from "@/components/desk-ui";
import { formatClock, formatDuration, formatHour, formatTime } from "@/lib/format";

/** 采集视图：采集器状态与 butler 的今日分析。 */
export function CollectorView({
  insight,
  collector,
}: {
  insight: InsightReport | null;
  collector: CollectorStatus | null;
}) {
  const analysis = insight?.analysis ?? null;
  const hasActivity =
    analysis !== null && (analysis.activeMs > 0 || analysis.firstActivity != null);

  return (
    <section className="flex min-h-full flex-col">
      <div className="mb-3.5 flex items-end justify-between gap-5 max-[760px]:flex-col max-[760px]:items-start max-[760px]:gap-1.5">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-.02em]">采集</h1>
          <p className="mt-1 text-[11.5px] text-desk-muted">
            采集器只记录窗口与操作，不做判断；分析由 butler 只读生成。
          </p>
        </div>
        <div className="whitespace-nowrap text-right font-mono text-[11px] leading-[1.7] text-desk-muted max-[760px]:text-left">
          {collector === null
            ? "采集器状态未知"
            : collector.running
              ? `运行中 · ${collector.paused ? "已暂停" : "未暂停"}`
              : "未运行"}
          <br />
          最后事件 {formatTime(collector?.lastEventAt)}
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 rounded-[10px] border border-desk-line bg-desk-surface p-4 shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)] min-[1180px]:grid-cols-[minmax(0,1.35fr)_minmax(300px,.65fr)]">
        <div className="min-w-0">
          {analysis && hasActivity ? (
            <>
              <ActivityTrack analysis={analysis} big />
              <ActivityLegend />
              {analysis.categories && analysis.categories.length > 0 ? (
                <div className="mt-3.5">
                  <CategoryBars analysis={analysis} />
                </div>
              ) : null}
              <div className="mt-3.5 border-t border-desk-line pt-2.5">
                <h3 className="mb-1.5 text-[11.5px] font-semibold">今日数字</h3>
                <dl className="grid grid-cols-[84px_1fr] gap-x-2.5 gap-y-1.5 text-[11px]">
                  <dt className="text-[#8b9792]">活动 / 空闲</dt>
                  <dd className="text-desk-ink-2">
                    {formatDuration(analysis.activeMs)} / {formatDuration(analysis.idleMs)}
                  </dd>
                  <dt className="text-[#8b9792]">最长专注</dt>
                  <dd className="text-desk-ink-2">
                    {analysis.focus
                      ? `${formatDuration(analysis.focus.longestMs)} · ${analysis.focus.longestApp ?? "未知应用"}`
                      : "—"}
                  </dd>
                  <dt className="text-[#8b9792]">切换 / 点击</dt>
                  <dd className="text-desk-ink-2">
                    {analysis.switches.toLocaleString("zh-CN")} 次 /{" "}
                    {analysis.clickCount.toLocaleString("zh-CN")} 次
                  </dd>
                  <dt className="text-[#8b9792]">首次 / 最后</dt>
                  <dd className="font-mono text-desk-ink-2">
                    {formatClock(analysis.firstActivity)} / {formatClock(analysis.lastActivity)}
                  </dd>
                  <dt className="text-[#8b9792]">分析时段</dt>
                  <dd className="text-desk-ink-2">
                    {formatClock(analysis.from)}–{formatClock(analysis.to)} · 跨度{" "}
                    {formatDuration(analysis.spanMs)}
                  </dd>
                  <dt className="text-[#8b9792]">未记录</dt>
                  <dd className="text-desk-ink-2">
                    {formatDuration(analysis.unrecordedMs)} 不在窗口记录内
                  </dd>
                  <dt className="text-[#8b9792]">空档</dt>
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
                <div className="mt-3.5 border-t border-desk-line pt-2.5">
                  <h3 className="mb-1.5 text-[11.5px] font-semibold">分析摘录</h3>
                  <p className="whitespace-pre-wrap text-[11.5px] leading-[1.75] text-desk-ink-2">
                    {insight.text}
                  </p>
                </div>
              ) : null}
            </>
          ) : (
            <EmptyState
              title="今天还没有分析结果"
              hint="采集器写入事件库后，butler 会按天生成分析；如果采集器没在运行，先由 CLI 启动它。"
            />
          )}
        </div>

        <div className="min-w-0 border-l border-desk-line pl-5 max-[1180px]:border-l-0 max-[1180px]:border-t max-[1180px]:pl-0 max-[1180px]:pt-4">
          <section>
            <h3 className="mb-1.5 text-[11.5px] font-semibold">采集器</h3>
            <dl className="grid grid-cols-[72px_1fr] gap-x-2.5 gap-y-1.5 text-[11px]">
              <dt className="text-[#8b9792]">状态</dt>
              <dd>
                {collector === null ? (
                  "未知"
                ) : (
                  <StatusBadge
                    tone={collector.running && !collector.paused ? "running" : "idle"}
                    label={
                      collector.running ? (collector.paused ? "已暂停" : "运行中") : "未运行"
                    }
                  />
                )}
              </dd>
              <dt className="text-[#8b9792]">今日事件</dt>
              <dd className="tabular-nums text-desk-ink-2">
                {(collector?.todayTotal ?? 0).toLocaleString("zh-CN")} 条
              </dd>
              <dt className="text-[#8b9792]">历史总数</dt>
              <dd className="tabular-nums text-desk-ink-2">
                {(collector?.totalEvents ?? 0).toLocaleString("zh-CN")} 条
              </dd>
              <dt className="text-[#8b9792]">最后事件</dt>
              <dd className="font-mono text-desk-ink-2">{formatTime(collector?.lastEventAt)}</dd>
              <dt className="text-[#8b9792]">数据目录</dt>
              <dd className="break-all font-mono text-[11px] text-desk-ink-2">
                {collector?.dataDir ?? "—"}
              </dd>
            </dl>
          </section>

          <section className="mt-4 border-t border-desk-line pt-3">
            <h3 className="mb-1.5 text-[11.5px] font-semibold">常用应用</h3>
            {analysis ? (
              <AppBars apps={analysis.apps} limit={5} />
            ) : (
              <p className="text-[11px] text-desk-muted">暂无记录。</p>
            )}
          </section>

          <section className="mt-4 border-t border-desk-line pt-3">
            <h3 className="mb-1.5 text-[11.5px] font-semibold">站点与搜索</h3>
            <dl className="grid grid-cols-[40px_1fr] gap-x-2.5 gap-y-1.5 text-[11px]">
              <dt className="text-[#8b9792]">站点</dt>
              <dd className="break-words text-desk-ink-2">
                {analysis?.sites && analysis.sites.length > 0
                  ? analysis.sites
                      .slice(0, 4)
                      .map((site) => `${site.host} ${site.count}`)
                      .join(" · ")
                  : "—"}
              </dd>
              <dt className="text-[#8b9792]">搜索</dt>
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
    <div>
      {categories.map((item) => (
        <div
          key={item.category}
          className="grid grid-cols-[54px_1fr_64px] items-center gap-2.5 py-1 text-[11px]"
        >
          <span className="truncate text-desk-ink-2">{item.category}</span>
          <span className="h-[7px] overflow-hidden rounded-sm bg-[#edf1ef]">
            <i
              className="block h-full rounded-sm bg-desk-teal/70"
              style={{ width: `${(item.ms / max) * 100}%` }}
            />
          </span>
          <span className="text-right font-mono text-[11px] text-[#8b9792]">
            {formatDuration(item.ms)}
          </span>
        </div>
      ))}
    </div>
  );
}
