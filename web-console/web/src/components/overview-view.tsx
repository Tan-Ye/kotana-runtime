import { useEffect, useState } from "react";
import type {
  CollectorStatus,
  InsightReport,
  RunLogEvent,
  SoftwareScanResult,
} from "../lib/types";
import { ActivityLegend, ActivityTrack, AppBars } from "@/components/activity";
import {
  EmptyState,
  LinkButton,
  PanelHead,
  StatusBadge,
  StatusMark,
  TinyDot,
} from "@/components/desk-ui";
import {
  describePayload,
  elapsedSince,
  formatDateLabel,
  formatDuration,
  formatHour,
  formatTime,
  oneLine,
} from "@/lib/format";
import type { DayStats, DeskOrder } from "@/lib/orders";
import { callableItems, isCallable, softwareMethod } from "@/lib/software";
import type { ViewName } from "@/lib/views";

/** 总览：指标、派发队列、运行详情、今日采集与器物簿。 */
export function OverviewView({
  orders,
  stats,
  selectedId,
  onSelect,
  logs,
  insight,
  collector,
  software,
  softwareScanning,
  onScanSoftware,
  onOpenView,
}: {
  orders: readonly DeskOrder[];
  stats: DayStats;
  selectedId: string | null;
  onSelect: (id: string) => void;
  logs: readonly RunLogEvent[];
  insight: InsightReport | null;
  collector: CollectorStatus | null;
  software: SoftwareScanResult | null;
  softwareScanning: boolean;
  onScanSoftware: () => void;
  onOpenView: (view: ViewName) => void;
}) {
  const now = useNow();
  const selected =
    orders.find((order) => order.id === selectedId) ?? orders[0] ?? null;
  const analysis = insight?.analysis ?? null;

  return (
    <section className="flex h-full min-h-0 flex-col max-[1180px]:h-auto max-[1180px]:min-h-full">
      <div className="mb-[11px] flex flex-none items-end justify-between gap-5 max-[760px]:flex-col max-[760px]:items-start max-[760px]:gap-1.5">
        <div>
          <h1 className="text-[26px] font-semibold leading-[1.22] tracking-[-.025em] max-[760px]:text-[22px]">
            {stats.total === 0 ? (
              "今天还没有派活记录。"
            ) : (
              <>
                今天，大肥鱼替你处理了{" "}
                <em className="not-italic text-desk-teal">{stats.doneToday} 单</em>，
                <em className="not-italic text-desk-teal">{stats.active} 单</em>还在路上。
              </>
            )}
          </h1>
          <p className="mt-[5px] text-[12px] text-desk-muted">
            {formatDateLabel()} ·{" "}
            {collector === null
              ? "采集器状态未知"
              : collector.running
                ? `${collector.paused ? "采集器已暂停" : "采集器运行中"} · 今日 ${collector.todayTotal.toLocaleString("zh-CN")} 条`
                : "采集器未运行"}
          </p>
        </div>
        <div className="whitespace-nowrap text-right text-[11px] leading-[1.7] text-desk-muted max-[760px]:text-left">
          <b className="font-semibold text-desk-ink-2">{stats.total} 单</b> 今日总数 · 平均验收{" "}
          {formatDuration(stats.avgDoneMs)}
          <br />
          失败 {stats.failedToday} · 待批 {stats.approval} · 在办 {stats.active}
        </div>
      </div>

      <div className="mb-3 grid flex-none grid-cols-5 overflow-hidden rounded-lg border border-desk-line bg-desk-surface max-[1180px]:grid-cols-3 max-[760px]:grid-cols-2">
        <Metric label="在办" value={stats.active} unit="单" note={`${countByTone(orders, "running")} 个进行中`} noteClass="text-desk-teal" />
        <Metric label="今日验收" value={stats.doneToday} unit="单" note="按本地日期统计" />
        <Metric label="待批" value={stats.approval} unit="单" note="等确认" noteClass="text-desk-amber" />
        <Metric label="失败" value={stats.failedToday} unit="单" note="已留档" noteClass="text-desk-red" />
        <Metric
          label="今日采集"
          value={collector?.todayTotal ?? null}
          unit="条"
          note={collector?.lastEventAt ? `最后 ${formatTime(collector.lastEventAt)}` : "未连接采集器"}
        />
      </div>

      <div className="grid min-h-[560px] flex-1 grid-cols-[1.12fr_.88fr] grid-rows-[1.58fr_1fr] overflow-hidden rounded-[10px] border border-desk-line bg-desk-surface shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)] max-[1180px]:min-h-0 max-[1180px]:grid-cols-1 max-[1180px]:grid-rows-none">
        <section
          aria-label="派发队列"
          className="col-start-1 row-start-1 flex min-h-0 flex-col border-b border-r border-desk-line max-[1180px]:col-auto max-[1180px]:row-auto max-[1180px]:min-h-[360px] max-[1180px]:border-r-0"
        >
          <PanelHead
            title="派发队列"
            hint="按状态分组"
            right={<LinkButton onClick={() => onOpenView("orders")}>全部 {stats.total} 单</LinkButton>}
          />
          <div className="min-h-0 flex-1 overflow-auto">
            <QueueList
              orders={orders}
              selectedId={selected?.id ?? null}
              onSelect={onSelect}
              now={now}
            />
          </div>
        </section>

        <section
          aria-label="运行详情"
          className="col-start-2 row-start-1 flex min-h-0 flex-col border-b border-desk-line max-[1180px]:col-auto max-[1180px]:row-auto max-[1180px]:min-h-[320px]"
        >
          <PanelHead
            title="运行详情"
            hint={selected ? <span className="font-mono">{selected.id}</span> : undefined}
            right={
              selected?.tone === "running" ? (
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-desk-teal">
                  <i className="kn-pulse size-1.5 rounded-full bg-desk-teal" />
                  实时
                </span>
              ) : undefined
            }
          />
          <RunDetail order={selected} logs={logs} now={now} />
        </section>

        <section
          aria-label="今日采集"
          className="col-start-1 row-start-2 flex min-h-0 flex-col border-r border-desk-line max-[1180px]:col-auto max-[1180px]:row-auto max-[1180px]:min-h-[260px] max-[1180px]:border-r-0"
        >
          <PanelHead
            title="今日采集"
            hint={
              analysis && (analysis.activeMs > 0 || analysis.firstActivity != null)
                ? `${formatHour(analysis.firstActivity ?? analysis.from)}–${formatHour(
                    analysis.lastActivity ?? analysis.to,
                  )}`
                : "暂无记录"
            }
            right={<LinkButton onClick={() => onOpenView("collector")}>详情</LinkButton>}
          />
          <TodayPanel
            insight={insight}
            collector={collector}
            onOpenCollector={() => onOpenView("collector")}
          />
        </section>

        <section
          aria-label="器物簿"
          className="col-start-2 row-start-2 flex min-h-0 flex-col max-[1180px]:col-auto max-[1180px]:row-auto max-[1180px]:min-h-[230px]"
        >
          <PanelHead
            title="器物簿"
            hint={software ? `${callableItems(software).length} 可调用` : "未扫描"}
            right={<LinkButton onClick={() => onOpenView("software")}>全部</LinkButton>}
          />
          <SoftwarePanel
            software={software}
            scanning={softwareScanning}
            onScan={onScanSoftware}
            onOpenSoftware={() => onOpenView("software")}
          />
        </section>
      </div>
    </section>
  );
}

