import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2 } from "lucide-react";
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
  StatusChip,
  StatusMark,
  TinyDot,
} from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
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
import type { NavTarget } from "@/lib/views";

/** 总览：指标、派活队列、运行详情、今日采集与器物簿。 */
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
  approvals,
  providerReady,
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
  /** 待审批数量；有值时在首屏提示去处理。 */
  approvals: number;
  /** 模型服务是否可用；未配置时给出直达设置的入口。 */
  providerReady: boolean;
  onScanSoftware: () => void;
  onOpenView: (target: NavTarget) => void;
}) {
  const now = useNow();
  const selected =
    orders.find((order) => order.id === selectedId) ?? orders[0] ?? null;
  const analysis = insight?.analysis ?? null;

  return (
    <section className="flex h-full min-h-0 flex-col max-[1180px]:h-auto max-[1180px]:min-h-full">
      <PageHeader
        group="日常工作"
        title="今天"
        summary={
          stats.total === 0
            ? "还没有工单。去对话里说一声，或在 QQ 上发一句就行。"
            : `Kotana 今天处理了 ${stats.doneToday} 单，${stats.active} 单还在路上。`
        }
        status={
          <>
            <StatusChip tone={collector?.running ? "live" : "neutral"}>
              {collector === null
                ? "采集器状态未知"
                : collector.running
                  ? collector.paused
                    ? "采集器已暂停"
                    : "采集器运行中"
                  : "采集器未运行"}
            </StatusChip>
            {approvals > 0 ? (
              <StatusChip tone="warn">待审批 {approvals}</StatusChip>
            ) : null}
            {stats.failedToday > 0 ? (
              <StatusChip tone="bad">失败 {stats.failedToday}</StatusChip>
            ) : null}
            <StatusChip tone={stats.active > 0 ? "live" : "neutral"}>
              进行中 {stats.active}
            </StatusChip>
            {!providerReady ? (
              <StatusChip tone="warn" dot>
                模型服务未配置
              </StatusChip>
            ) : null}
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => onOpenView({ view: "chat" })}
              className="flex h-8 items-center gap-1.5 rounded bg-desk-teal px-3 text-[11.5px] font-semibold text-white transition-opacity hover:opacity-90"
            >
              去对话派活
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onOpenView({ view: "orders" })}
              className="flex h-8 items-center rounded border border-desk-line bg-white px-3 text-[11.5px] text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
            >
              看全部工单
            </button>
          </>
        }
        meta={
          <>
            <span>今日 {stats.total} 单</span>
            <span>平均耗时 {formatDuration(stats.avgDoneMs)}</span>
            <span>今日采集 {(collector?.todayTotal ?? 0).toLocaleString("zh-CN")} 条</span>
            <span>{formatDateLabel()}</span>
          </>
        }
      />

      <PendingActions
        approvals={approvals}
        failed={stats.failedToday}
        providerReady={providerReady}
        onOpenView={onOpenView}
      />

      <div className="grid min-h-[440px] flex-1 grid-cols-[1.12fr_.88fr] grid-rows-[1.58fr_1fr] overflow-hidden rounded-[10px] border border-desk-line bg-desk-surface shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)] max-[1180px]:min-h-0 max-[1180px]:grid-cols-1 max-[1180px]:grid-rows-none">
        <section
          aria-label="派活队列"
          className="col-start-1 row-start-1 flex min-h-0 flex-col border-b border-r border-desk-line max-[1180px]:col-auto max-[1180px]:row-auto max-[1180px]:min-h-[360px] max-[1180px]:border-r-0"
        >
          <PanelHead
            title="派活队列"
            hint="按状态分组"
            right={<LinkButton onClick={() => onOpenView({ view: "orders" })}>全部 {stats.total} 单</LinkButton>}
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
                : "还没有记录"
            }
            right={<LinkButton onClick={() => onOpenView({ view: "runtime", tab: "collector" })}>详情</LinkButton>}
          />
          <TodayPanel
            insight={insight}
            collector={collector}
            onOpenCollector={() => onOpenView({ view: "runtime", tab: "collector" })}
          />
        </section>

        <section
          aria-label="器物簿"
          className="col-start-2 row-start-2 flex min-h-0 flex-col max-[1180px]:col-auto max-[1180px]:row-auto max-[1180px]:min-h-[230px]"
        >
          <PanelHead
            title="器物簿"
            hint={software ? `${callableItems(software).length} 可调用` : "未扫描"}
            right={<LinkButton onClick={() => onOpenView({ view: "runtime", tab: "software" })}>全部</LinkButton>}
          />
          <SoftwarePanel
            software={software}
            scanning={softwareScanning}
            onScan={onScanSoftware}
            onOpenSoftware={() => onOpenView({ view: "runtime", tab: "software" })}
          />
        </section>
      </div>
    </section>
  );
}

