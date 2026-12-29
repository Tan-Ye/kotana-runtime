import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Download,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import {
  EmptyState,
  NoticeBanner,
  PanelHead,
  StatusChip,
} from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import type {
  BackupInspectionView,
  BackupResultView,
  ClearPreviewView,
  ClearResultView,
  FactLogId,
  RestoreResultView,
  RestoreStrategyView,
  StorageHealthReport,
  StorageLogsClearResult,
} from "@/lib/types";

/**
 * 数据与备份：导出迁移归档、校验恢复、清除本地数据。
 *
 * 归档格式与校验逻辑都在 data-backup 包内；页面只负责收集路径、
 * 展示摘要与要求用户做明确选择。
 */
export function DataView({
  createBackup,
  inspectBackup,
  restoreBackup,
  previewClear,
  clearLocalData,
  storageHealth,
  onRefreshStorageHealth,
  onClearFactLogs,
}: {
  createBackup: (
    outputPath?: string,
    passphrase?: string,
  ) => Promise<BackupResultView>;
  inspectBackup: (
    archivePath: string,
    passphrase?: string,
  ) => Promise<BackupInspectionView>;
  restoreBackup: (
    archivePath: string,
    strategy?: RestoreStrategyView,
    passphrase?: string,
  ) => Promise<RestoreResultView>;
  previewClear: () => Promise<ClearPreviewView>;
  clearLocalData: (confirmation: string) => Promise<ClearResultView>;
  storageHealth: StorageHealthReport | null;
  onRefreshStorageHealth: () => Promise<StorageHealthReport | null>;
  onClearFactLogs: (ids: readonly FactLogId[]) => Promise<StorageLogsClearResult>;
}) {
  const [selectedLogIds, setSelectedLogIds] = useState<readonly FactLogId[]>([]);
  const [logsRefreshing, setLogsRefreshing] = useState(false);
  const [confirmLogsOpen, setConfirmLogsOpen] = useState(false);
  const [logsClearing, setLogsClearing] = useState(false);
  const [logsClearResult, setLogsClearResult] =
    useState<StorageLogsClearResult | null>(null);

  // 报告到达或超阈值集合变化时，自动预勾选超阈值项（不会强行覆盖用户后续清空选择）。
  useEffect(() => {
    if (storageHealth === null) return;
    setSelectedLogIds((current) => {
      if (current.length > 0) {
        const existing = new Set(
          storageHealth.entries.filter((e) => e.exists).map((e) => e.id),
        );
        return current.filter((id) => existing.has(id));
      }
      return storageHealth.exceededIds;
    });
  }, [storageHealth]);

  const [backupPath, setBackupPath] = useState("");
  const [backupPassphrase, setBackupPassphrase] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupResult, setBackupResult] = useState<BackupResultView | null>(null);

  const [archivePath, setArchivePath] = useState("");
  const [archivePassphrase, setArchivePassphrase] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [inspection, setInspection] = useState<BackupInspectionView | null>(null);
  const [strategy, setStrategy] = useState<RestoreStrategyView>("overwrite");
  const [restoring, setRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreResultView | null>(null);

  const [preview, setPreview] = useState<ClearPreviewView | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [confirmClearText, setConfirmClearText] = useState("");
  const [clearing, setClearing] = useState(false);
  const [clearResult, setClearResult] = useState<ClearResultView | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function runBackup(): Promise<void> {
    setBackupBusy(true);
    setError(null);
    setBackupResult(null);

    try {
      const result = await createBackup(
        backupPath.trim() || undefined,
        backupPassphrase.length > 0 ? backupPassphrase : undefined,
      );
      setBackupResult(result);
      setBackupPassphrase("");
      setNotice(
        `已导出备份（${result.encrypted ? "加密" : "明文"}）：${result.archivePath}`,
      );
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setBackupBusy(false);
    }
  }

  async function runInspect(): Promise<void> {
    const target = archivePath.trim();

    if (!target) {
      setError("请填写归档路径。");
      return;
    }

    setInspecting(true);
    setError(null);
    setInspection(null);
    setRestoreResult(null);

    try {
      setInspection(
        await inspectBackup(
          target,
          archivePassphrase.length > 0 ? archivePassphrase : undefined,
        ),
      );
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setInspecting(false);
    }
  }

  async function runRestore(): Promise<void> {
    const target = archivePath.trim();

    if (!target) {
      setError("请填写归档路径。");
      return;
    }

    setRestoring(true);
    setError(null);

    try {
      const result = await restoreBackup(
        target,
        strategy,
        archivePassphrase.length > 0 ? archivePassphrase : undefined,
      );
      setRestoreResult(result);
      setArchivePassphrase("");
      setNotice("恢复完成；建议重启 Kotana 让数据完整生效。");
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setRestoring(false);
    }
  }

  async function runPreview(): Promise<void> {
    setPreviewBusy(true);
    setError(null);
    setClearResult(null);
    setConfirmClearOpen(false);
    setConfirmClearText("");

    try {
      setPreview(await previewClear());
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setPreviewBusy(false);
    }
  }

  function openClearConfirm(): void {
    if (preview === null) return;
    const existing = preview.entries.filter((entry) => entry.exists);
    if (existing.length === 0) {
      setNotice("没有可清除的本地数据，无需操作。");
      return;
    }
    setConfirmClearText("");
    setConfirmClearOpen(true);
    setError(null);
  }

  async function confirmClear(): Promise<void> {
    if (confirmClearText.trim() !== "DELETE") {
      setError("请输入 DELETE 确认清除，数据没有改动。");
      return;
    }

    setClearing(true);
    setError(null);

    try {
      const result = await clearLocalData("DELETE");
      setClearResult(result);
      setPreview(null);
      setConfirmClearOpen(false);
      setConfirmClearText("");
      setNotice(`已删除 ${result.deleted.length} 项本地数据。`);
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setClearing(false);
    }
  }

  async function refreshStorage(): Promise<void> {
    setLogsRefreshing(true);
    setError(null);
    try {
      await onRefreshStorageHealth();
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setLogsRefreshing(false);
    }
  }

  function toggleLogId(id: FactLogId): void {
    setSelectedLogIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  async function confirmClearLogs(): Promise<void> {
    if (selectedLogIds.length === 0) {
      setError("请至少勾选一项要清理的事实日志。");
      return;
    }

    setLogsClearing(true);
    setError(null);
    setLogsClearResult(null);

    try {
      const result = await onClearFactLogs(selectedLogIds);
      setLogsClearResult(result);
      setConfirmLogsOpen(false);
      setSelectedLogIds([]);
      setNotice(
        `已清理 ${result.clearedIds.length} 项事实日志，释放 ${formatBytes(result.freedBytes)}（${result.clearedLines.toLocaleString("zh-CN")} 条）。`,
      );
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setLogsClearing(false);
    }
  }

  const existingPreviewEntries =
    preview?.entries.filter((entry) => entry.exists) ?? [];

  return (
    <section className="flex min-h-full flex-col gap-4">
      <PageHeader
        group="系统"
        title="数据与备份"
        summary="换机器或重装前导出一次归档；恢复会先校验完整性与版本，再自动备份现有数据。归档不包含 API Key、QQ 密钥或其他凭据。"
        status={
          <>
            <StatusChip tone="neutral">数据留本机</StatusChip>
            <StatusChip tone="neutral">归档带校验</StatusChip>
            <StatusChip tone="warn">恢复与清除需明确确认</StatusChip>
          </>
        }
        meta={<span>包格式由 data-backup 校验；清除不可恢复</span>}
      />

      {error ? <NoticeBanner tone="error">{error}</NoticeBanner> : null}
      {notice ? <NoticeBanner tone="success">{notice}</NoticeBanner> : null}

      <section
        className={`flex flex-col overflow-hidden rounded-2xl border bg-desk-surface ${
          storageHealth?.status === "warn"
            ? "border-desk-amber/50"
            : "border-desk-line"
        }`}
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="JSONL 事实日志容量监控与清理"
          hint={
            storageHealth === null
              ? "正在统计…"
              : `总计 ${formatBytes(storageHealth.totalBytes)} / ${storageHealth.totalLines.toLocaleString("zh-CN")} 条（阈值 ${formatBytes(storageHealth.thresholds.maxTotalBytes)} / ${storageHealth.thresholds.maxTotalLines.toLocaleString("zh-CN")} 条）`
          }
          right={
            <button
              type="button"
              onClick={() => void refreshStorage()}
              disabled={logsRefreshing}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] text-desk-ink-2 transition-colors hover:bg-desk-surface-2 hover:text-desk-ink disabled:opacity-50"
            >
              {logsRefreshing ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="size-3.5" aria-hidden="true" />
              )}
              刷新统计
            </button>
          }
        />
        <div className="flex flex-col gap-3 p-4">
          {storageHealth === null ? (
            <p className="text-[12px] text-desk-muted">尚未获取到事实日志统计。</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <p
                  className={
                    storageHealth.status === "warn"
                      ? "font-medium text-desk-amber"
                      : "text-desk-ink-2"
                  }
                >
                  {storageHealth.summary}
                </p>
                <StatusChip
                  tone={storageHealth.status === "warn" ? "warn" : "ok"}
                >
                  {storageHealth.status === "warn" ? "超过预警阈值" : "容量正常"}
                </StatusChip>
              </div>

              <div className="grid gap-1.5 text-[12px] text-desk-ink-2">
                {storageHealth.entries.map((entry) => {
                  const checked = selectedLogIds.includes(entry.id);
                  return (
                    <label
                      key={entry.id}
                      className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 ${
                        !entry.exists
                          ? "border-dashed border-desk-line text-desk-muted"
                          : entry.exceeded
                            ? "cursor-pointer border-desk-amber/45 bg-desk-amber-soft/60"
                            : "cursor-pointer border-desk-line bg-desk-surface-2"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <input
                          type="checkbox"
                          disabled={!entry.exists || logsClearing}
                          checked={checked}
                          onChange={() => toggleLogId(entry.id)}
                          className="size-3.5 accent-desk-teal disabled:opacity-40"
                        />
                        <span className="min-w-0">
                          <span className="font-medium text-desk-ink">
                            {entry.label}
                          </span>
                          <span className="ml-1.5 break-all font-mono text-[10.5px] text-desk-muted">
                            {entry.relativePath}
                          </span>
                          <span className="block text-[11px] text-desk-muted">
                            {entry.description}
                          </span>
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
                        {entry.exists ? (
                          <>
                            <span>
                              {formatBytes(entry.bytes)} ·{" "}
                              {entry.lines.toLocaleString("zh-CN")} 条
                            </span>
                            {entry.exceeded ? (
                              <span className="rounded-md border border-desk-amber/40 bg-desk-amber-soft px-1.5 py-0.5 text-[10.5px] font-semibold text-desk-amber">
                                超阈值
                              </span>
                            ) : null}
                          </>
                        ) : (
                          <span>还没有文件</span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-desk-muted">
                  单文件阈值：{formatBytes(storageHealth.thresholds.maxFileBytes)} /{" "}
                  {storageHealth.thresholds.maxFileLines.toLocaleString("zh-CN")} 条。只清理勾选项，不会改动会话、长期记忆、配置与 QQ 凭据。
                </span>
              </div>

              {confirmLogsOpen ? (
                <div
                  role="alertdialog"
                  aria-label="确认清理选中事实日志"
                  className="rounded-xl border border-desk-amber/45 bg-desk-amber-soft p-3.5 text-[12px]"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0 text-desk-amber"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-desk-amber">
                        确认清理已选中的 {selectedLogIds.length} 项 JSONL 事实日志？
                      </p>
                      <p className="mt-1 text-[11.5px] leading-5 text-desk-ink-2">
                        清理后对应历史记录将无法在值班台查看（建议先在下方「导出备份」归档）。会话、长期记忆、设置与 QQ 凭据均不会受影响。
                      </p>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={logsClearing}
                          onClick={() => void confirmClearLogs()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-desk-amber px-3 text-[11.5px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                        >
                          {logsClearing ? (
                            <Loader2
                              className="size-3.5 animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          )}
                          确认清理
                        </button>
                        <button
                          type="button"
                          disabled={logsClearing}
                          onClick={() => setConfirmLogsOpen(false)}
                          className="h-8 rounded-lg border border-desk-line-2 bg-desk-surface px-3 text-[11.5px] font-medium text-desk-ink-2 transition hover:text-desk-ink disabled:opacity-50"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={selectedLogIds.length === 0 || logsClearing}
                    onClick={() => {
                      setConfirmLogsOpen(true);
                      setError(null);
                    }}
                    className="inline-flex h-8 w-fit items-center gap-1.5 rounded-xl border border-desk-amber/45 bg-desk-amber-soft px-3.5 text-[12px] font-semibold text-desk-amber transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    清理选中日志（{selectedLogIds.length}）
                  </button>
                  {logsClearResult !== null ? (
                    <span className="text-[11.5px] text-desk-teal">
                      上次清理释放 {formatBytes(logsClearResult.freedBytes)}（
                      {logsClearResult.clearedLines.toLocaleString("zh-CN")} 条）
                    </span>
                  ) : null}
                </div>
              )}
            </>
          )}
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <section
          className="flex flex-col overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead title="导出备份" hint="会话、记忆、审批、派活、用量与设置" />
          <div className="flex flex-col gap-3 p-4">
            <label className="flex flex-col gap-1 text-[11.5px] text-desk-muted">
              导出位置（可选）
              <input
                value={backupPath}
                onChange={(event) => setBackupPath(event.target.value)}
                placeholder="留空写入数据目录 backups/；也可填绝对路径"
                className="h-8 rounded-xl border border-desk-line bg-desk-surface-2 px-3 text-[12px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11.5px] text-desk-muted">
              口令（可选）
              <input
                type="password"
                value={backupPassphrase}
                onChange={(event) => setBackupPassphrase(event.target.value)}
                placeholder="留空导出明文归档；填写后 AES-256-GCM 加密"
                autoComplete="new-password"
                className="h-8 rounded-xl border border-desk-line bg-desk-surface-2 px-3 text-[12px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface"
              />
            </label>
            <p className="text-[11px] leading-5 text-desk-muted">
              口令只用于本次加密，不写入归档、日志或审计；遗失后无法恢复该归档。
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => void runBackup()}
                disabled={backupBusy}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {backupBusy ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="size-3.5" aria-hidden="true" />
                )}
                导出备份
              </button>
              <span className="text-[11.5px] text-desk-muted">
                归档带 schema 版本、清单与校验和
              </span>
            </div>

            {backupResult !== null ? (
              <div className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2.5 text-[11.5px] leading-5 text-desk-ink-2">
                <p className="break-all font-mono text-[11px] text-desk-ink">
                  {backupResult.archivePath}
                </p>
                <p>
                  {backupResult.fileCount} 个文件 ·{" "}
                  {formatBytes(backupResult.totalBytes)} · {backupResult.createdAt}
                </p>
                <p
                  className={
                    backupResult.encrypted ? "text-desk-teal" : "text-desk-amber"
                  }
                >
                  {backupResult.encrypted
                    ? "已加密（AES-256-GCM）"
                    : "未加密（明文）"}
                </p>
                {backupResult.excluded.length > 0 ? (
                  <p className="text-desk-amber">
                    已排除 {backupResult.excluded.length} 个含凭据的文件：
                    {backupResult.excluded.map((item) => item.path).join("、")}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>

        <section
          className="flex flex-col overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead title="从归档恢复" hint="先校验，再选择合并或覆盖" />
          <div className="flex flex-col gap-3 p-4">
            <label className="flex flex-col gap-1 text-[11.5px] text-desk-muted">
              归档路径
              <input
                value={archivePath}
                onChange={(event) => setArchivePath(event.target.value)}
                placeholder="例如 D:\kotana-backup-2026-12-09.json"
                className="h-8 rounded-xl border border-desk-line bg-desk-surface-2 px-3 font-mono text-[11.5px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11.5px] text-desk-muted">
              口令（加密归档必填）
              <input
                type="password"
                value={archivePassphrase}
                onChange={(event) => setArchivePassphrase(event.target.value)}
                placeholder="明文归档留空；加密归档必须填写"
                autoComplete="current-password"
                className="h-8 rounded-xl border border-desk-line bg-desk-surface-2 px-3 text-[12px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal focus:bg-desk-surface"
              />
            </label>
            <p className="text-[11px] leading-5 text-desk-muted">
              口令只在本次检查和恢复中使用，不写入日志与审计。
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void runInspect()}
                disabled={inspecting}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
              >
                {inspecting ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="size-3.5" aria-hidden="true" />
                )}
                检查归档
              </button>
            </div>

            {inspection !== null ? (
              inspection.compatible ? (
                <div className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2.5 text-[11.5px] leading-5 text-desk-ink-2">
                  <p
                    className={
                      inspection.encrypted ? "text-desk-teal" : "text-desk-amber"
                    }
                  >
                    {inspection.encrypted
                      ? "该归档已加密（AES-256-GCM），口令校验通过。"
                      : "该归档未加密（明文），恢复不需要口令。"}
                  </p>
                  <p>
                    {inspection.manifest.fileCount} 个文件 ·{" "}
                    {formatBytes(inspection.manifest.totalBytes)} · 数据版本{" "}
                    {inspection.manifest.dataSchemaVersion} ·{" "}
                    {inspection.manifest.createdAt}
                  </p>
                  {inspection.conflicts.length > 0 ? (
                    <>
                      <p className="mt-1.5 font-medium text-desk-amber">
                        与本地冲突 {inspection.conflicts.length} 个文件
                      </p>
                      <p className="break-all font-mono text-[10.5px] text-desk-muted">
                        {inspection.conflicts
                          .slice(0, 8)
                          .map((item) => item.path)
                          .join("、")}
                      </p>
                      <div className="mt-2 flex flex-col gap-1.5 text-[11.5px]">
                        <label className="inline-flex cursor-pointer items-center gap-2">
                          <input
                            type="radio"
                            name="restore-strategy"
                            checked={strategy === "merge"}
                            onChange={() => setStrategy("merge")}
                            className="size-3.5 accent-desk-teal"
                          />
                          合并：JSONL 追加新记录，其它文件保留本地
                        </label>
                        <label className="inline-flex cursor-pointer items-center gap-2">
                          <input
                            type="radio"
                            name="restore-strategy"
                            checked={strategy === "overwrite"}
                            onChange={() => setStrategy("overwrite")}
                            className="size-3.5 accent-desk-teal"
                          />
                          覆盖：按归档替换
                        </label>
                      </div>
                    </>
                  ) : (
                    <p className="mt-1 text-desk-muted">
                      没有同名文件，可直接写入。
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => void runRestore()}
                    disabled={restoring}
                    className="mt-2.5 inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {restoring ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Upload className="size-3.5" aria-hidden="true" />
                    )}
                    开始恢复
                  </button>
                  <p className="mt-1.5 text-[11px] text-desk-muted">
                    恢复前会自动把现有数据备份到 backups/。
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-desk-red/30 bg-desk-red-soft px-3 py-2.5 text-[11.5px] leading-5 text-desk-red">
                  无法恢复：{inspection.reason}；换一份归档，或核对口令后再试。
                </div>
              )
            ) : null}

            {restoreResult !== null ? (
              <div className="rounded-xl border border-desk-teal/30 bg-desk-teal-soft px-3 py-2.5 text-[11.5px] leading-5 text-desk-teal">
                <p>
                  恢复完成（{restoreResult.strategy === "merge" ? "合并" : "覆盖"}）：
                  写入 {restoreResult.restored.length} 个，合并{" "}
                  {restoreResult.merged.length} 个，跳过{" "}
                  {restoreResult.skipped.length} 个。
                </p>
                <p className="text-[11px]">
                  源归档：{restoreResult.encrypted ? "已加密" : "未加密（明文）"}
                </p>
                {restoreResult.restored.length > 0 ? (
                  <p className="break-all text-[11px] text-desk-ink-2">
                    写入：{restoreResult.restored.join("、")}
                  </p>
                ) : null}
                {restoreResult.merged.length > 0 ? (
                  <p className="break-all text-[11px] text-desk-ink-2">
                    合并：{restoreResult.merged.join("、")}
                  </p>
                ) : null}
                {restoreResult.autoBackupPath !== null ? (
                  <p className="break-all font-mono text-[10.5px]">
                    恢复前备份：{restoreResult.autoBackupPath}
                  </p>
                ) : null}
                {restoreResult.skipped.length > 0 ? (
                  <p className="text-desk-ink-2">
                    跳过：
                    {restoreResult.skipped
                      .map((item) => `${item.path}（${item.reason}）`)
                      .join("；")}
                  </p>
                ) : null}
                <p className="mt-1 font-semibold">建议重启 Kotana 让数据完整生效。</p>
              </div>
            ) : null}
          </div>
        </section>
      </div>

      <section
        className="flex flex-col overflow-hidden rounded-2xl border border-desk-red/30 bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="清除本地数据"
          hint="不可恢复；需要输入确认词"
          right={
            <button
              type="button"
              onClick={() => void runPreview()}
              disabled={previewBusy}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] text-desk-ink-2 transition-colors hover:bg-desk-red-soft hover:text-desk-red disabled:opacity-50"
            >
              {previewBusy ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Archive className="size-3.5" aria-hidden="true" />
              )}
              预览清除范围
            </button>
          }
        />
        <div className="flex flex-col gap-3 p-4">
          <p className="text-[12px] leading-5 text-desk-red">
            会删除会话、记忆、审批、工单、用量、引导与设置、日志、截图与 QQ 凭据；
            备份归档、采集器数据、桌宠与值班台缓存会保留。
          </p>

          {preview === null ? (
            <EmptyState
              title="先预览再清除"
              hint="预览只统计文件数量与大小，不会删除任何内容。"
              action={
                <button
                  type="button"
                  onClick={() => void runPreview()}
                  disabled={previewBusy}
                  className="rounded-xl border border-desk-line-2 bg-desk-surface px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-red hover:text-desk-red disabled:opacity-50"
                >
                  预览清除范围
                </button>
              }
            />
          ) : (
            <>
              <div className="grid gap-1.5 text-[12px] text-desk-ink-2">
                {preview.entries.map((entry) => (
                  <div
                    key={entry.id}
                    className={
                      entry.exists
                        ? "flex items-center justify-between gap-3 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2"
                        : "flex items-center justify-between gap-3 rounded-xl border border-dashed border-desk-line px-3 py-2 text-desk-muted"
                    }
                  >
                    <span>
                      {entry.label}
                      <span className="ml-1.5 font-mono text-[10.5px] text-desk-muted">
                        {entry.path}
                      </span>
                    </span>
                    <span className="font-mono text-[11px]">
                      {entry.exists
                        ? `${entry.fileCount} 个文件 · ${formatBytes(entry.totalBytes)}`
                        : "不存在"}
                    </span>
                  </div>
                ))}
              </div>

              <details className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[11.5px] text-desk-muted">
                <summary className="cursor-pointer font-medium">会保留的内容</summary>
                <ul className="mt-1.5 flex flex-col gap-1">
                  {preview.kept.map((item) => (
                    <li key={item.id}>
                      {item.label}（{item.path}）：{item.reason}
                    </li>
                  ))}
                </ul>
              </details>

              {confirmClearOpen ? (
                <div
                  role="alertdialog"
                  aria-label="确认清除本地数据"
                  className="rounded-xl border border-desk-red/40 bg-desk-red-soft p-3.5 text-[12px]"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0 text-desk-red"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-desk-red">
                        不可恢复操作：将清除 {existingPreviewEntries.length} 类本地数据
                      </p>
                      <p className="mt-1 text-[11.5px] leading-5 text-desk-ink-2">
                        备份归档与工具缓存会保留。确认继续请在下方输入{" "}
                        <code className="rounded bg-desk-surface px-1.5 py-0.5 font-mono text-desk-red">
                          DELETE
                        </code>
                        ：
                      </p>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={confirmClearText}
                          onChange={(event) => setConfirmClearText(event.target.value)}
                          placeholder="输入 DELETE"
                          aria-label="输入 DELETE 确认清除"
                          className="h-8 w-40 rounded-lg border border-desk-red/40 bg-desk-surface px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-red"
                        />
                        <button
                          type="button"
                          disabled={clearing || confirmClearText.trim() !== "DELETE"}
                          onClick={() => void confirmClear()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-desk-red px-3 text-[11.5px] font-semibold text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {clearing ? (
                            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          )}
                          确认清除
                        </button>
                        <button
                          type="button"
                          disabled={clearing}
                          onClick={() => {
                            setConfirmClearOpen(false);
                            setConfirmClearText("");
                          }}
                          className="h-8 rounded-lg border border-desk-line-2 bg-desk-surface px-3 text-[11.5px] font-medium text-desk-ink-2 transition hover:text-desk-ink disabled:opacity-50"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={openClearConfirm}
                  disabled={clearing}
                  className="inline-flex h-8 w-fit items-center gap-1.5 rounded-xl bg-desk-red px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  清除本地数据
                </button>
              )}
            </>
          )}

          {clearResult !== null ? (
            <div className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2.5 text-[11.5px] leading-5 text-desk-ink-2">
              <p>已删除 {clearResult.deleted.length} 项本地数据。</p>
              <p className="text-desk-muted">
                保留：{clearResult.kept.map((item) => item.label).join("、")}
              </p>
              <p className="mt-0.5 font-semibold text-desk-ink">
                请重启 Kotana；部分设置会重新生成默认值。
              </p>
            </div>
          ) : null}
        </div>
      </section>
    </section>
  );
}

/** 把异常转成可展示的一句话。 */
function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "操作没有完成，发生了未知错误；重试一次，或打开运行日志查看原因。";
}

/** 把字节数格式化成便于阅读的单位。 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