/** 单个指标。 */
function Metric({
  label,
  value,
  unit,
  note,
  noteClass = "text-desk-muted",
}: {
  label: string;
  value: number | null;
  unit: string;
  note: string;
  noteClass?: string;
}) {
  return (
    <div className="min-w-0 border-r border-desk-line px-3.5 pb-2 pt-2 last:border-r-0 max-[760px]:border-b">
      <div className="flex items-center gap-1.5 text-[11px] tracking-[.05em] text-desk-muted">
        {label}
      </div>
      <div className="flex items-baseline gap-1">
        <span className="text-[23px] font-semibold leading-[1.25] tracking-[-.03em] tabular-nums max-[760px]:text-[21px]">
          {value === null ? "—" : value.toLocaleString("zh-CN")}
        </span>
        <span className="text-[11px] text-desk-muted">{unit}</span>
        <span className={`ml-1.5 truncate text-[11px] ${noteClass}`}>{note}</span>
      </div>
    </div>
  );
}

/** 按状态分组的队列。 */
function QueueList({
  orders,
  selectedId,
  onSelect,
  now,
}: {
  orders: readonly DeskOrder[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  now: number;
}) {
  if (orders.length === 0) {
    return (
      <EmptyState
        title="队列是空的"
        hint="在 CLI 里用 /task 派一单，或从 QQ 发来任务；派发与验收结果会列在这里。"
      />
    );
  }

  const groups: readonly { readonly label: string; readonly tone: DeskOrder["tone"] }[] = [
    { label: "进行中", tone: "running" },
    { label: "待批", tone: "approval" },
    { label: "已验收", tone: "done" },
    { label: "失败", tone: "failed" },
    { label: "待办", tone: "idle" },
  ];

  return (
    <>
      {groups.map((group) => {
        const items = orders.filter((order) => order.tone === group.tone);
        if (items.length === 0) return null;

        return (
          <div key={group.tone}>
            <div className="sticky top-0 z-[1] flex h-[22px] items-center gap-1.5 border-b border-desk-line bg-desk-surface-3 px-3.5 text-[11px] tracking-[.1em] text-[#7b8782]">
              {group.label}
              <span className="font-mono text-[11px] tracking-normal text-[#9aa5a0]">
                {items.length}
              </span>
            </div>
            {items.map((order) => {
              const active = order.id === selectedId;
              const meta = [order.role, order.agent].filter(Boolean).join(" · ");

              return (
                <button
                  key={order.id}
                  type="button"
                  onClick={() => onSelect(order.id)}
                  className={
                    active
                      ? "relative grid h-10 w-full grid-cols-[16px_minmax(0,1fr)_92px] items-center gap-2.5 border-b border-desk-line bg-desk-teal-soft px-3.5 text-left before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-desk-teal"
                      : "grid h-10 w-full grid-cols-[16px_minmax(0,1fr)_92px] items-center gap-2.5 border-b border-desk-line px-3.5 text-left transition-colors hover:bg-[#f7faf8]"
                  }
                >
                  <StatusMark tone={order.tone} />
                  <span className="min-w-0">
                    <span className="block truncate text-[12.5px] font-semibold leading-[1.3]">
                      {order.title}
                    </span>
                    <span className="mt-px block truncate text-[11px] leading-[1.35] text-desk-muted">
                      {meta ? `${meta} · ` : ""}
                      {order.checkpoint ?? (order.detail ? oneLine(order.detail, 48) : "暂无进度说明")}
                    </span>
                  </span>
                  <span className="min-w-0 text-right">
                    {order.tone === "running" ? (
                      <span className="whitespace-nowrap font-mono text-[11px] text-desk-muted">
                        {formatDuration(elapsedSince(order.at, now))}
                      </span>
                    ) : (
                      <StatusBadge tone={order.tone} label={order.statusLabel} />
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
    </>
  );
}

/** 选中工单的运行详情：进度、检查点与日志尾迹。 */
function RunDetail({
  order,
  logs,
  now,
}: {
  order: DeskOrder | null;
  logs: readonly RunLogEvent[];
  now: number;
}) {
  if (!order) {
    return (
      <EmptyState
        title="还没有可查看的工单"
        hint="派一单之后，这里会显示任务进度、验收结论与关联日志。"
      />
    );
  }

  const related = logs.filter(
    (event) => event.runId === order.id || event.taskId === order.id,
  );
  const rows = (related.length > 0 ? related : logs).slice(0, 5);
  const steps =
    order.source === "steward"
      ? [
          { state: "done", title: "受理工单", time: formatTime(order.at), text: "QQ 或 CLI 提交的派活请求。" },
          {
            state: "done",
            title: `派给 ${order.agent ?? "默认下属"}`,
            time: order.role ?? "岗位未标注",
            text: "工单已装成任务说明，交给可真实调用的 agent。",
          },
          {
            state: order.tone === "failed" ? "fail" : order.tone === "approval" ? "now" : "done",
            title: `验收结论：${order.statusLabel}`,
            time: formatDuration(order.durationMs),
            text: oneLine(order.detail ?? order.reportText ?? "暂无回传内容。", 120),
          },
        ]
      : [
          { state: "done", title: "创建任务", time: formatTime(order.at), text: oneLine(order.detail ?? "任务已登记。", 120) },
          {
            state: "done",
            title: `状态：${order.statusLabel}`,
            time: formatTime(order.updatedAt),
            text: "任务状态由 CLI 或应用服务更新。",
          },
          {
            state: order.checkpoint ? "now" : "",
            title: "检查点",
            time: order.checkpoint ? "已记录" : "未记录",
            text: order.checkpoint ?? "这一单还没有检查点；暂停或恢复时会写入进度。",
          },
        ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3.5 pb-2.5 pt-3">
      <div className="flex flex-none items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-mono text-[11px] text-[#8b9792]">{order.id}</div>
          <h3 className="mt-0.5 text-[13px] font-semibold leading-[1.35]">{order.title}</h3>
          <div className="mt-1.5 flex flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-desk-muted">
            {order.role ? <span className="font-medium text-desk-ink-2">{order.role}</span> : null}
            {order.agent ? <span className="font-medium text-desk-ink-2">{order.agent}</span> : null}
            <span>开始 {formatTime(order.at)}</span>
          </div>
        </div>
        <div className="flex flex-none flex-col items-end gap-1 text-right">
          <StatusBadge tone={order.tone} label={order.statusLabel} />
          {order.tone === "running" ? (
            <span className="font-mono text-[11px] text-desk-muted">
              已运行 {formatDuration(elapsedSince(order.at, now))}
            </span>
          ) : order.durationMs !== null ? (
            <span className="font-mono text-[11px] text-desk-muted">
              {formatDuration(order.durationMs)}
            </span>
          ) : null}
        </div>
      </div>

      <ol className="ml-1 mt-2.5 flex-none border-l border-desk-line-2 pl-3.5">
        {steps.map((step) => (
          <li
            key={step.title}
            className={`relative pb-2.5 last:pb-0 before:absolute before:-left-[19px] before:top-1 before:size-[7px] before:rounded-full before:border before:bg-white before:content-[''] ${stepDotClass(
              step.state,
            )}`}
          >
            <h4 className="flex items-baseline gap-1.5 text-[11.5px] font-semibold leading-[1.35]">
              {step.title}
              <span className="font-mono text-[11px] font-normal text-[#8b9792]">{step.time}</span>
            </h4>
            <p className="mt-px text-[11px] leading-[1.45] text-desk-muted">{step.text}</p>
          </li>
        ))}
      </ol>

      <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden border-t border-desk-line pt-1.5">
        <p className="flex-none text-[11px] tracking-[.1em] text-[#9aa5a0]">
          {related.length > 0 ? "关联日志" : "最近日志 · 全局"}
        </p>
        <div className="min-h-0 flex-1 overflow-hidden font-mono text-[11px] leading-[1.45]">
          {rows.length === 0 ? (
            <p className="pt-1 text-[11px] text-desk-muted">还没有运行日志。</p>
          ) : (
            rows.map((event) => (
              <div
                key={event.eventId}
                className={
                  event.level === "error"
                    ? "flex gap-2 py-[1.5px] whitespace-nowrap text-desk-red"
                    : event.level === "warn"
                      ? "flex gap-2 py-[1.5px] whitespace-nowrap text-desk-amber"
                      : "flex gap-2 py-[1.5px] whitespace-nowrap text-desk-ink-2"
                }
              >
                <span className="w-[52px] flex-none text-[#9aa5a0]">{formatTime(event.occurredAt)}</span>
                <span className="w-[9px] flex-none text-center text-[#9aa5a0]">
                  {levelGlyph(event.level)}
                </span>
                <span className="truncate">
                  {event.eventType} · {describePayload(event.payload)}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/** 今日采集面板。 */
function TodayPanel({
  insight,
  collector,
  onOpenCollector,
}: {
  insight: InsightReport | null;
  collector: CollectorStatus | null;
  onOpenCollector: () => void;
}) {
  const analysis = insight?.analysis ?? null;
  if (!analysis || (analysis.activeMs === 0 && analysis.firstActivity == null)) {
    return (
      <EmptyState
        title="今天还没有采集数据"
        hint={
          collector === null
            ? "采集器状态未知。数据由 behavior-collector 写入，butler 只读生成分析。"
            : collector.running
              ? `采集器在运行，今日已有 ${collector.todayTotal.toLocaleString("zh-CN")} 条事件，分析可能还没生成。`
              : "采集器没有运行；先由 CLI 启动采集，这里才会出现今天的时间轴。"
        }
        action={
          <LinkButton onClick={onOpenCollector}>查看采集状态</LinkButton>
        }
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3.5 pb-2 pt-2.5">
      <ActivityTrack analysis={analysis} />
      <ActivityLegend />
      <div className="mt-2 grid flex-none grid-cols-4 border-t border-desk-line">
        <Stat label="活动" value={formatDuration(analysis.activeMs)} />
        <Stat label="空闲" value={formatDuration(analysis.idleMs)} />
        <Stat
          label="最长专注"
          value={analysis.focus ? formatDuration(analysis.focus.longestMs) : "—"}
        />
        <Stat label="切换" value={analysis.switches.toLocaleString("zh-CN")} />
      </div>
      <AppBars apps={analysis.apps} limit={4} className="mt-1.5 flex min-h-0 flex-1 flex-col gap-[3px] overflow-hidden" />
    </div>
  );
}

/** 器物簿面板。 */
function SoftwarePanel({
  software,
  scanning,
  onScan,
  onOpenSoftware,
}: {
  software: SoftwareScanResult | null;
  scanning: boolean;
  onScan: () => void;
  onOpenSoftware: () => void;
}) {
  if (!software) {
    return (
      <EmptyState
        title={scanning ? "正在扫描本机软件…" : "还没有软件扫描结果"}
        hint="软件检测只读取 PATH、注册表与已知安装目录，不安装也不修改任何软件。"
        action={
          scanning ? null : (
            <button
              type="button"
              onClick={onScan}
              className="rounded border border-desk-teal px-2.5 py-1 text-[11px] font-semibold text-desk-teal transition-colors hover:bg-desk-teal hover:text-white"
            >
              扫描本机软件
            </button>
          )
        }
      />
    );
  }

  const callable = callableItems(software);
  const rows = (callable.length > 0 ? callable : software.items).slice(0, 6);

  return (
    <>
      <div className="min-h-0 flex-1 overflow-hidden px-3.5">
        {rows.length === 0 ? (
          <EmptyState title="没有检测到可调用的软件" hint="可以查看全部条目，确认哪些只是没有收录调用方式。" />
        ) : (
          rows.map((item) => (
            <div
              key={item.id}
              className="grid h-[30px] grid-cols-[15px_minmax(0,1fr)_136px_44px] items-center gap-[7px] border-b border-desk-line text-[11px] last:border-b-0"
            >
              <TinyDot off={!isCallable(item)} />
              <span className="min-w-0 truncate">
                <b className="text-[11.5px] font-semibold">{item.name}</b>
                {item.version ? (
                  <span className="ml-1.5 font-mono text-[11px] text-[#8b9792]">{item.version}</span>
                ) : null}
              </span>
              <span className="truncate font-mono text-[11px] text-[#8b9792]" title={softwareMethod(item)}>
                {softwareMethod(item)}
              </span>
              <span
                className={
                  isCallable(item)
                    ? "whitespace-nowrap text-right text-[11px] text-desk-teal"
                    : "whitespace-nowrap text-right text-[11px] text-[#9aa5a0]"
                }
              >
                {isCallable(item) ? "可调用" : "不可调用"}
              </span>
            </div>
          ))
        )}
      </div>
      <div className="flex h-[31px] flex-none items-center justify-between border-t border-desk-line px-3.5 text-[11px] text-desk-muted">
        <span>
          {software.items.length} 个条目 · {formatTime(software.scannedAt)} 扫描
        </span>
        <LinkButton onClick={onOpenSoftware}>查看全部</LinkButton>
      </div>
    </>
  );
}

/** 指标下的小统计。 */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-r border-desk-line px-2.5 py-1.5 last:border-r-0 first:pl-0">
      <span className="block text-[11px] text-desk-muted">{label}</span>
      <b className="text-[13px] font-semibold tracking-[-.01em] tabular-nums">{value}</b>
    </div>
  );
}

/** 统计某个状态的数量。 */
function countByTone(orders: readonly DeskOrder[], tone: DeskOrder["tone"]): number {
  return orders.filter((order) => order.tone === tone).length;
}

/** 日志级别对应的单字符标记。 */
export function levelGlyph(level: RunLogEvent["level"]): string {
  if (level === "error") return "×";
  if (level === "warn") return "!";
  return "·";
}

/** 步骤圆点的颜色随状态变化。 */
function stepDotClass(state: string): string {
  if (state === "done") return "before:border-desk-teal before:bg-desk-teal";
  if (state === "now") return "before:border-desk-teal before:shadow-[0_0_0_3px_var(--desk-teal-soft)]";
  if (state === "fail") return "before:border-desk-red before:bg-desk-red";
  return "";
}

/** 每 30 秒刷新一次“已运行”时长。 */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return now;
}