/**
 * 首屏「需要你处理」。
 *
 * 只列真正需要人介入的事；没有时明确说没有，避免用户在第一屏逐项找异常。
 */
function PendingActions({
  approvals,
  failed,
  providerReady,
  onOpenView,
}: {
  approvals: number;
  failed: number;
  providerReady: boolean;
  onOpenView: (target: NavTarget) => void;
}) {
  const hasActions = approvals > 0 || failed > 0 || !providerReady;

  if (!hasActions) {
    return (
      <div className="mb-3 flex flex-none items-center gap-2 rounded-lg border border-desk-line bg-desk-surface px-3 py-2 text-[11.5px] text-desk-muted">
        <CheckCircle2 className="size-3.5 text-desk-teal" aria-hidden="true" />
        现在没有需要你处理的事；新活从对话或 QQ 进来。
      </div>
    );
  }

  return (
    <div className="mb-3 flex flex-none flex-wrap gap-2">
      {approvals > 0 ? (
        <PendingAction
          icon={<AlertTriangle className="size-3.5" aria-hidden="true" />}
          title={`等待审批 ${approvals} 条`}
          hint="确认后才会继续执行"
          tone="warn"
          onClick={() => onOpenView({ view: "orders" })}
        />
      ) : null}
      {failed > 0 ? (
        <PendingAction
          icon={<AlertTriangle className="size-3.5" aria-hidden="true" />}
          title={`失败 ${failed} 单`}
          hint="看原因或重试"
          tone="bad"
          onClick={() => onOpenView({ view: "orders" })}
        />
      ) : null}
      {!providerReady ? (
        <PendingAction
          icon={<AlertTriangle className="size-3.5" aria-hidden="true" />}
          title="模型服务未配置"
          hint="配好 Key 才能对话"
          tone="warn"
          onClick={() => onOpenView({ view: "system", tab: "settings" })}
        />
      ) : null}
    </div>
  );
}

