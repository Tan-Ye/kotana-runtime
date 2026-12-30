import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Save, ShieldCheck } from "lucide-react";
import { EmptyState, PanelHead, StatusChip } from "@/components/desk-ui";
import { formatShortDateTime } from "@/lib/format";
import {
  ATTENTION_LABELS,
  DAY_PART_LABELS,
  USER_ACTIVITY_CATEGORY_LABELS,
  USER_PRESENCE_LABELS,
} from "@/lib/observer-helpers";
import type {
  AttentionFocusKind,
  EnvironmentSettingsView,
  SubjectIsolationAuditRecordView,
  UpdateEnvironmentSettingsInputView,
  WorldStateSnapshotView,
} from "@/lib/types";

/** 环境感知与主客体隔离页签所需操作面。 */
export interface ObserverEnvironmentActions {
  readonly getEnvironment: () => Promise<WorldStateSnapshotView>;
  readonly refreshEnvironment: () => Promise<WorldStateSnapshotView>;
  readonly updateEnvironmentSettings: (
    patch: UpdateEnvironmentSettingsInputView,
  ) => Promise<EnvironmentSettingsView>;
  readonly listEnvironmentAudits: (options?: {
    readonly limit?: number;
  }) => Promise<readonly SubjectIsolationAuditRecordView[]>;
}

