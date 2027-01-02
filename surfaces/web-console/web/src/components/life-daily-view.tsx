import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookMarked,
  BookOpen,
  Compass,
  FileText,
  FolderOpen,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Upload,
} from "lucide-react";
import {
  EmptyState,
  NoticeBanner,
  PanelHead,
  StateView,
  StatusChip,
} from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import { formatDateTime, formatShortDateTime } from "@/lib/format";
import {
  ATTENTION_LABELS,
  HOME_SUBDIR_LABELS,
  HOME_SUBDIR_ORDER,
  INTEREST_STAGE_LABELS,
  LIFE_ACTIVITY_LABELS,
  LIFE_ACTIVITY_STATUS_LABELS,
  MOOD_LABELS,
  PRIMARY_HOME_SUBDIRS,
  WORK_STATUS_LABELS,
  formatFileBytes,
  formatLifeDuration,
  groupHomeFilesBySubdir,
  isInDndWindow,
} from "@/lib/observer-helpers";
import type {
  BookshelfItemView,
  BookshelfListView,
  DecideSourceRecommendationInputView,
  DecideSourceRecommendationResultView,
  ExploreTopicInputView,
  HomeFileEntryView,
  HomeFileReadResultView,
  HomeSubdirectory,
  ImportBookInputView,
  IndividualSnapshotView,
  InterestItemView,
  LifeActivityRecordView,
  LifeGoalView,
  LifeSnapshotView,
  LifeTickResultView,
  PersonalWorkView,
  SourceRecommendationStatus,
  SourceRecommendationView,
  UpdateBookStateInputView,
} from "@/lib/types";
import type { LifeDailyTab } from "@/lib/views";

/** 日常生活与近况视图所需的只读数据读取面（全部经 Kotana 主程序管道）。 */
export interface LifeDailyActions {
  readonly getIndividual: () => Promise<IndividualSnapshotView>;
  readonly getLife: () => Promise<LifeSnapshotView>;
  readonly listActivities: (options?: {
    readonly limit?: number;
  }) => Promise<readonly LifeActivityRecordView[]>;
  readonly listGoals: () => Promise<readonly LifeGoalView[]>;
  readonly listHomeSpace: (
    subdir?: HomeSubdirectory,
  ) => Promise<readonly HomeFileEntryView[]>;
  readonly readHomeFile: (
    relativePath: string,
    maxChars?: number,
  ) => Promise<HomeFileReadResultView>;
  readonly listBookshelf: () => Promise<BookshelfListView>;
  readonly importBook: (input: ImportBookInputView) => Promise<BookshelfItemView>;
  readonly updateBookState: (
    input: UpdateBookStateInputView,
  ) => Promise<BookshelfItemView>;
  readonly readBookNow: (relativePath?: string) => Promise<LifeTickResultView>;
  readonly exploreTopicNow: (
    input?: ExploreTopicInputView,
  ) => Promise<LifeTickResultView>;
  readonly listSourceRecommendations: (
    status?: SourceRecommendationStatus,
  ) => Promise<readonly SourceRecommendationView[]>;
  readonly decideSourceRecommendation: (
    input: DecideSourceRecommendationInputView,
  ) => Promise<DecideSourceRecommendationResultView>;
  readonly listWorks: () => Promise<readonly PersonalWorkView[]>;
  readonly listInterests: () => Promise<readonly InterestItemView[]>;
}

/**
 * 日常交流层：生活与近况视图。
 *
 * 包含三个二级页签：
 * - `overview`：近况卡片、近期真实活动与分享、正在探索的问题；
 * - `home`：个人空间（Diary/ Books/ Notes/ Works/ 等 8 目录）只读浏览与正文预览；
 * - `works`：个人作品与兴趣进展。
 */