/** 一条需要处理的提示。 */
function PendingAction({
  icon,
  title,
  hint,
  tone,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  hint: string;
  tone: "warn" | "bad";
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        tone === "bad"
          ? "flex min-w-[210px] flex-1 items-center gap-2.5 rounded-lg border border-desk-red/25 bg-desk-red-soft/60 px-3 py-2 text-left transition-opacity hover:opacity-80 sm:flex-none"
          : "flex min-w-[210px] flex-1 items-center gap-2.5 rounded-lg border border-desk-amber/25 bg-desk-amber-soft/60 px-3 py-2 text-left transition-opacity hover:opacity-80 sm:flex-none"
      }
    >
      <span
        className={
          tone === "bad"
            ? "grid size-6 flex-none place-items-center rounded-full bg-white text-[#a52a2a]"
            : "grid size-6 flex-none place-items-center rounded-full bg-white text-[#7a4a0c]"
        }
      >
        {icon}
      </span>
      <span className="min-w-0">
        <span
          className={
            tone === "bad"
              ? "block text-[11.5px] font-semibold text-[#a52a2a]"
              : "block text-[11.5px] font-semibold text-[#7a4a0c]"
          }
        >
          {title}
        </span>
        <span className="mt-px block text-[10.5px] text-desk-muted">{hint}</span>
      </span>
      <ArrowRight className="ml-auto size-3.5 shrink-0 text-desk-muted" aria-hidden="true" />
    </button>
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
        hint="在对话里直接说要做什么，或者从 QQ 发过来。派活和结果会列在这里。"
      />
    );
  }

  const groups: readonly { readonly label: string; readonly tone: DeskOrder["tone"] }[] = [
    { label: "进行中", tone: "running" },
    { label: "等待审批", tone: "approval" },
    { label: "已完成", tone: "done" },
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
            <div className="sticky top-0 z-[1] flex h-[22px] items-center gap-1.5 border-b border-desk-line bg-desk-surface-3 px-3.5 text-[11px] tracking-[.1em] text-[#667085]">
              {group.label}
              <span className="font-mono text-[11px] tracking-normal text-[#6b7280]">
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
                      : "grid h-10 w-full grid-cols-[16px_minmax(0,1fr)_92px] items-center gap-2.5 border-b border-desk-line px-3.5 text-left transition-colors hover:bg-[#f5f8ff]"
                  }
                >
                  <StatusMark tone={order.tone} />
                  <span className="min-w-0">
                    <span className="block truncate text-[12.5px] font-semibold leading-[1.3]">
                      {order.title}
                    </span>
                    <span className="mt-px block truncate text-[11px] leading-[1.35] text-desk-muted">
                      {meta ? `${meta} · ` : ""}
                      {order.checkpoint ?? (order.detail ? oneLine(order.detail, 48) : "还没有进度")}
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
        title="还没有工单可看"
        hint="派一单之后，这里会显示进度、结论和关联日志。"
      />
    );
  }

  const related = logs.filter(
    (event) => event.runId === order.id || event.taskId === order.id,
  );
  const rows = (related.length > 0 ? related : logs).slice(0, 5);
  const steps =
    order.source === "dispatch"
      ? [
          { state: "done", title: "提交派活", time: formatTime(order.at), text: oneLine(order.title, 120) },
          {
            state: "done",
            title: `执行者：${order.agent ?? "Kotana 自己做"}`,
            time: order.role ?? "直接执行",
            text: order.detail ?? "按规则判断后，自己执行或交给执行者。",
          },
          {
            state: order.tone === "failed" ? "fail" : order.tone === "approval" ? "now" : "done",
            title: `派活状态：${order.statusLabel}`,
            time: order.durationMs === null ? formatTime(order.updatedAt) : formatDuration(order.durationMs),
            text: oneLine(order.detail ?? order.reportText ?? "还没有附加说明。", 120),
          },
        ]
      : order.source === "steward"
      ? [
          { state: "done", title: "受理工单", time: formatTime(order.at), text: "QQ 或 CLI 提交的派活请求。" },
          {
            state: "done",
            title: `派活给 ${order.agent ?? "默认执行者"}`,
            time: order.role ?? "岗位未标注",
            text: "工单整理成任务说明，交给能真实调用的执行者。",
          },
          {
            state: order.tone === "failed" ? "fail" : order.tone === "approval" ? "now" : "done",
            title: `结果：${order.statusLabel}`,
            time: formatDuration(order.durationMs),
            text: oneLine(order.detail ?? order.reportText ?? "还没有回传内容。", 120),
          },
        ]
      : [
          { state: "done", title: "创建任务", time: formatTime(order.at), text: oneLine(order.detail ?? "任务已登记。", 120) },
          {
            state: "done",
            title: `状态：${order.statusLabel}`,
            time: formatTime(order.updatedAt),
            text: "状态由 CLI 或 Kotana 主程序更新。",
          },
          {
            state: order.checkpoint ? "now" : "",
            title: "检查点",
            time: order.checkpoint ? "已记录" : "未记录",
            text: order.checkpoint ?? "这单还没有检查点，暂停或恢复时会记下进度。",
          },
        ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-3.5 pb-2.5 pt-3">
      <div className="flex flex-none items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-mono text-[11px] text-[#6b7280]">{order.id}</div>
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
              <span className="font-mono text-[11px] font-normal text-[#6b7280]">{step.time}</span>
            </h4>
            <p className="mt-px text-[11px] leading-[1.45] text-desk-muted">{step.text}</p>
          </li>
        ))}
      </ol>

      <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden border-t border-desk-line pt-1.5">
        <p className="flex-none text-[11px] tracking-[.1em] text-[#6b7280]">
          {related.length > 0 ? "关联日志" : "最近日志 · 全局"}
        </p>
        <div className="min-h-0 flex-1 overflow-hidden font-mono text-[11px] leading-[1.45]">
          {rows.length === 0 ? (
            <p className="pt-1 text-[11px] text-desk-muted">还没有运行日志；跑一次对话后就能看到。</p>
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
                <span className="w-[52px] flex-none text-[#6b7280]">{formatTime(event.occurredAt)}</span>
                <span className="w-[9px] flex-none text-center text-[#6b7280]">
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
            ? "采集器状态未知。数据由采集器写入，分析只读生成。"
            : collector.running
              ? `采集器在运行，今天已有 ${collector.todayTotal.toLocaleString("zh-CN")} 条记录，分析可能还没出来。`
              : "采集器没在运行；去采集页启动，这里才会出现今天的时间轴。"
        }
        action={
          <LinkButton onClick={onOpenCollector}>去采集页</LinkButton>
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
        hint="点「扫描本机软件」开始。只读 PATH、注册表与已知安装目录，不会安装或改动软件。"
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
          <EmptyState title="没有检测到可调用的软件" hint="去软件页看完整清单，确认哪些只是没登记调用方式。" />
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
                  <span className="ml-1.5 font-mono text-[11px] text-[#6b7280]">{item.version}</span>
                ) : null}
              </span>
              <span className="truncate font-mono text-[11px] text-[#6b7280]" title={softwareMethod(item)}>
                {softwareMethod(item)}
              </span>
              <span
                className={
                  isCallable(item)
                    ? "whitespace-nowrap text-right text-[11px] text-desk-teal"
                    : "whitespace-nowrap text-right text-[11px] text-[#6b7280]"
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
