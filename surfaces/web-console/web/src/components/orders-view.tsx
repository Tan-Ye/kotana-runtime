import { useEffect, useMemo, useState } from "react";
import { EmptyState, NoticeBanner, Segmented, StatusBadge, StatusChip } from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import { ActionableErrorCard } from "@/components/actionable-error-card";
import { formatDuration, formatTime, oneLine } from "@/lib/format";
import type { DeskOrder, DayStats } from "@/lib/orders";
import {
  dispatchStatusLabel,
  mergeDispatchOrder,
  orderDuration,
} from "@/lib/orders";
import type { DispatchRecord, ErrorAction } from "@/lib/types";

type OrderFilter = "all" | "active" | "approval" | "done" | "failed";

const FILTERS: readonly { readonly value: OrderFilter; readonly label: string }[] = [
  { value: "all", label: "全部" },
  { value: "active", label: "进行中" },
  { value: "approval", label: "等待审批" },
  { value: "done", label: "已完成" },
  { value: "failed", label: "失败" },
];

/** 工单视图：完整表格 + 结果摘要。 */
export function OrdersView({
  orders,
  stats,
  approvals = 0,
  selectedId,
  selectedDetail = null,
  selectedDetailError = null,
  detailLoading = false,
  onSelect,
  onCancel,
  onRetry,
  onErrorAction,
}: {
  orders: readonly DeskOrder[];
  stats: DayStats;
  /** 待审批数量；作为首屏状态的一部分。 */
  approvals?: number;
  selectedId: string | null;
  selectedDetail?: DispatchRecord | null;
  selectedDetailError?: string | null;
  detailLoading?: boolean;
  onSelect: (id: string) => void;
  onCancel?: (dispatchId: string) => void | Promise<void>;
  onRetry?: (dispatchId: string) => void | Promise<void>;
  onErrorAction?: (action: ErrorAction) => void;
}) {
  const [filter, setFilter] = useState<OrderFilter>("all");
  const [busyAction, setBusyAction] = useState<"cancel" | "retry" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const filtered = useMemo(() => filterOrders(orders, filter), [orders, filter]);
  const selectedBase =
    orders.find((order) => order.id === selectedId) ?? filtered[0] ?? null;
  const selected =
    selectedBase !== null && selectedDetail !== null
      ? mergeDispatchOrder(selectedBase, selectedDetail)
      : selectedBase;

  useEffect(() => {
    setBusyAction(null);
    setActionError(null);
  }, [selected?.id]);

  async function runOperation(
    kind: "cancel" | "retry",
    dispatchId: string,
    operation: ((id: string) => void | Promise<void>) | undefined,
  ): Promise<void> {
    if (operation === undefined || busyAction !== null) return;

    setBusyAction(kind);
    setActionError(null);
    try {
      await operation(dispatchId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setActionError(message || "操作没成功，稍后再试。");
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        group="日常工作"
        title="工单"
        summary={
          orders.length === 0
            ? "还没有工单。去对话里说一声，或在 QQ 上发一句。"
            : `${stats.total} 单在今天产生；先看等待审批和失败的，再看已完成。`
        }
        status={
          <>
            <StatusChip tone={stats.active > 0 ? "live" : "neutral"}>
              进行中 {stats.active}
            </StatusChip>
            <StatusChip tone={approvals > 0 ? "warn" : "neutral"}>
              待审批 {approvals}
            </StatusChip>
            <StatusChip tone={stats.failedToday > 0 ? "bad" : "neutral"}>
              失败 {stats.failedToday}
            </StatusChip>
            <StatusChip tone="neutral">今日完成 {stats.doneToday}</StatusChip>
          </>
        }
        meta={
          <>
            <span>平均耗时 {formatDuration(stats.avgDoneMs)}</span>
            <span>从 QQ 和 CLI 进来的活按时间排列</span>
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented
          label="按状态筛选工单"
          options={FILTERS}
          value={filter}
          onChange={setFilter}
        />
        <span className="text-[11px] text-desk-muted">{filtered.length} 单</span>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.5fr)_minmax(300px,.6fr)] overflow-hidden rounded-[10px] border border-desk-line bg-desk-surface shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)] max-[1180px]:grid-cols-1 max-[1180px]:overflow-visible">
        <div className="min-h-0 overflow-auto max-[1180px]:max-h-[520px]">
          {filtered.length === 0 ? (
            <EmptyState
              title={orders.length === 0 ? "还没有工单" : "这个筛选下没有工单"}
              hint={
                orders.length === 0
                  ? "在对话里直接说要做什么，或者从 QQ 发过来。这里负责展示和查看。"
                  : "换个状态看看。"
              }
            />
          ) : (
            <table className="w-full border-collapse text-[11.5px]">
              <thead>
                <tr>
                  {["时间", "工单", "岗位", "执行者", "状态", "耗时"].map((title) => (
                    <th
                      key={title}
                      className={`whitespace-nowrap border-b border-desk-line bg-desk-surface-3 px-3 py-2 text-left text-[11px] font-medium tracking-[.1em] text-[#6b7280] ${
                        title === "岗位" || title === "执行者" ? "max-[760px]:hidden" : ""
                      }`}
                    >
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((order) => (
                  <tr
                    key={order.id}
                    tabIndex={0}
                    onClick={() => onSelect(order.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelect(order.id);
                      }
                    }}
                    className={
                      order.id === selected?.id
                        ? "cursor-pointer bg-desk-teal-soft"
                        : "cursor-pointer hover:bg-[#f7f9fe]"
                    }
                  >
                    <td className="whitespace-nowrap border-b border-desk-line px-3 py-2 font-mono text-[11px] text-desk-muted">
                      {formatTime(order.at)}
                    </td>
                    <td className="border-b border-desk-line px-3 py-2">
                      <span className="block max-w-[360px] truncate font-medium">{order.title}</span>
                      {order.checkpoint ?? order.detail ? (
                        <span className="mt-0.5 block max-w-[360px] truncate text-[11px] text-desk-muted">
                          {oneLine(order.checkpoint ?? order.detail ?? "", 56)}
                        </span>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap border-b border-desk-line px-3 py-2 max-[760px]:hidden">
                      {order.role ?? "—"}
                    </td>
                    <td className="whitespace-nowrap border-b border-desk-line px-3 py-2 font-mono text-[11px] text-desk-muted max-[760px]:hidden">
                      {order.agent ?? "—"}
                    </td>
                    <td className="whitespace-nowrap border-b border-desk-line px-3 py-2">
                      <StatusBadge tone={order.tone} label={order.statusLabel} />
                    </td>
                    <td className="whitespace-nowrap border-b border-desk-line px-3 py-2 font-mono text-[11px] text-desk-muted">
                      {orderDuration(order)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <aside className="border-l border-desk-line bg-desk-surface-2 p-4 max-[1180px]:border-l-0 max-[1180px]:border-t">
          {selected ? (
            <>
              <p className="mb-2 text-[11px] tracking-[.16em] text-[#6b7280]">
                {selected.source === "steward"
                  ? "结果摘要"
                  : selected.source === "dispatch"
                    ? "工单详情"
                    : "任务详情"}
              </p>
              <h3 className="text-[15px] font-semibold leading-[1.4]">{selected.title}</h3>
              <dl className="my-3 grid grid-cols-[54px_1fr] gap-x-2 gap-y-1 text-[11px] text-desk-muted">
                <dt className="text-[#6b7280]">岗位</dt>
                <dd className="text-desk-ink-2">
                  {selected.role ?? "未标注"}
                  {selected.agent ? ` · ${selected.agent}` : ""}
                </dd>
                <dt className="text-[#6b7280]">耗时</dt>
                <dd className="text-desk-ink-2">{orderDuration(selected)}</dd>
                <dt className="text-[#6b7280]">来源</dt>
                <dd className="text-desk-ink-2">
                  {selected.source === "steward"
                    ? "管家派活"
                    : selected.source === "dispatch"
                      ? "Kotana 派活"
                      : "Kotana 任务"}
                </dd>
                <dt className="text-[#6b7280]">时间</dt>
                <dd className="font-mono text-desk-ink-2">{formatTime(selected.at)}</dd>
              </dl>
              {selected.error ? (
                <div className="mb-3">
                  <ActionableErrorCard
                    error={selected.error}
                    onAction={(action) => onErrorAction?.(action)}
                    busy={busyAction !== null}
                  />
                </div>
              ) : null}
              {actionError ? (
                <NoticeBanner tone="error">操作没成功：{actionError}</NoticeBanner>
              ) : null}
              <div className="border-y border-desk-line py-3 text-[11.5px] leading-[1.75] text-desk-ink-2">
                {detailLoading ? (
                  <p className="text-desk-muted">正在读取这单的完整详情…</p>
                ) : selectedDetailError ? (
                  <p className="text-desk-red">
                    完整详情读取失败：{selectedDetailError}。可以点右上角刷新重试。
                  </p>
                ) : selected.reportText ? (
                  <p className="whitespace-pre-wrap">{selected.reportText}</p>
                ) : selected.speech ? (
                  <p>{selected.speech}</p>
                ) : selected.checkpoint ? (
                  <p>{selected.checkpoint}</p>
                ) : selected.detail ? (
                  <p>{selected.detail}</p>
                ) : (
                  <p>这单还没有结果；执行者完成后会显示在这里。</p>
                )}
              </div>

              {selected.fallbackReason ? (
                <p className="mt-2 rounded border border-desk-amber/30 bg-desk-amber-soft px-2 py-1.5 text-[11px] leading-[1.6] text-desk-amber">
                  改用备用执行者：{selected.fallbackReason}
                </p>
              ) : null}

              {selected.steps.length > 0 ? (
                <div className="mt-3">
                  <p className="mb-1 text-[11px] tracking-[.16em] text-[#6b7280]">
                    中间步骤
                  </p>
                  <ol className="flex flex-col gap-1.5">
                    {selected.steps.map((step, index) => (
                      <li
                        key={`${step.at}-${index}`}
                        className="rounded border border-desk-line bg-white px-2 py-1.5"
                      >
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="font-mono text-[10.5px] text-desk-muted">
                            {formatTime(step.at)}
                          </span>
                          <span className="text-[11.5px] text-desk-ink-2">
                            {step.title}
                          </span>
                          {step.durationMs !== undefined ? (
                            <span className="font-mono text-[10.5px] text-desk-muted">
                              {formatDuration(step.durationMs)}
                            </span>
                          ) : null}
                        </div>
                        {step.detail ? (
                          <p className="mt-0.5 break-words text-[11px] leading-[1.6] text-desk-muted">
                            {step.detail}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}

              {selected.events.length > 0 ? (
                <div className="mt-3">
                  <p className="mb-1 text-[11px] tracking-[.16em] text-[#6b7280]">
                    状态时间线
                  </p>
                  <ol className="flex flex-col gap-1">
                    {selected.events.map((event, index) => (
                      <li
                        key={`${event.at}-${index}`}
                        className="flex items-baseline gap-2 text-[11px] text-desk-muted"
                      >
                        <span className="font-mono text-[10.5px]">
                          {formatTime(event.at)}
                        </span>
                        <span className="text-desk-ink-2">
                          {dispatchStatusLabel(event.status)}
                        </span>
                        {event.message ? (
                          <span className="truncate">{oneLine(event.message, 40)}</span>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}

              {selected.artifacts.length > 0 ? (
                <div className="mt-3">
                  <p className="mb-1 text-[11px] tracking-[.16em] text-[#6b7280]">
                    产物
                  </p>
                  <ul className="flex flex-col gap-1">
                    {selected.artifacts.map((artifact) => (
                      <li
                        key={artifact.path}
                        className="break-all font-mono text-[10.5px] text-desk-ink-2"
                      >
                        {artifact.path}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {selected.dispatchId !== null &&
              ((canCancel(selected) && onCancel !== undefined) ||
                (canRetry(selected) && onRetry !== undefined)) ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {canCancel(selected) && onCancel !== undefined ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runOperation("cancel", selected.dispatchId ?? "", onCancel)
                      }
                      className="rounded border border-desk-line-2 bg-white px-2 py-1 text-[11px] text-desk-ink-2 transition-colors hover:border-desk-red hover:text-desk-red disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {busyAction === "cancel" ? "取消中…" : "取消派活"}
                    </button>
                  ) : null}
                  {canRetry(selected) && onRetry !== undefined ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runOperation("retry", selected.dispatchId ?? "", onRetry)
                      }
                      className="rounded border border-desk-line-2 bg-white px-2 py-1 text-[11px] text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {busyAction === "retry" ? "重试中…" : "重试"}
                    </button>
                  ) : null}
                </div>
              ) : null}

              <p className="mt-3 text-[11px] leading-[1.6] text-[#6b7280]">
                点左边任意一行看详情。取消只停下正在跑的这单，重试会新建一单、原记录保留。
              </p>
            </>
          ) : (
            <EmptyState title="没有可查看的工单" hint="换个筛选，或者先在对话里派一单。" />
          )}
        </aside>
      </div>
    </section>
  );
}

/** 按状态筛选。 */
function filterOrders(
  orders: readonly DeskOrder[],
  filter: OrderFilter,
): readonly DeskOrder[] {
  if (filter === "all") return orders;
  const tone = filter === "active" ? "running" : filter;
  return orders.filter((order) => order.tone === tone);
}

/** 只有非终态的派活可以取消。 */
function canCancel(order: DeskOrder): boolean {
  return (
    order.status !== null &&
    order.status !== "completed" &&
    order.status !== "failed" &&
    order.status !== "timed-out" &&
    order.status !== "cancelled" &&
    order.status !== "cancellation-requested"
  );
}

/** 只有失败、超时或已取消的派活可以重试。 */
function canRetry(order: DeskOrder): boolean {
  return (
    order.status === "failed" ||
    order.status === "timed-out" ||
    order.status === "cancelled"
  );
}
