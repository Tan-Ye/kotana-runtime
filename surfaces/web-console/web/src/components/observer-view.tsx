import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  FileText,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import {
  EmptyState,
  NoticeBanner,
  PanelHead,
  Segmented,
  StateView,
  StatusChip,
} from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import {
  RelationsTab,
  type ObserverRelationsActions,
} from "@/components/observer-relations-panel";
import {
  EnvironmentTab,
  type ObserverEnvironmentActions,
} from "@/components/observer-environment-panel";
import {
  MultimodalTab,
  type ObserverMultimodalActions,
} from "@/components/observer-multimodal-panel";
import {
  WebExploreTab,
  type ObserverWebActions,
} from "@/components/observer-web-panel";
import {
  DesktopObserverTab,
  type ObserverDesktopActions,
} from "@/components/observer-desktop-panel";
import {
  GuiOperatorTab,
  type ObserverGuiActions,
} from "@/components/observer-gui-panel";
import {
  QqWinObserverTab,
  type ObserverQqWinActions,
} from "@/components/observer-qqwin-panel";
import { formatDateTime, formatShortDateTime } from "@/lib/format";
import {
  ATTENTION_LABELS,
  EMOTION_BASELINES,
  EMOTION_LABELS,
  EMOTION_ORDER,
  EXPERIENCE_SOURCE_LABELS,
  GOAL_STATUS_LABELS,
  INTEREST_STAGE_LABELS,
  LIFE_ACTIVITY_LABELS,
  MOOD_LABELS,
  NEED_LABELS,
  NEED_ORDER,
  ORIGIN_MODE_LABELS,
  PERSONALITY_TRAIT_LABELS,
  PRIVACY_LABELS,
  REFLECTION_PERIOD_LABELS,
  SUBJECT_TYPE_LABELS,
  VERIFICATION_LABELS,
  WORK_STATUS_LABELS,
  buildPersonalityComparison,
  filterExperienceMemories,
  formatLifeDuration,
  resolveMemoryExperience,
} from "@/lib/observer-helpers";
import type {
  ArchiveWithSummaryResultView,
  ExecutionControlView,
  ExperiencePrivacy,
  ExperienceSource,
  ExperienceSubjectType,
  ExperienceVerification,
  GrowthAuditRecordView,
  GrowthGoalCreateInput,
  GrowthReflectionRunOptions,
  GrowthSummaryView,
  GrowthSyncResultView,
  GrowthWorkAdvanceInput,
  GrowthWorkAdvanceResultView,
  HomeFileReadResultView,
  IndividualEvolutionResultView,
  IndividualSnapshotView,
  IndividualStateView,
  IndividualTemplateId,
  InterestItemView,
  LifeSettingsView,
  LifeSnapshotView,
  LifeTickResultView,
  LongTermGoalView,
  Memory,
  MemoryStatus,
  PersonalityAuditRecordView,
  PersonalWorkView,
  ReflectionPeriod,
  ReflectionReportView,
  ResolveConflictResultView,
  UpdateExpressionStyleInput,
  UpdateLifeSettingsInput,
  VerifiedSkillView,
} from "@/lib/types";
import type { ObserverTab } from "@/lib/views";

/** 生命观测中心依赖的操作面（全部走控制面双向管道）。 */
export interface ObserverActions
  extends ObserverRelationsActions,
    ObserverEnvironmentActions,
    ObserverMultimodalActions,
    ObserverWebActions,
    ObserverDesktopActions,
    ObserverGuiActions,
    ObserverQqWinActions {
  readonly getLife: () => Promise<LifeSnapshotView>;
  readonly updateLifeSettings: (
    patch: UpdateLifeSettingsInput,
  ) => Promise<LifeSettingsView>;
  readonly tickLife: (allowActivity?: boolean) => Promise<LifeTickResultView>;
  readonly readHomeFile: (
    relativePath: string,
    maxChars?: number,
  ) => Promise<HomeFileReadResultView>;
  readonly getIndividual: () => Promise<IndividualSnapshotView>;
  readonly listIndividualAudits: (options?: {
    readonly limit?: number;
  }) => Promise<readonly PersonalityAuditRecordView[]>;
  readonly setIndividualName: (
    name: string | null,
    reason?: string,
  ) => Promise<IndividualStateView>;
  readonly updateIndividualStyle: (
    input: UpdateExpressionStyleInput,
  ) => Promise<IndividualStateView>;
  readonly applyIndividualTemplate: (
    template: IndividualTemplateId,
  ) => Promise<IndividualStateView>;
  readonly rollbackPersonality: (
    targetChangeId: string,
    reason?: string,
  ) => Promise<IndividualEvolutionResultView>;
  readonly listMemoryConflicts: () => Promise<readonly Memory[]>;
  readonly refreshMemories: () => Promise<readonly Memory[]>;
  readonly demoteMemory: (
    id: string,
    options?: { readonly weightMultiplier?: number; readonly reason?: string },
  ) => Promise<Memory>;
  readonly summarizeArchiveMemories: (
    memoryIds: readonly string[],
    options?: { readonly summaryContent?: string; readonly reason?: string },
  ) => Promise<ArchiveWithSummaryResultView>;
  readonly resolveMemoryConflict: (
    winnerId: string,
    loserIds: readonly string[],
    reason?: string,
  ) => Promise<ResolveConflictResultView>;
  readonly setMemoryPrivacy: (
    id: string,
    privacy: ExperiencePrivacy,
  ) => Promise<Memory>;
  readonly deleteMemoryConfirmed: (id: string) => Promise<boolean>;
  readonly getGrowthSummary: () => Promise<GrowthSummaryView>;
  readonly listGrowthInterests: () => Promise<readonly InterestItemView[]>;
  readonly listGrowthGoals: () => Promise<readonly LongTermGoalView[]>;
  readonly listGrowthWorks: () => Promise<readonly PersonalWorkView[]>;
  readonly listGrowthSkills: () => Promise<readonly VerifiedSkillView[]>;
  readonly listGrowthReflections: (options?: {
    readonly period?: ReflectionPeriod;
    readonly limit?: number;
  }) => Promise<readonly ReflectionReportView[]>;
  readonly listGrowthAudits: (options?: {
    readonly limit?: number;
  }) => Promise<readonly GrowthAuditRecordView[]>;
  readonly syncGrowth: () => Promise<GrowthSyncResultView>;
  readonly runGrowthReflection: (
    period: ReflectionPeriod,
    options?: GrowthReflectionRunOptions,
  ) => Promise<ReflectionReportView>;
  readonly createGrowthGoal: (
    input: GrowthGoalCreateInput,
  ) => Promise<LongTermGoalView>;
  readonly advanceGrowthWork: (
    input: GrowthWorkAdvanceInput,
  ) => Promise<GrowthWorkAdvanceResultView>;
}

/**
 * 开发者观测层：生命观测中心。
 *
 * 4 个二级页签：
 * - `vitals`：生命状态（精力/心境/7 维情绪/10 维需求/注意力/检查点/开关与调度）；
 * - `individual`：个体身份、三套时间、14 维先天/后天人格对比、风格档案与审计回滚；
 * - `experience`：主体/来源/隐私/核实筛选记忆、归档摘要、隐私设置、确认删除与冲突裁决；
 * - `growth`：成长与反思汇总、一键触发日/周/月反思、长期目标、作品多版本与实证技能。
 */
