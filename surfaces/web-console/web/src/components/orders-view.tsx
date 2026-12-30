import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  FileText,
  Folder,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import {
  EmptyState,
  NoticeBanner,
  Segmented,
  StatusBadge,
  StatusChip,
} from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import { ActionableErrorCard } from "@/components/actionable-error-card";
import { STEP_KIND_BADGES } from "@/lib/chat-timeline";
import { formatDuration, formatTime, oneLine } from "@/lib/format";
import type { DeskOrder, DayStats, OrderFilter } from "@/lib/orders";
import {
  canCancelOrder,
  canRetryOrder,
  dispatchStatusLabel,
  filterOrders,
  mergeDispatchOrder,
  orderDuration,
  resolveSelectedOrder,
} from "@/lib/orders";
import type { DispatchRecord, ErrorAction } from "@/lib/types";

const FILTER_LABELS: readonly { readonly value: OrderFilter; readonly label: string }[] = [
  { value: "all", label: "全部" },
  { value: "active", label: "进行中" },
  { value: "approval", label: "等待审批" },
  { value: "done", label: "已完成" },
  { value: "failed", label: "失败" },
];

/** 工单视图：状态筛选 + 搜索表格 + 联动详情与二次确认操作。 */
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
  const [query, setQuery] = useState("");
  const [busyAction, setBusyAction] = useState<"cancel" | "retry" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmRetryId, setConfirmRetryId] = useState<string | null>(null);

  // 各状态计数基于全量工单，便于用户在筛选间快速跳转。
  const filterOptions = useMemo(() => {
    const counts: Record<OrderFilter, number> = {
      all: orders.length,
      active: 0,
      approval: 0,
      done: 0,
      failed: 0,
    };
    for (const order of orders) {
      if (order.tone === "running") counts.active += 1;
      else if (order.tone === "approval") counts.approval += 1;
      else if (order.tone === "done") counts.done += 1;
      else if (order.tone === "failed") counts.failed += 1;
    }
    return FILTER_LABELS.map((item) => ({
      ...item,
      count: counts[item.value],
    }));
  }, [orders]);

  const filtered = useMemo(
    () => filterOrders(orders, filter, query),
    [orders, filter, query],
  );

  // 详情区严格跟随当前筛选结果，避免左边已过滤而右边还停留在旧工单。
  const selectedBase = resolveSelectedOrder(filtered, selectedId);
  const detailMatchesSelection =
    selectedBase !== null && selectedBase.id === selectedId;
  const selected =
    selectedBase !== null && detailMatchesSelection && selectedDetail !== null
      ? mergeDispatchOrder(selectedBase, selectedDetail)
      : selectedBase;

  // 筛选或搜索变化导致选中项切换时，通知上层同步拉取该工单的完整详情。
  useEffect(() => {
    if (selectedBase !== null && selectedBase.id !== selectedId) {
      onSelect(selectedBase.id);
    }
  }, [selectedBase, selectedId, onSelect]);

  // 切换工单时重置未完成的重试确认和错误提示。
  useEffect(() => {
    setBusyAction(null);
    setActionError(null);
    setConfirmRetryId(null);
  }, [selected?.id]);

  async function runOperation(
    kind: "cancel" | "retry",
    dispatchId: string,
    operation: ((id: string) => void | Promise<void>) | undefined,
  ): Promise<void> {
    if (operation === undefined || busyAction !== null || !dispatchId) return;

    setBusyAction(kind);
    setActionError(null);
    try {
      await operation(dispatchId);
      if (kind === "retry") {
        setConfirmRetryId(null);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setActionError(message || "操作没成功，稍后再试。");
    } finally {
      setBusyAction(null);
    }
  }

  /** 统一拦截错误卡里的重试动作，走同一套二次确认流程。 */
  function handleDetailErrorAction(action: ErrorAction): void {
    if (action.kind === "retry-dispatch" && onRetry !== undefined) {
      setConfirmRetryId(action.dispatchId);
      setActionError(null);
      return;
    }
    onErrorAction?.(action);
  }

  const hasFilterOrQuery = filter !== "all" || query.trim() !== "";
  const effectiveDetailLoading = detailMatchesSelection && detailLoading;
  const effectiveDetailError = detailMatchesSelection ? selectedDetailError : null;

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        group="日常工作"
        title="工单"
        summary={
          orders.length === 0
            ? "还没有工单。去对话里说一声，或在 QQ 上发一句。"
            : `今天产生 ${stats.total} 单；先看等待审批和失败的，再看已完成。`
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
            <span>从 QQ、CLI 和主界面进来的活按时间倒序排列</span>
          </>
        }
      />

      {/* 筛选与搜索栏 */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <Segmented
            label="按状态筛选工单"
            options={filterOptions}
            value={filter}
            onChange={setFilter}
          />
          <span className="font-mono text-[11.5px] text-desk-muted">
            {filtered.length} 单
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
            aria-label="搜索工单"
            placeholder="搜标题、执行者或编号…"
            className="w-full rounded-xl border border-desk-line bg-desk-surface py-1.5 pl-8 pr-8 text-[12px] text-desk-ink outline-none transition placeholder:text-desk-muted focus:border-desk-teal"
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

      {/* 主体分栏：左侧工单列表 + 右侧工单详情 */}
      <div
        className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.45fr)_minmax(340px,0.95fr)] overflow-hidden rounded-2xl border border-desk-line bg-desk-surface max-[1180px]:grid-cols-1 max-[1180px]:overflow-visible"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <div className="min-h-0 overflow-auto max-[1180px]:max-h-[480px]">
          {filtered.length === 0 ? (
            <EmptyState
              title={orders.length === 0 ? "还没有工单" : "没有符合条件的工单"}
              hint={
                orders.length === 0
                  ? "在对话里直接说要做什么，或者从 QQ 发过来。这里会按时间展示进度和结果。"
                  : "换个状态筛选或清空搜索词试试。"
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
                    查看全部工单
                  </button>
                ) : undefined
              }
            />
          ) : (
            <table className="w-full border-collapse text-[12px]">
              <thead className="sticky top-0 z-10 bg-desk-surface-3">
                <tr>
                  {["时间", "工单", "执行者", "状态", "耗时"].map((title) => (
                    <th
                      key={title}
                      className={`whitespace-nowrap border-b border-desk-line px-3.5 py-2.5 text-left text-[11px] font-medium tracking-[.08em] text-desk-muted ${
                        title === "执行者" ? "max-[760px]:hidden" : ""
                      }`}
                    >
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((order) => {
                  const isSelected = order.id === selected?.id;
                  const subtitle = order.checkpoint ?? order.detail;

                  return (
                    <tr
                      key={order.id}
                      tabIndex={0}
                      aria-selected={isSelected}
                      onClick={() => onSelect(order.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onSelect(order.id);
                        }
                      }}
                      className={
                        isSelected
                          ? "cursor-pointer bg-desk-teal-soft/75 transition-colors"
                          : "cursor-pointer transition-colors hover:bg-desk-surface-2"
                      }
                    >
                      <td
                        className={`whitespace-nowrap border-b border-desk-line px-3.5 py-2.5 font-mono text-[11.5px] text-desk-muted ${
                          isSelected ? "border-l-2 border-l-desk-teal" : "border-l-2 border-l-transparent"
                        }`}
                      >
                        {formatTime(order.at)}
                      </td>
                      <td className="border-b border-desk-line px-3.5 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="block max-w-[340px] truncate font-medium text-desk-ink">
                            {order.title}
                          </span>
                          {order.retryOf ? (
                            <span className="shrink-0 rounded-md bg-desk-surface-2 px-1.5 py-px text-[10.5px] text-desk-muted">
                              重试
                            </span>
                          ) : null}
                        </div>
                        {subtitle ? (
                          <span className="mt-0.5 block max-w-[360px] truncate text-[11.5px] text-desk-muted">
                            {oneLine(subtitle, 60)}
                          </span>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap border-b border-desk-line px-3.5 py-2.5 max-[760px]:hidden">
                        <div className="flex flex-col">
                          <span className="font-mono text-[11.5px] text-desk-ink-2">
                            {order.agent ?? "—"}
                          </span>
                          {order.capabilityLabel ?? order.role ? (
                            <span className="text-[10.5px] text-desk-muted">
                              {order.capabilityLabel ?? order.role}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="whitespace-nowrap border-b border-desk-line px-3.5 py-2.5">
                        <StatusBadge tone={order.tone} label={order.statusLabel} />
                      </td>
                      <td className="whitespace-nowrap border-b border-desk-line px-3.5 py-2.5 font-mono text-[11.5px] text-desk-muted">
                        {orderDuration(order)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <aside className="flex min-h-0 flex-col overflow-auto border-l border-desk-line bg-desk-surface-2 p-4 max-[1180px]:border-l-0 max-[1180px]:border-t">
          {selected ? (
            <>
              {/* 顶部摘要与状态 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-md border border-desk-line bg-desk-surface px-2 py-0.5 text-[11px] font-medium text-desk-muted">
                    {sourceLabel(selected.source)}
                  </span>
                  {selected.capabilityLabel ? (
                    <span className="rounded-md bg-desk-teal-soft px-2 py-0.5 text-[11px] font-medium text-desk-teal">
                      {selected.capabilityLabel}
                    </span>
                  ) : null}
                  {selected.retryOf ? (
                    <span className="rounded-md border border-desk-line bg-desk-surface px-2 py-0.5 font-mono text-[10.5px] text-desk-muted">
                      重试自 {selected.retryOf}
                    </span>
                  ) : null}
                </div>
                <StatusBadge tone={selected.tone} label={selected.statusLabel} />
              </div>

              <h3 className="mt-2.5 text-[15px] font-semibold leading-[1.45] text-desk-ink">
                {selected.title}
              </h3>

              {/* 元信息网格 */}
              <dl className="my-3 grid grid-cols-2 gap-2 rounded-xl border border-desk-line bg-desk-surface p-3 text-[11.5px]">
                <div>
                  <dt className="text-[10.5px] text-desk-muted">执行者</dt>
                  <dd className="mt-0.5 truncate font-mono text-desk-ink">
                    {selected.agent ?? "未指定"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10.5px] text-desk-muted">耗时</dt>
                  <dd className="mt-0.5 font-mono text-desk-ink">
                    {orderDuration(selected)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10.5px] text-desk-muted">岗位 / 分类</dt>
                  <dd className="mt-0.5 truncate text-desk-ink-2">
                    {selected.role ?? selected.capabilityLabel ?? "未标注"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10.5px] text-desk-muted">时间</dt>
                  <dd className="mt-0.5 font-mono text-desk-ink-2">
                    {formatTime(selected.at)}
                  </dd>
                </div>
                {selected.dispatchId ? (
                  <div className="col-span-2 border-t border-desk-line pt-2">
                    <dt className="text-[10.5px] text-desk-muted">工单编号</dt>
                    <dd className="mt-0.5 break-all font-mono text-[11px] text-desk-muted">
                      {selected.dispatchId}
                    </dd>
                  </div>
                ) : null}
              </dl>

              {selected.error ? (
                <div className="mb-3">
                  <ActionableErrorCard
                    error={selected.error}
                    onAction={handleDetailErrorAction}
                    busy={busyAction !== null}
                  />
                </div>
              ) : null}

              {actionError ? (
                <NoticeBanner tone="error">操作没成功：{actionError}</NoticeBanner>
              ) : null}

              {/* 重试二次确认条 */}
              {confirmRetryId !== null && onRetry !== undefined ? (
                <div
                  role="alertdialog"
                  aria-label="确认重试工单"
                  className="mb-3 rounded-xl border border-desk-amber/40 bg-desk-amber-soft p-3 text-[12px] text-desk-ink"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0 text-desk-amber"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-desk-amber">确认重新派活这一单？</p>
                      <p className="mt-1 text-[11.5px] leading-5 text-desk-ink-2">
                        重试会按原内容新建一条工单并保留原记录；若任务涉及修改文件、运行命令或操作界面，请先确认不会重复产生副作用。
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void runOperation("retry", confirmRetryId, onRetry)
                          }
                          className="rounded-lg bg-desk-teal px-3 py-1 text-[11.5px] font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {busyAction === "retry" ? "重试中…" : "确认重试"}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => setConfirmRetryId(null)}
                          className="rounded-lg border border-desk-line-2 bg-desk-surface px-3 py-1 text-[11.5px] font-medium text-desk-ink-2 transition hover:text-desk-ink disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* 执行结果 / 详情正文 */}
              <div className="rounded-xl border border-desk-line bg-desk-surface p-3.5 text-[12.5px] leading-[1.7] text-desk-ink-2">
                {effectiveDetailLoading ? (
                  <p className="text-desk-muted">正在读取这单的完整详情…</p>
                ) : effectiveDetailError ? (
                  <p className="text-desk-red">
                    完整详情读取失败：{effectiveDetailError}。可以点左侧刷新重试。
                  </p>
                ) : selected.reportText ? (
                  <p className="max-h-72 overflow-y-auto whitespace-pre-wrap text-desk-ink">
                    {selected.reportText}
                  </p>
                ) : selected.speech ? (
                  <p className="whitespace-pre-wrap text-desk-ink">{selected.speech}</p>
                ) : selected.checkpoint ? (
                  <p className="whitespace-pre-wrap">{selected.checkpoint}</p>
                ) : selected.detail ? (
                  <p className="whitespace-pre-wrap">{selected.detail}</p>
                ) : (
                  <p className="text-desk-muted">
                    这单还没有结果；执行者完成后会显示在这里。
                  </p>
                )}
              </div>

              {selected.fallbackReason ? (
                <p className="mt-2.5 rounded-xl border border-desk-amber/30 bg-desk-amber-soft px-3 py-2 text-[11.5px] leading-[1.6] text-desk-amber">
                  已改用备选执行者：{selected.fallbackReason}
                </p>
              ) : null}

              {selected.steps.length > 0 ? (
                <div className="mt-4">
                  <p className="mb-1.5 text-[11px] font-medium tracking-[.12em] text-desk-muted">
                    中间步骤（{selected.steps.length}）
                  </p>
                  <ol className="flex flex-col gap-1.5">
                    {selected.steps.map((step, index) => {
                      const kindBadge = STEP_KIND_BADGES[step.kind];
                      return (
                        <li
                          key={`${step.at}-${index}`}
                          className="rounded-xl border border-desk-line bg-desk-surface px-3 py-2"
                        >
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-mono text-[10.5px] text-desk-muted">
                              {formatTime(step.at)}
                            </span>
                            {kindBadge ? (
                              <span className="rounded-md bg-desk-surface-2 px-1.5 py-px text-[10.5px] text-desk-muted">
                                {kindBadge}
                              </span>
                            ) : null}
                            <span className="text-[12px] font-medium text-desk-ink">
                              {step.title}
                            </span>
                            {step.durationMs !== undefined ? (
                              <span className="ml-auto font-mono text-[10.5px] text-desk-muted">
                                {formatDuration(step.durationMs)}
                              </span>
                            ) : null}
                          </div>
                          {step.detail ? (
                            <p className="mt-1 break-words text-[11.5px] leading-[1.6] text-desk-muted">
                              {step.detail}
                            </p>
                          ) : null}
                        </li>
                      );
                    })}
                  </ol>
                </div>
              ) : null}

              {selected.events.length > 0 ? (
                <div className="mt-4">
                  <p className="mb-1.5 text-[11px] font-medium tracking-[.12em] text-desk-muted">
                    状态时间线
                  </p>
                  <ol className="relative space-y-1.5 border-l border-desk-line pl-3">
                    {selected.events.map((event, index) => (
                      <li
                        key={`${event.at}-${index}`}
                        className="relative flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11.5px] text-desk-muted"
                      >
                        <i
                          aria-hidden="true"
                          className="absolute -left-[15.5px] top-1.5 size-1.5 rounded-full bg-desk-line-2"
                        />
                        <span className="font-mono text-[10.5px]">
                          {formatTime(event.at)}
                        </span>
                        <span className="font-medium text-desk-ink-2">
                          {dispatchStatusLabel(event.status)}
                        </span>
                        {event.message ? (
                          <span className="truncate">{oneLine(event.message, 48)}</span>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}

              {selected.artifacts.length > 0 ? (
                <div className="mt-4">
                  <p className="mb-1.5 text-[11px] font-medium tracking-[.12em] text-desk-muted">
                    产物（{selected.artifacts.length}）
                  </p>
                  <ul className="flex flex-col gap-1.5">
                    {selected.artifacts.map((artifact) => (
                      <li
                        key={`${artifact.kind}-${artifact.path}`}
                        className="flex items-start gap-2 rounded-xl border border-desk-line bg-desk-surface px-2.5 py-2 text-[11.5px]"
                      >
                        {artifact.kind === "directory" ? (
                          <Folder
                            className="mt-0.5 size-3.5 shrink-0 text-desk-muted"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileText
                            className="mt-0.5 size-3.5 shrink-0 text-desk-muted"
                            aria-hidden="true"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          {artifact.label ? (
                            <p className="truncate font-medium text-desk-ink">
                              {artifact.label}
                            </p>
                          ) : null}
                          <p className="break-all font-mono text-[10.5px] text-desk-muted">
                            {artifact.path}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {/* 底部操作区 */}
              {selected.dispatchId !== null &&
              ((canCancelOrder(selected) && onCancel !== undefined) ||
                (canRetryOrder(selected) && onRetry !== undefined)) ? (
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-desk-line pt-3">
                  {canCancelOrder(selected) && onCancel !== undefined ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runOperation("cancel", selected.dispatchId ?? "", onCancel)
                      }
                      className="rounded-xl border border-desk-line-2 bg-desk-surface px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-red hover:text-desk-red disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {busyAction === "cancel" ? "取消中…" : "取消派活"}
                    </button>
                  ) : null}
                  {canRetryOrder(selected) && onRetry !== undefined ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => {
                        setActionError(null);
                        setConfirmRetryId(selected.dispatchId);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                      <span>{busyAction === "retry" ? "重试中…" : "重试"}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}

              <p className="mt-3 text-[11px] leading-[1.6] text-desk-muted">
                点左侧任意一行切换详情。取消只停下正在跑的这单，重试会新建一单并保留原记录。
              </p>
            </>
          ) : (
            <EmptyState
              title="没有可查看的工单"
              hint="换个筛选条件，或者先在对话里派一单。"
            />
          )}
        </aside>
      </div>
    </section>
  );
}

/** 来源展示文案。 */
function sourceLabel(source: DeskOrder["source"]): string {
  if (source === "steward") return "管家派活";
  if (source === "dispatch") return "Kotana 派活";
  return "Kotana 任务";
}
