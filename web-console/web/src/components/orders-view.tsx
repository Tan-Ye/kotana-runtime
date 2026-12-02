import { useMemo, useState } from "react";
import { EmptyState, Segmented, StatusBadge } from "@/components/desk-ui";
import { formatTime, oneLine } from "@/lib/format";
import type { DeskOrder, DayStats } from "@/lib/orders";
import { orderDuration } from "@/lib/orders";

type OrderFilter = "all" | "active" | "approval" | "done" | "failed";

const FILTERS: readonly { readonly value: OrderFilter; readonly label: string }[] = [
  { value: "all", label: "全部" },
  { value: "active", label: "在办" },
  { value: "approval", label: "待批" },
  { value: "done", label: "已验收" },
  { value: "failed", label: "失败" },
];

/** 工单视图：完整表格 + 验收摘录。 */
export function OrdersView({
  orders,
  stats,
  selectedId,
  onSelect,
}: {
  orders: readonly DeskOrder[];
  stats: DayStats;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const [filter, setFilter] = useState<OrderFilter>("all");
  const filtered = useMemo(() => filterOrders(orders, filter), [orders, filter]);
  const selected =
    orders.find((order) => order.id === selectedId) ?? filtered[0] ?? null;

  return (
    <section className="flex min-h-full flex-col">
      <div className="mb-3.5 flex items-end justify-between gap-5 max-[760px]:flex-col max-[760px]:items-start max-[760px]:gap-1.5">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-.02em]">工单</h1>
          <p className="mt-1 text-[11.5px] text-desk-muted">
            从 QQ 与 CLI 进来的活，按落单时间排列；点一行查看验收摘录。
          </p>
        </div>
        <div className="whitespace-nowrap text-right font-mono text-[11px] leading-[1.7] text-desk-muted max-[760px]:text-left">
          {stats.total} 单 · {stats.doneToday} 已验收 · {stats.active} 在办
          <br />
          失败 {stats.failedToday} · 待批 {stats.approval}
        </div>
      </div>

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
                  ? "在 CLI 里用 /task 派活，或等 QQ 任务进入；桌面端只负责展示。"
                  : "换一个状态筛选看看。"
              }
            />
          ) : (
            <table className="w-full border-collapse text-[11.5px]">
              <thead>
                <tr>
                  {["时间", "工单", "岗位", "执行者", "状态", "耗时"].map((title) => (
                    <th
                      key={title}
                      className={`whitespace-nowrap border-b border-desk-line bg-desk-surface-3 px-3 py-2 text-left text-[11px] font-medium tracking-[.1em] text-[#8b9792] ${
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
                        : "cursor-pointer hover:bg-[#f8faf9]"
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
              <p className="mb-2 text-[11px] tracking-[.16em] text-[#8b9792]">
                {selected.source === "steward" ? "验收摘录" : "任务详情"}
              </p>
              <h3 className="text-[15px] font-semibold leading-[1.4]">{selected.title}</h3>
              <dl className="my-3 grid grid-cols-[54px_1fr] gap-x-2 gap-y-1 text-[11px] text-desk-muted">
                <dt className="text-[#8b9792]">岗位</dt>
                <dd className="text-desk-ink-2">
                  {selected.role ?? "未标注"}
                  {selected.agent ? ` · ${selected.agent}` : ""}
                </dd>
                <dt className="text-[#8b9792]">耗时</dt>
                <dd className="text-desk-ink-2">{orderDuration(selected)}</dd>
                <dt className="text-[#8b9792]">来源</dt>
                <dd className="text-desk-ink-2">
                  {selected.source === "steward" ? "管家派发" : "Runtime 任务"}
                </dd>
                <dt className="text-[#8b9792]">时间</dt>
                <dd className="font-mono text-desk-ink-2">{formatTime(selected.at)}</dd>
              </dl>
              <div className="border-y border-desk-line py-3 text-[11.5px] leading-[1.75] text-desk-ink-2">
                {selected.reportText ? (
                  <p className="whitespace-pre-wrap">{selected.reportText}</p>
                ) : selected.speech ? (
                  <p>{selected.speech}</p>
                ) : selected.checkpoint ? (
                  <p>{selected.checkpoint}</p>
                ) : selected.detail ? (
                  <p>{selected.detail}</p>
                ) : (
                  <p>这一单还没有回传内容。</p>
                )}
              </div>
              <p className="mt-3 text-[11px] leading-[1.6] text-[#8b9792]">
                点左侧任意一行，查看那一单的验收摘录。桌面端只读，不提供重派或改状态。
              </p>
            </>
          ) : (
            <EmptyState title="没有可查看的工单" hint="换一个筛选，或先在 CLI 里派一单。" />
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
