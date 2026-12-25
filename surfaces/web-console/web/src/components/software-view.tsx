import { useMemo, useState } from "react";
import { RefreshCw, Search, X } from "lucide-react";
import type { SoftwareScanItem, SoftwareScanResult } from "../lib/types";
import {
  EmptyState,
  Segmented,
  StateView,
  StatusChip,
} from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import { formatTime } from "@/lib/format";
import {
  callableItems,
  filterSoftwareItems,
  isCallable,
  softwareMethod,
} from "@/lib/software";

type SoftwareFilter = "all" | "callable" | "uncallable";

/** 软件视图：可调用与不可调用的完整清单。 */
export function SoftwareView({
  software,
  scanning,
  onScan,
}: {
  software: SoftwareScanResult | null;
  scanning: boolean;
  onScan: () => void;
}) {
  const [filter, setFilter] = useState<SoftwareFilter>("all");
  const [query, setQuery] = useState("");

  const callable = useMemo(
    () => (software ? callableItems(software) : []),
    [software],
  );
  const uncallable = useMemo(
    () =>
      software
        ? software.items.filter((item) => !callable.includes(item))
        : [],
    [software, callable],
  );

  const filteredCallable = useMemo(
    () => filterSoftwareItems(callable, query),
    [callable, query],
  );
  const filteredUncallable = useMemo(
    () => filterSoftwareItems(uncallable, query),
    [uncallable, query],
  );

  const filterOptions = useMemo(
    () => [
      { value: "all" as const, label: "全部", count: software?.items.length ?? 0 },
      { value: "callable" as const, label: "可调用", count: callable.length },
      { value: "uncallable" as const, label: "不可调用", count: uncallable.length },
    ],
    [software, callable.length, uncallable.length],
  );

  const showCallable = filter === "all" || filter === "callable";
  const showUncallable = filter === "all" || filter === "uncallable";
  const totalShown =
    (showCallable ? filteredCallable.length : 0) +
    (showUncallable ? filteredUncallable.length : 0);

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        group="运行"
        title="软件"
        summary="本机可调用的软件与调用方式；不可调用的只给替代方案，不自动安装。"
        status={
          <>
            <StatusChip tone={callable.length > 0 ? "ok" : "neutral"}>
              可调用 {software ? callable.length : "—"}
            </StatusChip>
            <StatusChip tone="neutral">
              不可调用 {software ? uncallable.length : "—"}
            </StatusChip>
            {software ? (
              <StatusChip tone="neutral">
                扫描 {formatTime(software.scannedAt)}
              </StatusChip>
            ) : (
              <StatusChip tone={scanning ? "live" : "warn"}>
                {scanning ? "正在扫描" : "未扫描"}
              </StatusChip>
            )}
          </>
        }
        actions={
          <button
            type="button"
            onClick={onScan}
            disabled={scanning}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-teal bg-desk-teal-soft px-3 text-[12px] font-semibold text-desk-teal transition-colors hover:bg-desk-teal hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw
              className={`size-3.5 ${scanning ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            {scanning ? "扫描中…" : "重新扫描"}
          </button>
        }
        meta={
          software ? (
            <>
              <span>{software.items.length} 个条目</span>
              {software.drives && software.drives.length > 0 ? (
                <span>盘符 {software.drives.join(", ")}</span>
              ) : null}
              <span>扫描只读，不修改系统</span>
            </>
          ) : (
            <span>扫描只读 PATH、注册表与已知安装目录</span>
          )
        }
      />

      {!software ? (
        <div
          className="flex flex-1 items-center justify-center rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          {scanning ? (
            <StateView
              kind="loading"
              title="正在扫描本机软件…"
              hint="扫描只读取 PATH、注册表与已知安装目录，不安装也不修改任何软件。"
            />
          ) : (
            <EmptyState
              title="还没有软件扫描结果"
              hint="扫描只读取 PATH、注册表与已知安装目录，不安装也不修改任何软件；点「扫描本机软件」开始。"
              action={
                <button
                  type="button"
                  onClick={onScan}
                  className="rounded-xl bg-desk-teal px-3.5 py-1.5 text-[12px] font-semibold text-white transition hover:opacity-90"
                >
                  扫描本机软件
                </button>
              }
            />
          )}
        </div>
      ) : (
        <>
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <Segmented
                label="按可用性筛选软件"
                options={filterOptions}
                value={filter}
                onChange={setFilter}
              />
              <span className="font-mono text-[11.5px] text-desk-muted">
                显示 {totalShown} 项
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
                aria-label="搜索软件"
                placeholder="搜软件名、功能或调用方式…"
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
            {totalShown === 0 ? (
              <EmptyState
                title="没有符合条件的软件"
                hint="换个关键词，或者切回「全部」查看完整清单。"
                action={
                  <button
                    type="button"
                    onClick={() => {
                      setFilter("all");
                      setQuery("");
                    }}
                    className="rounded-xl border border-desk-line-2 bg-desk-surface px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal"
                  >
                    查看全部软件
                  </button>
                }
              />
            ) : (
              <>
                {showCallable ? (
                  <>
                    <GroupTitle label="可调用" count={filteredCallable.length} />
                    {filteredCallable.length === 0 ? (
                      <p className="border-b border-desk-line px-4 py-4 text-[12px] text-desk-muted">
                        {query.trim()
                          ? "没有匹配的可调用软件。"
                          : "没有检测到可调用的软件；可确认 PATH，或查看下方替代方案。"}
                      </p>
                    ) : (
                      <SoftwareTable items={filteredCallable} mode="callable" />
                    )}
                  </>
                ) : null}

                {showUncallable ? (
                  <>
                    <GroupTitle label="不可调用" count={filteredUncallable.length} />
                    {filteredUncallable.length === 0 ? (
                      <p className="px-4 py-4 text-[12px] text-desk-muted">
                        {query.trim()
                          ? "没有匹配的不可调用软件。"
                          : "没有检测到不可调用的软件。"}
                      </p>
                    ) : (
                      <SoftwareTable items={filteredUncallable} mode="uncallable" />
                    )}
                  </>
                ) : null}
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** 分组标题。 */
function GroupTitle({ label, count }: { label: string; count: number }) {
  return (
    <div className="flex items-center gap-2 border-b border-desk-line bg-desk-surface-3 px-4 py-2 text-[11.5px] font-medium tracking-[.06em] text-desk-muted">
      <span>{label}</span>
      <span className="font-mono text-[11px]">{count}</span>
    </div>
  );
}

/** 软件表格。 */
function SoftwareTable({
  items,
  mode,
}: {
  items: readonly SoftwareScanItem[];
  mode: "callable" | "uncallable";
}) {
  const lastColumn = mode === "callable" ? "调用方式" : "替代方案";

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[12px]">
        <thead>
          <tr>
            {["名称", "类型", "版本", "能做什么", lastColumn, "状态"].map((title) => (
              <th
                key={title}
                className={`whitespace-nowrap border-b border-desk-line bg-desk-surface-3 px-3.5 py-2.5 text-left text-[11px] font-medium tracking-[.08em] text-desk-muted ${
                  title === "能做什么" ? "max-[760px]:hidden" : ""
                }`}
              >
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const state = softwareState(item);
            return (
              <tr key={item.id} className="transition-colors hover:bg-desk-surface-2">
                <td className="border-b border-desk-line px-3.5 py-2.5">
                  <b className="font-semibold text-desk-ink">{item.name}</b>
                  {item.publisher ? (
                    <span className="mt-0.5 block max-w-[220px] truncate text-[11px] text-desk-muted">
                      {item.publisher}
                    </span>
                  ) : null}
                </td>
                <td className="whitespace-nowrap border-b border-desk-line px-3.5 py-2.5 text-desk-ink-2">
                  {kindLabel(item.kind)}
                </td>
                <td className="whitespace-nowrap border-b border-desk-line px-3.5 py-2.5 font-mono text-[11px] text-desk-muted">
                  {item.version ?? "—"}
                </td>
                <td className="border-b border-desk-line px-3.5 py-2.5 text-desk-ink-2 max-[760px]:hidden">
                  <span className="block max-w-[360px]">
                    {item.capabilities.length > 0
                      ? item.capabilities.join("；")
                      : "未收录"}
                  </span>
                </td>
                <td className="border-b border-desk-line px-3.5 py-2.5">
                  <span className="block max-w-[280px] truncate font-mono text-[11px] text-desk-muted">
                    {mode === "callable"
                      ? softwareMethod(item)
                      : item.alternatives.join("；") || "未收录"}
                  </span>
                </td>
                <td className="whitespace-nowrap border-b border-desk-line px-3.5 py-2.5">
                  <span
                    className={
                      state.tone === "ok"
                        ? "inline-flex items-center gap-1.5 rounded-md bg-desk-teal-soft px-2 py-0.5 text-[11px] font-medium text-desk-teal"
                        : state.tone === "failed"
                          ? "inline-flex items-center gap-1.5 rounded-md bg-desk-red-soft px-2 py-0.5 text-[11px] font-medium text-desk-red"
                          : "inline-flex items-center gap-1.5 rounded-md bg-desk-surface-2 px-2 py-0.5 text-[11px] text-desk-muted"
                    }
                  >
                    <i
                      aria-hidden="true"
                      className={
                        state.tone === "ok"
                          ? "size-1.5 rounded-full bg-desk-teal"
                          : state.tone === "failed"
                            ? "size-1.5 rounded-full bg-desk-red"
                            : "size-1.5 rounded-full bg-desk-line-2"
                      }
                    />
                    {state.label}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 状态判定：可调用 / 连接失败 / 不可调用。 */
function softwareState(item: SoftwareScanItem): {
  readonly label: string;
  readonly tone: "ok" | "failed" | "off";
} {
  if (isCallable(item)) return { label: "可调用", tone: "ok" };
  if (item.connection?.status === "failed") {
    return { label: "连接失败", tone: "failed" };
  }
  return { label: "不可调用", tone: "off" };
}

function kindLabel(kind: SoftwareScanItem["kind"]): string {
  if (kind === "cli") return "CLI";
  if (kind === "app") return "GUI";
  return "程序";
}
