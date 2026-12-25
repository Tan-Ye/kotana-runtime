import { useMemo, useState } from "react";
import type { RunLogEvent, RunLogLevel } from "../lib/types";
import { EmptyState, Segmented, StatusChip } from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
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
            <StatusChip tone="neutral">今日 {todayCount.toLocaleString("zh-CN")} 条</StatusChip>
          </>
        }
        meta={
          <>
            <span>共 {logs.length.toLocaleString("zh-CN")} 条</span>
            {logs.length >= 500 ? <span>仅保留最近 500 条</span> : null}
          </>
        }
      />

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
                ? "对话、工具调用与任务运行都会写入 logs/run-events.jsonl；跑一次对话或派一次活后这里就有内容。"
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
                    className={`whitespace-nowrap border-b border-desk-line bg-desk-surface-3 px-3 py-[9px] text-left text-[11px] font-medium tracking-[.1em] text-[#6b7280] ${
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
                <tr key={event.eventId} className="hover:bg-[#f7f9fe]">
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
  if (level === "debug") return "text-[#6b7280]";
  return "text-desk-ink-2";
}
