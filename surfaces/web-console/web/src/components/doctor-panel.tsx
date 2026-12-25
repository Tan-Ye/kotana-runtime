import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  Loader2,
  RefreshCw,
  XCircle,
} from "lucide-react";
import type {
  DiagnosticsExportView,
  DiagnosticsPreviewView,
  SelfCheckCheckView,
  SelfCheckResultView,
  SelfCheckStatus,
} from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { NoticeBanner, StatusChip } from "@/components/desk-ui";

/** 自检与诊断面板的可注入动作；按钮只通过这里访问主程序。 */
export interface DoctorActions {
  readonly onRun: () => Promise<SelfCheckResultView>;
  readonly onPreview: (days: number) => Promise<DiagnosticsPreviewView>;
  readonly onExport: (days: number) => Promise<DiagnosticsExportView>;
}

/** 自检结论的图标与配色。 */
function StatusIcon({
  status,
  className,
}: {
  status: SelfCheckStatus;
  className?: string;
}) {
  if (status === "pass") {
    return <CheckCircle2 className={className ?? "size-3.5 text-desk-teal"} />;
  }
  if (status === "warn") {
    return <AlertTriangle className={className ?? "size-3.5 text-desk-amber"} />;
  }
  return <XCircle className={className ?? "size-3.5 text-desk-red"} />;
}

/** 状态中文文案。 */
export function doctorStatusLabel(status: SelfCheckStatus): string {
  switch (status) {
    case "pass":
      return "通过";
    case "warn":
      return "警告";
    case "fail":
      return "失败";
  }
}

/** 字节数可读形式。 */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

/**
 * 自检与诊断面板。
 *
 * 设置中心与启动失败页共用：展示最近一次自检、逐项修复建议，并支持
 * 重新自检、预览诊断包内容与导出。
 */