export function ObserverView({
  tab,
  memories,
  executionControl,
  controlBusy = false,
  onEmergencyStop,
  onResume,
  actions,
}: {
  readonly tab: ObserverTab;
  readonly memories: readonly Memory[];
  readonly executionControl: ExecutionControlView;
  readonly controlBusy?: boolean;
  readonly onEmergencyStop: () => void;
  readonly onResume: () => void;
  readonly actions: ObserverActions;
}) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 核心观测快照
  const [life, setLife] = useState<LifeSnapshotView | null>(null);
  const [individual, setIndividual] = useState<IndividualSnapshotView | null>(
    null,
  );
  const [audits, setAudits] = useState<readonly PersonalityAuditRecordView[]>(
    [],
  );
  const [conflicts, setConflicts] = useState<readonly Memory[]>([]);
  const [growthSummary, setGrowthSummary] = useState<GrowthSummaryView | null>(
    null,
  );
  const [interests, setInterests] = useState<readonly InterestItemView[]>([]);
  const [growthGoals, setGrowthGoals] = useState<readonly LongTermGoalView[]>(
    [],
  );
  const [works, setWorks] = useState<readonly PersonalWorkView[]>([]);
  const [skills, setSkills] = useState<readonly VerifiedSkillView[]>([]);
  const [reflections, setReflections] = useState<
    readonly ReflectionReportView[]
  >([]);
  const [growthAudits, setGrowthAudits] = useState<
    readonly GrowthAuditRecordView[]
  >([]);

  const loadAll = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const [
          nextLife,
          nextIndividual,
          nextAudits,
          nextConflicts,
          nextGrowthSummary,
          nextInterests,
          nextGoals,
          nextWorks,
          nextSkills,
          nextReflections,
          nextGrowthAudits,
        ] = await Promise.all([
          actions.getLife(),
          actions.getIndividual(),
          actions.listIndividualAudits({ limit: 50 }),
          actions.listMemoryConflicts(),
          actions.getGrowthSummary(),
          actions.listGrowthInterests(),
          actions.listGrowthGoals(),
          actions.listGrowthWorks(),
          actions.listGrowthSkills(),
          actions.listGrowthReflections({ limit: 40 }),
          actions.listGrowthAudits({ limit: 40 }),
        ]);
        setLife(nextLife);
        setIndividual(nextIndividual);
        setAudits([...nextAudits].reverse());
        setConflicts(nextConflicts);
        setGrowthSummary(nextGrowthSummary);
        setInterests(nextInterests);
        setGrowthGoals(nextGoals);
        setWorks(nextWorks);
        setSkills(nextSkills);
        setReflections(nextReflections);
        setGrowthAudits([...nextGrowthAudits].reverse());
      } catch (cause) {
        setError(describeError(cause));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [actions],
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    setError(null);
    setNotice(null);
  }, [tab]);

  const title =
    tab === "individual"
      ? "个体与人格"
      : tab === "experience"
        ? "经历与冲突"
        : tab === "growth"
          ? "成长与反思"
          : tab === "relations"
            ? "人际与社交"
            : tab === "environment"
              ? "环境感知"
              : tab === "multimodal"
                ? "多模态与空间"
                : tab === "web"
                  ? "网络探索"
                  : tab === "desktop"
                    ? "桌面感知"
                    : tab === "gui"
                      ? "受控操作"
                      : tab === "qqwin"
                        ? "QQ 窗口私聊"
                        : "生命状态";

  const summary =
    tab === "individual"
      ? "核验唯一持续身份、三套时间、14 维先天与后天人格偏离，并审计或回滚历史变动。"
      : tab === "experience"
        ? "按主体、来源、隐私与核实状态筛选记忆，治理冲突并管理仅存本机的数据边界。"
        : tab === "growth"
          ? "同步活动演化兴趣与实证技能，管理跨日目标、多版本作品与日/周/月反思。"
          : tab === "relations"
            ? "管理独立人物档案、8 维关系指标、停聊/免打扰边界与对外主动联系。"
            : tab === "environment"
              ? "按主客体双栏查看环境感知快照与隔离审计。"
              : tab === "multimodal"
                ? "查看本地媒体解析记录，管理受控电脑空间与开放目录。"
                : tab === "web"
                  ? "查看联网门禁状态、预算水位与累计计数，并配置自主网页探索订阅源与待读网页。"
                  : tab === "desktop"
                    ? "只读扫描候选窗口并管理强绑定三元组、本地 OCR 粗筛与云端视觉精读门禁。"
                    : tab === "gui"
                      ? "管理独立窗口操作许可、执行 T0 预检与受控 T1–T3 审批试操作，查看不可变回执与审计流水。"
                      : tab === "qqwin"
                        ? "管理测试小号 QQ 窗口强绑定、主人会话标题白名单、焦点排队策略与自动私聊流水审计。"
                        : "观察零成本本地潜意识状态（精力、心境、7 维情绪、10 维需求、注意力与检查点），随时可急停。";

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        group="生命观测"
        title={title}
        summary={summary}
        status={
          <>
            <StatusChip tone={executionControl.paused ? "bad" : "ok"}>
              {executionControl.paused
                ? "全局已急停"
                : life?.running
                  ? "引擎运行中"
                  : "已就绪"}
            </StatusChip>
            {individual ? (
              <StatusChip tone="neutral" dot={false}>
                存在 {formatLifeDuration(individual.timeView.existenceMs)}
              </StatusChip>
            ) : null}
            {conflicts.length > 0 ? (
              <StatusChip tone="warn" dot={false}>
                待裁决冲突 {conflicts.length} 条
              </StatusChip>
            ) : null}
          </>
        }
        actions={
          <>
            <button
              type="button"
              disabled={refreshing || busy}
              onClick={() => void loadAll(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
            >
              <RefreshCw
                className={refreshing ? "size-3.5 animate-spin" : "size-3.5"}
                aria-hidden="true"
              />
              刷新观测
            </button>
            {executionControl.paused ? (
              <button
                type="button"
                disabled={controlBusy}
                onClick={onResume}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-amber/40 bg-desk-amber-soft px-3 text-[12px] font-semibold text-desk-amber transition hover:opacity-90 disabled:opacity-50"
              >
                <Play className="size-3.5" aria-hidden="true" />
                恢复运行
              </button>
            ) : (
              <button
                type="button"
                disabled={controlBusy}
                onClick={onEmergencyStop}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-red/30 bg-desk-red-soft px-3 text-[12px] font-semibold text-desk-red transition hover:opacity-90 disabled:opacity-50"
              >
                <Square className="size-3.5" aria-hidden="true" />
                急停
              </button>
            )}
          </>
        }
      />

      {error ? <NoticeBanner tone="error">{error}</NoticeBanner> : null}
      {notice ? <NoticeBanner tone="success">{notice}</NoticeBanner> : null}

      {loading ? (
        <StateView kind="loading" title="正在加载生命观测快照…" />
      ) : tab === "vitals" ? (
        <VitalsTab
          life={life}
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
          onReload={() => loadAll(true)}
        />
      ) : tab === "individual" ? (
        <IndividualTab
          individual={individual}
          audits={audits}
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
          onReload={() => loadAll(true)}
        />
      ) : tab === "experience" ? (
        <ExperienceTab
          memories={memories}
          conflicts={conflicts}
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
          onReload={() => loadAll(true)}
        />
      ) : tab === "relations" ? (
        <RelationsTab
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
        />
      ) : tab === "environment" ? (
        <EnvironmentTab
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
        />
      ) : tab === "multimodal" ? (
        <MultimodalTab
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
        />
      ) : tab === "web" ? (
        <WebExploreTab
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
          onReload={() => loadAll(true)}
        />
      ) : tab === "desktop" ? (
        <DesktopObserverTab
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
        />
      ) : tab === "gui" ? (
        <GuiOperatorTab
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
        />
      ) : tab === "qqwin" ? (
        <QqWinObserverTab
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
        />
      ) : (
        <GrowthTab
          summary={growthSummary}
          interests={interests}
          goals={growthGoals}
          works={works}
          skills={skills}
          reflections={reflections}
          audits={growthAudits}
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          actions={actions}
          onReload={() => loadAll(true)}
        />
      )}
    </section>
  );
}

/* ==================== 1. 生命状态页签 ==================== */

