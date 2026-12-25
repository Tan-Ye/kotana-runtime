import type { InsightAnalysis, InsightApp } from "../lib/types";
import { formatDuration, formatHour } from "@/lib/format";

/** 采集时间轴：中性窗口 + 空档斜纹 + 当前时间标记。 */
export function ActivityTrack({
  analysis,
  big = false,
}: {
  analysis: InsightAnalysis;
  big?: boolean;
}) {
  const start = analysis.firstActivity ?? analysis.from;
  const end = analysis.lastActivity ?? analysis.to;
  const span = Math.max(end - start, 1);
  const toPercent = (ms: number) =>
    Math.min(100, Math.max(0, ((ms - start) / span) * 100));

  const ticks = [0, 1, 2, 3, 4].map((index) => start + (span * index) / 4);
  const now = Date.now();
  const showNow =
    end > start &&
    now >= start &&
    now <= end &&
    new Date(start).toDateString() === new Date().toDateString();
  const gaps = analysis.gaps
    .map((gap) => ({
      left: toPercent(Math.max(gap.from, start)),
      right: toPercent(Math.min(gap.to, end)),
    }))
    .filter((gap) => gap.right > gap.left);

  return (
    <div className="flex-none" aria-label="今日采集时间轴">
      <div className="flex justify-between font-mono text-[11px] text-desk-muted">
        {ticks.map((tick, index) => (
          <span key={tick} className={index === 0 ? "text-left" : index === 4 ? "text-right" : ""}>
            {formatHour(tick)}
          </span>
        ))}
      </div>
      <div
        className={
          big
            ? "relative mt-1 h-[38px] border-y border-desk-line"
            : "relative mt-1 h-[22px] border-y border-desk-line"
        }
        style={{
          backgroundImage:
            "repeating-linear-gradient(90deg, transparent 0, transparent calc(25% - 1px), var(--k-border) calc(25% - 1px), var(--k-border) 25%)",
        }}
      >
        <span
          aria-hidden="true"
          className="absolute inset-x-0 inset-y-[5px] rounded-[1px] bg-desk-teal/20"
        />
        {gaps.map((gap, index) => (
          <span
            key={`${gap.left}-${index}`}
            title="没有采集记录的空档"
            className="absolute inset-y-[5px] min-w-[2px] rounded-[1px]"
            style={{
              left: `${gap.left}%`,
              width: `${Math.max(gap.right - gap.left, 0.2)}%`,
              backgroundImage:
                "repeating-linear-gradient(135deg, #d9b7b1 0 2px, transparent 2px 5px)",
            }}
          />
        ))}
        {showNow ? (
          <span
            className="absolute -top-[3px] -bottom-[3px] w-px bg-desk-red"
            style={{ left: `${toPercent(now)}%` }}
            aria-label="当前时间"
          />
        ) : null}
      </div>
    </div>
  );
}

/** 时间轴图例。 */
export function ActivityLegend() {
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-desk-muted">
      <span className="flex items-center gap-1">
        <i aria-hidden="true" className="block h-1 w-2 rounded-[1px] bg-desk-teal/30" />
        记录窗口
      </span>
      <span className="flex items-center gap-1">
        <i
          aria-hidden="true"
          className="block h-1 w-2 rounded-[1px]"
          style={{
            backgroundImage:
              "repeating-linear-gradient(135deg, #d9b7b1 0 2px, transparent 2px 5px)",
          }}
        />
        空档
      </span>
    </div>
  );
}

/** 常用应用条形图。 */
export function AppBars({
  apps,
  limit = 4,
  className,
}: {
  apps: readonly InsightApp[];
  limit?: number;
  className?: string;
}) {
  const top = [...apps].sort((left, right) => right.ms - left.ms).slice(0, limit);
  const max = top[0]?.ms ?? 0;

  if (top.length === 0) {
    return <p className="text-[11.5px] text-desk-muted">今天还没有应用使用记录；启动采集后就会出现在这里。</p>;
  }

  return (
    <div className={className ?? "mt-1.5 flex flex-col gap-[3px]"}>
      {top.map((app) => (
        <div
          key={`${app.category}-${app.name}`}
          className="grid h-[17px] grid-cols-[76px_minmax(0,1fr)_46px] items-center gap-2 text-[11px] text-desk-ink-2"
        >
          <span className="truncate" title={app.name}>
            {app.name}
          </span>
          <span className="h-[4px] overflow-hidden rounded-full bg-desk-surface-2">
            <i
              className="block h-full rounded-full bg-desk-teal/70"
              style={{ width: `${max > 0 ? (app.ms / max) * 100 : 0}%` }}
            />
          </span>
          <span className="text-right font-mono text-[11px] text-desk-muted">
            {formatDuration(app.ms)}
          </span>
        </div>
      ))}
    </div>
  );
}
