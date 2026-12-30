import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Download,
  Pencil,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  Memory,
  MemoryStatus,
  MemoryType,
  Persona,
  ProactiveStatus,
} from "../lib/types";
import {
  EmptyState,
  NoticeBanner,
  Segmented,
  StatusChip,
} from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import { formatDateTime, formatShortDateTime } from "@/lib/format";
import {
  PROACTIVE_MAX_MINUTES,
  PROACTIVE_MIN_MINUTES,
  parseProactiveIntervalMinutes,
} from "@/lib/view-helpers";
import {
  EXPERIENCE_SOURCE_LABELS,
  PRIVACY_LABELS,
  SUBJECT_TYPE_LABELS,
  VERIFICATION_LABELS,
  resolveMemoryExperience,
} from "@/lib/observer-helpers";
import type { MemoryTab } from "@/lib/views";

const TYPE_META: Record<
  MemoryType,
  { readonly label: string; readonly className: string }
> = {
  fact: { label: "事实", className: "bg-desk-teal-soft text-desk-teal" },
  preference: { label: "偏好", className: "bg-desk-amber-soft text-desk-amber" },
  instruction: { label: "指示", className: "bg-desk-red-soft text-desk-red" },
  event: {
    label: "事件",
    className: "border border-desk-teal/25 bg-desk-teal-soft/60 text-desk-teal",
  },
  note: {
    label: "笔记",
    className: "border border-desk-line bg-desk-surface-2 text-desk-muted",
  },
};

const STATUS_LABELS: readonly {
  readonly value: MemoryStatus | "all";
  readonly label: string;
}[] = [
  { value: "all", label: "全部" },
  { value: "active", label: "生效" },
  { value: "archived", label: "已归档" },
];

