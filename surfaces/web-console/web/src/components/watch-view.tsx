import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Loader2, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import type {
  WatchRuleInput,
  WatchStatus,
  WatchTriggerRecord,
  WatchTriggerStatus,
} from "@/lib/types";
import type { KotanaStore } from "@/lib/store";
import { formatShortDateTime } from "@/lib/format";
import { EmptyState, NoticeBanner, StateView, StatusChip } from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";

/** 编辑中的规则；key 只用于 React 列表，不发送给 Runtime。 */
type DraftRule = WatchRuleInput & { readonly key: string };

/** 状态徽章的配色。 */
const STATUS_STYLE: Record<WatchTriggerStatus, string> = {
  triggered: "border-desk-line bg-desk-surface-2 text-desk-ink-2",
  blocked: "border-desk-red/30 bg-desk-red-soft text-desk-red",
  rejected: "border-desk-amber/30 bg-desk-amber-soft text-desk-amber",
  completed: "border-desk-teal/30 bg-desk-teal-soft text-desk-teal",
  failed: "border-desk-red/30 bg-desk-red-soft text-desk-red",
  "timed-out": "border-desk-amber/30 bg-desk-amber-soft text-desk-amber",
  cancelled: "border-desk-line bg-desk-surface-2 text-desk-muted",
  "needs-approval": "border-desk-amber/30 bg-desk-amber-soft text-desk-amber",
};

/** 状态中文名。 */
const STATUS_LABEL: Record<WatchTriggerStatus, string> = {
  triggered: "已触发",
  blocked: "已阻断",
  rejected: "已拒绝",
  completed: "已完成",
  failed: "失败",
  "timed-out": "超时",
  cancelled: "已取消",
  "needs-approval": "等待审批",
};

/** 新建一条空白规则；ID 在浏览器侧生成，避免与服务端已有规则冲突。 */
function createDraftRule(index: number): DraftRule {
  const id = `rule-${Date.now().toString(36)}-${index}`;
  return {
    key: id,
    id,
    name: "",
    directory: "",
    pattern: "*",
    promptTemplate: "整理 {{fileName}}（{{filePath}}）",
    enabled: true,
  };
}