export function DoctorPanel({
  doctor,
  actions,
  onEnter,
  compact = false,
}: {
  doctor: SelfCheckResultView | null;
  actions: DoctorActions;
  onEnter?: () => void;
  compact?: boolean;
}) {
  const [days, setDays] = useState(3);
  const [running, setRunning] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [preview, setPreview] = useState<DiagnosticsPreviewView | null>(null);
  const [exported, setExported] = useState<DiagnosticsExportView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = running || previewing || exporting;

  async function run(): Promise<void> {
    setRunning(true);
    setError(null);
    setNotice(null);
    try {
      await actions.onRun();
      setPreview(null);
      setExported(null);
      setNotice("自检已完成。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setRunning(false);
    }
  }

  async function doPreview(): Promise<void> {
    setPreviewing(true);
    setError(null);
    setNotice(null);
    try {
      setPreview(await actions.onPreview(days));
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setPreviewing(false);
    }
  }

  async function doExport(): Promise<void> {
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const result = await actions.onExport(days);
      setExported(result);
      setNotice("诊断包已生成。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setExporting(false);
    }
  }

  return (
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-desk-line bg-desk-surface-2 px-4 py-3">
        <h2 className="text-[13px] font-semibold text-desk-ink">自检与诊断</h2>
        {doctor ? (
          <span className="flex items-center gap-1.5 text-[11.5px] text-desk-muted">
            <StatusIcon status={doctor.overall} />
            {doctorStatusLabel(doctor.overall)}
            <span className="font-mono text-[11px]">{doctor.checkedAt}</span>
          </span>
        ) : (
          <span className="text-[11.5px] text-desk-muted">本次启动还没做自检</span>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void run()}
          className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
        >
          {running ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="size-3.5" aria-hidden="true" />
          )}
          重新自检
        </button>
        {onEnter ? (
          <button
            type="button"
            onClick={onEnter}
            className="inline-flex h-8 items-center rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:text-desk-ink"
          >
            仍然进入
          </button>
        ) : null}
      </header>

      {doctor ? (
        <ul className="divide-y divide-desk-line">
          {doctor.checks.map((check) => (
            <CheckRow key={check.id} check={check} />
          ))}
        </ul>
      ) : (
        <p className="px-4 py-4 text-[12px] leading-6 text-desk-muted">
          点「重新自检」会检查数据目录、控制面端口、版本、模型服务、执行者、模型目录与磁盘空间；
          有问题的项目会附上修复建议。
        </p>
      )}

      <div className="space-y-3 border-t border-desk-line bg-desk-surface-2/50 px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] text-desk-muted">诊断范围</span>
          <select
            value={days}
            disabled={busy}
            onChange={(event) => {
              setDays(Number(event.target.value));
              setPreview(null);
              setExported(null);
            }}
            className="h-8 rounded-xl border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
          >
            <option value={1}>最近 24 小时</option>
            <option value={3}>最近 3 天</option>
            <option value={7}>最近 7 天</option>
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={() => void doPreview()}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
          >
            {previewing ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <FileArchive className="size-3.5" aria-hidden="true" />
            )}
            预览内容
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void doExport()}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {exporting ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="size-3.5" aria-hidden="true" />
            )}
            导出诊断包
          </button>
          {preview ? (
            <span className="font-mono text-[11px] text-desk-muted">
              未压缩 {formatBytes(preview.totalBytes)} · 预计压缩{" "}
              {formatBytes(preview.estimatedZipBytes)} · 上限{" "}
              {formatBytes(preview.maxBytes)}
            </span>
          ) : null}
        </div>

        {preview ? (
          <div className="rounded-xl border border-desk-line bg-desk-surface px-3.5 py-2.5 text-[11.5px] leading-5">
            <p className="font-semibold text-desk-ink">将包含</p>
            <ul className="mt-1 space-y-0.5 text-desk-ink-2">
              {preview.entries.map((entry) => (
                <li key={entry.path} className="font-mono text-[11px]">
                  {entry.path} · {entry.source} · {formatBytes(entry.bytes)}
                  {entry.truncated ? " · 已截断" : ""}
                  {entry.notes && entry.notes.length > 0
                    ? `（${entry.notes.join("；")}）`
                    : ""}
                </li>
              ))}
            </ul>
            <p className="mt-2.5 font-semibold text-desk-ink">不会包含</p>
            <ul className="mt-1 space-y-0.5 text-desk-muted">
              {preview.excluded.map((item) => (
                <li key={item.path}>
                  <span className="font-mono text-[11px]">{item.path}</span>：
                  {item.reason}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {exported ? (
          <div className="rounded-xl border border-desk-teal/30 bg-desk-teal-soft px-3.5 py-2.5 text-[11.5px] leading-5 text-desk-teal">
            诊断包已写入：
            <span className="ml-1 break-all font-mono text-[11px]">
              {exported.archivePath}
            </span>
            <span className="ml-1">（{formatBytes(exported.bytes)}）</span>
          </div>
        ) : null}

        {error ? <NoticeBanner tone="error">{error}</NoticeBanner> : null}
        {notice ? <NoticeBanner tone="success">{notice}</NoticeBanner> : null}

        {!compact ? (
          <p className="text-[11.5px] leading-5 text-desk-muted">
            诊断包只包含脱敏后的日志、控制面审计、健康快照与环境版本，不含 API
            Key、消息正文全文或用户文件内容；时间范围最多 14 天，单来源与整包体积都有上限。
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** 自检与诊断一级页签：把最近结论和可做的修复放在第一屏。 */
export function DoctorView({
  doctor,
  actions,
}: {
  doctor: SelfCheckResultView | null;
  actions: DoctorActions;
}) {
  const failCount =
    doctor?.checks.filter((check) => check.status === "fail").length ?? 0;
  const warnCount =
    doctor?.checks.filter((check) => check.status === "warn").length ?? 0;

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        group="系统"
        title="自检与诊断"
        summary={
          doctor === null
            ? "本次启动还没做自检。先跑一次，确认数据目录、模型服务和执行者都能用。"
            : doctor.overall === "pass"
              ? "自检通过；需要换机器或反馈问题时，可以导出诊断包。"
              : "自检发现问题；先处理失败项，再导出诊断包给维护者。"
        }
        status={
          doctor === null ? (
            <StatusChip tone="neutral">未自检</StatusChip>
          ) : (
            <>
              <StatusChip
                tone={
                  doctor.overall === "pass"
                    ? "ok"
                    : doctor.overall === "warn"
                      ? "warn"
                      : "bad"
                }
              >
                {doctorStatusLabel(doctor.overall)}
              </StatusChip>
              {failCount > 0 ? (
                <StatusChip tone="bad">{failCount} 项失败</StatusChip>
              ) : null}
              {warnCount > 0 ? (
                <StatusChip tone="warn">{warnCount} 项警告</StatusChip>
              ) : null}
            </>
          )
        }
        meta={doctor ? <span className="font-mono">{doctor.checkedAt}</span> : undefined}
      />
      <DoctorPanel doctor={doctor} actions={actions} />
    </section>
  );
}

/** 单个检查项。 */
function CheckRow({ check }: { check: SelfCheckCheckView }) {
  return (
    <li className="flex gap-3 px-4 py-3">
      <StatusIcon
        status={check.status}
        className={`mt-0.5 size-4 shrink-0 ${statusText(check.status)}`}
      />
      <div className="min-w-0">
        <p className="text-[12.5px] font-semibold text-desk-ink">
          {check.title}
          {check.blocking && check.status === "fail" ? (
            <span className="ml-2 rounded-md bg-desk-red-soft px-1.5 py-0.5 text-[10.5px] font-medium text-desk-red">
              阻塞启动
            </span>
          ) : null}
        </p>
        <p className="mt-0.5 text-[12px] leading-5 text-desk-ink-2">
          {check.summary}
        </p>
        {check.status !== "pass" && check.remediation ? (
          <p className="mt-1 text-[11.5px] leading-5 text-desk-teal">
            修复建议：{check.remediation}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/** 状态文字颜色。 */
function statusText(status: SelfCheckStatus): string {
  if (status === "pass") return "text-desk-teal";
  if (status === "warn") return "text-desk-amber";
  return "text-desk-red";
}

/** 启动失败时展示的可操作整页。 */
export function DoctorFailureView({
  doctor,
  actions,
  onEnter,
}: {
  doctor: SelfCheckResultView;
  actions: DoctorActions;
  onEnter: () => void;
}) {
  return (
    <main className="flex min-h-full items-start justify-center overflow-auto bg-background px-6 py-10">
      <div className="w-full max-w-3xl space-y-4">
        <header className="space-y-1">
          <h1 className="text-[20px] font-semibold tracking-[-.01em] text-desk-ink">
            Kotana 启动自检未通过
          </h1>
          <p className="text-[12.5px] leading-6 text-desk-muted">
            {doctor.blocking
              ? "存在阻塞项失败。请按下面的建议处理后重启 Kotana；也可以先导出诊断包用于排查。"
              : "部分检查未通过，Kotana 仍可运行，但相关功能可能不可用。请按建议修复，或仍然进入值班台。"}
          </p>
        </header>
        <DoctorPanel doctor={doctor} actions={actions} onEnter={onEnter} compact />
      </div>
    </main>
  );
}

/** 把异常转成可展示的一句话。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "发生了未知错误。重试一次；如果还不行，打开运行日志看看原因。";
}
