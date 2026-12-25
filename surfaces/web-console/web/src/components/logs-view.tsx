import { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import type { RunLogEvent, RunLogLevel } from "../lib/types";
import { EmptyState, Segmented, StatusChip } from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import { describePayload, formatTime, isToday } from "@/lib/format";
import { filterRunLogs, type LogLevelFilter } from "@/lib/view-helpers";

/** 运行日志视图：按事件落账，不做聚合。 */
export function LogsView({ logs }: { logs: readonly RunLogEvent[] }) {
  const [filter, setFilter] = useState<LogLevelFilter>("all");
  const [query, setQuery] = useState("");

  const todayCount = useMemo(
    () => logs.filter((event) => isToday(event.occurredAt)).length,
    [logs],
  );
  const warnCount = useMemo(
    () => logs.filter((event) => event.level === "warn").length,
    [logs],
  );
  const errorCount = useMemo(
    () => logs.filter((event) => event.level === "error").length,
    [logs],
  );

  const filterOptions = useMemo(
    () => [
      { value: "all" as const, label: "全部", count: logs.length },
      { value: "warn" as const, label: "警告", count: warnCount },
      { value: "error" as const, label: "错误", count: errorCount },
    ],
    [logs.length, warnCount, errorCount],
  );

  const filtered = useMemo(
    () => filterRunLogs(logs, filter, query, 300),
    [logs, filter, query],
  );

  const hasFilterOrQuery = filter !== "all" || query.trim() !== "";

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        group="运行"
        title="运行日志"
        summary="按事件落账，不做聚合；出现异常时先看这里。"
        status={
          <>
            <StatusChip tone={errorCount > 0 ? "bad" : "neutral"}>
              错误 {errorCount}
            </StatusChip>
            <StatusChip tone={warnCount > 0 ? "warn" : "neutral"}>
              警告 {warnCount}
            </StatusChip>
            <StatusChip tone="neutral">
              今日 {todayCount.toLocaleString("zh-CN")} 条
            </StatusChip>
          </>
        }
        meta={
          <>
            <span>共 {logs.length.toLocaleString("zh-CN")} 条</span>
            {logs.length >= 500 ? <span>仅保留最近 500 条</span> : null}
          </>
        }
      />

      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <Segmented
            label="按级别筛选日志"
            options={filterOptions}
            value={filter}
            onChange={setFilter}
          />
          <span className="font-mono text-[11.5px] text-desk-muted">
            显示 {filtered.length} 条
            {logs.length >= 500 ? " · 仅保留最近 500 条" : ""}
          </span>
        </div>

        <div className="relative w-full max-w-[260px] max-[760px]:max-w-none">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-desk-muted"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="搜索运行日志"
            placeholder="搜事件、运行编号或内容…"
            className="h-8 w-full rounded-xl border border-desk-line bg-desk-surface pl-8 pr-8 text-[12px] text-desk-ink outline-none transition placeholder:text-desk-muted focus:border-desk-teal"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="清空搜索"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-desk-muted transition hover:text-desk-ink"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        {filtered.length === 0 ? (
          <EmptyState
            title={logs.length === 0 ? "还没有运行日志" : "没有符合条件的日志"}
            hint={
              logs.length === 0
                ? "对话、工具调用与任务运行都会写入 logs/run-events.jsonl；跑一次对话或派一次活后这里就有内容。"
                : "换个级别筛选或清空搜索词试试。"
            }
            action={
              hasFilterOrQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    setFilter("all");
                    setQuery("");
                  }}
                  className="rounded-xl border border-desk-line-2 bg-desk-surface px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal"
                >
                  查看全部日志
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="max-h-[calc(100vh-280px)] overflow-auto">
            <table className="w-full border-collapse text-[12px]">
              <thead className="sticky top-0 z-10 bg-desk-surface-3">
                <tr>
                  {["时间", "级别", "事件", "运行", "内容"].map((title) => (
                    <th
                      key={title}
                      className={`whitespace-nowrap border-b border-desk-line px-3.5 py-2.5 text-left text-[11px] font-medium tracking-[.08em] text-desk-muted ${
                        title === "运行" ? "max-[760px]:hidden" : ""
                      }`}
                    >
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((event) => {
                  const summary = describePayload(event.payload);
                  return (
                    <tr
                      key={event.eventId}
                      className="transition-colors hover:bg-desk-surface-2"
                    >
                      <td className="whitespace-nowrap border-b border-desk-line px-3.5 py-2.5 font-mono text-[11px] text-desk-muted">
                        {formatTime(event.occurredAt)}
                      </td>
                      <td className="whitespace-nowrap border-b border-desk-line px-3.5 py-2.5">
                        <span
                          className={`inline-block rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-medium ${levelBadgeClass(event.level)}`}
                        >
                          {event.level}
                        </span>
                      </td>
                      <td className="whitespace-nowrap border-b border-desk-line px-3.5 py-2.5 font-mono text-[11.5px] text-desk-ink">
                        {event.eventType}
                      </td>
                      <td className="whitespace-nowrap border-b border-desk-line px-3.5 py-2.5 font-mono text-[11px] text-desk-muted max-[760px]:hidden">
                        {event.runId}
                      </td>
                      <td className="border-b border-desk-line px-3.5 py-2.5 text-desk-ink-2">
                        <span
                          className="block max-w-[520px] truncate"
                          title={summary}
                        >
                          {summary}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

function levelBadgeClass(level: RunLogLevel): string {
  if (level === "error") return "bg-desk-red-soft text-desk-red";
  if (level === "warn") return "bg-desk-amber-soft text-desk-amber";
  if (level === "debug") return "bg-desk-surface-2 text-desk-muted";
  return "bg-desk-teal-soft text-desk-teal";
}