/** 自动派活页：开关、目录规则编辑与触发记录。 */
export function WatchView({ store }: { store: KotanaStore }) {
  const [status, setStatus] = useState<WatchStatus | null>(null);
  const [records, setRecords] = useState<readonly WatchTriggerRecord[]>([]);
  const [draft, setDraft] = useState<readonly DraftRule[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** 把服务端设置同步到编辑区。 */
  function applyStatus(next: WatchStatus): void {
    setStatus(next);
    setEnabled(next.settings.enabled);
    setDraft(
      next.settings.rules.map((rule) => ({
        key: rule.id,
        id: rule.id,
        name: rule.name,
        directory: rule.directory,
        pattern: rule.pattern,
        promptTemplate: rule.promptTemplate,
        enabled: rule.enabled,
      })),
    );
  }

  async function loadAll(): Promise<void> {
    try {
      const [next, nextRecords] = await Promise.all([
        store.getWatch(),
        store.listWatchRecords(80),
      ]);
      applyStatus(next);
      setRecords(nextRecords);
      setError(null);
    } catch (loadError) {
      setError(describeError(loadError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
    const timer = window.setInterval(() => {
      void store
        .listWatchRecords(80)
        .then(setRecords)
        .catch(() => undefined);
    }, 2_500);

    return () => window.clearInterval(timer);
  }, [store]);

  /** 修改草稿里的某条规则。 */
  function patchRule(key: string, patch: Partial<WatchRuleInput>): void {
    setDraft((current) =>
      current.map((rule) => (rule.key === key ? { ...rule, ...patch } : rule)),
    );
  }

  /** 保存设置；从关闭切到开启必须经过一次明确确认。 */
  async function save(): Promise<void> {
    const enabling = enabled && status?.settings.enabled !== true;

    if (
      enabling &&
      !window.confirm(
        "开启后，命中规则的新文件会直接进入风险判定与派活流程。确认开启自动派活？",
      )
    ) {
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const next = await store.updateWatch({
        enabled,
        confirmEnable: enabling,
        rules: draft.map(({ key: _key, ...rule }) => rule),
      });
      applyStatus(next);
      setNotice(enabled ? "自动派活已保存并生效。" : "自动派活已关闭。");
    } catch (saveError) {
      setError(describeError(saveError));
    } finally {
      setBusy(false);
    }
  }

  async function refreshRecords(): Promise<void> {
    try {
      setRecords(await store.listWatchRecords(80));
      setError(null);
    } catch (refreshError) {
      setError(describeError(refreshError));
    }
  }

  const runningLabel = useMemo(() => {
    if (status === null) return "读取中";
    if (!status.settings.enabled) return "已关闭";
    return status.running
      ? `运行中 · ${status.activeDirectories.length} 个目录`
      : "已开启 · 未监听";
  }, [status]);

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        group="能力与自动化"
        title="自动派活"
        summary="监听指定目录，新文件按模板生成工单，并复用现有的风险判定与能力路由。"
        status={
          <>
            <StatusChip
              tone={
                status === null
                  ? "neutral"
                  : status.settings.enabled
                    ? status.running
                      ? "live"
                      : "warn"
                    : "neutral"
              }
            >
              {runningLabel}
            </StatusChip>
            <StatusChip tone="neutral">规则 {draft.length} 条</StatusChip>
            <StatusChip tone={status?.settings.enabled ? "ok" : "neutral"}>
              {status?.settings.enabled ? "已开启" : "默认关闭"}
            </StatusChip>
          </>
        }
        meta={
          <>
            <span>已处理过的文件不会重复派活</span>
            <span>{records.length} 条触发记录</span>
          </>
        }
      />

      {error ? <NoticeBanner tone="error">{error}</NoticeBanner> : null}
      {notice ? <NoticeBanner tone="success">{notice}</NoticeBanner> : null}

      <div className="grid grid-cols-1 items-start gap-6 min-[1180px]:grid-cols-[minmax(0,1.25fr)_minmax(320px,.75fr)]">
        <div className="rounded-[10px] border border-desk-line bg-desk-surface p-4 shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-[12px] font-semibold">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(event) => {
                  const next = event.target.checked;
                  if (next && status?.settings.enabled !== true) {
                    setEnabled(true);
                    return;
                  }
                  setEnabled(next);
                }}
                className="size-3.5 accent-[var(--desk-teal,#0f766e)]"
              />
              开启自动派活
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void save()}
                className="inline-flex h-7 items-center gap-1.5 rounded-[5px] bg-desk-teal px-2.5 text-[11.5px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {busy ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="size-3.5" aria-hidden="true" />
                )}
                保存
              </button>
            </div>
          </div>

          <p className="mt-2 text-[11px] leading-[1.7] text-desk-muted">
            目录可写绝对路径，或相对 Kotana 数据目录。模板支持
            {" "}
            <code className="rounded bg-desk-surface-2 px-1">{"{{fileName}}"}</code>
            {" "}
            <code className="rounded bg-desk-surface-2 px-1">{"{{filePath}}"}</code>
            {" "}
            <code className="rounded bg-desk-surface-2 px-1">{"{{fileDir}}"}</code>
            {" "}
            <code className="rounded bg-desk-surface-2 px-1">{"{{modifiedAt}}"}</code>
            。文件写完且指纹未处理过才会触发。
          </p>

          <div className="mt-4 flex flex-col gap-3">
            {draft.length === 0 ? (
              <div className="rounded-[6px] border border-dashed border-desk-line px-3 py-6 text-center text-[11.5px] text-desk-muted">
                还没有规则；点下方「新增规则」加一条目录规则，再保存。
              </div>
            ) : null}

            {draft.map((rule, index) => (
              <div
                key={rule.key}
                className="rounded-[8px] border border-desk-line bg-white p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] font-semibold text-desk-muted">
                    规则 {index + 1}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((current) =>
                        current.filter((item) => item.key !== rule.key),
                      )
                    }
                    className="inline-flex items-center gap-1 text-[11px] text-desk-red transition-opacity hover:opacity-80"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    删除
                  </button>
                </div>

                <div className="mt-2 grid grid-cols-2 gap-2 max-[760px]:grid-cols-1">
                  <Field label="规则名称">
                    <input
                      value={rule.name}
                      onChange={(event) =>
                        patchRule(rule.key, { name: event.target.value })
                      }
                      placeholder="例如：会议记录整理"
                      className="h-7 w-full rounded-[5px] border border-desk-line bg-white px-2 text-[11.5px] outline-none focus:border-desk-teal"
                    />
                  </Field>
                  <Field label="监听目录">
                    <input
                      value={rule.directory}
                      onChange={(event) =>
                        patchRule(rule.key, { directory: event.target.value })
                      }
                      placeholder="D:\\meetings"
                      className="h-7 w-full rounded-[5px] border border-desk-line bg-white px-2 font-mono text-[11px] outline-none focus:border-desk-teal"
                    />
                  </Field>
                  <Field label="文件名模式">
                    <input
                      value={rule.pattern ?? "*"}
                      onChange={(event) =>
                        patchRule(rule.key, { pattern: event.target.value })
                      }
                      placeholder="*.md 或 *"
                      className="h-7 w-full rounded-[5px] border border-desk-line bg-white px-2 font-mono text-[11px] outline-none focus:border-desk-teal"
                    />
                  </Field>
                  <Field label="状态">
                    <label className="flex h-7 items-center gap-2 text-[11.5px]">
                      <input
                        type="checkbox"
                        checked={rule.enabled !== false}
                        onChange={(event) =>
                          patchRule(rule.key, { enabled: event.target.checked })
                        }
                        className="size-3.5 accent-[var(--desk-teal,#0f766e)]"
                      />
                      启用这条规则
                    </label>
                  </Field>
                </div>

                <Field label="任务模板" className="mt-2">
                  <textarea
                    value={rule.promptTemplate}
                    onChange={(event) =>
                      patchRule(rule.key, { promptTemplate: event.target.value })
                    }
                    rows={2}
                    placeholder="把 {{filePath}} 整理成摘要"
                    className="w-full resize-y rounded-[5px] border border-desk-line bg-white px-2 py-1.5 text-[11.5px] leading-[1.6] outline-none focus:border-desk-teal"
                  />
                </Field>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() =>
              setDraft((current) => [...current, createDraftRule(current.length)])
            }
            className="mt-3 inline-flex h-7 items-center gap-1.5 rounded-[5px] border border-desk-line px-2.5 text-[11.5px] text-desk-ink-2 transition-colors hover:bg-desk-surface-2"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            新增规则
          </button>
        </div>

        <div className="min-w-0 rounded-[10px] border border-desk-line bg-desk-surface p-4 shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[13px] font-semibold">触发记录</h2>
            <button
              type="button"
              onClick={() => void refreshRecords()}
              className="inline-flex items-center gap-1 text-[11px] text-desk-muted transition-colors hover:text-desk-ink"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              刷新
            </button>
          </div>

          <div className="mt-3 flex max-h-[70vh] flex-col gap-2 overflow-auto">
            {loading ? (
              <StateView kind="loading" title="正在读取自动派活设置…" />
            ) : records.length === 0 ? (
              <EmptyState
                title="还没有触发记录"
                hint="开启后，新文件命中规则就会出现在这里。"
              />
            ) : null}

            {records.map((record) => (
              <article
                key={record.id}
                className="rounded-[7px] border border-desk-line bg-white px-3 py-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[11.5px] font-semibold">
                      {record.fileName}
                    </div>
                    <div className="mt-0.5 truncate text-[10.5px] text-desk-muted">
                      {record.ruleName} · {formatShortDateTime(record.updatedAt)}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-[3px] border px-1.5 py-px text-[10.5px] ${
                      STATUS_STYLE[record.status]
                    }`}
                  >
                    {STATUS_LABEL[record.status]}
                  </span>
                </div>

                <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-desk-muted">
                  {record.dispatchId ? <span>工单 {record.dispatchId}</span> : null}
                  {record.agentName ? (
                    <span>
                      执行者 {record.agentName}
                      {record.capabilityLabel ? ` · ${record.capabilityLabel}` : ""}
                    </span>
                  ) : null}
                </div>

                {record.error || record.message ? (
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-[11px] leading-[1.6] text-desk-ink-2">
                    {record.error ?? record.message}
                  </p>
                ) : null}

                <details className="mt-1.5">
                  <summary className="cursor-pointer text-[10.5px] text-desk-muted">
                    任务原文与路径
                  </summary>
                  <p className="mt-1 whitespace-pre-wrap break-all rounded-[4px] bg-desk-surface-2 px-2 py-1 text-[10.5px] leading-[1.6] text-desk-ink-2">
                    {record.taskText}
                    {"\n"}
                    {record.filePath}
                  </p>
                </details>
              </article>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/** 表单字段外壳。 */
function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={`flex flex-col gap-1 ${className ?? ""}`}>
      <span className="text-[10.5px] text-desk-muted">{label}</span>
      {children}
    </label>
  );
}

/** 提取可读错误。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