/** 开发者观测层第 6 页签：环境感知与主客体隔离。 */
export function EnvironmentTab({
  busy,
  setBusy,
  setError,
  setNotice,
  actions,
}: {
  readonly busy: boolean;
  readonly setBusy: (v: boolean) => void;
  readonly setError: (v: string | null) => void;
  readonly setNotice: (v: string | null) => void;
  readonly actions: ObserverEnvironmentActions;
}) {
  const [snapshot, setSnapshot] = useState<WorldStateSnapshotView | null>(null);
  const [audits, setAudits] = useState<
    readonly SubjectIsolationAuditRecordView[]
  >([]);
  const [enabledDraft, setEnabledDraft] = useState(true);
  const [injectDraft, setInjectDraft] = useState(true);
  const [suppressDraft, setSuppressDraft] = useState(true);
  const [focusMinDraft, setFocusMinDraft] = useState("20");

  const applySnapshot = useCallback((next: WorldStateSnapshotView) => {
    setSnapshot(next);
    setEnabledDraft(next.settings.enabled);
    setInjectDraft(next.settings.injectToPrompt);
    setSuppressDraft(next.settings.suppressLightShareWhenOwnerFocused);
    setFocusMinDraft(String(Math.round(next.settings.focusThresholdMs / 60_000)));
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [nextSnap, nextAudits] = await Promise.all([
        actions.getEnvironment(),
        actions.listEnvironmentAudits({ limit: 30 }),
      ]);
      applySnapshot(nextSnap);
      setAudits([...nextAudits].reverse());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [actions, applySnapshot, setError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function saveSettings() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const minutes = Math.max(1, Math.min(240, Number(focusMinDraft) || 20));
      await actions.updateEnvironmentSettings({
        enabled: enabledDraft,
        injectToPrompt: injectDraft,
        suppressLightShareWhenOwnerFocused: suppressDraft,
        focusThresholdMs: minutes * 60_000,
      });
      setNotice("已保存环境感知与主客体隔离设置。");
      await loadAll();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function refreshNow() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await actions.refreshEnvironment();
      applySnapshot(next);
      const nextAudits = await actions.listEnvironmentAudits({ limit: 30 });
      setAudits([...nextAudits].reverse());
      setNotice("已刷新环境感知双栏快照。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const owner = snapshot?.ownerActivity;
  const self = snapshot?.selfActivity;
  const collector = snapshot?.collector;
  const attentionLabel =
    self && self.attentionFocus in ATTENTION_LABELS
      ? ATTENTION_LABELS[self.attentionFocus as AttentionFocusKind]
      : (self?.attentionFocus ?? "未知");

  return (
    <div className="space-y-4">
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="环境感知与隔离策略"
          hint={
            snapshot
              ? `${DAY_PART_LABELS[snapshot.dayPart]} · ${snapshot.timezone} · 采集${collector?.available ? (collector.running ? "运行中" : "已停止") : "不可用"}`
              : "读取中"
          }
          right={
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void refreshNow()}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                刷新观测
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveSettings()}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-teal/40 bg-desk-teal-soft px-3 text-[12px] font-medium text-desk-teal transition hover:opacity-90 disabled:opacity-50"
              >
                <Save className="size-3.5" aria-hidden="true" />
                保存设置
              </button>
            </div>
          }
        />
        <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={enabledDraft}
              onChange={(e) => setEnabledDraft(e.target.checked)}
              className="accent-desk-teal"
            />
            启用环境感知
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={injectDraft}
              onChange={(e) => setInjectDraft(e.target.checked)}
              className="accent-desk-teal"
            />
            注入主客体边界提示
          </label>
          <label className="flex items-center gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[12px] text-desk-ink">
            <input
              type="checkbox"
              checked={suppressDraft}
              onChange={(e) => setSuppressDraft(e.target.checked)}
              className="accent-desk-teal"
            />
            专注时暂缓主动轻分享
          </label>
          <label className="flex items-center justify-between gap-2 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-1.5 text-[12px] text-desk-ink">
            <span className="text-[11px] text-desk-muted">专注判定(分钟)</span>
            <input
              type="number"
              min={1}
              max={240}
              value={focusMinDraft}
              onChange={(e) => setFocusMinDraft(e.target.value)}
              className="h-7 w-16 rounded-lg border border-desk-line bg-desk-surface px-2 text-right font-mono text-[12px] text-desk-ink"
            />
          </label>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="用户本机活动（归属用户）"
            hint="绝不写入 Kotana 自身经历"
            right={
              owner ? (
                <StatusChip
                  tone={
                    owner.presence === "focused"
                      ? "live"
                      : owner.presence === "unknown"
                        ? "neutral"
                        : "ok"
                  }
                  dot={false}
                >
                  {USER_PRESENCE_LABELS[owner.presence]}
                </StatusChip>
              ) : null
            }
          />
          {!owner || owner.presence === "unknown" ? (
            <EmptyState
              title="当前没有可靠的用户活动观测"
              hint={
                collector?.diagnostic ??
                "采集不可用或无数据时保持未知，绝不依靠模型猜测。"
              }
            />
          ) : (
            <div className="space-y-3 p-4 text-[12px]">
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip tone="neutral" dot={false}>
                  主类别：{USER_ACTIVITY_CATEGORY_LABELS[owner.primaryCategory]}
                </StatusChip>
                {owner.mediaActive ? (
                  <StatusChip tone="warn" dot={false}>
                    检测到音视频媒体活动（属用户本人）
                  </StatusChip>
                ) : null}
                <StatusChip tone="neutral" dot={false}>
                  活跃 {Math.round(owner.activeMs / 60_000)} 分钟 · 切换{" "}
                  {owner.switches} 次
                </StatusChip>
              </div>
              {owner.digest ? (
                <p className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-desk-ink-2">
                  {owner.digest}
                </p>
              ) : null}
              <div className="space-y-1.5">
                {owner.topActivities.map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between rounded-lg border border-desk-line bg-desk-surface-2 px-3 py-1.5"
                  >
                    <span className="truncate font-medium text-desk-ink">
                      {item.name}
                      {item.isMedia ? "（媒体）" : ""}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-desk-muted">
                      {USER_ACTIVITY_CATEGORY_LABELS[item.category]} ·{" "}
                      {Math.max(1, Math.round(item.durationMs / 60_000))} 分钟
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="Kotana 自身活动（归属自己）"
            hint="独立来源于自主生活记录"
            right={
              <StatusChip tone="ok" dot={false}>
                {attentionLabel}
              </StatusChip>
            }
          />
          <div className="space-y-3 p-4 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <StatusChip tone="neutral" dot={false}>
                最近完成 {self?.recentCompletedCount ?? 0} 项
              </StatusChip>
              {self?.activeActivityKind ? (
                <StatusChip tone="live" dot={false}>
                  当前：{self.activeActivityKind}
                </StatusChip>
              ) : null}
            </div>
            {!self || self.recentSummaries.length === 0 ? (
              <EmptyState
                title="近期没有已完成的自主活动"
                hint="用户本机活动不会出现在这里，严格保持主客体分离。"
              />
            ) : (
              <div className="space-y-1.5">
                {self.recentSummaries.map((summary, idx) => (
                  <div
                    key={`${idx}-${summary.slice(0, 12)}`}
                    className="rounded-lg border border-desk-line bg-desk-surface-2 px-3 py-2 text-desk-ink-2"
                  >
                    {summary}
                  </div>
                ))}
              </div>
            )}
            <div className="flex items-start gap-2 rounded-xl border border-desk-teal/30 bg-desk-teal-soft/40 px-3 py-2 text-[11.5px] text-desk-ink-2">
              <ShieldCheck
                className="mt-0.5 size-4 shrink-0 text-desk-teal"
                aria-hidden="true"
              />
              <span>
                隔离统计：已拦截主客体混淆{" "}
                {snapshot?.isolationStats.preventedSelfContaminations ?? 0}{" "}
                次，因用户专注暂缓主动轻分享{" "}
                {snapshot?.isolationStats.deferredSharesDueToFocus ?? 0} 次。
              </span>
            </div>
          </div>
        </div>
      </div>

      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead title="主客体隔离审计" hint={`最近 ${audits.length} 条`} />
        {audits.length === 0 ? (
          <EmptyState
            title="还没有环境隔离审计记录"
            hint="刷新环境观测、主客体隔离拦截与专注暂缓分享结果会记录在这里。"
          />
        ) : (
          <div className="divide-y divide-desk-line">
            {audits.slice(0, 15).map((item) => (
              <article key={item.id} className="px-4 py-2.5 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-desk-ink">
                    {item.summary}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-desk-muted">
                    {formatShortDateTime(item.at)}
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-[10.5px] text-desk-muted">
                  {item.kind} · actor={item.actor}
                </p>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
