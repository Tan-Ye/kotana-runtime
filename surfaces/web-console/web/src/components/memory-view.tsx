import { useEffect, useMemo, useState } from "react";
import { Archive, Download, Pencil, Search, Trash2 } from "lucide-react";
import type {
  Memory,
  MemoryStatus,
  MemoryType,
  Persona,
  ProactiveStatus,
} from "../lib/types";
import { EmptyState, Segmented, StatusChip } from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import {
  formatDateTime,
  formatShortDateTime,
} from "@/lib/format";
import type { MemoryTab } from "@/lib/views";

const TYPE_META: Record<
  MemoryType,
  { readonly label: string; readonly className: string }
> = {
  fact: { label: "事实", className: "bg-desk-teal-soft text-desk-teal" },
  preference: { label: "偏好", className: "bg-desk-amber-soft text-desk-amber" },
  instruction: { label: "指示", className: "bg-desk-red-soft text-desk-red" },
  event: { label: "事件", className: "bg-[#e7ecff] text-[#3b55d9]" },
  note: { label: "笔记", className: "bg-[#eef2fa] text-desk-muted" },
};

const STATUS_OPTIONS: readonly {
  readonly value: MemoryStatus | "all";
  readonly label: string;
}[] = [
  { value: "all", label: "全部" },
  { value: "active", label: "生效" },
  { value: "archived", label: "已归档" },
];

/** 记忆视图可用的写操作；全部经 Kotana WebConsoleService 落盘。 */
export interface MemoryActions {
  /** 按本地文本搜索。 */
  readonly search: (query: string) => Promise<readonly Memory[]>;
  /** 修改内容、分类或标签。 */
  readonly update: (
    id: string,
    input: { readonly content?: string; readonly type?: MemoryType; readonly tags?: readonly string[] },
  ) => Promise<Memory>;
  /** 归档，保留原文。 */
  readonly archive: (id: string) => Promise<Memory>;
  /** 永久删除。 */
  readonly remove: (id: string) => Promise<boolean>;
  /** 导出 JSON 文本。 */
  readonly exportAll: () => Promise<string>;
}

/** 陪伴设置可用的操作。 */
export interface CompanionActions {
  readonly getPersona: () => Promise<Persona>;
  readonly updatePersona: (input: {
    readonly name?: string;
    readonly summary?: string;
    readonly description?: string;
  }) => Promise<Persona>;
  readonly resetPersona: () => Promise<Persona>;
  readonly getProactive: () => Promise<ProactiveStatus>;
  readonly updateProactive: (input: {
    readonly enabled?: boolean;
    readonly intervalMinutes?: number;
  }) => Promise<ProactiveStatus>;
  readonly triggerProactive: () => Promise<{ readonly text: string }>;
}