function VitalsTab({
  life,
  busy,
  setBusy,
  setError,
  setNotice,
  actions,
  onReload,
}: {
  readonly life: LifeSnapshotView | null;
  readonly busy: boolean;
  readonly setBusy: (v: boolean) => void;
  readonly setError: (v: string | null) => void;
  readonly setNotice: (v: string | null) => void;
  readonly actions: ObserverActions;
  readonly onReload: () => Promise<void>;
}) {
  const [settingsDraft, setSettingsDraft] = useState({
    enabled: true,
    autonomousApiEnabled: true,
    shareEnabled: true,
    maxSharesPerDay: "3",
    dndStartHour: "23",
    dndEndHour: "8",
  });

  useEffect(() => {
    if (!life) return;
    setSettingsDraft({
      enabled: life.settings.enabled,
      autonomousApiEnabled: life.settings.autonomousApiEnabled,
      shareEnabled: life.settings.shareEnabled,
      maxSharesPerDay: String(life.settings.maxSharesPerDay),
      dndStartHour: String(life.settings.dndStartHour),
      dndEndHour: String(life.settings.dndEndHour),
    });
  }, [life]);

  if (!life) {
    return (
      <EmptyState
        title="未读取到生命状态"
        hint="确认主程序正在运行后点击右上角「刷新观测」。"
      />
    );
  }

  async function saveSettings(): Promise<void> {
    const maxShares = Number.parseInt(settingsDraft.maxSharesPerDay, 10);
    const dndStart = Number.parseInt(settingsDraft.dndStartHour, 10);
    const dndEnd = Number.parseInt(settingsDraft.dndEndHour, 10);
    if (
      !Number.isFinite(maxShares) ||
      maxShares < 0 ||
      maxShares > 20 ||
      !Number.isFinite(dndStart) ||
      dndStart < 0 ||
      dndStart > 23 ||
      !Number.isFinite(dndEnd) ||
      dndEnd < 0 ||
      dndEnd > 23
    ) {
      setError("每日分享上限需在 0–20 之间，免打扰小时需在 0–23 之间。");
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.updateLifeSettings({
        enabled: settingsDraft.enabled,
        autonomousApiEnabled: settingsDraft.autonomousApiEnabled,
        shareEnabled: settingsDraft.shareEnabled,
        maxSharesPerDay: maxShares,
        dndStartHour: dndStart,
        dndEndHour: dndEnd,
      });
      await onReload();
      setNotice("自主生活配置已保存并生效。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runTick(allowActivity: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await actions.tickLife(allowActivity);
      await onReload();
      if (result.activity) {
        setNotice(
          `已完成一次调度：${LIFE_ACTIVITY_LABELS[result.activity.kind]}（${result.activity.summary}）`,
        );
      } else if (result.skippedReason) {
        setNotice(`本次演进已完成，未执行活动：${result.skippedReason}`);
      } else {
        setNotice(
          allowActivity
            ? "已完成一次状态演进与决策检查。"
            : "已完成一次纯本地状态演进（未调用外部模型）。",
        );
      }
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  const { state, checkpoint } = life;

  return (
    <div className="space-y-4">
      {/* 顶部体征概览 */}
      <div className="grid gap-3 md:grid-cols-3">
        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">精力水平</p>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="font-mono text-[22px] font-semibold text-desk-ink">
              {Math.round(state.energy * 100)}%
            </span>
            <span className="text-[11px] text-desk-muted">
              修订 #{state.revision}
            </span>
          </div>
          <div className="mt-2.5 h-2.5 overflow-hidden rounded-full bg-desk-surface-2">
            <div
              className="h-full rounded-full bg-desk-teal transition-all"
              style={{ width: `${Math.round(state.energy * 100)}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] text-desk-muted">
            最近演进：{formatShortDateTime(state.lastTickAt)}
          </p>
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">持续心境</p>
          <p className="mt-1 text-[20px] font-semibold text-desk-ink">
            {MOOD_LABELS[state.mood.current]}
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px] text-desk-ink-2">
            <span className="rounded-lg bg-desk-surface-2 px-2 py-1">
              效价 {state.mood.valence >= 0 ? "+" : ""}
              {state.mood.valence.toFixed(2)}
            </span>
            <span className="rounded-lg bg-desk-surface-2 px-2 py-1">
              唤醒 {state.mood.arousal.toFixed(2)}
            </span>
          </div>
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <p className="text-[11px] font-medium text-desk-muted">注意力焦点</p>
          <p className="mt-1 text-[16px] font-semibold text-desk-ink">
            {ATTENTION_LABELS[state.attention.focus]}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5 text-[10.5px] text-desk-muted">
            <span className="rounded-md bg-desk-surface-2 px-2 py-0.5 font-mono">
              优先级 {state.attention.priority}
            </span>
            <span className="rounded-md bg-desk-surface-2 px-2 py-0.5 font-mono">
              专注 {Math.round(state.attention.focusDepth * 100)}%
            </span>
            <span className="rounded-md bg-desk-surface-2 px-2 py-0.5">
              {state.attention.interruptible ? "可打断" : "不可打断"}
            </span>
          </div>
          {state.attention.note ? (
            <p className="mt-1.5 truncate text-[11px] text-desk-muted">
              {state.attention.note}
            </p>
          ) : null}
        </div>
      </div>

      {/* 7 维情绪 + 10 维需求 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="7 维多情绪共存"
            hint="竖线为自然回归基线，支持多情绪并行"
          />
          <div className="space-y-3 p-4">
            {EMOTION_ORDER.map((key) => {
              const value = state.emotions[key];
              const baseline = EMOTION_BASELINES[key];
              const isNegative =
                key === "confusion" ||
                key === "disappointment" ||
                key === "tension";
              return (
                <div key={key}>
                  <div className="mb-1 flex items-center justify-between text-[12px]">
                    <span className="font-medium text-desk-ink">
                      {EMOTION_LABELS[key]}
                    </span>
                    <span className="font-mono text-[11px] text-desk-muted">
                      {(value * 100).toFixed(0)}%（基线{" "}
                      {(baseline * 100).toFixed(0)}%）
                    </span>
                  </div>
                  <div className="relative h-2.5 overflow-hidden rounded-full bg-desk-surface-2">
                    <div
                      className={
                        isNegative
                          ? "h-full rounded-full bg-desk-amber transition-all"
                          : "h-full rounded-full bg-desk-teal transition-all"
                      }
                      style={{ width: `${Math.round(value * 100)}%` }}
                    />
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 w-0.5 bg-desk-ink/50"
                      style={{ left: `${Math.round(baseline * 100)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="10 维内在需求"
            hint="活跃期间温和累积，离线期间不增长焦虑"
          />
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            {NEED_ORDER.map((key) => {
              const value = state.needs[key];
              return (
                <div key={key}>
                  <div className="mb-1 flex items-center justify-between text-[12px]">
                    <span className="text-desk-ink-2">{NEED_LABELS[key]}</span>
                    <span className="font-mono text-[11px] text-desk-muted">
                      {Math.round(value * 100)}%
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-desk-surface-2">
                    <div
                      className={
                        value >= 0.75
                          ? "h-full rounded-full bg-desk-amber transition-all"
                          : "h-full rounded-full bg-desk-teal transition-all"
                      }
                      style={{ width: `${Math.round(value * 100)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* 检查点与控制开关 */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead title="安全停机检查点" hint="急停、对话打断或关机现场" />
          <div className="p-4">
            {checkpoint ? (
              <dl className="grid grid-cols-[84px_minmax(0,1fr)] gap-x-2 gap-y-2 text-[12px]">
                <dt className="text-desk-muted">保存时间</dt>
                <dd className="font-mono text-desk-ink-2">
                  {formatDateTime(checkpoint.savedAt)}
                </dd>
                <dt className="text-desk-muted">中断原因</dt>
                <dd className="text-desk-ink">{checkpoint.reason}</dd>
                {checkpoint.activityKind ? (
                  <>
                    <dt className="text-desk-muted">中断活动</dt>
                    <dd className="text-desk-ink">
                      {LIFE_ACTIVITY_LABELS[checkpoint.activityKind]}
                    </dd>
                  </>
                ) : null}
                {checkpoint.bookPath ? (
                  <>
                    <dt className="text-desk-muted">书籍断点</dt>
                    <dd className="break-all font-mono text-[11px] text-desk-ink-2">
                      {checkpoint.bookPath} @ {checkpoint.charOffset ?? 0}
                    </dd>
                  </>
                ) : null}
                {checkpoint.webTarget ? (
                  <>
                    <dt className="text-desk-muted">网页断点</dt>
                    <dd className="break-all font-mono text-[11px] text-desk-ink-2">
                      {checkpoint.webTarget}
                    </dd>
                  </>
                ) : null}
                <dt className="text-desk-muted">备注</dt>
                <dd className="text-desk-ink-2">{checkpoint.note}</dd>
              </dl>
            ) : (
              <p className="text-[12px] leading-6 text-desk-muted">
                目前没有未恢复的中断检查点。急停、用户实时对话抢占或安全停机时，当前现场会自动落盘到这里。
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-2 border-t border-desk-line pt-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void runTick(false)}
                className="h-8 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
              >
                仅本地演进一次
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runTick(true)}
                className="h-8 rounded-xl border border-desk-teal bg-desk-teal-soft px-3 text-[12px] font-semibold text-desk-teal transition hover:bg-desk-teal hover:text-white disabled:opacity-50"
              >
                执行一次生活调度
              </button>
            </div>
          </div>
        </div>

        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead title="自主生活开关与免打扰" hint="修改后即时写入本地配置" />
          <div className="space-y-3 p-4 text-[12px]">
            <label className="flex items-center justify-between gap-3">
              <span className="text-desk-ink">启用自主生活引擎</span>
              <input
                type="checkbox"
                checked={settingsDraft.enabled}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({
                    ...prev,
                    enabled: e.target.checked,
                  }))
                }
                className="size-4 accent-desk-teal"
              />
            </label>
            <label className="flex items-center justify-between gap-3">
              <span className="text-desk-ink">允许自主活动按需调用模型</span>
              <input
                type="checkbox"
                checked={settingsDraft.autonomousApiEnabled}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({
                    ...prev,
                    autonomousApiEnabled: e.target.checked,
                  }))
                }
                className="size-4 accent-desk-teal"
              />
            </label>
            <label className="flex items-center justify-between gap-3">
              <span className="text-desk-ink">允许主动轻分享</span>
              <input
                type="checkbox"
                checked={settingsDraft.shareEnabled}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({
                    ...prev,
                    shareEnabled: e.target.checked,
                  }))
                }
                className="size-4 accent-desk-teal"
              />
            </label>

            <div className="grid grid-cols-3 gap-2 pt-1">
              <label className="space-y-1">
                <span className="block text-[11px] text-desk-muted">
                  每日分享上限
                </span>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={settingsDraft.maxSharesPerDay}
                  onChange={(e) =>
                    setSettingsDraft((prev) => ({
                      ...prev,
                      maxSharesPerDay: e.target.value,
                    }))
                  }
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-desk-muted">
                  免打扰开始时
                </span>
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={settingsDraft.dndStartHour}
                  onChange={(e) =>
                    setSettingsDraft((prev) => ({
                      ...prev,
                      dndStartHour: e.target.value,
                    }))
                  }
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
              </label>
              <label className="space-y-1">
                <span className="block text-[11px] text-desk-muted">
                  免打扰结束时
                </span>
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={settingsDraft.dndEndHour}
                  onChange={(e) =>
                    setSettingsDraft((prev) => ({
                      ...prev,
                      dndEndHour: e.target.value,
                    }))
                  }
                  className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
              </label>
            </div>

            <div className="pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveSettings()}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
              >
                <Save className="size-3.5" aria-hidden="true" />
                保存配置
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ==================== 2. 个体与人格页签 ==================== */

function IndividualTab({
  individual,
  audits,
  busy,
  setBusy,
  setError,
  setNotice,
  actions,
  onReload,
}: {
  readonly individual: IndividualSnapshotView | null;
  readonly audits: readonly PersonalityAuditRecordView[];
  readonly busy: boolean;
  readonly setBusy: (v: boolean) => void;
  readonly setError: (v: string | null) => void;
  readonly setNotice: (v: string | null) => void;
  readonly actions: ObserverActions;
  readonly onReload: () => Promise<void>;
}) {
  const [nameDraft, setNameDraft] = useState("");
  const [styleDraft, setStyleDraft] = useState({
    sentenceLength: "balanced" as "concise" | "balanced" | "elaborate",
    humorFrequency: "0.3",
    emojiFrequency: "0.2",
    formality: "0.4",
    directness: "0.65",
    preferredAddressing: "",
  });
  const [rollbackTargetId, setRollbackTargetId] = useState<string | null>(null);
  const [rollbackReason, setRollbackReason] = useState("");

  useEffect(() => {
    if (!individual) return;
    setNameDraft(individual.state.identity.name ?? "");
    const style = individual.state.expressionStyle;
    setStyleDraft({
      sentenceLength: style.sentenceLength,
      humorFrequency: String(style.humorFrequency),
      emojiFrequency: String(style.emojiFrequency),
      formality: String(style.formality),
      directness: String(style.directness),
      preferredAddressing: style.preferredAddressing,
    });
  }, [individual]);

  if (!individual) {
    return (
      <EmptyState
        title="未读取到个体快照"
        hint="确认主程序正在运行后点击「刷新观测」。"
      />
    );
  }

  const { state, timeView } = individual;
  const rows = buildPersonalityComparison(
    state.personality.baseline,
    state.personality.current,
  );

  async function saveName(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const nextName = nameDraft.trim() || null;
      await actions.setIndividualName(nextName, "生命观测中心更新称呼");
      await onReload();
      setNotice(nextName ? `称呼已更新为「${nextName}」。` : "已恢复为未命名。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function applyTemplate(template: IndividualTemplateId): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.applyIndividualTemplate(template);
      await onReload();
      setNotice(
        template === "legacy_dafeiyu"
          ? "已切换为大肥鱼兼容模板（不改动个体编号与先天基线）。"
          : "已切换为全新诞生模板（不改动个体编号与先天基线）。",
      );
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function saveStyle(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.updateIndividualStyle({
        sentenceLength: styleDraft.sentenceLength,
        humorFrequency: Number(styleDraft.humorFrequency),
        emojiFrequency: Number(styleDraft.emojiFrequency),
        formality: Number(styleDraft.formality),
        directness: Number(styleDraft.directness),
        preferredAddressing: styleDraft.preferredAddressing.trim(),
      });
      await onReload();
      setNotice("语言风格档案已保存。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function confirmRollback(changeId: string): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.rollbackPersonality(
        changeId,
        rollbackReason.trim() || "生命观测中心确认回滚",
      );
      setRollbackTargetId(null);
      setRollbackReason("");
      await onReload();
      setNotice("已回滚该次后天人格变动，并写入新的回滚审计。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* 身份与三套时间 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead title="持续个体身份" hint="切换模型或删会话都不改编号" />
          <div className="space-y-3 p-4 text-[12px]">
            <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-2 gap-y-1.5">
              <dt className="text-desk-muted">个体编号</dt>
              <dd className="break-all font-mono text-[11px] text-desk-ink-2">
                {state.identity.individualId}
              </dd>
              <dt className="text-desk-muted">诞生时间</dt>
              <dd className="font-mono text-desk-ink-2">
                {formatDateTime(state.birth.bornAt)}
              </dd>
              <dt className="text-desk-muted">诞生模式</dt>
              <dd className="text-desk-ink">
                {ORIGIN_MODE_LABELS[state.identity.originMode] ??
                  state.identity.originMode}
              </dd>
              <dt className="text-desk-muted">当前修订</dt>
              <dd className="font-mono text-desk-ink-2">#{state.revision}</dd>
            </dl>

            <div className="flex flex-wrap items-center gap-2 border-t border-desk-line pt-3">
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                placeholder="留空表示未命名"
                aria-label="个体称呼"
                className="h-8 min-w-[140px] flex-1 rounded-xl border border-desk-line bg-desk-surface-2 px-3 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveName()}
                className="h-8 rounded-xl bg-desk-teal px-3 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
              >
                保存称呼
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void applyTemplate("fresh_birth")}
                className="h-7 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[11px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
              >
                应用全新诞生模板
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void applyTemplate("legacy_dafeiyu")}
                className="h-7 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[11px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
              >
                应用大肥鱼兼容模板
              </button>
            </div>
          </div>
        </div>

        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead title="三套时间系统" hint="严格区分存在时长与实际活跃" />
          <div className="grid grid-cols-2 gap-3 p-4 text-[12px]">
            <MiniStat
              label="现实时间"
              value={formatDateTime(timeView.realNow)}
              sub={timeView.timezone}
            />
            <MiniStat
              label="存在时长"
              value={formatLifeDuration(timeView.existenceMs)}
              sub="自诞生起自然流逝"
            />
            <MiniStat
              label="实际活跃"
              value={formatLifeDuration(timeView.activeMs)}
              sub={timeView.isActive ? "正在计时" : "已暂停计时"}
            />
            <MiniStat
              label="最近离线与启动"
              value={
                timeView.lastOfflineGapMs > 0
                  ? formatLifeDuration(timeView.lastOfflineGapMs)
                  : "0 分钟"
              }
              sub={`累计启动 ${timeView.totalBootCount} 次`}
            />
          </div>
        </div>
      </div>

      {/* 14 维先天 vs 后天人格对比 + 语言风格 */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.7fr)]">
        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="14 维先天与后天人格对比"
            hint="竖线为先天基线，后天最大偏离限制 ±0.25"
          />
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            {rows.map((row) => (
              <div
                key={row.key}
                className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2.5"
              >
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-medium text-desk-ink">{row.label}</span>
                  <span
                    className={
                      row.nearLimit
                        ? "font-mono text-[11px] font-semibold text-desk-amber"
                        : row.delta === 0
                          ? "font-mono text-[11px] text-desk-muted"
                          : "font-mono text-[11px] font-medium text-desk-teal"
                    }
                  >
                    {row.current.toFixed(2)}（{row.delta >= 0 ? "+" : ""}
                    {row.delta.toFixed(3)}）
                  </span>
                </div>
                <div className="relative mt-2 h-2 overflow-hidden rounded-full bg-desk-surface">
                  <div
                    className="h-full rounded-full bg-desk-teal transition-all"
                    style={{ width: `${Math.round(row.current * 100)}%` }}
                  />
                  <span
                    aria-hidden="true"
                    title={`先天基线 ${row.baseline.toFixed(2)}`}
                    className="absolute inset-y-0 w-0.5 bg-desk-ink/60"
                    style={{ left: `${Math.round(row.baseline * 100)}%` }}
                  />
                </div>
                <div className="mt-1 flex justify-between font-mono text-[10px] text-desk-muted">
                  <span>先天 {row.baseline.toFixed(2)}</span>
                  <span>{row.nearLimit ? "接近 ±0.25 边界" : "受控缓变中"}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead title="语言风格档案" hint="降低换模型时的表达突变" />
          <div className="space-y-2.5 p-4 text-[12px]">
            <label className="block space-y-1">
              <span className="text-[11px] text-desk-muted">句长倾向</span>
              <select
                value={styleDraft.sentenceLength}
                onChange={(e) =>
                  setStyleDraft((prev) => ({
                    ...prev,
                    sentenceLength: e.target.value as
                      | "concise"
                      | "balanced"
                      | "elaborate",
                  }))
                }
                className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
              >
                <option value="concise">简短利落</option>
                <option value="balanced">自然适中</option>
                <option value="elaborate">细腻展开</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] text-desk-muted">惯用称呼</span>
              <input
                type="text"
                value={styleDraft.preferredAddressing}
                onChange={(e) =>
                  setStyleDraft((prev) => ({
                    ...prev,
                    preferredAddressing: e.target.value,
                  }))
                }
                className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <StyleNumberInput
                label="幽默频率"
                value={styleDraft.humorFrequency}
                onChange={(v) =>
                  setStyleDraft((p) => ({ ...p, humorFrequency: v }))
                }
              />
              <StyleNumberInput
                label="表情频率"
                value={styleDraft.emojiFrequency}
                onChange={(v) =>
                  setStyleDraft((p) => ({ ...p, emojiFrequency: v }))
                }
              />
              <StyleNumberInput
                label="正式程度"
                value={styleDraft.formality}
                onChange={(v) => setStyleDraft((p) => ({ ...p, formality: v }))}
              />
              <StyleNumberInput
                label="直接程度"
                value={styleDraft.directness}
                onChange={(v) =>
                  setStyleDraft((p) => ({ ...p, directness: v }))
                }
              />
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveStyle()}
              className="mt-1 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-desk-teal px-3 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
            >
              <Save className="size-3.5" aria-hidden="true" />
              保存语言风格
            </button>
          </div>
        </div>
      </div>

      {/* 后天人格审计与可确认回滚 */}
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="后天人格变更审计"
          hint="每次变动附带原因与真实证据，支持二次确认回滚"
          right={<span>{audits.length} 条</span>}
        />
        {audits.length === 0 ? (
          <EmptyState
            title="还没有后天人格变更记录"
            hint="普通对话不能直接覆写人格，只有满足门禁与证据的演化才会记录在这里。"
          />
        ) : (
          <div className="divide-y divide-desk-line">
            {audits.map((record) => {
              const deltaEntries = Object.entries(record.deltas).filter(
                (entry): entry is [string, number] =>
                  typeof entry[1] === "number" && entry[1] !== 0,
              );
              const confirming = rollbackTargetId === record.changeId;
              return (
                <article key={record.changeId} className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={
                          record.kind === "rollback"
                            ? "rounded-md bg-desk-amber-soft px-2 py-0.5 text-[11px] font-medium text-desk-amber"
                            : "rounded-md bg-desk-teal-soft px-2 py-0.5 text-[11px] font-medium text-desk-teal"
                        }
                      >
                        {record.kind === "rollback" ? "回滚" : "演化"}
                      </span>
                      <span className="font-mono text-[11px] text-desk-muted">
                        {record.changeId}
                      </span>
                      <span className="text-[11px] text-desk-muted">
                        #{record.revisionBefore} → #{record.revisionAfter}
                      </span>
                    </div>
                    <span className="font-mono text-[10.5px] text-desk-muted">
                      {formatDateTime(record.occurredAt)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[12.5px] text-desk-ink">
                    {record.reason}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {deltaEntries.map(([key, value]) => (
                      <span
                        key={key}
                        className="rounded-md border border-desk-line bg-desk-surface-2 px-2 py-0.5 font-mono text-[11px] text-desk-ink-2"
                      >
                        {PERSONALITY_TRAIT_LABELS[
                          key as keyof typeof PERSONALITY_TRAIT_LABELS
                        ] ?? key}{" "}
                        {value >= 0 ? "+" : ""}
                        {value.toFixed(3)}
                      </span>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-desk-muted">
                    <span>
                      证据：{record.evidenceIds.join("、") || "无"}
                    </span>
                    {record.kind === "evolve" && !confirming ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setRollbackTargetId(record.changeId);
                          setRollbackReason("");
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-desk-amber/40 bg-desk-amber-soft px-2.5 py-1 text-[11px] font-medium text-desk-amber transition hover:opacity-90 disabled:opacity-50"
                      >
                        <RotateCcw className="size-3" aria-hidden="true" />
                        回滚此变更
                      </button>
                    ) : null}
                  </div>
                  {confirming ? (
                    <div
                      role="alertdialog"
                      aria-label="确认回滚人格变更"
                      className="mt-3 rounded-xl border border-desk-amber/40 bg-desk-amber-soft p-3 text-[12px]"
                    >
                      <p className="font-semibold text-desk-amber">
                        确认将后天人格回滚到此记录之前的数值？
                      </p>
                      <input
                        type="text"
                        value={rollbackReason}
                        onChange={(e) => setRollbackReason(e.target.value)}
                        placeholder="填写回滚原因（可选）"
                        className="mt-2 h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                      />
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void confirmRollback(record.changeId)}
                          className="rounded-lg bg-desk-amber px-3 py-1 text-[11.5px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                        >
                          确认回滚
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setRollbackTargetId(null)}
                          className="rounded-lg border border-desk-line-2 bg-desk-surface px-3 py-1 text-[11.5px] font-medium text-desk-ink-2"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ==================== 3. 经历与冲突页签 ==================== */

function ExperienceTab({
  memories,
  conflicts,
  busy,
  setBusy,
  setError,
  setNotice,
  actions,
  onReload,
}: {
  readonly memories: readonly Memory[];
  readonly conflicts: readonly Memory[];
  readonly busy: boolean;
  readonly setBusy: (v: boolean) => void;
  readonly setError: (v: string | null) => void;
  readonly setNotice: (v: string | null) => void;
  readonly actions: ObserverActions;
  readonly onReload: () => Promise<void>;
}) {
  const [subjectFilter, setSubjectFilter] = useState<
    ExperienceSubjectType | "all"
  >("all");
  const [sourceFilter, setSourceFilter] = useState<ExperienceSource | "all">(
    "all",
  );
  const [privacyFilter, setPrivacyFilter] = useState<
    ExperiencePrivacy | "all"
  >("all");
  const [verificationFilter, setVerificationFilter] = useState<
    ExperienceVerification | "all"
  >("all");
  const [statusFilter, setStatusFilter] = useState<MemoryStatus | "all">(
    "active",
  );
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [resolveWinnerId, setResolveWinnerId] = useState<string | null>(null);
  const [resolveReason, setResolveReason] = useState("");

  const filtered = useMemo(
    () =>
      filterExperienceMemories(memories, {
        subjectType: subjectFilter,
        source: sourceFilter,
        privacy: privacyFilter,
        verification: verificationFilter,
        status: statusFilter,
        query,
      }),
    [
      memories,
      subjectFilter,
      sourceFilter,
      privacyFilter,
      verificationFilter,
      statusFilter,
      query,
    ],
  );

  const selectedContainsLocalOnly = useMemo(() => {
    return selectedIds.some((id) => {
      const mem = memories.find((item) => item.id === id);
      return mem ? resolveMemoryExperience(mem).privacy === "local_only" : false;
    });
  }, [selectedIds, memories]);

  function toggleSelect(id: string): void {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function changePrivacy(
    id: string,
    privacy: ExperiencePrivacy,
  ): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.setMemoryPrivacy(id, privacy);
      await onReload();
      setNotice(
        privacy === "local_only"
          ? "已设为仅存本机，外部模型与向量服务将不再读取该条记忆。"
          : `隐私级别已切换为「${PRIVACY_LABELS[privacy]}」。`,
      );
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function demoteOne(id: string): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.demoteMemory(id, { reason: "生命观测中心手动降权" });
      await onReload();
      setNotice("已降低该记忆检索权重（原文保留）。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function archiveSummarySelected(): Promise<void> {
    if (selectedIds.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await actions.summarizeArchiveMemories(selectedIds, {
        reason: "生命观测中心批量归档摘要",
      });
      setSelectedIds([]);
      await onReload();
      setNotice(
        `已归档 ${result.archivedIds.length} 条记忆并生成摘要（${result.usedExternalSummarizer ? "模型生成" : "纯本地生成"}，隐私：${PRIVACY_LABELS[result.privacy]}）。`,
      );
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete(id: string): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await actions.deleteMemoryConfirmed(id);
      setDeleteTargetId(null);
      setSelectedIds((prev) => prev.filter((item) => item !== id));
      await onReload();
      setNotice("已二次确认物理删除该记忆并清理派生向量缓存。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function confirmResolveConflict(winnerId: string): Promise<void> {
    const losers = conflicts
      .map((item) => item.id)
      .filter((id) => id !== winnerId);
    if (losers.length === 0) {
      setError("至少需要两条冲突记忆才能裁决。");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await actions.resolveMemoryConflict(
        winnerId,
        losers,
        resolveReason.trim() || "生命观测中心裁决保留",
      );
      setResolveWinnerId(null);
      setResolveReason("");
      await onReload();
      setNotice(
        `已裁决冲突：保留 1 条并归档替代 ${result.supersededIds.length} 条。`,
      );
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* 冲突裁决面板 */}
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="待裁决记忆冲突"
          hint="冲突双方默认保留，选定胜出项后其余条目归档留存"
          right={<span>{conflicts.length} 条</span>}
        />
        {conflicts.length === 0 ? (
          <div className="flex items-center gap-2 px-4 py-3 text-[12px] text-desk-muted">
            <CheckCircle2 className="size-4 text-desk-teal" aria-hidden="true" />
            目前没有处于冲突状态的记忆。
          </div>
        ) : (
          <div className="space-y-3 p-4">
            <div className="divide-y divide-desk-line rounded-xl border border-desk-line">
              {conflicts.map((item) => {
                const chosen = resolveWinnerId === item.id;
                return (
                  <label
                    key={item.id}
                    className="flex cursor-pointer items-start gap-3 px-3.5 py-2.5 text-[12px] hover:bg-desk-surface-2"
                  >
                    <input
                      type="radio"
                      name="conflict-winner"
                      checked={chosen}
                      onChange={() => setResolveWinnerId(item.id)}
                      className="mt-1 accent-desk-teal"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-desk-ink">{item.content}</p>
                      <p className="mt-1 font-mono text-[10.5px] text-desk-muted">
                        {item.id} · {formatShortDateTime(item.updatedAt)}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={resolveReason}
                onChange={(e) => setResolveReason(e.target.value)}
                placeholder="裁决说明（可选）"
                className="h-8 min-w-[200px] flex-1 rounded-xl border border-desk-line bg-desk-surface-2 px-3 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
              />
              <button
                type="button"
                disabled={busy || !resolveWinnerId || conflicts.length < 2}
                onClick={() =>
                  resolveWinnerId &&
                  void confirmResolveConflict(resolveWinnerId)
                }
                className="h-8 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
              >
                确认裁决并保留选中项
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 多维筛选与治理列表 */}
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="经历与记忆治理"
          hint="主体隔离 · 真伪边界 · 隐私硬控 · 三级遗忘"
          right={<span>匹配 {filtered.length} / {memories.length} 条</span>}
        />

        <div className="flex flex-wrap items-center gap-2 border-b border-desk-line bg-desk-surface-3 px-4 py-2.5 text-[12px]">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索内容、证据编号或主体…"
            className="h-8 min-w-[180px] flex-1 rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
          />
          <select
            aria-label="筛选主体"
            value={subjectFilter}
            onChange={(e) =>
              setSubjectFilter(e.target.value as ExperienceSubjectType | "all")
            }
            className="h-8 rounded-lg border border-desk-line bg-desk-surface px-2 text-desk-ink"
          >
            <option value="all">全部主体</option>
            {(Object.keys(SUBJECT_TYPE_LABELS) as ExperienceSubjectType[]).map(
              (key) => (
                <option key={key} value={key}>
                  {SUBJECT_TYPE_LABELS[key]}
                </option>
              ),
            )}
          </select>
          <select
            aria-label="筛选来源"
            value={sourceFilter}
            onChange={(e) =>
              setSourceFilter(e.target.value as ExperienceSource | "all")
            }
            className="h-8 rounded-lg border border-desk-line bg-desk-surface px-2 text-desk-ink"
          >
            <option value="all">全部来源</option>
            {(Object.keys(EXPERIENCE_SOURCE_LABELS) as ExperienceSource[]).map(
              (key) => (
                <option key={key} value={key}>
                  {EXPERIENCE_SOURCE_LABELS[key]}
                </option>
              ),
            )}
          </select>
          <select
            aria-label="筛选隐私级别"
            value={privacyFilter}
            onChange={(e) =>
              setPrivacyFilter(e.target.value as ExperiencePrivacy | "all")
            }
            className="h-8 rounded-lg border border-desk-line bg-desk-surface px-2 text-desk-ink"
          >
            <option value="all">全部隐私</option>
            {(Object.keys(PRIVACY_LABELS) as ExperiencePrivacy[]).map((key) => (
              <option key={key} value={key}>
                {PRIVACY_LABELS[key]}
              </option>
            ))}
          </select>
          <select
            aria-label="筛选核实状态"
            value={verificationFilter}
            onChange={(e) =>
              setVerificationFilter(
                e.target.value as ExperienceVerification | "all",
              )
            }
            className="h-8 rounded-lg border border-desk-line bg-desk-surface px-2 text-desk-ink"
          >
            <option value="all">全部核实</option>
            {(Object.keys(VERIFICATION_LABELS) as ExperienceVerification[]).map(
              (key) => (
                <option key={key} value={key}>
                  {VERIFICATION_LABELS[key]}
                </option>
              ),
            )}
          </select>
          <select
            aria-label="筛选归档状态"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as MemoryStatus | "all")
            }
            className="h-8 rounded-lg border border-desk-line bg-desk-surface px-2 text-desk-ink"
          >
            <option value="active">仅生效</option>
            <option value="archived">仅已归档</option>
            <option value="all">全部状态</option>
          </select>
        </div>

        {selectedIds.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-desk-line bg-desk-teal-soft px-4 py-2 text-[12px] text-desk-teal">
            <span>
              已勾选 {selectedIds.length} 条
              {selectedContainsLocalOnly
                ? "（包含仅存本机条目，将强制纯本地生成摘要）"
                : ""}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void archiveSummarySelected()}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-desk-teal px-2.5 text-[11px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
              >
                <Archive className="size-3" aria-hidden="true" />
                批量归档摘要
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="h-7 rounded-lg border border-desk-teal/35 bg-desk-surface px-2.5 text-[11px] font-medium text-desk-teal"
              >
                取消勾选
              </button>
            </div>
          </div>
        ) : null}

        {filtered.length === 0 ? (
          <EmptyState
            title="当前筛选下没有记忆"
            hint="放宽主体、来源、隐私或关键词条件后再查看。"
          />
        ) : (
          <div className="divide-y divide-desk-line">
            {filtered.map((memory) => {
              const exp = resolveMemoryExperience(memory);
              const checked = selectedIds.includes(memory.id);
              const confirmingDelete = deleteTargetId === memory.id;
              return (
                <article key={memory.id} className="p-4">
                  <div className="flex items-start gap-3">
                    {memory.status === "active" ? (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(memory.id)}
                        aria-label={`选择记忆 ${memory.id}`}
                        className="mt-1 size-4 accent-desk-teal"
                      />
                    ) : (
                      <span className="mt-1 inline-block size-4 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-[12.5px] leading-6 text-desk-ink">
                        {memory.content}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                        <span className="rounded-md bg-desk-surface-2 px-1.5 py-0.5 text-desk-ink-2">
                          主体：{SUBJECT_TYPE_LABELS[exp.subjectType]}
                        </span>
                        <span className="rounded-md bg-desk-surface-2 px-1.5 py-0.5 text-desk-ink-2">
                          来源：{EXPERIENCE_SOURCE_LABELS[exp.source]}
                        </span>
                        <span
                          className={
                            exp.privacy === "local_only"
                              ? "inline-flex items-center gap-1 rounded-md bg-desk-amber-soft px-1.5 py-0.5 font-medium text-desk-amber"
                              : "rounded-md bg-desk-surface-2 px-1.5 py-0.5 text-desk-muted"
                          }
                        >
                          {exp.privacy === "local_only" ? (
                            <ShieldAlert className="size-3" aria-hidden="true" />
                          ) : null}
                          {PRIVACY_LABELS[exp.privacy]}
                        </span>
                        <span
                          className={
                            exp.verification === "disputed"
                              ? "rounded-md bg-desk-red-soft px-1.5 py-0.5 font-medium text-desk-red"
                              : exp.verification === "confirmed"
                                ? "rounded-md bg-desk-teal-soft px-1.5 py-0.5 font-medium text-desk-teal"
                                : "rounded-md bg-desk-surface-2 px-1.5 py-0.5 text-desk-muted"
                          }
                        >
                          {VERIFICATION_LABELS[exp.verification]}
                        </span>
                        {exp.forgetting?.stage === "demoted" ? (
                          <span className="rounded-md bg-desk-surface-2 px-1.5 py-0.5 text-desk-muted">
                            已降权 ×{exp.forgetting.weightMultiplier}
                          </span>
                        ) : null}
                        <span className="font-mono text-desk-muted">
                          可信 {exp.confidence.toFixed(2)} · 重要{" "}
                          {exp.importance.toFixed(2)}
                        </span>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`修改记忆 ${memory.id} 隐私级别`}
                          disabled={busy}
                          value={exp.privacy}
                          onChange={(e) =>
                            void changePrivacy(
                              memory.id,
                              e.target.value as ExperiencePrivacy,
                            )
                          }
                          className="h-7 rounded-lg border border-desk-line bg-desk-surface-2 px-2 text-[11px] text-desk-ink outline-none focus:border-desk-teal"
                        >
                          <option value="public">公开</option>
                          <option value="private">私有</option>
                          <option value="local_only">仅存本机</option>
                        </select>
                        {memory.status === "active" && !exp.birthRecord ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void demoteOne(memory.id)}
                            className="h-7 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[11px] text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
                          >
                            降低权重
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setDeleteTargetId(memory.id)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-red/40 bg-desk-surface px-2.5 text-[11px] text-desk-red transition hover:bg-desk-red-soft disabled:opacity-50"
                        >
                          <Trash2 className="size-3" aria-hidden="true" />
                          物理删除
                        </button>
                      </div>

                      {confirmingDelete ? (
                        <div
                          role="alertdialog"
                          className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-desk-red/40 bg-desk-red-soft p-2.5 text-[11.5px]"
                        >
                          <AlertTriangle
                            className="size-3.5 text-desk-red"
                            aria-hidden="true"
                          />
                          <span className="text-desk-red">
                            物理删除不可恢复，并会同步清除派生向量缓存。
                          </span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void confirmDelete(memory.id)}
                            className="rounded-lg bg-desk-red px-2.5 py-1 font-semibold text-white"
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTargetId(null)}
                            className="rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1 text-desk-ink-2"
                          >
                            取消
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ==================== 4. 成长与反思页签 ==================== */

function GrowthTab({
  summary,
  interests,
  goals,
  works,
  skills,
  reflections,
  audits,
  busy,
  setBusy,
  setError,
  setNotice,
  actions,
  onReload,
}: {
  readonly summary: GrowthSummaryView | null;
  readonly interests: readonly InterestItemView[];
  readonly goals: readonly LongTermGoalView[];
  readonly works: readonly PersonalWorkView[];
  readonly skills: readonly VerifiedSkillView[];
  readonly reflections: readonly ReflectionReportView[];
  readonly audits: readonly GrowthAuditRecordView[];
  readonly busy: boolean;
  readonly setBusy: (v: boolean) => void;
  readonly setError: (v: string | null) => void;
  readonly setNotice: (v: string | null) => void;
  readonly actions: ObserverActions;
  readonly onReload: () => Promise<void>;
}) {
  const [periodFilter, setPeriodFilter] = useState<ReflectionPeriod | "all">(
    "all",
  );
  const [forceReflect, setForceReflect] = useState(false);
  const [previewFile, setPreviewFile] = useState<HomeFileReadResultView | null>(
    null,
  );
  const [showGoalForm, setShowGoalForm] = useState(false);
  const [goalDraft, setGoalDraft] = useState({
    title: "",
    why: "",
    steps: "",
  });
  const [advancingWorkTitle, setAdvancingWorkTitle] = useState<string | null>(
    null,
  );
  const [workDraft, setWorkDraft] = useState({
    revisionSummary: "",
    content: "",
  });

  const filteredReflections = useMemo(
    () =>
      periodFilter === "all"
        ? reflections
        : reflections.filter((item) => item.period === periodFilter),
    [reflections, periodFilter],
  );

  async function handleSync(): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await actions.syncGrowth();
      await onReload();
      setNotice(
        `同步完成：新增处理 ${result.syncedActivities} 条活动，兴趣跃迁 ${result.transitionedInterests} 次，技能更新 ${result.updatedSkills} 项。`,
      );
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleReflect(period: ReflectionPeriod): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const report = await actions.runGrowthReflection(period, {
        force: forceReflect,
      });
      await onReload();
      setNotice(
        `${REFLECTION_PERIOD_LABELS[period]}（${report.periodKey}）已生成（${report.usedApi ? `模型 ${report.cognitionLevel}` : "纯本地汇总"}）。`,
      );
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateGoal(): Promise<void> {
    if (!goalDraft.title.trim() || !goalDraft.why.trim()) {
      setError("目标标题与动机均不能为空。");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const planSteps = goalDraft.steps
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      await actions.createGrowthGoal({
        title: goalDraft.title.trim(),
        why: goalDraft.why.trim(),
        ...(planSteps.length > 0 ? { planSteps } : {}),
      });
      setGoalDraft({ title: "", why: "", steps: "" });
      setShowGoalForm(false);
      await onReload();
      setNotice("已创建跨日长期目标。");
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function handleAdvanceWork(title: string): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await actions.advanceGrowthWork({
        title,
        ...(workDraft.revisionSummary.trim()
          ? { revisionSummary: workDraft.revisionSummary.trim() }
          : {}),
        ...(workDraft.content.trim()
          ? { content: workDraft.content.trim() }
          : {}),
      });
      setAdvancingWorkTitle(null);
      setWorkDraft({ revisionSummary: "", content: "" });
      await onReload();
      setNotice(
        result.skippedReason
          ? `未推进作品：${result.skippedReason}`
          : `作品《${result.work.title}》已推进至 v${result.work.version}。`,
      );
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function openOutputFile(relativePath: string): Promise<void> {
    setError(null);
    try {
      const file = await actions.readHomeFile(relativePath);
      setPreviewFile(file);
    } catch (cause) {
      setError(describeError(cause));
    }
  }

  return (
    <div className="space-y-4">
      {/* 汇总指标 */}
      {summary ? (
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <MiniStat
            label="活跃兴趣"
            value={`${summary.activeInterestsCount} / ${summary.interestsCount}`}
            sub="已跟踪主题"
          />
          <MiniStat
            label="活跃目标"
            value={String(summary.activeGoalsCount)}
            sub="跨日推进中"
          />
          <MiniStat
            label="已完成目标"
            value={String(summary.completedGoalsCount)}
            sub="含证据链"
          />
          <MiniStat
            label="个人作品"
            value={String(summary.worksCount)}
            sub="多版本落盘"
          />
          <MiniStat
            label="实证技能"
            value={String(summary.verifiedSkillsCount)}
            sub="仅实操验证"
          />
          <MiniStat
            label="反思报告"
            value={String(summary.reflectionsCount)}
            sub={
              summary.lastReflectionAt
                ? formatShortDateTime(summary.lastReflectionAt)
                : "尚未生成"
            }
          />
        </div>
      ) : null}

      {/* 一键同步与触发日/周/月反思 */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-desk-line bg-desk-surface p-4"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSync()}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            同步近期活动
          </button>
          <label className="ml-1 inline-flex items-center gap-1.5 text-[11.5px] text-desk-muted">
            <input
              type="checkbox"
              checked={forceReflect}
              onChange={(e) => setForceReflect(e.target.checked)}
              className="accent-desk-teal"
            />
            强制重新生成
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleReflect("daily")}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-teal bg-desk-teal-soft px-3 text-[12px] font-semibold text-desk-teal transition hover:bg-desk-teal hover:text-white disabled:opacity-50"
          >
            <Sparkles className="size-3.5" aria-hidden="true" />
            每日反思
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleReflect("weekly")}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-teal bg-desk-teal-soft px-3 text-[12px] font-semibold text-desk-teal transition hover:bg-desk-teal hover:text-white disabled:opacity-50"
          >
            每周复盘
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleReflect("monthly")}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
          >
            月度总结
          </button>
        </div>
      </div>

      {/* 关联文件只读预览弹窗条 */}
      {previewFile ? (
        <div className="rounded-2xl border border-desk-teal/35 bg-desk-surface p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-mono text-[12px] font-semibold text-desk-teal">
              只读预览：{previewFile.relativePath}
            </span>
            <button
              type="button"
              onClick={() => setPreviewFile(null)}
              className="rounded-lg border border-desk-line-2 px-2.5 py-0.5 text-[11px] text-desk-ink-2"
            >
              关闭
            </button>
          </div>
          <pre className="max-h-[260px] overflow-auto whitespace-pre-wrap rounded-xl border border-desk-line bg-desk-surface-2 p-3 font-sans text-[12px] leading-6 text-desk-ink">
            {previewFile.previewable
              ? previewFile.content || "（空文件）"
              : previewFile.reason ?? "当前文件为非文本格式。"}
          </pre>
        </div>
      ) : null}

      {/* 周期反思报告列表 */}
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="周期反思报告"
          hint="严禁外发仅存本机记忆；暂停或预算受限时纯本地生成"
          right={
            <Segmented
              label="按反思周期筛选"
              value={periodFilter}
              onChange={setPeriodFilter}
              options={[
                { value: "all", label: "全部" },
                { value: "daily", label: "日" },
                { value: "weekly", label: "周" },
                { value: "monthly", label: "月" },
              ]}
            />
          }
        />
        {filteredReflections.length === 0 ? (
          <EmptyState
            title="还没有反思报告"
            hint="点击上方按钮即可生成基于真实活动记录的日/周/月反思。"
          />
        ) : (
          <div className="divide-y divide-desk-line">
            {filteredReflections.map((report) => (
              <article key={report.id} className="space-y-2 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-desk-teal-soft px-2 py-0.5 text-[11px] font-semibold text-desk-teal">
                      {REFLECTION_PERIOD_LABELS[report.period]}
                    </span>
                    <span className="font-mono text-[11.5px] font-medium text-desk-ink">
                      {report.periodKey}
                    </span>
                    <span className="rounded-md border border-desk-line px-1.5 py-0.5 font-mono text-[10px] text-desk-muted">
                      {report.usedApi
                        ? `模型 ${report.cognitionLevel}`
                        : `纯本地 ${report.cognitionLevel}`}
                    </span>
                  </div>
                  <span className="font-mono text-[10.5px] text-desk-muted">
                    {formatDateTime(report.generatedAt)}
                  </span>
                </div>
                <p className="text-[12.5px] leading-6 text-desk-ink">
                  {report.summary}
                </p>
                {report.personalityCheckSummary ? (
                  <p className="rounded-lg bg-desk-surface-2 px-3 py-1.5 text-[11.5px] text-desk-ink-2">
                    人格一致性检查：{report.personalityCheckSummary}
                  </p>
                ) : null}
                {report.outputFile ? (
                  <button
                    type="button"
                    onClick={() => void openOutputFile(report.outputFile!)}
                    className="inline-flex items-center gap-1 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 py-1 font-mono text-[11px] text-desk-teal transition hover:border-desk-teal"
                  >
                    <FileText className="size-3" aria-hidden="true" />
                    查看自传：{report.outputFile}
                  </button>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </div>

      {/* 跨日长期目标 + 实证技能 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="跨日长期目标"
            hint="禁止扩权；连续失败 3 次或停滞 14 天自动暂停"
            right={
              <button
                type="button"
                onClick={() => setShowGoalForm((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface px-2 py-0.5 text-[11px] font-medium text-desk-teal"
              >
                <Plus className="size-3" aria-hidden="true" />
                新建目标
              </button>
            }
          />
          {showGoalForm ? (
            <div className="space-y-2 border-b border-desk-line bg-desk-surface-2 p-4 text-[12px]">
              <input
                type="text"
                value={goalDraft.title}
                onChange={(e) =>
                  setGoalDraft((p) => ({ ...p, title: e.target.value }))
                }
                placeholder="目标标题"
                className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 outline-none focus:border-desk-teal"
              />
              <input
                type="text"
                value={goalDraft.why}
                onChange={(e) =>
                  setGoalDraft((p) => ({ ...p, why: e.target.value }))
                }
                placeholder="为什么要推进这个目标"
                className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 outline-none focus:border-desk-teal"
              />
              <textarea
                rows={3}
                value={goalDraft.steps}
                onChange={(e) =>
                  setGoalDraft((p) => ({ ...p, steps: e.target.value }))
                }
                placeholder="计划步骤（每行一步，可选）"
                className="w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 py-1.5 outline-none focus:border-desk-teal"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreateGoal()}
                  className="h-8 rounded-lg bg-desk-teal px-3 text-[11.5px] font-semibold text-white"
                >
                  保存目标
                </button>
                <button
                  type="button"
                  onClick={() => setShowGoalForm(false)}
                  className="h-8 rounded-lg border border-desk-line-2 bg-desk-surface px-3 text-[11.5px] text-desk-ink-2"
                >
                  取消
                </button>
              </div>
            </div>
          ) : null}
          {goals.length === 0 ? (
            <EmptyState
              title="还没有跨日长期目标"
              hint="可点击右上角新建，或随着自主活动逐步形成。"
            />
          ) : (
            <div className="divide-y divide-desk-line">
              {goals.map((goal) => (
                <article key={goal.id} className="p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[12.5px] font-semibold text-desk-ink">
                      {goal.title}
                    </h3>
                    <span
                      className={
                        goal.status === "paused"
                          ? "rounded-md bg-desk-amber-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-amber"
                          : goal.status === "completed"
                            ? "rounded-md bg-desk-teal-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-teal"
                            : "rounded-md bg-desk-surface-2 px-2 py-0.5 text-[10.5px] text-desk-muted"
                      }
                    >
                      {GOAL_STATUS_LABELS[goal.status]}
                    </span>
                  </div>
                  <p className="mt-1 text-[11.5px] text-desk-ink-2">
                    {goal.why}
                  </p>
                  {goal.statusReason ? (
                    <p className="mt-1 text-[11px] text-desk-amber">
                      原因：{goal.statusReason}
                    </p>
                  ) : null}
                  <p className="mt-1.5 font-mono text-[10.5px] text-desk-muted">
                    步骤 {goal.planSteps.length} · 连续失败{" "}
                    {goal.consecutiveFailures}
                  </p>
                </article>
              ))}
            </div>
          )}
        </div>

        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="实证技能台账"
            hint="只登记有真实执行证据的能力"
            right={<span>{skills.length} 项</span>}
          />
          {skills.length === 0 ? (
            <EmptyState
              title="还没有登记已验证技能"
              hint="执行「同步近期活动」后，经真实完成的动作会自动登记到这里。"
            />
          ) : (
            <div className="divide-y divide-desk-line">
              {skills.map((skill) => (
                <article
                  key={skill.id}
                  className="flex items-center justify-between gap-2 px-4 py-3 text-[12px]"
                >
                  <div>
                    <p className="font-semibold text-desk-ink">{skill.name}</p>
                    <p className="text-[11px] text-desk-muted">
                      分类：{skill.category} · 证据 {skill.evidenceIds.length} 条
                    </p>
                  </div>
                  <span className="shrink-0 rounded-md bg-desk-teal-soft px-2 py-0.5 font-mono text-[11px] font-medium text-desk-teal">
                    验证 {skill.verifiedExecutionCount} 次
                  </span>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 多版本作品推进 + 兴趣 + 成长审计 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="个人作品推进"
            hint="支持持续迭代新版本并落盘 Works/"
            right={<span>{works.length} 件</span>}
          />
          {works.length === 0 ? (
            <EmptyState
              title="还没有作品记录"
              hint="作品创建后可在这里继续推进修订版本。"
            />
          ) : (
            <div className="divide-y divide-desk-line">
              {works.map((work) => {
                const editing = advancingWorkTitle === work.title;
                return (
                  <article key={work.id} className="p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold text-desk-ink">
                        {work.title}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span className="rounded-md bg-desk-teal-soft px-2 py-0.5 font-mono text-[10.5px] font-semibold text-desk-teal">
                          v{work.version}
                        </span>
                        <span className="rounded-md bg-desk-surface-2 px-2 py-0.5 text-[10.5px] text-desk-muted">
                          {WORK_STATUS_LABELS[work.status]}
                        </span>
                      </div>
                    </div>
                    <p className="mt-1 text-[11.5px] text-desk-ink-2">
                      {work.motivation}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void openOutputFile(work.filePath)}
                        className="h-7 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[11px] text-desk-teal"
                      >
                        预览正文
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAdvancingWorkTitle(editing ? null : work.title);
                          setWorkDraft({ revisionSummary: "", content: "" });
                        }}
                        className="h-7 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[11px] text-desk-ink-2"
                      >
                        {editing ? "收起" : "推进新版本"}
                      </button>
                    </div>
                    {editing ? (
                      <div className="mt-2.5 space-y-2 rounded-xl border border-desk-line bg-desk-surface-2 p-3 text-[12px]">
                        <input
                          type="text"
                          value={workDraft.revisionSummary}
                          onChange={(e) =>
                            setWorkDraft((p) => ({
                              ...p,
                              revisionSummary: e.target.value,
                            }))
                          }
                          placeholder="本版修订说明"
                          className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 outline-none focus:border-desk-teal"
                        />
                        <textarea
                          rows={3}
                          value={workDraft.content}
                          onChange={(e) =>
                            setWorkDraft((p) => ({
                              ...p,
                              content: e.target.value,
                            }))
                          }
                          placeholder="追加正文（留空则按预算门禁尝试自动续写）"
                          className="w-full rounded-lg border border-desk-line bg-desk-surface px-2.5 py-1.5 outline-none focus:border-desk-teal"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAdvanceWork(work.title)}
                          className="h-8 rounded-lg bg-desk-teal px-3 text-[11.5px] font-semibold text-white"
                        >
                          提交新版本
                        </button>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </div>

        <div
          className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <PanelHead
            title="成长审计与兴趣概览"
            hint={`兴趣 ${interests.length} 项 · 审计 ${audits.length} 条`}
          />
          {audits.length === 0 ? (
            <EmptyState
              title="还没有成长审计记录"
              hint="兴趣跃迁、目标变更、作品修订、技能登记与反思完成后会写入这里。"
            />
          ) : (
            <div className="divide-y divide-desk-line">
              {audits.slice(0, 12).map((item) => (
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
                    {item.kind} · 证据 {item.evidenceIds.length} 条
                  </p>
                </article>
              ))}
            </div>
          )}
          {interests.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 border-t border-desk-line bg-desk-surface-2 px-4 py-2.5">
              {interests.map((interest) => (
                <span
                  key={interest.id}
                  className="rounded-md border border-desk-line bg-desk-surface px-2 py-0.5 text-[11px] text-desk-ink-2"
                >
                  {interest.topic} · {INTEREST_STAGE_LABELS[interest.stage]}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function MiniStat({
  label,
  value,
  sub,
}: {
  readonly label: string;
  readonly value: string;
  readonly sub: string;
}) {
  return (
    <div className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2.5">
      <p className="text-[11px] text-desk-muted">{label}</p>
      <p className="mt-0.5 truncate text-[14px] font-semibold text-desk-ink">
        {value}
      </p>
      <p className="truncate text-[10.5px] text-desk-muted">{sub}</p>
    </div>
  );
}

function StyleNumberInput({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (v: string) => void;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] text-desk-muted">{label}</span>
      <input
        type="number"
        min={0}
        max={1}
        step={0.05}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-full rounded-lg border border-desk-line bg-desk-surface-2 px-2 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
      />
    </label>
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
