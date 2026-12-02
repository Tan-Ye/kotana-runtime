import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import type { Memory, MemoryStatus, MemoryType } from "../lib/types";
import { EmptyState, Segmented } from "@/components/desk-ui";
import {
  formatDateTime,
  formatShortDateTime,
} from "@/lib/format";

const TYPE_META: Record<
  MemoryType,
  { readonly label: string; readonly className: string }
> = {
  fact: { label: "事实", className: "bg-desk-teal-soft text-desk-teal" },
  preference: { label: "偏好", className: "bg-desk-amber-soft text-desk-amber" },
  instruction: { label: "指示", className: "bg-desk-red-soft text-desk-red" },
  event: { label: "事件", className: "bg-[#e8eef7] text-[#4d6380]" },
  note: { label: "笔记", className: "bg-[#eef2f0] text-desk-muted" },
};

const STATUS_OPTIONS: readonly {
  readonly value: MemoryStatus | "all";
  readonly label: string;
}[] = [
  { value: "all", label: "全部" },
  { value: "active", label: "生效" },
  { value: "archived", label: "已归档" },
];

/** 记忆视图：列出长期记忆，支持本地文本搜索与分类/状态筛选。 */
export function MemoryView({
  memories,
  onSearch,
}: {
  memories: readonly Memory[];
  onSearch: (query: string) => Promise<readonly Memory[]>;
}) {
  const [queryInput, setQueryInput] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [results, setResults] = useState<readonly Memory[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<MemoryType | "all">("all");
  const [statusFilter, setStatusFilter] = useState<MemoryStatus | "all">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const activeCount = memories.filter((memory) => memory.status === "active").length;
  const archivedCount = memories.length - activeCount;

  const base = results ?? memories;
  const filtered = useMemo(
    () =>
      base.filter(
        (memory) =>
          (typeFilter === "all" || memory.type === typeFilter) &&
          (statusFilter === "all" || memory.status === statusFilter),
      ),
    [base, typeFilter, statusFilter],
  );

  const selected =
    filtered.find((memory) => memory.id === selectedId) ?? filtered[0] ?? null;

  async function runSearch() {
    const query = queryInput.trim();
    if (!query) {
      clearSearch();
      return;
    }

    setSearching(true);
    setSearchError(null);
    try {
      const found = await onSearch(query);
      setResults(found);
      setActiveQuery(query);
      setSelectedId(null);
    } catch (error) {
      setSearchError(
        error instanceof Error ? error.message : "搜索记忆时发生了未知错误。",
      );
    } finally {
      setSearching(false);
    }
  }

  function clearSearch() {
    setQueryInput("");
    setActiveQuery("");
    setResults(null);
    setSearchError(null);
    setSelectedId(null);
  }

  return (
    <section className="flex h-full min-h-0 flex-col max-[1180px]:h-auto max-[1180px]:min-h-full">
      <div className="mb-3.5 flex items-end justify-between gap-5 max-[760px]:flex-col max-[760px]:items-start max-[760px]:gap-1.5">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-.02em]">记忆</h1>
          <p className="mt-1 text-[11.5px] text-desk-muted">
            长期记忆以本地文件为事实来源；桌面端只读，写入与归档请走 CLI 或对话。
          </p>
        </div>
        <div className="whitespace-nowrap text-right font-mono text-[11px] leading-[1.7] text-desk-muted max-[760px]:text-left">
          共 {memories.length} 条 · 生效 {activeCount} · 已归档 {archivedCount}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2.5">
        <form
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch();
          }}
        >
          <div className="relative min-w-[180px] max-w-[360px] flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#9aa5a0]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder="搜索记忆内容或标签…"
              aria-label="搜索记忆"
              className="h-8 w-full rounded border border-desk-line bg-white pl-7 pr-2 text-[11.5px] text-desk-ink placeholder:text-[#9aa5a0] focus:border-desk-teal focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="h-8 rounded border border-desk-teal px-2.5 text-[11px] font-semibold text-desk-teal transition-colors hover:bg-desk-teal hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {searching ? "搜索中…" : "搜索"}
          </button>
          {activeQuery ? (
            <button
              type="button"
              onClick={clearSearch}
              className="h-8 rounded border border-desk-line px-2.5 text-[11px] text-desk-muted hover:bg-desk-surface-2 hover:text-desk-ink"
            >
              清除
            </button>
          ) : null}
        </form>

        <select
          aria-label="按分类筛选记忆"
          value={typeFilter}
          onChange={(event) => setTypeFilter(event.target.value as MemoryType | "all")}
          className="h-8 rounded border border-desk-line bg-white px-2 text-[11px] text-desk-ink-2"
        >
          <option value="all">全部分类</option>
          {(Object.keys(TYPE_META) as MemoryType[]).map((type) => (
            <option key={type} value={type}>
              {TYPE_META[type].label}
            </option>
          ))}
        </select>

        <Segmented
          label="按状态筛选记忆"
          options={STATUS_OPTIONS}
          value={statusFilter}
          onChange={setStatusFilter}
        />
      </div>

      {searchError ? (
        <p className="mb-2 text-[11px] text-desk-red">搜索失败：{searchError}</p>
      ) : null}

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.4fr)_minmax(320px,.6fr)] overflow-hidden rounded-[10px] border border-desk-line bg-desk-surface shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)] max-[1180px]:grid-cols-1 max-[1180px]:overflow-visible">
        <div className="flex min-h-0 flex-col max-[1180px]:max-h-[520px]">
          <div className="flex h-8 flex-none items-center justify-between gap-3 border-b border-desk-line bg-desk-surface-3 px-3.5 text-[11px] text-desk-muted">
            <span className="truncate">
              {activeQuery ? `搜索「${activeQuery}」` : "全部记忆"} · {filtered.length} 条
            </span>
            {results !== null ? (
              <span className="whitespace-nowrap text-[10.5px] text-[#9aa5a0]">
                本地文本匹配
              </span>
            ) : null}
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {filtered.length === 0 ? (
              <EmptyState
                title={
                  results !== null
                    ? "没有找到匹配的记忆"
                    : memories.length === 0
                      ? "还没有长期记忆"
                      : "这个筛选下没有记忆"
                }
                hint={
                  results !== null
                    ? "换一个关键词，或在 CLI 里用 /memory 写入新的记忆。"
                    : memories.length === 0
                      ? "在 CLI 里用 /memory 写入，或在对话里让大肥鱼记住一件事。"
                      : "换一个分类或状态看看。"
                }
              />
            ) : (
              filtered.map((memory) => {
                const active = memory.id === selected?.id;
                return (
                  <button
                    key={memory.id}
                    type="button"
                    onClick={() => setSelectedId(memory.id)}
                    className={
                      active
                        ? "relative grid w-full grid-cols-[58px_minmax(0,1fr)_76px] items-start gap-3 border-b border-desk-line bg-desk-teal-soft px-3.5 py-2.5 text-left before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-desk-teal"
                        : "grid w-full grid-cols-[58px_minmax(0,1fr)_76px] items-start gap-3 border-b border-desk-line px-3.5 py-2.5 text-left transition-colors hover:bg-[#f8faf9]"
                    }
                  >
                    <span className="pt-px">
                      <TypeBadge type={memory.type} />
                    </span>
                    <span className="min-w-0">
                      <span
                        className={
                          memory.status === "archived"
                            ? "line-clamp-2 text-[12px] leading-[1.55] text-[#8b9792]"
                            : "line-clamp-2 text-[12px] leading-[1.55] text-desk-ink-2"
                        }
                      >
                        {memory.content}
                      </span>
                      {memory.tags && memory.tags.length > 0 ? (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {memory.tags.slice(0, 4).map((tag) => (
                            <span
                              key={tag}
                              className="rounded-[3px] border border-desk-line bg-desk-surface-2 px-1.5 py-px text-[10.5px] text-desk-muted"
                            >
                              {tag}
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </span>
                    <span className="pt-px text-right">
                      <span className="block whitespace-nowrap font-mono text-[10.5px] text-[#8b9792]">
                        {formatShortDateTime(memory.updatedAt)}
                      </span>
                      {memory.status === "archived" ? (
                        <span className="mt-0.5 block text-[10.5px] text-[#9aa5a0]">
                          已归档
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <aside className="min-h-0 overflow-auto border-l border-desk-line bg-desk-surface-2 p-4 max-[1180px]:border-l-0 max-[1180px]:border-t">
          {selected ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] tracking-[.16em] text-[#8b9792]">记忆详情</p>
                <TypeBadge type={selected.type} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-desk-muted">
                <span
                  className={
                    selected.status === "active"
                      ? "inline-flex items-center gap-1.5 rounded bg-desk-teal-soft px-1.5 py-px text-desk-teal"
                      : "inline-flex items-center gap-1.5 rounded bg-[#eef2f0] px-1.5 py-px text-desk-muted"
                  }
                >
                  <i
                    aria-hidden="true"
                    className={
                      selected.status === "active"
                        ? "size-1.5 rounded-full bg-desk-teal"
                        : "size-1.5 rounded-full bg-desk-line-2"
                    }
                  />
                  {selected.status === "active" ? "生效" : "已归档"}
                </span>
                <span className="break-all font-mono text-[10.5px] text-[#9aa5a0]">
                  {selected.id}
                </span>
              </div>

              <blockquote className="mt-3 whitespace-pre-wrap border-l-2 border-desk-teal bg-white px-3 py-2.5 text-[12px] leading-[1.8] text-desk-ink-2">
                {selected.content}
              </blockquote>

              {selected.tags && selected.tags.length > 0 ? (
                <div className="mt-3 flex flex-wrap gap-1">
                  {selected.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-[3px] border border-desk-line bg-white px-1.5 py-px text-[10.5px] text-desk-muted"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              ) : null}

              <dl className="mt-3.5 grid grid-cols-[62px_1fr] gap-x-2 gap-y-1.5 border-t border-desk-line pt-3 text-[11px]">
                <dt className="text-[#8b9792]">分类</dt>
                <dd className="text-desk-ink-2">{TYPE_META[selected.type].label}</dd>
                <dt className="text-[#8b9792]">状态</dt>
                <dd className="text-desk-ink-2">
                  {selected.status === "active" ? "生效" : "已归档"}
                </dd>
                <dt className="text-[#8b9792]">创建</dt>
                <dd className="font-mono text-desk-ink-2">
                  {formatDateTime(selected.createdAt)}
                </dd>
                <dt className="text-[#8b9792]">更新</dt>
                <dd className="font-mono text-desk-ink-2">
                  {formatDateTime(selected.updatedAt)}
                </dd>
                <dt className="text-[#8b9792]">来源</dt>
                <dd className="text-desk-ink-2">本地记忆文件</dd>
              </dl>

              {selected.metadata && Object.keys(selected.metadata).length > 0 ? (
                <div className="mt-3 border-t border-desk-line pt-2.5">
                  <p className="mb-1 text-[10.5px] tracking-[.1em] text-[#8b9792]">
                    扩展元数据
                  </p>
                  <pre className="max-h-[180px] overflow-auto whitespace-pre-wrap rounded border border-desk-line bg-white p-2 font-mono text-[10.5px] leading-[1.6] text-desk-ink-2">
                    {JSON.stringify(selected.metadata, null, 2)}
                  </pre>
                </div>
              ) : null}

              <p className="mt-3 border-t border-desk-line pt-2.5 text-[10.5px] leading-[1.6] text-[#8b9792]">
                记忆写入、修改与归档只在 CLI 或对话中发生；桌面端只读。
              </p>
            </>
          ) : (
            <EmptyState
              title="没有可查看的记忆"
              hint={
                memories.length === 0
                  ? "先让大肥鱼记住一件事，或在 CLI 用 /memory。"
                  : "换一个分类、状态或关键词。"
              }
            />
          )}
        </aside>
      </div>
    </section>
  );
}

/** 记忆分类标签。 */
function TypeBadge({ type }: { type: MemoryType }) {
  const meta = TYPE_META[type];
  return (
    <span
      className={`inline-block rounded px-1.5 py-px text-[10.5px] ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}
