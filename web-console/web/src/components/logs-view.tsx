import { useMemo, useState } from "react";
import type { RunLogEvent, RunLogLevel } from "../lib/types";
import { EmptyState, Segmented } from "@/components/desk-ui";
import { describePayload, formatTime, isToday } from "@/lib/format";

type LevelFilter = "all" | "warn" | "error";

const FILTERS: readonly { readonly value: LevelFilter; readonly label: string }[] = [
  { value: "all", label: "全部" },
  { value: "warn", label: "警告" },
  { value: "error", label: "错误" },
];

/** 运行日志视图：按事件落账，不做聚合。 */
export function LogsView({ logs }: { logs: readonly RunLogEvent[] }) {
  const [filter, setFilter] = useState<LevelFilter>("all");
  const filtered = useMemo(
    () => logs.filter((event) => matchesLevel(event, filter)).slice(0, 300),
    [logs, filter],
  );
  const todayCount = logs.filter((event) => isToday(event.occurredAt)).length;
  const warnCount = logs.filter((event) => event.level === "warn").length;
  const errorCount = logs.filter((event) => event.level === "error").length;

  return (
    <section className="flex min-h-full flex-col">
      <div className="mb-3.5 flex items-end justify-between gap-5 max-[760px]:flex-col max-[760px]:items-start max-[760px]:gap-1.5">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-.02em]">运行日志</h1>
          <p className="mt-1 text-[11.5px] text-desk-muted">
            按事件落账，不做聚合；出现异常时先看这里。
          </p>
        </div>
        <div className="whitespace-nowrap text-right font-mono text-[11px] leading-[1.7] text-desk-muted max-[760px]:text-left">
          共 {logs.length.toLocaleString("zh-CN")} 条 · 今日 {todayCount.toLocaleString("zh-CN")} 条
          <br />
          warn {warnCount} · error {errorCount}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented label="按级别筛选日志" options={FILTERS} value={filter} onChange={setFilter} />
        <span className="text-[11px] text-desk-muted">
          显示 {filtered.length} 条{logs.length >= 500 ? " · 仅保留最近 500 条" : ""}
        </span>
      </div>

      <div className="overflow-hidden rounded-[10px] border border-desk-line bg-desk-surface shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)]">
        {filtered.length === 0 ? (
          <EmptyState
            title={logs.length === 0 ? "还没有运行日志" : "这个级别下没有日志"}
            hint={
              logs.length === 0
                ? "对话、工具调用与任务运行会写入 logs/run-events.jsonl；跑一次对话后这里就有内容。"
                : "切回「全部」看看其它级别。"
            }
          />
        ) : (
          <table className="w-full border-collapse text-[11.5px]">
            <thead>
              <tr>
                {["时间", "级别", "事件", "运行", "内容"].map((title) => (
                  <th
                    key={title}
                    className={`whitespace-nowrap border-b border-desk-line bg-desk-surface-3 px-3 py-[9px] text-left text-[11px] font-medium tracking-[.1em] text-[#8b9792] ${
                      title === "运行" ? "max-[760px]:hidden" : ""
                    }`}
                  >
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((event) => (
                <tr key={event.eventId} className="hover:bg-[#f8faf9]">
                  <td className="whitespace-nowrap border-b border-desk-line px-3 py-2 font-mono text-[11px] text-desk-muted">
                    {formatTime(event.occurredAt)}
                  </td>
                  <td
                    className={`whitespace-nowrap border-b border-desk-line px-3 py-2 font-mono text-[11px] ${levelClass(event.level)}`}
                  >
                    {event.level}
                  </td>
                  <td className="whitespace-nowrap border-b border-desk-line px-3 py-2 font-mono text-[11px]">
                    {event.eventType}
                  </td>
                  <td className="whitespace-nowrap border-b border-desk-line px-3 py-2 font-mono text-[11px] text-desk-muted max-[760px]:hidden">
                    {event.runId}
                  </td>
                  <td className="border-b border-desk-line px-3 py-2 text-desk-ink-2">
                    <span className="block max-w-[520px] truncate" title={describePayload(event.payload)}>
                      {describePayload(event.payload)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function matchesLevel(event: RunLogEvent, filter: LevelFilter): boolean {
  if (filter === "all") return true;
  return event.level === filter;
}

function levelClass(level: RunLogLevel): string {
  if (level === "error") return "text-desk-red";
  if (level === "warn") return "text-desk-amber";
  if (level === "debug") return "text-[#9aa5a0]";
  return "text-desk-ink-2";
}