export function LifeDailyView({
  tab,
  onChangeTab,
  actions,
}: {
  readonly tab: LifeDailyTab;
  readonly onChangeTab: (next: LifeDailyTab) => void;
  readonly actions: LifeDailyActions;
}) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [individual, setIndividual] = useState<IndividualSnapshotView | null>(
    null,
  );
  const [life, setLife] = useState<LifeSnapshotView | null>(null);
  const [activities, setActivities] = useState<
    readonly LifeActivityRecordView[]
  >([]);
  const [goals, setGoals] = useState<readonly LifeGoalView[]>([]);
  const [homeFiles, setHomeFiles] = useState<readonly HomeFileEntryView[]>([]);
  const [works, setWorks] = useState<readonly PersonalWorkView[]>([]);
  const [interests, setInterests] = useState<readonly InterestItemView[]>([]);
  const [bookshelf, setBookshelf] = useState<BookshelfListView | null>(null);
  const [recommendations, setRecommendations] = useState<
    readonly SourceRecommendationView[]
  >([]);
  const [recFilter, setRecFilter] = useState<"pending" | "all">("pending");
  const [recBusyId, setRecBusyId] = useState<string | null>(null);
  const [exploreTopicDraft, setExploreTopicDraft] = useState("");
  const [exploreQuestionDraft, setExploreQuestionDraft] = useState("");
  const [exploreBusy, setExploreBusy] = useState(false);
  const [exploreNotice, setExploreNotice] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);

  // 书架操作状态
  const [importPath, setImportPath] = useState("");
  const [booksBusy, setBooksBusy] = useState(false);
  const [booksNotice, setBooksNotice] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const [exploringGoalId, setExploringGoalId] = useState<string | null>(null);
  const [goalNotice, setGoalNotice] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);

  // 个人空间浏览状态
  const [selectedSubdir, setSelectedSubdir] = useState<
    HomeSubdirectory | "all"
  >("all");
  const [fileQuery, setFileQuery] = useState("");
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [preview, setPreview] = useState<HomeFileReadResultView | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const loadAll = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        const [
          nextIndividual,
          nextLife,
          nextActivities,
          nextGoals,
          nextFiles,
          nextWorks,
          nextInterests,
          nextBookshelf,
          recsResult,
        ] = await Promise.all([
          actions.getIndividual(),
          actions.getLife(),
          actions.listActivities({ limit: 40 }),
          actions.listGoals(),
          actions.listHomeSpace(),
          actions.listWorks(),
          actions.listInterests(),
          actions.listBookshelf(),
          actions.listSourceRecommendations().then(
            (value) => ({ ok: true as const, value }),
            (reason: unknown) => ({ ok: false as const, reason }),
          ),
        ]);
        setIndividual(nextIndividual);
        setLife(nextLife);
        setActivities([...nextActivities].reverse());
        setGoals(nextGoals);
        setHomeFiles(nextFiles);
        setWorks(nextWorks);
        setInterests(nextInterests);
        setBookshelf(nextBookshelf);
        if (recsResult.ok) {
          setRecommendations(recsResult.value);
        } else {
          setError(`读取候选资料源失败：${describeError(recsResult.reason)}`);
        }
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

  // 选中个人空间文件时通过白名单接口只读拉取预览正文。
  useEffect(() => {
    if (tab !== "home" || !selectedFilePath) return;
    let active = true;
    setPreviewLoading(true);
    setPreviewError(null);

    actions
      .readHomeFile(selectedFilePath)
      .then((result) => {
        if (active) setPreview(result);
      })
      .catch((cause) => {
        if (active) {
          setPreview(null);
          setPreviewError(describeError(cause));
        }
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });

    return () => {
      active = false;
    };
  }, [tab, selectedFilePath, actions]);

  const jumpToFile = useCallback(
    (relativePath: string) => {
      const normalized = relativePath.trim().replace(/\\/gu, "/");
      const matched = homeFiles.find((item) => item.relativePath === normalized);
      if (matched) {
        setSelectedSubdir(matched.subdir);
      } else {
        setSelectedSubdir("all");
      }
      setSelectedFilePath(normalized);
      onChangeTab("home");
    },
    [homeFiles, onChangeTab],
  );

  const fileStats = useMemo(() => groupHomeFilesBySubdir(homeFiles), [homeFiles]);

  const filteredFiles = useMemo(() => {
    const keyword = fileQuery.trim().toLowerCase();
    return homeFiles.filter((file) => {
      if (selectedSubdir !== "all" && file.subdir !== selectedSubdir) {
        return false;
      }
      if (!keyword) return true;
      return (
        file.name.toLowerCase().includes(keyword) ||
        file.relativePath.toLowerCase().includes(keyword)
      );
    });
  }, [homeFiles, selectedSubdir, fileQuery]);

  // 切到个人空间且尚未选中文件时默认选中第一条。
  useEffect(() => {
    if (tab !== "home") return;
    if (
      selectedFilePath &&
      filteredFiles.some((file) => file.relativePath === selectedFilePath)
    ) {
      return;
    }
    if (selectedFilePath === null && filteredFiles.length > 0) {
      setSelectedFilePath(filteredFiles[0]!.relativePath);
    }
  }, [tab, filteredFiles, selectedFilePath]);

  const displayName = individual?.state.identity.name?.trim() || "Kotana";
  const inDnd = life
    ? isInDndWindow(
        new Date().getHours(),
        life.settings.dndStartHour,
        life.settings.dndEndHour,
      )
    : false;

  const handleImportPath = useCallback(async () => {
    const trimmed = importPath.trim();
    if (!trimmed) {
      setBooksNotice({ tone: "error", text: "请先输入或粘贴本地电子书文件路径。" });
      return;
    }
    setBooksBusy(true);
    setBooksNotice(null);
    try {
      const imported = await actions.importBook({ sourcePath: trimmed });
      setImportPath("");
      setBooksNotice({
        tone: "ok",
        text: `已加入书架：《${imported.title}》（${imported.format.toUpperCase()}）`,
      });
      await loadAll(true);
    } catch (cause) {
      setBooksNotice({ tone: "error", text: describeError(cause) });
    } finally {
      setBooksBusy(false);
    }
  }, [actions, importPath, loadAll]);

  const handleUploadSmallBook = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      if (file.size > 150 * 1024) {
        setBooksNotice({
          tone: "error",
          text: "直选上传仅支持 150 KB 以内的小文件；大文件请粘贴本机完整路径导入，或直接放进 Books 目录后刷新。",
        });
        return;
      }
      setBooksBusy(true);
      setBooksNotice(null);
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = "";
        for (let i = 0; i < bytes.length; i += 1) {
          binary += String.fromCharCode(bytes[i]!);
        }
        const imported = await actions.importBook({
          fileName: file.name,
          contentBase64: btoa(binary),
        });
        setBooksNotice({
          tone: "ok",
          text: `已加入书架：《${imported.title}》（${imported.format.toUpperCase()}）`,
        });
        await loadAll(true);
      } catch (cause) {
        setBooksNotice({ tone: "error", text: describeError(cause) });
      } finally {
        setBooksBusy(false);
      }
    },
    [actions, loadAll],
  );

  const handleUpdateBook = useCallback(
    async (input: UpdateBookStateInputView, successText: string) => {
      setBooksBusy(true);
      setBooksNotice(null);
      try {
        await actions.updateBookState(input);
        setBooksNotice({ tone: "ok", text: successText });
        await loadAll(true);
      } catch (cause) {
        setBooksNotice({ tone: "error", text: describeError(cause) });
      } finally {
        setBooksBusy(false);
      }
    },
    [actions, loadAll],
  );

  const handleReadBookNow = useCallback(
    async (book: BookshelfItemView) => {
      setBooksBusy(true);
      setBooksNotice(null);
      try {
        const result = await actions.readBookNow(book.relativePath);
        if (result.activity && result.activity.status === "completed") {
          setBooksNotice({ tone: "ok", text: result.activity.summary });
        } else {
          setBooksNotice({
            tone: "error",
            text: result.skippedReason ?? result.activity?.summary ?? "未能完成本次阅读。",
          });
        }
        await loadAll(true);
      } catch (cause) {
        setBooksNotice({ tone: "error", text: describeError(cause) });
      } finally {
        setBooksBusy(false);
      }
    },
    [actions, loadAll],
  );

  const handleExploreGoal = useCallback(
    async (goal: LifeGoalView) => {
      setExploringGoalId(goal.id);
      setGoalNotice(null);
      try {
        const result = await actions.exploreTopicNow({
          goalId: goal.id,
          topic: goal.title,
          question: goal.question,
        });
        if (result.activity && result.activity.status === "completed") {
          setGoalNotice({ tone: "ok", text: result.activity.summary });
        } else {
          setGoalNotice({
            tone: "error",
            text: result.skippedReason ?? result.activity?.summary ?? "未能完成本次查资料。",
          });
        }
        await loadAll(true);
      } catch (cause) {
        setGoalNotice({ tone: "error", text: describeError(cause) });
      } finally {
        setExploringGoalId(null);
      }
    },
    [actions, loadAll],
  );

  const handleDecideRecommendation = useCallback(
    async (
      rec: SourceRecommendationView,
      decision: "approve" | "dismiss",
      kind?: "feed" | "bookmark",
    ) => {
      setRecBusyId(rec.id);
      setExploreNotice(null);
      try {
        const result = await actions.decideSourceRecommendation({
          id: rec.id,
          decision,
          ...(kind === undefined ? {} : { kind }),
        });
        setExploreNotice({
          tone: "ok",
          text:
            decision === "approve"
              ? `已将「${result.recommendation.title}」加入${result.addedToList === "feed" ? "订阅源" : "待读网页"}。`
              : `已忽略「${result.recommendation.title}」，后续不会重复推荐。`,
        });
        await loadAll(true);
      } catch (cause) {
        setExploreNotice({ tone: "error", text: describeError(cause) });
      } finally {
        setRecBusyId(null);
      }
    },
    [actions, loadAll],
  );

  const handleQuickExplore = useCallback(async () => {
    const topic = exploreTopicDraft.trim();
    const question = exploreQuestionDraft.trim();
    setExploreBusy(true);
    setExploreNotice(null);
    try {
      const result = await actions.exploreTopicNow({
        ...(topic ? { topic } : {}),
        ...(question ? { question } : {}),
      });
      if (result.activity && result.activity.status === "completed") {
        setExploreTopicDraft("");
        setExploreQuestionDraft("");
        setExploreNotice({ tone: "ok", text: result.activity.summary });
      } else {
        setExploreNotice({
          tone: "error",
          text:
            result.skippedReason ??
            result.activity?.summary ??
            "未能完成本次查资料。",
        });
      }
      await loadAll(true);
    } catch (cause) {
      setExploreNotice({ tone: "error", text: describeError(cause) });
    } finally {
      setExploreBusy(false);
    }
  }, [actions, exploreTopicDraft, exploreQuestionDraft, loadAll]);

  const exploreActivities = useMemo(
    () =>
      activities.filter(
        (item) => item.kind === "explore_topic" || item.kind === "read_web",
      ),
    [activities],
  );
  const pendingRecsCount = useMemo(
    () => recommendations.filter((item) => item.status === "pending").length,
    [recommendations],
  );
  const visibleRecs = useMemo(
    () =>
      recFilter === "pending"
        ? recommendations.filter((item) => item.status === "pending")
        : recommendations,
    [recommendations, recFilter],
  );

  const pageTitle =
    tab === "books"
      ? "书架与阅读"
      : tab === "explore"
        ? "探索轨迹"
        : tab === "home"
          ? "个人空间"
          : tab === "works"
            ? "作品与兴趣"
            : "近况与分享";
  const pageSummary =
    tab === "books"
      ? "管理下载到本地的 .epub、.txt 和 .md 文学作品，跨章节维护前情档案、人物印象、原文摘录与整书读后感。"
      : tab === "explore"
        ? "查看自主主题探索与网页阅读记录，并确认是否把发现的优质资料源加入长期订阅或待读网页。"
        : tab === "home"
          ? "只读浏览 Kotana 个人空间里的日记、书籍、笔记、作品与收藏，所有内容均经本机主程序校验后展示。"
          : tab === "works"
            ? "这里展示持续推进的个人作品与真实接触演化出的兴趣轨迹，每条记录都可追溯到实际经历。"
            : "看看最近在做什么、读了什么、正在思考哪些问题，以及今天的主动轻分享情况。";

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        group="日常交流"
        title={pageTitle}
        summary={pageSummary}
        status={
          <>
            <StatusChip tone={life?.paused ? "bad" : "ok"}>
              {life?.paused ? "已急停暂停" : life?.running ? "自主生活运行中" : "已就绪"}
            </StatusChip>
            {life ? (
              <StatusChip tone="neutral" dot={false}>
                心境：{MOOD_LABELS[life.state.mood.current]}
              </StatusChip>
            ) : null}
            {inDnd ? (
              <StatusChip tone="warn" dot={false}>
                免打扰时段内
              </StatusChip>
            ) : null}
          </>
        }
        actions={
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadAll(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
          >
            <RefreshCw
              className={refreshing ? "size-3.5 animate-spin" : "size-3.5"}
              aria-hidden="true"
            />
            刷新
          </button>
        }
      />

      {error ? <NoticeBanner tone="error">读取失败：{error}</NoticeBanner> : null}

      {loading ? (
        <StateView kind="loading" title="正在读取近况与个人空间…" />
      ) : tab === "overview" ? (
        <div className="space-y-4">
          {/* 近况卡片 */}
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              label="当前称呼"
              value={displayName}
              detail={
                individual
                  ? `存在 ${formatLifeDuration(individual.timeView.existenceMs)}`
                  : "等待读取身份"
              }
            />
            <MetricCard
              label="实际活跃"
              value={
                individual
                  ? formatLifeDuration(individual.timeView.activeMs)
                  : "—"
              }
              detail={
                individual?.timeView.lastOfflineGapMs
                  ? `上次离线 ${formatLifeDuration(individual.timeView.lastOfflineGapMs)}`
                  : "尚未记录离线间隔"
              }
            />
            <div
              className="rounded-2xl border border-desk-line bg-desk-surface p-4"
              style={{ boxShadow: "var(--k-shadow-sm)" }}
            >
              <p className="text-[11px] font-medium text-desk-muted">
                心境与精力
              </p>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-[18px] font-semibold text-desk-ink">
                  {life ? MOOD_LABELS[life.state.mood.current] : "—"}
                </span>
                <span className="font-mono text-[12px] font-medium text-desk-teal">
                  {life ? `${Math.round(life.state.energy * 100)}%` : "—"}
                </span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-desk-surface-2">
                <div
                  className="h-full rounded-full bg-desk-teal transition-all"
                  style={{
                    width: `${life ? Math.round(life.state.energy * 100) : 0}%`,
                  }}
                />
              </div>
            </div>
            <MetricCard
              label="当前状态与分享"
              value={
                life ? ATTENTION_LABELS[life.state.attention.focus] : "—"
              }
              detail={
                life
                  ? `今日分享 ${life.state.shareState.sharesToday} / ${life.settings.maxSharesPerDay} · 免打扰 ${life.settings.dndStartHour}:00–${life.settings.dndEndHour}:00`
                  : "未读取到状态"
              }
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(280px,0.75fr)]">
            {/* 近期真实活动与分享 */}
            <div
              className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
              style={{ boxShadow: "var(--k-shadow-sm)" }}
            >
              <PanelHead
                title="近期真实活动"
                hint="全部来自实际执行落盘记录，不编造离线经历"
                right={<span>{activities.length} 条</span>}
              />
              {activities.length === 0 ? (
                <EmptyState
                  title="还没有自主活动记录"
                  hint="在空闲运行并积累足够需求后，阅读、写笔记、日记与休息会出现在这里。"
                />
              ) : (
                <div className="divide-y divide-desk-line">
                  {activities.slice(0, 15).map((item) => (
                    <article key={item.id} className="px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-md bg-desk-teal-soft px-2 py-0.5 text-[11px] font-medium text-desk-teal">
                            {LIFE_ACTIVITY_LABELS[item.kind]}
                          </span>
                          <span
                            className={
                              item.status === "completed"
                                ? "rounded-md bg-desk-surface-2 px-2 py-0.5 text-[10.5px] font-medium text-desk-ink-2"
                                : item.status === "failed"
                                  ? "rounded-md bg-desk-red-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-red"
                                  : "rounded-md bg-desk-amber-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-amber"
                            }
                          >
                            {LIFE_ACTIVITY_STATUS_LABELS[item.status]}
                          </span>
                          <span className="rounded-md border border-desk-line px-1.5 py-0.5 font-mono text-[10px] text-desk-muted">
                            {item.usedApi ? `模型 ${item.cognitionLevel}` : `纯本地 ${item.cognitionLevel}`}
                          </span>
                        </div>
                        <span className="font-mono text-[10.5px] text-desk-muted">
                          {formatShortDateTime(item.endedAt)}
                        </span>
                      </div>
                      <p className="mt-1.5 text-[12.5px] leading-6 text-desk-ink">
                        {item.summary}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-desk-muted">
                        <span>证据 {item.evidenceIds.length} 条</span>
                        {item.outputFiles.map((filePath) => (
                          <button
                            key={filePath}
                            type="button"
                            onClick={() => jumpToFile(filePath)}
                            className="inline-flex items-center gap-1 rounded-md border border-desk-line bg-desk-surface-2 px-2 py-0.5 font-mono text-[10.5px] text-desk-teal transition hover:border-desk-teal"
                          >
                            <FileText className="size-3" aria-hidden="true" />
                            {filePath}
                          </button>
                        ))}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>

            {/* 正在探索的问题 */}
            <div
              className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
              style={{ boxShadow: "var(--k-shadow-sm)" }}
            >
              <PanelHead
                title="正在探索的问题"
                hint="由阅读或思考产生的疑问"
                right={<span>{goals.length} 项</span>}
              />
              {goalNotice ? (
                <div className="px-4 pt-3">
                  <NoticeBanner tone={goalNotice.tone === "ok" ? "info" : "error"}>
                    {goalNotice.text}
                  </NoticeBanner>
                </div>
              ) : null}
              {goals.length === 0 ? (
                <EmptyState
                  title="目前没有待探索的疑问"
                  hint="在阅读本地书籍或整理思考时产生疑问后，会自动记录到这里。"
                />
              ) : (
                <div className="divide-y divide-desk-line">
                  {goals.map((goal) => (
                    <article key={goal.id} className="px-4 py-3">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-[12.5px] font-semibold text-desk-ink">
                          {goal.title}
                        </h3>
                        <span className="shrink-0 rounded-md bg-desk-surface-2 px-1.5 py-0.5 text-[10.5px] text-desk-muted">
                          {lifeGoalStatusLabel(goal.status)}
                        </span>
                      </div>
                      <p className="mt-1 text-[12px] leading-5 text-desk-ink-2">
                        {goal.question}
                      </p>
                      {goal.progressNote ? (
                        <p className="mt-1.5 rounded-lg bg-desk-surface-2 px-2.5 py-1.5 text-[11px] leading-5 text-desk-muted">
                          {goal.progressNote}
                        </p>
                      ) : null}
                      {goal.relatedFiles.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {goal.relatedFiles.map((filePath) => (
                            <button
                              key={filePath}
                              type="button"
                              onClick={() => jumpToFile(filePath)}
                              className="rounded-md border border-desk-line bg-desk-surface-2 px-2 py-0.5 font-mono text-[10.5px] text-desk-teal transition hover:border-desk-teal"
                            >
                              {filePath}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {goal.status === "open" || goal.status === "in_progress" ? (
                        <div className="mt-2">
                          <button
                            type="button"
                            disabled={exploringGoalId !== null}
                            onClick={() => void handleExploreGoal(goal)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface-2 px-2.5 text-[11px] font-medium text-desk-teal transition hover:border-desk-teal disabled:opacity-50"
                          >
                            <Compass className="size-3" aria-hidden="true" />
                            {exploringGoalId === goal.id ? "正在查资料…" : "去查资料"}
                          </button>
                        </div>
                      ) : null}
                    </article>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : tab === "books" ? (
        <div className="space-y-4">
          {booksNotice ? (
            <NoticeBanner tone={booksNotice.tone === "ok" ? "info" : "error"}>
              {booksNotice.text}
            </NoticeBanner>
          ) : null}

          <div
            className="rounded-2xl border border-desk-line bg-desk-surface p-4"
            style={{ boxShadow: "var(--k-shadow-sm)" }}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-[13.5px] font-semibold text-desk-ink">
                  放入本地文学作品
                </h2>
                <p className="mt-1 text-[12px] leading-5 text-desk-muted">
                  支持 .epub、.txt（自动识别 UTF-8 与 GB18030 中文编码）和 .md。大文件请粘贴完整本地路径（最大 30 MB），或直接放进下方书架目录后点击右上角刷新。
                </p>
                {bookshelf?.booksDir ? (
                  <p className="mt-1.5 font-mono text-[11px] text-desk-ink-2">
                    书架目录：{bookshelf.booksDir}
                  </p>
                ) : null}
              </div>
              <label className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface-2 px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal">
                <Upload className="size-3.5" aria-hidden="true" />
                直选小文件（≤150KB）
                <input
                  type="file"
                  accept=".epub,.txt,.md,.markdown"
                  disabled={booksBusy}
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    void handleUploadSmallBook(file);
                  }}
                />
              </label>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={importPath}
                onChange={(event) => setImportPath(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !booksBusy) {
                    void handleImportPath();
                  }
                }}
                placeholder="例如 D:\Books\小王子.epub"
                aria-label="本地电子书文件路径"
                className="h-9 min-w-[260px] flex-1 rounded-xl border border-desk-line bg-desk-surface-2 px-3 font-mono text-[12px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal"
              />
              <button
                type="button"
                disabled={booksBusy}
                onClick={() => void handleImportPath()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-desk-teal bg-desk-teal px-4 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <BookMarked className="size-3.5" aria-hidden="true" />
                导入书架
              </button>
            </div>
          </div>

          <div
            className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
            style={{ boxShadow: "var(--k-shadow-sm)" }}
          >
            <PanelHead
              title="我的书架"
              hint="跨章节维护前情提要、人物印象、原文摘录与读后感"
              right={<span>{bookshelf?.books.length ?? 0} 本</span>}
            />
            {!bookshelf || bookshelf.books.length === 0 ? (
              <EmptyState
                title="书架上还没有书"
                hint="把从网上下载的 .epub、.txt 或 .md 文学作品导入这里，Kotana 会在空闲时按章节细读并记下档案与摘录。"
              />
            ) : (
              <div className="divide-y divide-desk-line">
                {bookshelf.books.map((book) => (
                  <article key={book.relativePath} className="p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <BookOpen
                            className="size-4 shrink-0 text-desk-teal"
                            aria-hidden="true"
                          />
                          <h3 className="text-[14px] font-semibold text-desk-ink">
                            《{book.title}》
                          </h3>
                          {book.author ? (
                            <span className="text-[12px] text-desk-muted">
                              {book.author}
                            </span>
                          ) : null}
                          <span className="rounded-md border border-desk-line px-1.5 py-0.5 font-mono text-[10px] uppercase text-desk-muted">
                            {book.format}
                          </span>
                          {book.priority ? (
                            <span className="rounded-md bg-desk-teal-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-teal">
                              优先在读
                            </span>
                          ) : null}
                          {book.paused ? (
                            <span className="rounded-md bg-desk-amber-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-amber">
                              已暂缓
                            </span>
                          ) : null}
                          {book.completed ? (
                            <span className="rounded-md bg-desk-surface-2 px-2 py-0.5 text-[10.5px] font-medium text-desk-ink-2">
                              已读完
                            </span>
                          ) : null}
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-3 text-[11.5px] text-desk-muted">
                          <span className="font-mono">{book.progressPercent}%</span>
                          <span>已读 {book.chunksRead} 节</span>
                          {book.currentChapter ? (
                            <span className="truncate">
                              当前：{book.currentChapter}
                              {book.chapterIndex !== undefined && book.totalChapters !== undefined
                                ? `（${book.chapterIndex}/${book.totalChapters}）`
                                : ""}
                            </span>
                          ) : null}
                          <span>人物 {book.charactersCount}</span>
                          <span>主题 {book.themesCount}</span>
                          <span>摘录 {book.quotesCount}</span>
                        </div>

                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-desk-surface-2">
                          <div
                            className="h-full rounded-full bg-desk-teal transition-all"
                            style={{
                              width: `${book.progressPercent > 0 ? Math.max(2, book.progressPercent) : 0}%`,
                            }}
                          />
                        </div>

                        {book.runningSummary ? (
                          <p className="mt-2.5 rounded-xl bg-desk-surface-2 px-3 py-2 text-[12px] leading-5 text-desk-ink-2">
                            前情印象：{book.runningSummary}
                          </p>
                        ) : null}

                        <div className="mt-2.5 flex flex-wrap items-center gap-2">
                          {book.dossierPath ? (
                            <button
                              type="button"
                              onClick={() => jumpToFile(book.dossierPath!)}
                              className="inline-flex items-center gap-1 rounded-md border border-desk-line bg-desk-surface-2 px-2 py-0.5 text-[11px] text-desk-teal transition hover:border-desk-teal"
                            >
                              <FileText className="size-3" aria-hidden="true" />
                              文学档案
                            </button>
                          ) : null}
                          {book.quotesPath ? (
                            <button
                              type="button"
                              onClick={() => jumpToFile(book.quotesPath!)}
                              className="inline-flex items-center gap-1 rounded-md border border-desk-line bg-desk-surface-2 px-2 py-0.5 text-[11px] text-desk-teal transition hover:border-desk-teal"
                            >
                              <FileText className="size-3" aria-hidden="true" />
                              原文摘录
                            </button>
                          ) : null}
                          {book.reviewWorkPath ? (
                            <button
                              type="button"
                              onClick={() => jumpToFile(book.reviewWorkPath!)}
                              className="inline-flex items-center gap-1 rounded-md border border-desk-line bg-desk-surface-2 px-2 py-0.5 text-[11px] text-desk-teal transition hover:border-desk-teal"
                            >
                              <FileText className="size-3" aria-hidden="true" />
                              整书读后感
                            </button>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {!book.completed ? (
                          <button
                            type="button"
                            disabled={booksBusy}
                            onClick={() => void handleReadBookNow(book)}
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-desk-teal bg-desk-teal-soft px-2.5 text-[11.5px] font-medium text-desk-teal transition hover:opacity-90 disabled:opacity-50"
                          >
                            <BookOpen className="size-3" aria-hidden="true" />
                            立即读一节
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={booksBusy}
                            onClick={() =>
                              void handleUpdateBook(
                                { relativePath: book.relativePath, resetProgress: true },
                                `已重置《${book.title}》阅读进度与档案，可重新阅读。`,
                              )
                            }
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface-2 px-2.5 text-[11.5px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
                          >
                            <RotateCcw className="size-3" aria-hidden="true" />
                            重新阅读
                          </button>
                        )}
                        {!book.completed ? (
                          <button
                            type="button"
                            disabled={booksBusy}
                            onClick={() =>
                              void handleUpdateBook(
                                {
                                  relativePath: book.relativePath,
                                  priority: !book.priority,
                                },
                                book.priority
                                  ? `已取消《${book.title}》的优先标记。`
                                  : `已将《${book.title}》设为优先在读。`,
                              )
                            }
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[11.5px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
                          >
                            <Star className="size-3" aria-hidden="true" />
                            {book.priority ? "取消优先" : "设为优先"}
                          </button>
                        ) : null}
                        {!book.completed ? (
                          <button
                            type="button"
                            disabled={booksBusy}
                            onClick={() =>
                              void handleUpdateBook(
                                {
                                  relativePath: book.relativePath,
                                  paused: !book.paused,
                                },
                                book.paused
                                  ? `已恢复阅读《${book.title}》。`
                                  : `已暂缓阅读《${book.title}》。`,
                              )
                            }
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[11.5px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
                          >
                            {book.paused ? (
                              <>
                                <Play className="size-3" aria-hidden="true" />
                                继续
                              </>
                            ) : (
                              <>
                                <Pause className="size-3" aria-hidden="true" />
                                暂缓
                              </>
                            )}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : tab === "explore" ? (
        <div className="space-y-4">
          {exploreNotice ? (
            <NoticeBanner tone={exploreNotice.tone === "ok" ? "info" : "error"}>
              {exploreNotice.text}
            </NoticeBanner>
          ) : null}

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              label="自主主题探索"
              value={`${exploreActivities.filter((a) => a.kind === "explore_topic").length} 次`}
              detail="围绕疑问查阅并沉淀简报"
            />
            <MetricCard
              label="网页与订阅阅读"
              value={`${exploreActivities.filter((a) => a.kind === "read_web").length} 次`}
              detail="来自已确认的订阅与书签"
            />
            <MetricCard
              label="待确认资料源"
              value={`${pendingRecsCount} 条`}
              detail="需你确认后才会长期关注"
            />
            <MetricCard
              label="待求证疑问"
              value={`${goals.filter((g) => g.status === "open" || g.status === "in_progress").length} 项`}
              detail="可一键发起只读查资料"
            />
          </div>

          <div
            className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
            style={{ boxShadow: "var(--k-shadow-sm)" }}
          >
            <PanelHead
              title="立即探索一个主题"
              hint="发起一次只读资料查阅；留空时会自动挑选一个待求证疑问"
            />
            <div className="space-y-3 p-4 text-[12px]">
              <div className="grid gap-2 md:grid-cols-2">
                <input
                  type="text"
                  value={exploreTopicDraft}
                  onChange={(e) => setExploreTopicDraft(e.target.value)}
                  placeholder="主题关键词（例如：古代天文历法）"
                  className="h-8 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
                <input
                  type="text"
                  value={exploreQuestionDraft}
                  onChange={(e) => setExploreQuestionDraft(e.target.value)}
                  placeholder="想求证的具体疑问（可选）"
                  className="h-8 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-desk-muted">
                  只使用本次实际抓到的安全网页，绝不把未读内容当成自身经历。
                </span>
                <button
                  type="button"
                  disabled={exploreBusy}
                  onClick={() => void handleQuickExplore()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                >
                  <Compass className="size-3.5" aria-hidden="true" />
                  {exploreBusy ? "正在探索…" : "立即探索"}
                </button>
              </div>
            </div>
          </div>

          <div
            className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
            style={{ boxShadow: "var(--k-shadow-sm)" }}
          >
            <PanelHead
              title="发现的候选资料源（需你确认）"
              hint="仅来自实际查阅过的安全网页，确认前不会自动加入订阅"
              right={
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRecFilter("pending")}
                    className={
                      recFilter === "pending"
                        ? "rounded-md bg-desk-teal-soft px-2 py-0.5 text-[11px] font-medium text-desk-teal"
                        : "rounded-md px-2 py-0.5 text-[11px] text-desk-muted hover:text-desk-ink"
                    }
                  >
                    待确认 {pendingRecsCount}
                  </button>
                  <button
                    type="button"
                    onClick={() => setRecFilter("all")}
                    className={
                      recFilter === "all"
                        ? "rounded-md bg-desk-teal-soft px-2 py-0.5 text-[11px] font-medium text-desk-teal"
                        : "rounded-md px-2 py-0.5 text-[11px] text-desk-muted hover:text-desk-ink"
                    }
                  >
                    全部 {recommendations.length}
                  </button>
                </div>
              }
            />
            {visibleRecs.length === 0 ? (
              <EmptyState
                title={
                  recFilter === "pending"
                    ? "当前没有待确认的候选资料源"
                    : "还没有记录到候选资料源推荐"
                }
                hint="自主探索遇到值得长期查阅的公开资料时，会在这里等你确认。"
              />
            ) : (
              <div className="divide-y divide-desk-line">
                {visibleRecs.map((rec) => {
                  const statusText =
                    rec.status === "pending"
                      ? "待确认"
                      : rec.status === "approved"
                        ? "已加入"
                        : "已忽略";
                  const kindText = rec.kind === "feed" ? "订阅源" : "待读网页";
                  return (
                    <article key={rec.id} className="space-y-2 px-4 py-3.5 text-[12px]">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-desk-ink">
                              {rec.title}
                            </span>
                            <span className="rounded-md bg-desk-surface-2 px-1.5 py-0.5 text-[10.5px] text-desk-muted">
                              建议：{kindText}
                            </span>
                            <span
                              className={
                                rec.status === "pending"
                                  ? "rounded-md bg-desk-amber-soft px-1.5 py-0.5 text-[10.5px] font-medium text-desk-amber"
                                  : rec.status === "approved"
                                    ? "rounded-md bg-desk-teal-soft px-1.5 py-0.5 text-[10.5px] font-medium text-desk-teal"
                                    : "rounded-md bg-desk-surface-2 px-1.5 py-0.5 text-[10.5px] text-desk-muted"
                              }
                            >
                              {statusText}
                            </span>
                          </div>
                          <p className="mt-0.5 break-all font-mono text-[11px] text-desk-muted">
                            {rec.url}
                          </p>
                        </div>
                        <span className="shrink-0 text-[10.5px] text-desk-muted">
                          来源主题：{rec.topic}
                        </span>
                      </div>
                      <p className="leading-5 text-desk-ink-2">{rec.reason}</p>
                      {rec.status === "pending" ? (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          <button
                            type="button"
                            disabled={recBusyId !== null}
                            onClick={() =>
                              void handleDecideRecommendation(
                                rec,
                                "approve",
                                "bookmark",
                              )
                            }
                            className="inline-flex h-7 items-center rounded-lg border border-desk-teal bg-desk-teal-soft px-2.5 text-[11px] font-medium text-desk-teal transition hover:opacity-90 disabled:opacity-50"
                          >
                            加入待读网页
                          </button>
                          <button
                            type="button"
                            disabled={recBusyId !== null}
                            onClick={() =>
                              void handleDecideRecommendation(rec, "approve", "feed")
                            }
                            className="inline-flex h-7 items-center rounded-lg border border-desk-line-2 bg-desk-surface-2 px-2.5 text-[11px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
                          >
                            加入订阅源
                          </button>
                          <button
                            type="button"
                            disabled={recBusyId !== null}
                            onClick={() =>
                              void handleDecideRecommendation(rec, "dismiss")
                            }
                            className="inline-flex h-7 items-center rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[11px] text-desk-muted transition hover:border-desk-red hover:text-desk-red disabled:opacity-50"
                          >
                            忽略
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
              title="自主探索与网页阅读轨迹"
              hint="点击产物文件可直接跳转到个人空间预览简报与笔记"
              right={<span>{exploreActivities.length} 条</span>}
            />
            {exploreActivities.length === 0 ? (
              <EmptyState
                title="还没有探索或网页阅读记录"
                hint="可在上方输入主题立即探索，或在开发者观测层开启后台自主探索。"
              />
            ) : (
              <div className="divide-y divide-desk-line">
                {exploreActivities.map((item) => (
                  <article key={item.id} className="px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-desk-teal-soft px-2 py-0.5 text-[10.5px] font-semibold text-desk-teal">
                          {LIFE_ACTIVITY_LABELS[item.kind]}
                        </span>
                        <span className="rounded-md bg-desk-surface-2 px-2 py-0.5 text-[10.5px] text-desk-ink-2">
                          {LIFE_ACTIVITY_STATUS_LABELS[item.status]}
                        </span>
                      </div>
                      <span className="font-mono text-[10.5px] text-desk-muted">
                        {formatShortDateTime(item.endedAt)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[12.5px] leading-6 text-desk-ink">
                      {item.summary}
                    </p>
                    {item.outputFiles.length > 0 ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {item.outputFiles.map((filePath) => (
                          <button
                            key={filePath}
                            type="button"
                            onClick={() => jumpToFile(filePath)}
                            className="inline-flex items-center gap-1 rounded-md border border-desk-line bg-desk-surface-2 px-2 py-0.5 font-mono text-[10.5px] text-desk-teal transition hover:border-desk-teal"
                          >
                            <FileText className="size-3" aria-hidden="true" />
                            {filePath}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : tab === "home" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          {/* 目录筛选条（常用 4 个置顶） */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <SubdirChip
                active={selectedSubdir === "all"}
                label="全部"
                count={fileStats.total}
                onClick={() => setSelectedSubdir("all")}
              />
              {HOME_SUBDIR_ORDER.map((dir) => {
                const isPrimary = PRIMARY_HOME_SUBDIRS.includes(dir);
                return (
                  <SubdirChip
                    key={dir}
                    active={selectedSubdir === dir}
                    label={`${HOME_SUBDIR_LABELS[dir]}${isPrimary ? "" : ` (${dir})`}`}
                    count={fileStats.counts[dir]}
                    subtle={!isPrimary && fileStats.counts[dir] === 0}
                    onClick={() => setSelectedSubdir(dir)}
                  />
                );
              })}
            </div>

            <div className="relative min-w-[190px]">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-desk-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={fileQuery}
                onChange={(event) => setFileQuery(event.target.value)}
                placeholder="筛选文件名…"
                aria-label="筛选个人空间文件"
                className="h-8 w-full rounded-xl border border-desk-line bg-desk-surface pl-8 pr-3 text-[12px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal"
              />
            </div>
          </div>

          <div
            className="grid h-[min(600px,calc(100vh-300px))] min-h-[380px] shrink-0 grid-cols-[minmax(250px,0.75fr)_minmax(0,1.45fr)] overflow-hidden rounded-2xl border border-desk-line bg-desk-surface max-[980px]:h-auto max-[980px]:grid-cols-1"
            style={{ boxShadow: "var(--k-shadow-sm)" }}
          >
            {/* 左侧文件清单 */}
            <div className="flex min-h-0 flex-col border-r border-desk-line max-[980px]:max-h-[300px] max-[980px]:border-b max-[980px]:border-r-0">
              <div className="flex h-9 flex-none items-center justify-between border-b border-desk-line bg-desk-surface-3 px-3.5 text-[11px] text-desk-muted">
                <span>个人空间文件（只读）</span>
                <span className="font-mono">{filteredFiles.length} 个</span>
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
                {filteredFiles.length === 0 ? (
                  <EmptyState
                    title="这个目录下还没有文件"
                    hint="把 .md 或 .txt 放进 Books/ 后可用于阅读续读；写作、日记与作品也会自动保存在这里。"
                  />
                ) : (
                  filteredFiles.map((file) => {
                    const active = file.relativePath === selectedFilePath;
                    return (
                      <button
                        key={file.relativePath}
                        type="button"
                        onClick={() => setSelectedFilePath(file.relativePath)}
                        className={
                          active
                            ? "relative flex w-full flex-col gap-0.5 border-b border-desk-line bg-desk-teal-soft/75 px-3.5 py-2.5 text-left before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-desk-teal"
                            : "flex w-full flex-col gap-0.5 border-b border-desk-line px-3.5 py-2.5 text-left transition hover:bg-desk-surface-2"
                        }
                      >
                        <div className="flex items-center gap-1.5">
                          <FolderOpen
                            className="size-3.5 shrink-0 text-desk-teal"
                            aria-hidden="true"
                          />
                          <span className="truncate text-[12px] font-medium text-desk-ink">
                            {file.name}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10.5px] text-desk-muted">
                          <span className="truncate font-mono">
                            {HOME_SUBDIR_LABELS[file.subdir]} · {file.subdir}/
                          </span>
                          <span className="shrink-0 font-mono">
                            {formatFileBytes(file.size)}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* 右侧正文预览 */}
            <div className="flex min-h-0 flex-col bg-desk-surface-2">
              <div className="flex h-9 flex-none items-center justify-between gap-2 border-b border-desk-line bg-desk-surface px-4 text-[11px] text-desk-muted">
                <span className="truncate font-mono text-desk-ink-2">
                  {selectedFilePath ?? "选择左侧文件预览"}
                </span>
                {preview ? (
                  <span className="shrink-0 font-mono">
                    {formatFileBytes(preview.size)} ·{" "}
                    {formatShortDateTime(preview.modifiedAt)}
                  </span>
                ) : null}
              </div>

              <div className="min-h-0 flex-1 overflow-auto p-4">
                {previewLoading ? (
                  <StateView kind="loading" title="正在读取文件内容…" />
                ) : previewError ? (
                  <NoticeBanner tone="error">
                    预览失败：{previewError}
                  </NoticeBanner>
                ) : !selectedFilePath ? (
                  <EmptyState
                    title="点选左侧任意文件查看正文"
                    hint="预览仅限个人空间内的文本文件，不提供直接修改。"
                  />
                ) : preview && !preview.previewable ? (
                  <EmptyState
                    title="不支持文本预览"
                    hint={preview.reason ?? "当前文件为非文本格式，仅展示元信息。"}
                  />
                ) : preview ? (
                  <>
                    {preview.truncated ? (
                      <NoticeBanner tone="warn">
                        文件较长，已仅展示前 {preview.content.length.toLocaleString("zh-CN")} 个字符。
                      </NoticeBanner>
                    ) : null}
                    <pre className="whitespace-pre-wrap break-words rounded-xl border border-desk-line bg-desk-surface p-4 font-sans text-[13px] leading-[1.8] text-desk-ink">
                      {preview.content || "（空文件）"}
                    </pre>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* 个人作品列表 */}
          <div
            className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
            style={{ boxShadow: "var(--k-shadow-sm)" }}
          >
            <PanelHead
              title="个人作品"
              hint="多版本持续推进并保留修订依据"
              right={<span>{works.length} 件</span>}
            />
            {works.length === 0 ? (
              <EmptyState
                title="还没有个人作品"
                hint="作品会在自主创作或成长反思阶段落盘到 Works/ 目录。"
              />
            ) : (
              <div className="divide-y divide-desk-line">
                {works.map((work) => (
                  <article key={work.id} className="p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <BookOpen
                          className="size-4 shrink-0 text-desk-teal"
                          aria-hidden="true"
                        />
                        <h3 className="text-[13.5px] font-semibold text-desk-ink">
                          {work.title}
                        </h3>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="rounded-md bg-desk-teal-soft px-2 py-0.5 font-mono text-[10.5px] font-semibold text-desk-teal">
                          v{work.version}
                        </span>
                        <span className="rounded-md bg-desk-surface-2 px-2 py-0.5 text-[10.5px] text-desk-muted">
                          {WORK_STATUS_LABELS[work.status]}
                        </span>
                      </div>
                    </div>
                    <p className="mt-1.5 text-[12px] leading-5 text-desk-ink-2">
                      {work.motivation}
                    </p>
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-desk-muted">
                      <span>更新于 {formatDateTime(work.updatedAt)}</span>
                      <button
                        type="button"
                        onClick={() => jumpToFile(work.filePath)}
                        className="inline-flex items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1 text-[11px] font-medium text-desk-teal transition hover:border-desk-teal"
                      >
                        <FileText className="size-3" aria-hidden="true" />
                        查看正文
                      </button>
                    </div>
                    {work.revisions.length > 0 ? (
                      <ul className="mt-2.5 space-y-1 rounded-xl border border-desk-line bg-desk-surface-2 p-2.5 text-[11px] text-desk-ink-2">
                        {work.revisions.slice(-3).reverse().map((rev) => (
                          <li
                            key={`${work.id}-v${rev.version}`}
                            className="flex items-center justify-between gap-2"
                          >
                            <span className="truncate">
                              <strong className="font-mono text-desk-teal">
                                v{rev.version}
                              </strong>{" "}
                              {rev.summary}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-desk-muted">
                              {formatShortDateTime(rev.updatedAt)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
          </div>

          {/* 兴趣进展 */}
          <div
            className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
            style={{ boxShadow: "var(--k-shadow-sm)" }}
          >
            <PanelHead
              title="兴趣进展"
              hint="由真实经历接触频次与跨度演化"
              right={<span>{interests.length} 项</span>}
            />
            {interests.length === 0 ? (
              <EmptyState
                title="还没有记录到兴趣"
                hint="完成阅读、笔记或创作活动后，兴趣状态机会自动累积演化。"
              />
            ) : (
              <div className="divide-y divide-desk-line">
                {interests.map((item) => (
                  <article key={item.id} className="p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {item.stage === "faded" ? (
                          <Compass
                            className="size-4 shrink-0 text-desk-muted"
                            aria-hidden="true"
                          />
                        ) : (
                          <Sparkles
                            className="size-4 shrink-0 text-desk-teal"
                            aria-hidden="true"
                          />
                        )}
                        <h3 className="text-[13px] font-semibold text-desk-ink">
                          {item.topic}
                        </h3>
                      </div>
                      <span
                        className={
                          item.stage === "faded"
                            ? "rounded-md bg-desk-surface-2 px-2 py-0.5 text-[10.5px] font-medium text-desk-muted"
                            : "rounded-md bg-desk-teal-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-teal"
                        }
                      >
                        {INTEREST_STAGE_LABELS[item.stage]}
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-desk-surface-2">
                      <div
                        className={
                          item.stage === "faded"
                            ? "h-full rounded-full bg-desk-line-2"
                            : "h-full rounded-full bg-desk-teal"
                        }
                        style={{
                          width: `${Math.round(Math.max(0.04, item.strength) * 100)}%`,
                        }}
                      />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-desk-muted">
                      <span>
                        接触 {item.engagementCount} 次 · 证据{" "}
                        {item.evidenceIds.length} 条
                      </span>
                      <span className="font-mono">
                        最近 {formatShortDateTime(item.lastEngagedAt)}
                      </span>
                    </div>
                    {item.relatedFiles.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {item.relatedFiles.slice(0, 3).map((filePath) => (
                          <button
                            key={filePath}
                            type="button"
                            onClick={() => jumpToFile(filePath)}
                            className="rounded-md border border-desk-line bg-desk-surface-2 px-2 py-0.5 font-mono text-[10.5px] text-desk-teal transition hover:border-desk-teal"
                          >
                            {filePath}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function MetricCard({
  label,
  value,
  detail,
}: {
  readonly label: string;
  readonly value: string;
  readonly detail: string;
}) {
  return (
    <div
      className="rounded-2xl border border-desk-line bg-desk-surface p-4"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <p className="text-[11px] font-medium text-desk-muted">{label}</p>
      <p className="mt-1.5 truncate text-[18px] font-semibold text-desk-ink">
        {value}
      </p>
      <p className="mt-1 truncate text-[11px] text-desk-muted">{detail}</p>
    </div>
  );
}

function SubdirChip({
  active,
  label,
  count,
  subtle = false,
  onClick,
}: {
  readonly active: boolean;
  readonly label: string;
  readonly count: number;
  readonly subtle?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        active
          ? "inline-flex items-center gap-1.5 rounded-xl border border-desk-teal bg-desk-teal-soft px-2.5 py-1 text-[11.5px] font-semibold text-desk-teal"
          : subtle
            ? "inline-flex items-center gap-1.5 rounded-xl border border-desk-line bg-desk-surface-2 px-2.5 py-1 text-[11.5px] text-desk-muted transition hover:border-desk-line-2 hover:text-desk-ink"
            : "inline-flex items-center gap-1.5 rounded-xl border border-desk-line bg-desk-surface px-2.5 py-1 text-[11.5px] text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal"
      }
    >
      <span>{label}</span>
      <span className="font-mono text-[10px] opacity-75">{count}</span>
    </button>
  );
}

function lifeGoalStatusLabel(status: LifeGoalView["status"]): string {
  switch (status) {
    case "open":
      return "待探索";
    case "in_progress":
      return "探索中";
    case "completed":
      return "已完成";
    case "paused":
      return "已暂停";
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