/** 记忆视图可用的写操作；全部经 Kotana 主程序落盘。 */
export interface MemoryActions {
  /** 按本地文本搜索。 */
  readonly search: (query: string) => Promise<readonly Memory[]>;
  /** 修改内容、分类或标签。 */
  readonly update: (
    id: string,
    input: {
      readonly content?: string;
      readonly type?: MemoryType;
      readonly tags?: readonly string[];
    },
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
  onOpenExperienceObserver,
}: {
  /** 二级页签：长期记忆或人格与主动关心。 */
  tab: MemoryTab;
  memories: readonly Memory[];
  actions: MemoryActions;
  companion: CompanionActions;
  /** 可选：跳转至开发者观测层的经历与冲突治理页。 */
  onOpenExperienceObserver?: () => void;
}) {
  const onSearch = actions.search;
  const searchSeqRef = useRef(0);
  const [queryInput, setQueryInput] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [results, setResults] = useState<readonly Memory[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<MemoryType | "all">("all");
  const [statusFilter, setStatusFilter] = useState<MemoryStatus | "all">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [draftContent, setDraftContent] = useState("");
  const [draftType, setDraftType] = useState<MemoryType>("note");
  const [draftTags, setDraftTags] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeCount = memories.filter((memory) => memory.status === "active").length;
  const archivedCount = memories.length - activeCount;

  const base = results ?? memories;

  const statusOptions = useMemo(() => {
    const activeInBase = base.filter((memory) => memory.status === "active").length;
    const archivedInBase = base.length - activeInBase;
    return STATUS_LABELS.map((item) => ({
      ...item,
      count:
        item.value === "all"
          ? base.length
          : item.value === "active"
            ? activeInBase
            : archivedInBase,
    }));
  }, [base]);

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

  async function runSearch(): Promise<void> {
    const query = queryInput.trim();
    if (!query) {
      clearSearch();
      return;
    }

    // 每次搜索递增序号，丢弃晚到的旧请求，防止竞态覆盖。
    const seq = ++searchSeqRef.current;
    setSearching(true);
    setSearchError(null);
    try {
      const found = await onSearch(query);
      if (seq !== searchSeqRef.current) return;
      setResults(found);
      setActiveQuery(query);
      setSelectedId(null);
    } catch (error) {
      if (seq !== searchSeqRef.current) return;
      setSearchError(
        error instanceof Error
          ? error.message
          : "搜索没有完成，读取记忆时出错了；稍后再搜一次，或打开运行日志看看原因。",
      );
    } finally {
      if (seq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  }

  function clearSearch(): void {
    // 清空时递增序号，使仍在途的搜索结果失效。
    searchSeqRef.current += 1;
    setSearching(false);
    setQueryInput("");
    setActiveQuery("");
    setResults(null);
    setSearchError(null);
    setSelectedId(null);
  }

  useEffect(() => {
    setEditing(false);
    setConfirmDeleteOpen(false);
    setActionError(null);
  }, [selected?.id]);

  function startEdit(memory: Memory): void {
    setDraftContent(memory.content);
    setDraftType(memory.type);
    setDraftTags((memory.tags ?? []).join(", "));
    setEditing(true);
    setConfirmDeleteOpen(false);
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
    setConfirmDeleteOpen(false);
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

  async function confirmDeleteSelected(): Promise<void> {
    if (!selected) return;

    setBusy(true);
    setActionError(null);
    try {
      const deleted = await actions.remove(selected.id);
      setConfirmDeleteOpen(false);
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
      // 延迟释放对象 URL，避免浏览器尚未开始读取下载流就被提前回收。
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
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
          summary="兼容表达设定用于调整说话方式（不覆盖先天基线与 14 维后天人格）；主动关心默认关闭，开启后按间隔发起一句问候。"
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
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
          >
            <Download className="size-3.5" aria-hidden="true" />
            导出 JSON
          </button>
        }
      />

      {/* 搜索与筛选工具栏 */}
      <div className="mb-3.5 flex flex-wrap items-center gap-2.5">
        <form
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch();
          }}
        >
          <div className="relative min-w-[200px] max-w-[360px] flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-desk-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder="搜索记忆内容或标签…"
              aria-label="搜索记忆"
              className="h-8 w-full rounded-xl border border-desk-line bg-desk-surface pl-8 pr-8 text-[12px] text-desk-ink outline-none transition placeholder:text-desk-muted focus:border-desk-teal"
            />
            {queryInput ? (
              <button
                type="button"
                onClick={clearSearch}
                aria-label="清空搜索词"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-desk-muted transition hover:text-desk-ink"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <button
            type="submit"
            disabled={searching}
            className="h-8 rounded-xl border border-desk-teal bg-desk-teal-soft px-3 text-[12px] font-semibold text-desk-teal transition-colors hover:bg-desk-teal hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {searching ? "搜索中…" : "搜索"}
          </button>
          {activeQuery ? (
            <button
              type="button"
              onClick={clearSearch}
              className="h-8 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:text-desk-ink"
            >
              清除结果
            </button>
          ) : null}
        </form>

        <select
          aria-label="按分类筛选记忆"
          value={typeFilter}
          onChange={(event) =>
            setTypeFilter(event.target.value as MemoryType | "all")
          }
          className="h-8 rounded-xl border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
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
          options={statusOptions}
          value={statusFilter}
          onChange={setStatusFilter}
        />
      </div>

      {searchError ? (
        <NoticeBanner tone="error">搜索失败：{searchError}</NoticeBanner>
      ) : null}
      {actionError ? (
        <NoticeBanner tone="error">操作失败：{actionError}</NoticeBanner>
      ) : null}
      {actionNotice ? (
        <NoticeBanner tone="success">{actionNotice}</NoticeBanner>
      ) : null}

      {/* 双栏主体：左侧记忆列表 + 右侧详情与编辑 */}
      <div
        className="grid h-[min(580px,calc(100vh-320px))] min-h-[380px] shrink-0 grid-cols-[minmax(0,1.4fr)_minmax(330px,0.7fr)] overflow-hidden rounded-2xl border border-desk-line bg-desk-surface max-[1180px]:h-auto max-[1180px]:min-h-0 max-[1180px]:grid-cols-1 max-[1180px]:overflow-visible"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <div className="flex min-h-0 flex-col max-[1180px]:max-h-[480px]">
          <div className="flex h-9 flex-none items-center justify-between gap-3 border-b border-desk-line bg-desk-surface-3 px-4 text-[11.5px] text-desk-muted">
            <span className="truncate font-medium">
              {activeQuery ? `搜索「${activeQuery}」` : "全部记忆"} ·{" "}
              {filtered.length} 条
            </span>
            {results !== null ? (
              <span className="whitespace-nowrap rounded-md bg-desk-surface px-2 py-0.5 text-[10.5px] text-desk-muted">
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
                      ? "在 CLI 里用 /memory 写入，或在对话里让 Kotana 记住一件事。"
                      : "换一个分类或状态看看。"
                }
              />
            ) : (
              filtered.map((memory) => {
                const active = memory.id === selected?.id;
                const exp = resolveMemoryExperience(memory);
                return (
                  <button
                    key={memory.id}
                    type="button"
                    onClick={() => setSelectedId(memory.id)}
                    className={
                      active
                        ? "relative grid w-full grid-cols-[58px_minmax(0,1fr)_82px] items-start gap-3 border-b border-desk-line bg-desk-teal-soft/75 px-4 py-3 text-left before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-desk-teal"
                        : "grid w-full grid-cols-[58px_minmax(0,1fr)_82px] items-start gap-3 border-b border-desk-line px-4 py-3 text-left transition-colors hover:bg-desk-surface-2"
                    }
                  >
                    <span className="pt-0.5">
                      <TypeBadge type={memory.type} />
                    </span>
                    <span className="min-w-0">
                      <span
                        className={
                          memory.status === "archived"
                            ? "line-clamp-2 text-[12.5px] leading-[1.6] text-desk-muted"
                            : "line-clamp-2 text-[12.5px] leading-[1.6] text-desk-ink"
                        }
                      >
                        {memory.content}
                      </span>
                      <span className="mt-1.5 flex flex-wrap gap-1">
                        <span className="rounded-md border border-desk-line bg-desk-surface-2 px-1.5 py-px text-[10px] text-desk-ink-2">
                          {SUBJECT_TYPE_LABELS[exp.subjectType]}
                        </span>
                        {exp.privacy === "local_only" ? (
                          <span className="rounded-md bg-desk-amber-soft px-1.5 py-px text-[10px] font-medium text-desk-amber">
                            {PRIVACY_LABELS.local_only}
                          </span>
                        ) : null}
                        {exp.verification === "disputed" ? (
                          <span className="rounded-md bg-desk-red-soft px-1.5 py-px text-[10px] font-medium text-desk-red">
                            {VERIFICATION_LABELS.disputed}
                          </span>
                        ) : null}
                        {(memory.tags ?? []).slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="rounded-md border border-desk-line bg-desk-surface-2 px-1.5 py-px text-[10.5px] text-desk-muted"
                          >
                            {tag}
                          </span>
                        ))}
                      </span>
                    </span>
                    <span className="pt-0.5 text-right">
                      <span className="block whitespace-nowrap font-mono text-[10.5px] text-desk-muted">
                        {formatShortDateTime(memory.updatedAt)}
                      </span>
                      {memory.status === "archived" ? (
                        <span className="mt-0.5 block text-[10.5px] text-desk-muted">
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
                <p className="text-[11px] font-medium tracking-[.14em] text-desk-muted">
                  记忆详情
                </p>
                <TypeBadge type={selected.type} />
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-desk-muted">
                <span
                  className={
                    selected.status === "active"
                      ? "inline-flex items-center gap-1.5 rounded-md bg-desk-teal-soft px-2 py-0.5 font-medium text-desk-teal"
                      : "inline-flex items-center gap-1.5 rounded-md border border-desk-line bg-desk-surface px-2 py-0.5 text-desk-muted"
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
                <span className="break-all font-mono text-[10.5px] text-desk-muted">
                  {selected.id}
                </span>
              </div>

              {editing ? (
                <div className="mt-3 space-y-2.5">
                  <textarea
                    value={draftContent}
                    onChange={(event) => setDraftContent(event.target.value)}
                    rows={5}
                    aria-label="记忆内容"
                    className="w-full rounded-xl border border-desk-line bg-desk-surface px-3 py-2 text-[12.5px] leading-[1.7] text-desk-ink outline-none focus:border-desk-teal"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="记忆分类"
                      value={draftType}
                      onChange={(event) =>
                        setDraftType(event.target.value as MemoryType)
                      }
                      className="h-8 rounded-xl border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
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
                      className="h-8 min-w-0 flex-1 rounded-xl border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || !draftContent.trim()}
                      onClick={() => void saveEdit()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Save className="size-3.5" aria-hidden="true" />
                      {busy ? "保存中…" : "保存"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditing(false)}
                      className="h-8 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition hover:text-desk-ink"
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <blockquote className="mt-3 whitespace-pre-wrap rounded-xl border border-desk-line border-l-2 border-l-desk-teal bg-desk-surface px-3.5 py-3 text-[12.5px] leading-[1.8] text-desk-ink">
                  {selected.content}
                </blockquote>
              )}

              {selected.tags && selected.tags.length > 0 ? (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {selected.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-md border border-desk-line bg-desk-surface px-2 py-0.5 text-[11px] text-desk-muted"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              ) : null}

              <dl className="mt-3.5 grid grid-cols-[62px_1fr] gap-x-2 gap-y-1.5 rounded-xl border border-desk-line bg-desk-surface p-3 text-[11.5px]">
                <dt className="text-desk-muted">分类</dt>
                <dd className="text-desk-ink">{TYPE_META[selected.type].label}</dd>
                <dt className="text-desk-muted">状态</dt>
                <dd className="text-desk-ink">
                  {selected.status === "active" ? "生效" : "已归档"}
                </dd>
                <dt className="text-desk-muted">创建</dt>
                <dd className="font-mono text-desk-ink-2">
                  {formatDateTime(selected.createdAt)}
                </dd>
                <dt className="text-desk-muted">更新</dt>
                <dd className="font-mono text-desk-ink-2">
                  {formatDateTime(selected.updatedAt)}
                </dd>
                <dt className="text-desk-muted">来源</dt>
                <dd className="text-desk-ink-2">本地记忆文件</dd>
                <dt className="text-desk-muted">渠道</dt>
                <dd className="text-desk-ink-2">
                  {sourceLabel(selected.source)}
                </dd>
                <dt className="text-desk-muted">会话</dt>
                <dd className="text-desk-ink-2">
                  {selected.sessionKind === "companion"
                    ? "长期对话"
                    : selected.sessionKind === "standard"
                      ? "普通会话"
                      : "未标注"}
                </dd>
                {(() => {
                  const exp = resolveMemoryExperience(selected);
                  return (
                    <>
                      <dt className="text-desk-muted">主体</dt>
                      <dd className="text-desk-ink-2">
                        {SUBJECT_TYPE_LABELS[exp.subjectType]}
                        {exp.isLegacy ? "（历史记录）" : ""}
                      </dd>
                      <dt className="text-desk-muted">经历源</dt>
                      <dd className="text-desk-ink-2">
                        {EXPERIENCE_SOURCE_LABELS[exp.source]}
                      </dd>
                      <dt className="text-desk-muted">隐私</dt>
                      <dd className="text-desk-ink-2">
                        {PRIVACY_LABELS[exp.privacy]}
                        {exp.privacy === "local_only" ? "（不外发外部模型）" : ""}
                      </dd>
                      <dt className="text-desk-muted">核实</dt>
                      <dd className="text-desk-ink-2">
                        {VERIFICATION_LABELS[exp.verification]}
                      </dd>
                    </>
                  );
                })()}
              </dl>

              {onOpenExperienceObserver ? (
                <button
                  type="button"
                  onClick={onOpenExperienceObserver}
                  className="mt-3 w-full rounded-xl border border-desk-line bg-desk-surface px-3 py-1.5 text-[11.5px] font-medium text-desk-teal transition hover:border-desk-teal"
                >
                  前往生命观测进行冲突裁决与隐私治理
                </button>
              ) : null}

              {selected.metadata && Object.keys(selected.metadata).length > 0 ? (
                <div className="mt-3">
                  <p className="mb-1.5 text-[11px] font-medium tracking-[.1em] text-desk-muted">
                    扩展元数据
                  </p>
                  <pre className="max-h-[180px] overflow-auto whitespace-pre-wrap rounded-xl border border-desk-line bg-desk-surface p-2.5 font-mono text-[11px] leading-[1.6] text-desk-ink-2">
                    {JSON.stringify(selected.metadata, null, 2)}
                  </pre>
                </div>
              ) : null}

              {/* 永久删除内联二次确认条 */}
              {confirmDeleteOpen ? (
                <div
                  role="alertdialog"
                  aria-label="确认永久删除记忆"
                  className="mt-3 rounded-xl border border-desk-red/40 bg-desk-red-soft p-3 text-[12px]"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0 text-desk-red"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-desk-red">
                        确认永久删除这条记忆？
                      </p>
                      <p className="mt-1 text-[11.5px] leading-5 text-desk-ink-2">
                        删除后会直接移除本地记录且不可恢复；若想保留原文，建议改点「归档」。
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void confirmDeleteSelected()}
                          className="rounded-lg bg-desk-red px-3 py-1 text-[11.5px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                        >
                          {busy ? "删除中…" : "确认删除"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmDeleteOpen(false)}
                          className="rounded-lg border border-desk-line-2 bg-desk-surface px-3 py-1 text-[11.5px] font-medium text-desk-ink-2 transition hover:text-desk-ink disabled:opacity-50"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-desk-line pt-3">
                <button
                  type="button"
                  disabled={busy || editing}
                  onClick={() => startEdit(selected)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Pencil className="size-3.5" aria-hidden="true" />
                  编辑
                </button>
                <button
                  type="button"
                  disabled={busy || selected.status === "archived"}
                  onClick={() => void archiveSelected()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Archive className="size-3.5" aria-hidden="true" />
                  归档
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setConfirmDeleteOpen(true);
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-red/50 bg-desk-surface px-3 text-[12px] font-medium text-desk-red transition-colors hover:bg-desk-red-soft disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  永久删除
                </button>
              </div>

              <p className="mt-3 text-[11px] leading-[1.6] text-desk-muted">
                归档会保留原文；永久删除会移除本地记忆文件，不可恢复。所有改动立即写入 Kotana 数据目录。
              </p>
            </>
          ) : (
            <EmptyState
              title="没有可查看的记忆"
              hint={
                memories.length === 0
                  ? "先让 Kotana 记住一件事，或在 CLI 用 /memory。"
                  : "换一个分类、状态或关键词。"
              }
            />
          )}
        </aside>
      </div>
    </section>
  );
}

/** 人格与主动关心的设置面板；两者都落在本地文件。 */
function CompanionSettings({ companion }: { companion: CompanionActions }) {
  const [persona, setPersona] = useState<Persona | null>(null);
  const [draft, setDraft] = useState({ name: "", summary: "", description: "" });
  const [proactive, setProactive] = useState<ProactiveStatus | null>(null);
  const [intervalInput, setIntervalInput] = useState("120");
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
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
    setNotice(null);
    try {
      const next = await companion.updatePersona(draft);
      setPersona(next);
      setConfirmResetOpen(false);
      setNotice("人格已保存，下一轮对话生效。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function confirmResetPersona(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await companion.resetPersona();
      setPersona(next);
      setDraft({
        name: next.name,
        summary: next.summary,
        description: next.description,
      });
      setConfirmResetOpen(false);
      setNotice("已恢复默认人格。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function saveProactive(
    enabled: boolean,
    noticeText: string,
  ): Promise<void> {
    const minutes = parseProactiveIntervalMinutes(intervalInput);
    if (minutes === null) {
      setError(
        `间隔请输入 ${PROACTIVE_MIN_MINUTES} 到 ${PROACTIVE_MAX_MINUTES} 之间的整数分钟。`,
      );
      setNotice(null);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await companion.updateProactive({
        enabled,
        intervalMinutes: minutes,
      });
      setProactive(next);
      setIntervalInput(String(next.settings.intervalMinutes));
      setNotice(noticeText);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function triggerNow(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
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

  const proactiveEnabled = proactive?.settings.enabled === true;

  return (
    <div className="flex flex-col gap-3">
      {error ? <NoticeBanner tone="error">设置失败：{error}</NoticeBanner> : null}
      {notice ? <NoticeBanner tone="success">{notice}</NoticeBanner> : null}

      <section
        className="grid gap-5 rounded-2xl border border-desk-line bg-desk-surface p-5 lg:grid-cols-2"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        {/* 左侧：人格设置 */}
        <div className="flex flex-col">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-desk-ink">兼容表达设定</h2>
            {persona ? (
              <span className="font-mono text-[11px] text-desk-muted">
                更新 {formatShortDateTime(persona.updatedAt)}
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-[11.5px] leading-5 text-desk-muted">
            这里调整的是旧版兼容文本投影，不会覆写先天基线与 14 维后天人格；如需查看或回滚长期人格演化，请切换到「生命观测 → 个体与人格」。
          </p>

          <div className="mt-3 space-y-2.5">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-desk-muted">
                人格名称
              </span>
              <input
                value={draft.name}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    name: event.target.value,
                  }))
                }
                placeholder="人格名称"
                aria-label="人格名称"
                className="h-8 w-full rounded-xl border border-desk-line bg-desk-surface-2 px-3 text-[12px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-desk-muted">
                一句话介绍
              </span>
              <input
                value={draft.summary}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    summary: event.target.value,
                  }))
                }
                placeholder="一句话介绍"
                aria-label="人格介绍"
                className="h-8 w-full rounded-xl border border-desk-line bg-desk-surface-2 px-3 text-[12px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-desk-muted">
                人格正文
              </span>
              <textarea
                value={draft.description}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    description: event.target.value,
                  }))
                }
                rows={5}
                aria-label="人格正文"
                className="w-full resize-y rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] leading-[1.7] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface"
              />
            </label>

            {confirmResetOpen ? (
              <div
                role="alertdialog"
                aria-label="确认恢复默认人格"
                className="rounded-xl border border-desk-amber/40 bg-desk-amber-soft p-3 text-[12px]"
              >
                <p className="font-semibold text-desk-amber">
                  确认恢复默认人格？
                </p>
                <p className="mt-1 text-[11.5px] leading-5 text-desk-ink-2">
                  当前的名称、简介和正文修改会被覆盖。
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void confirmResetPersona()}
                    className="rounded-lg bg-desk-amber px-3 py-1 text-[11.5px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                  >
                    {busy ? "恢复中…" : "确认恢复"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmResetOpen(false)}
                    className="rounded-lg border border-desk-line-2 bg-desk-surface px-3 py-1 text-[11.5px] font-medium text-desk-ink-2 transition hover:text-desk-ink disabled:opacity-50"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy || !draft.name.trim()}
                onClick={() => void savePersona()}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Save className="size-3.5" aria-hidden="true" />
                保存人格
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmResetOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:text-desk-ink disabled:opacity-50"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                恢复默认
              </button>
            </div>
          </div>
        </div>

        {/* 右侧：主动关心 */}
        <div className="flex flex-col rounded-xl border border-desk-line bg-desk-surface-2 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-desk-ink">主动关心</h2>
            <span
              className={
                proactiveEnabled
                  ? "rounded-full bg-desk-teal-soft px-2 py-0.5 text-[11px] font-medium text-desk-teal"
                  : "rounded-full border border-desk-line bg-desk-surface px-2 py-0.5 text-[11px] text-desk-muted"
              }
            >
              {proactiveEnabled ? "已开启" : "已关闭"}
            </span>
          </div>

          <p className="mt-1.5 text-[11.5px] leading-[1.65] text-desk-muted">
            默认关闭；开启后按间隔用当前人格发起一句关心。关闭会立即停止定时器。
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-2 text-[12px] text-desk-ink-2">
            <label className="flex items-center gap-2">
              <span>间隔</span>
              <input
                type="number"
                min={PROACTIVE_MIN_MINUTES}
                max={PROACTIVE_MAX_MINUTES}
                step={1}
                value={intervalInput}
                onChange={(event) => setIntervalInput(event.target.value)}
                aria-label="主动关心间隔分钟"
                className="h-8 w-24 rounded-xl border border-desk-line bg-desk-surface px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
              />
              <span className="text-desk-muted">分钟（5–1440）</span>
            </label>
          </div>

          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void saveProactive(
                  !proactiveEnabled,
                  proactiveEnabled ? "主动关心已关闭。" : "主动关心已开启。",
                )
              }
              className={
                proactiveEnabled
                  ? "h-8 rounded-xl border border-desk-red/50 bg-desk-surface px-3 text-[12px] font-medium text-desk-red transition-colors hover:bg-desk-red-soft disabled:cursor-not-allowed disabled:opacity-50"
                  : "h-8 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              }
            >
              {proactiveEnabled ? "关闭主动关心" : "开启主动关心"}
            </button>

            {proactiveEnabled ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveProactive(true, "主动关心间隔已更新。")}
                className="h-8 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
              >
                保存间隔
              </button>
            ) : null}

            <button
              type="button"
              disabled={busy}
              onClick={() => void triggerNow()}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              立即一次
            </button>
          </div>

          {proactive?.settings.lastTriggeredAt ? (
            <p className="mt-4 border-t border-desk-line pt-3 font-mono text-[11px] text-desk-muted">
              上次触发：{formatDateTime(proactive.settings.lastTriggeredAt)}
            </p>
          ) : null}
        </div>
      </section>
    </div>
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
      return "主界面";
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
  return error instanceof Error
    ? error.message
    : "发生了未知错误。重试一次；如果还不行，打开运行日志看看原因。";
}

/** 记忆分类标签。 */
function TypeBadge({ type }: { type: MemoryType }) {
  const meta = TYPE_META[type];
  return (
    <span
      className={`inline-block rounded-md px-1.5 py-0.5 text-[10.5px] font-medium ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}