/** 记忆视图：查看、搜索、编辑、归档、删除、导出，并管理人格与主动关心。 */
export function MemoryView({
  tab,
  memories,
  actions,
  companion,
}: {
  /** 二级页签：长期记忆或人格与主动关心。 */
  tab: MemoryTab;
  memories: readonly Memory[];
  actions: MemoryActions;
  companion: CompanionActions;
}) {
  const onSearch = actions.search;
  const [queryInput, setQueryInput] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [results, setResults] = useState<readonly Memory[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<MemoryType | "all">("all");
  const [statusFilter, setStatusFilter] = useState<MemoryStatus | "all">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftContent, setDraftContent] = useState("");
  const [draftType, setDraftType] = useState<MemoryType>("note");
  const [draftTags, setDraftTags] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
        error instanceof Error
          ? error.message
          : "搜索没有完成，读取记忆时出错了；稍后再搜一次，或打开运行日志看看原因。",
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

  useEffect(() => {
    setEditing(false);
    setActionError(null);
  }, [selected?.id]);

  function startEdit(memory: Memory): void {
    setDraftContent(memory.content);
    setDraftType(memory.type);
    setDraftTags((memory.tags ?? []).join(", "));
    setEditing(true);
    setActionError(null);
    setActionNotice(null);
  }

  async function saveEdit(): Promise<void> {
    if (!selected) return;
    setBusy(true);
    setActionError(null);
    try {
      const updated = await actions.update(selected.id, {
        content: draftContent,
        type: draftType,
        tags: draftTags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
      });
      setResults((current) =>
        current === null
          ? current
          : current.map((memory) =>
              memory.id === updated.id ? updated : memory,
            ),
      );
      setEditing(false);
      setActionNotice("已保存，下一轮记忆检索立即生效。");
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      setBusy(false);
    }
  }

  async function archiveSelected(): Promise<void> {
    if (!selected) return;
    setBusy(true);
    setActionError(null);
    try {
      const archived = await actions.archive(selected.id);
      setResults((current) =>
        current === null
          ? current
          : current.map((memory) =>
              memory.id === archived.id ? archived : memory,
            ),
      );
      setActionNotice("已归档；原文保留，可在「已归档」筛选里查看。");
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      setBusy(false);
    }
  }

  async function deleteSelected(): Promise<void> {
    if (!selected) return;
    if (
      !window.confirm(
        `确定永久删除这条记忆吗？\n\n${selected.content}\n\n删除后不可恢复；想保留原文的话，先点「归档」再回来。`,
      )
    ) {
      return;
    }

    setBusy(true);
    setActionError(null);
    try {
      const deleted = await actions.remove(selected.id);
      setActionNotice(deleted ? "已永久删除。" : "记忆已经不存在。");
      setSelectedId(null);
      clearSearch();
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      setBusy(false);
    }
  }

  async function exportAll(): Promise<void> {
    setActionError(null);
    try {
      const text = await actions.exportAll();
      const blob = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `kotana-memories-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setActionNotice("已导出全部记忆（含已归档）。");
    } catch (error) {
      setActionError(describeError(error));
    }
  }

  if (tab === "companion") {
    return (
      <section className="mx-auto flex min-h-full w-full max-w-3xl flex-col">
        <PageHeader
          group="个人"
          title="人格与主动关心"
          summary="人格决定大肥鱼怎么说话；主动关心默认关闭，开启后按间隔用当前人格发起一句问候。"
        />
        <CompanionSettings companion={companion} />
      </section>
    );
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-y-auto max-[1180px]:min-h-full">
      <PageHeader
        group="个人"
        title="长期记忆"
        summary="长期记忆以本地文件为事实来源，可直接查看、编辑、归档、删除或导出；删除不可恢复。"
        status={
          <>
            <StatusChip tone="neutral">共 {memories.length} 条</StatusChip>
            <StatusChip tone="ok">生效 {activeCount}</StatusChip>
            <StatusChip tone="neutral">已归档 {archivedCount}</StatusChip>
          </>
        }
        actions={
          <button
            type="button"
            onClick={() => void exportAll()}
            className="inline-flex h-8 items-center gap-1.5 rounded border border-desk-line bg-white px-2.5 text-[11px] text-desk-muted transition-colors hover:bg-desk-surface-2 hover:text-desk-ink"
          >
            <Download className="size-3.5" aria-hidden="true" />
            导出 JSON
          </button>
        }
      />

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
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#6b7280]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder="搜索记忆内容或标签…"
              aria-label="搜索记忆"
              className="h-8 w-full rounded border border-desk-line bg-white pl-7 pr-2 text-[11.5px] text-desk-ink placeholder:text-[#6b7280] focus:border-desk-teal focus:outline-none"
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
      {actionError ? (
        <p className="mb-2 text-[11px] text-desk-red">操作失败：{actionError}</p>
      ) : null}
      {actionNotice ? (
        <p className="mb-2 text-[11px] text-desk-teal">{actionNotice}</p>
      ) : null}

      <div className="grid h-[min(560px,calc(100vh-340px))] min-h-[360px] shrink-0 grid-cols-[minmax(0,1.4fr)_minmax(320px,.6fr)] overflow-hidden rounded-[10px] border border-desk-line bg-desk-surface shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)] max-[1180px]:h-auto max-[1180px]:min-h-0 max-[1180px]:grid-cols-1 max-[1180px]:overflow-visible">
        <div className="flex min-h-0 flex-col max-[1180px]:max-h-[520px]">
          <div className="flex h-8 flex-none items-center justify-between gap-3 border-b border-desk-line bg-desk-surface-3 px-3.5 text-[11px] text-desk-muted">
            <span className="truncate">
              {activeQuery ? `搜索「${activeQuery}」` : "全部记忆"} · {filtered.length} 条
            </span>
            {results !== null ? (
              <span className="whitespace-nowrap text-[10.5px] text-[#6b7280]">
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
                        : "grid w-full grid-cols-[58px_minmax(0,1fr)_76px] items-start gap-3 border-b border-desk-line px-3.5 py-2.5 text-left transition-colors hover:bg-[#f7f9fe]"
                    }
                  >
                    <span className="pt-px">
                      <TypeBadge type={memory.type} />
                    </span>
                    <span className="min-w-0">
                      <span
                        className={
                          memory.status === "archived"
                            ? "line-clamp-2 text-[12px] leading-[1.55] text-[#6b7280]"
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
                      <span className="block whitespace-nowrap font-mono text-[10.5px] text-[#6b7280]">
                        {formatShortDateTime(memory.updatedAt)}
                      </span>
                      {memory.status === "archived" ? (
                        <span className="mt-0.5 block text-[10.5px] text-[#6b7280]">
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
                <p className="text-[11px] tracking-[.16em] text-[#6b7280]">记忆详情</p>
                <TypeBadge type={selected.type} />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-desk-muted">
                <span
                  className={
                    selected.status === "active"
                      ? "inline-flex items-center gap-1.5 rounded bg-desk-teal-soft px-1.5 py-px text-desk-teal"
                      : "inline-flex items-center gap-1.5 rounded bg-[#eef2fa] px-1.5 py-px text-desk-muted"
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
                <span className="break-all font-mono text-[10.5px] text-[#6b7280]">
                  {selected.id}
                </span>
              </div>

              {editing ? (
                <div className="mt-3 space-y-2">
                  <textarea
                    value={draftContent}
                    onChange={(event) => setDraftContent(event.target.value)}
                    rows={5}
                    aria-label="记忆内容"
                    className="w-full rounded border border-desk-line bg-white px-2.5 py-2 text-[12px] leading-[1.7] text-desk-ink-2 focus:border-desk-teal focus:outline-none"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="记忆分类"
                      value={draftType}
                      onChange={(event) =>
                        setDraftType(event.target.value as MemoryType)
                      }
                      className="h-8 rounded border border-desk-line bg-white px-2 text-[11px] text-desk-ink-2"
                    >
                      {(Object.keys(TYPE_META) as MemoryType[]).map((type) => (
                        <option key={type} value={type}>
                          {TYPE_META[type].label}
                        </option>
                      ))}
                    </select>
                    <input
                      value={draftTags}
                      onChange={(event) => setDraftTags(event.target.value)}
                      placeholder="标签，用逗号分隔"
                      aria-label="记忆标签"
                      className="h-8 min-w-0 flex-1 rounded border border-desk-line bg-white px-2 text-[11px] text-desk-ink-2"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || !draftContent.trim()}
                      onClick={() => void saveEdit()}
                      className="h-8 rounded bg-desk-teal px-3 text-[11px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {busy ? "保存中…" : "保存"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditing(false)}
                      className="h-8 rounded border border-desk-line px-3 text-[11px] text-desk-muted hover:bg-desk-surface-3"
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <blockquote className="mt-3 whitespace-pre-wrap border-l-2 border-desk-teal bg-white px-3 py-2.5 text-[12px] leading-[1.8] text-desk-ink-2">
                  {selected.content}
                </blockquote>
              )}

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
                <dt className="text-[#6b7280]">分类</dt>
                <dd className="text-desk-ink-2">{TYPE_META[selected.type].label}</dd>
                <dt className="text-[#6b7280]">状态</dt>
                <dd className="text-desk-ink-2">
                  {selected.status === "active" ? "生效" : "已归档"}
                </dd>
                <dt className="text-[#6b7280]">创建</dt>
                <dd className="font-mono text-desk-ink-2">
                  {formatDateTime(selected.createdAt)}
                </dd>
                <dt className="text-[#6b7280]">更新</dt>
                <dd className="font-mono text-desk-ink-2">
                  {formatDateTime(selected.updatedAt)}
                </dd>
                <dt className="text-[#6b7280]">来源</dt>
                <dd className="text-desk-ink-2">本地记忆文件</dd>
                <dt className="text-[#6b7280]">渠道</dt>
                <dd className="text-desk-ink-2">
                  {sourceLabel(selected.source)}
                </dd>
                <dt className="text-[#6b7280]">会话</dt>
                <dd className="text-desk-ink-2">
                  {selected.sessionKind === "companion"
                    ? "长期陪伴"
                    : selected.sessionKind === "standard"
                      ? "普通会话"
                      : "未标注"}
                </dd>
              </dl>

              {selected.metadata && Object.keys(selected.metadata).length > 0 ? (
                <div className="mt-3 border-t border-desk-line pt-2.5">
                  <p className="mb-1 text-[10.5px] tracking-[.1em] text-[#6b7280]">
                    扩展元数据
                  </p>
                  <pre className="max-h-[180px] overflow-auto whitespace-pre-wrap rounded border border-desk-line bg-white p-2 font-mono text-[10.5px] leading-[1.6] text-desk-ink-2">
                    {JSON.stringify(selected.metadata, null, 2)}
                  </pre>
                </div>
              ) : null}

              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-desk-line pt-2.5">
                <button
                  type="button"
                  disabled={busy || editing}
                  onClick={() => startEdit(selected)}
                  className="inline-flex h-8 items-center gap-1.5 rounded border border-desk-line bg-white px-2.5 text-[11px] text-desk-ink-2 hover:bg-desk-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Pencil className="size-3.5" aria-hidden="true" />
                  编辑
                </button>
                <button
                  type="button"
                  disabled={busy || selected.status === "archived"}
                  onClick={() => void archiveSelected()}
                  className="inline-flex h-8 items-center gap-1.5 rounded border border-desk-line bg-white px-2.5 text-[11px] text-desk-ink-2 hover:bg-desk-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Archive className="size-3.5" aria-hidden="true" />
                  归档
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void deleteSelected()}
                  className="inline-flex h-8 items-center gap-1.5 rounded border border-desk-red px-2.5 text-[11px] text-desk-red hover:bg-desk-red-soft disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  永久删除
                </button>
              </div>

              <p className="mt-3 border-t border-desk-line pt-2.5 text-[10.5px] leading-[1.6] text-[#6b7280]">
                归档会保留原文；永久删除会移除本地记忆文件，不可恢复。所有改动立即写入 Kotana 数据目录。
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

/** 人格与主动关心的最小设置面板；两者都落在本地文件。 */
function CompanionSettings({ companion }: { companion: CompanionActions }) {
  const [persona, setPersona] = useState<Persona | null>(null);
  const [draft, setDraft] = useState({ name: "", summary: "", description: "" });
  const [proactive, setProactive] = useState<ProactiveStatus | null>(null);
  const [intervalInput, setIntervalInput] = useState("120");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;

    Promise.all([companion.getPersona(), companion.getProactive()])
      .then(([nextPersona, nextProactive]) => {
        if (!active) return;
        setPersona(nextPersona);
        setDraft({
          name: nextPersona.name,
          summary: nextPersona.summary,
          description: nextPersona.description,
        });
        setProactive(nextProactive);
        setIntervalInput(String(nextProactive.settings.intervalMinutes));
      })
      .catch((cause) => {
        if (active) setError(describeError(cause));
      });

    return () => {
      active = false;
    };
    // companion 在组件生命周期内稳定，只需在挂载时读取一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function savePersona(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const next = await companion.updatePersona(draft);
      setPersona(next);
      setNotice("人格已保存，下一轮对话生效。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function resetPersona(): Promise<void> {
    if (!window.confirm("恢复默认人格？当前修改会被覆盖。")) return;
    setBusy(true);
    setError(null);
    try {
      const next = await companion.resetPersona();
      setPersona(next);
      setDraft({
        name: next.name,
        summary: next.summary,
        description: next.description,
      });
      setNotice("已恢复默认人格。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function saveProactive(enabled: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const next = await companion.updateProactive({
        enabled,
        intervalMinutes: Number(intervalInput),
      });
      setProactive(next);
      setNotice(enabled ? "主动关心已开启。" : "主动关心已关闭。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function triggerNow(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const result = await companion.triggerProactive();
      setNotice(`已主动发起：${result.text}`);
      setProactive(await companion.getProactive());
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-3 grid gap-3 rounded-[10px] border border-desk-line bg-desk-surface p-4 shadow-[0_1px_2px_rgba(21,26,24,.04)] max-[1180px]:mt-4 lg:grid-cols-2">
      <div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] tracking-[.16em] text-[#6b7280]">人格</p>
          {persona ? (
            <span className="font-mono text-[10.5px] text-[#6b7280]">
              更新 {formatShortDateTime(persona.updatedAt)}
            </span>
          ) : null}
        </div>
        <div className="mt-2 space-y-2">
          <input
            value={draft.name}
            onChange={(event) =>
              setDraft((current) => ({ ...current, name: event.target.value }))
            }
            placeholder="人格名称"
            aria-label="人格名称"
            className="h-8 w-full rounded border border-desk-line bg-white px-2 text-[11.5px] text-desk-ink-2"
          />
          <input
            value={draft.summary}
            onChange={(event) =>
              setDraft((current) => ({ ...current, summary: event.target.value }))
            }
            placeholder="一句话介绍"
            aria-label="人格介绍"
            className="h-8 w-full rounded border border-desk-line bg-white px-2 text-[11.5px] text-desk-ink-2"
          />
          <textarea
            value={draft.description}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                description: event.target.value,
              }))
            }
            rows={4}
            aria-label="人格正文"
            className="w-full rounded border border-desk-line bg-white px-2 py-1.5 text-[11.5px] leading-[1.7] text-desk-ink-2"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || !draft.name.trim()}
              onClick={() => void savePersona()}
              className="h-8 rounded bg-desk-teal px-3 text-[11px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              保存人格
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void resetPersona()}
              className="h-8 rounded border border-desk-line px-3 text-[11px] text-desk-muted hover:bg-desk-surface-3"
            >
              恢复默认
            </button>
          </div>
        </div>
      </div>

      <div>
        <p className="text-[11px] tracking-[.16em] text-[#6b7280]">主动关心</p>
        <p className="mt-1 text-[10.5px] leading-[1.6] text-desk-muted">
          默认关闭；开启后按间隔用当前人格发起一句关心。关闭会立即停止定时器。
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-desk-ink-2">
          <span
            className={
              proactive?.settings.enabled
                ? "rounded bg-desk-teal-soft px-1.5 py-px text-desk-teal"
                : "rounded bg-[#eef2fa] px-1.5 py-px text-desk-muted"
            }
          >
            {proactive?.settings.enabled ? "已开启" : "已关闭"}
          </span>
          <label className="flex items-center gap-1.5">
            间隔
            <input
              type="number"
              min={5}
              max={1440}
              value={intervalInput}
              onChange={(event) => setIntervalInput(event.target.value)}
              aria-label="主动关心间隔分钟"
              className="h-8 w-20 rounded border border-desk-line bg-white px-2 text-[11px] text-desk-ink-2"
            />
            分钟
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void saveProactive(!(proactive?.settings.enabled ?? false))}
            className="h-8 rounded border border-desk-teal px-2.5 text-[11px] font-semibold text-desk-teal hover:bg-desk-teal hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {proactive?.settings.enabled ? "关闭" : "开启"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void triggerNow()}
            className="h-8 rounded border border-desk-line px-2.5 text-[11px] text-desk-muted hover:bg-desk-surface-3"
          >
            立即一次
          </button>
        </div>
        {proactive?.settings.lastTriggeredAt ? (
          <p className="mt-2 font-mono text-[10.5px] text-[#6b7280]">
            上次触发：{formatDateTime(proactive.settings.lastTriggeredAt)}
          </p>
        ) : null}
      </div>

      {error ? <p className="text-[11px] text-desk-red lg:col-span-2">设置失败：{error}</p> : null}
      {notice ? (
        <p className="text-[11px] text-desk-teal lg:col-span-2">{notice}</p>
      ) : null}
    </section>
  );
}

/** 来源渠道中文标签。 */
function sourceLabel(source: Memory["source"]): string {
  switch (source) {
    case "cli":
      return "CLI";
    case "qq":
      return "QQ";
    case "web":
      return "值班台";
    case "collector":
      return "采集器";
    case "system":
      return "系统";
    default:
      return "未标注";
  }
}

/** 把异常转成可展示文本。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : "发生了未知错误。重试一次；如果还不行，打开运行日志看看原因。";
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
