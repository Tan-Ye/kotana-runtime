import { useCallback, useEffect, useState } from "react";
import {
  Compass,
  Globe,
  Plus,
  RefreshCw,
  Rss,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { EmptyState, PanelHead, StatusChip } from "@/components/desk-ui";
import { WebExplorerConfigCard } from "@/components/web-explorer-config-card";
import {
  MAX_WEB_BOOKMARK_URLS,
  MAX_WEB_FEED_URLS,
  WEB_SEARCH_PROVIDER_LABELS,
  WEB_WATERLINE_LABELS,
  validateWebExploreUrl,
} from "@/lib/observer-helpers";
import type {
  DecideSourceRecommendationInputView,
  DecideSourceRecommendationResultView,
  ExploreTopicInputView,
  LifeSettingsView,
  LifeSnapshotView,
  LifeTickResultView,
  SourceRecommendationStatus,
  SourceRecommendationView,
  UpdateLifeSettingsInput,
  UpdateWebExplorerConfigInputView,
  WebExplorerConfigSnapshotView,
  WebExplorerStatusView,
} from "@/lib/types";

/** 网络探索页签依赖的操作面。 */
export interface ObserverWebActions {
  readonly getWebStatus: () => Promise<WebExplorerStatusView>;
  readonly getWebConfig: () => Promise<WebExplorerConfigSnapshotView>;
  readonly updateWebConfig: (
    patch: UpdateWebExplorerConfigInputView,
  ) => Promise<WebExplorerConfigSnapshotView>;
  readonly getLife: () => Promise<LifeSnapshotView>;
  readonly updateLifeSettings: (
    patch: UpdateLifeSettingsInput,
  ) => Promise<LifeSettingsView>;
  readonly exploreTopicNow: (
    input?: ExploreTopicInputView,
  ) => Promise<LifeTickResultView>;
  readonly listSourceRecommendations: (
    status?: SourceRecommendationStatus,
  ) => Promise<readonly SourceRecommendationView[]>;
  readonly decideSourceRecommendation: (
    input: DecideSourceRecommendationInputView,
  ) => Promise<DecideSourceRecommendationResultView>;
}

/**
 * 开发者观测层第 8 页签：网络探索状态与自主订阅配置。
 *
 * - 上半区：只读观测 `web.status`（门禁状态、预算水位、代理 Fake-IP 开关、缓存目录、搜索源与 5 类累计计数，不含密钥）；
 * - 下半区：管理自主网页探索开关、RSS/Atom 订阅源（≤20）与待读网页书签（≤30），保存走 `life.settings.update`。
 */
export function WebExploreTab({
  busy,
  setBusy,
  setError,
  setNotice,
  actions,
  onReload,
}: {
  readonly busy: boolean;
  readonly setBusy: (v: boolean) => void;
  readonly setError: (v: string | null) => void;
  readonly setNotice: (v: string | null) => void;
  readonly actions: ObserverWebActions;
  readonly onReload?: () => Promise<void>;
}) {
  const [status, setStatus] = useState<WebExplorerStatusView | null>(null);
  const [webExploreEnabled, setWebExploreEnabled] = useState(false);
  const [webTopicExploreEnabled, setWebTopicExploreEnabled] = useState(false);
  const [maxTopicExploreDraft, setMaxTopicExploreDraft] = useState("3");
  const [exploreTopicDraft, setExploreTopicDraft] = useState("");
  const [exploreQuestionDraft, setExploreQuestionDraft] = useState("");
  const [feedUrls, setFeedUrls] = useState<readonly string[]>([]);
  const [bookmarkUrls, setBookmarkUrls] = useState<readonly string[]>([]);
  const [feedDraft, setFeedDraft] = useState("");
  const [bookmarkDraft, setBookmarkDraft] = useState("");
  const [pendingSources, setPendingSources] = useState<
    readonly SourceRecommendationView[]
  >([]);
  const [loading, setLoading] = useState(true);

  const applyLifeSettings = useCallback((settings: LifeSettingsView) => {
    setWebExploreEnabled(settings.webExploreEnabled === true);
    setWebTopicExploreEnabled(settings.webTopicExploreEnabled === true);
    setMaxTopicExploreDraft(String(settings.maxTopicExplorationsPerDay ?? 3));
    setFeedUrls(settings.webFeedUrls ?? []);
    setBookmarkUrls(settings.webBookmarkUrls ?? []);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [statusResult, lifeResult, recsResult] = await Promise.allSettled([
        actions.getWebStatus(),
        actions.getLife(),
        actions.listSourceRecommendations("pending"),
      ]);
      const errors: string[] = [];
      if (statusResult.status === "fulfilled") {
        setStatus(statusResult.value);
      } else {
        errors.push(
          statusResult.reason instanceof Error
            ? statusResult.reason.message
            : String(statusResult.reason),
        );
      }
      if (lifeResult.status === "fulfilled") {
        applyLifeSettings(lifeResult.value.settings);
      } else {
        errors.push(
          lifeResult.reason instanceof Error
            ? lifeResult.reason.message
            : String(lifeResult.reason),
        );
      }
      if (recsResult.status === "fulfilled") {
        setPendingSources(recsResult.value);
      } else {
        errors.push(
          recsResult.reason instanceof Error
            ? recsResult.reason.message
            : String(recsResult.reason),
        );
      }
      if (errors.length > 0) {
        setError(errors.join("；"));
      }
    } finally {
      setLoading(false);
    }
  }, [actions, applyLifeSettings, setError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function addFeed(): void {
    const verdict = validateWebExploreUrl(feedDraft);
    if (!verdict.ok) {
      setError(verdict.error);
      return;
    }
    if (feedUrls.includes(verdict.url)) {
      setError("这个订阅源已在列表中。");
      return;
    }
    if (feedUrls.length >= MAX_WEB_FEED_URLS) {
      setError(`订阅源最多配置 ${MAX_WEB_FEED_URLS} 个。`);
      return;
    }
    setError(null);
    setFeedUrls((prev) => [...prev, verdict.url]);
    setFeedDraft("");
  }

  function addBookmark(): void {
    const verdict = validateWebExploreUrl(bookmarkDraft);
    if (!verdict.ok) {
      setError(verdict.error);
      return;
    }
    if (bookmarkUrls.includes(verdict.url)) {
      setError("这个待读网页已在列表中。");
      return;
    }
    if (bookmarkUrls.length >= MAX_WEB_BOOKMARK_URLS) {
      setError(`待读网页最多配置 ${MAX_WEB_BOOKMARK_URLS} 个。`);
      return;
    }
    setError(null);
    setBookmarkUrls((prev) => [...prev, verdict.url]);
    setBookmarkDraft("");
  }

  async function saveConfig(): Promise<void> {
    let nextFeeds = feedUrls;
    let nextBookmarks = bookmarkUrls;
    const pendingFeed = feedDraft.trim();
    const pendingBookmark = bookmarkDraft.trim();

    if (pendingFeed) {
      const verdict = validateWebExploreUrl(pendingFeed);
      if (!verdict.ok) {
        setError(`订阅源草稿无效：${verdict.error}`);
        return;
      }
      if (!nextFeeds.includes(verdict.url)) {
        if (nextFeeds.length >= MAX_WEB_FEED_URLS) {
          setError(`订阅源最多配置 ${MAX_WEB_FEED_URLS} 个。`);
          return;
        }
        nextFeeds = [...nextFeeds, verdict.url];
      }
    }

    if (pendingBookmark) {
      const verdict = validateWebExploreUrl(pendingBookmark);
      if (!verdict.ok) {
        setError(`待读网页草稿无效：${verdict.error}`);
        return;
      }
      if (!nextBookmarks.includes(verdict.url)) {
        if (nextBookmarks.length >= MAX_WEB_BOOKMARK_URLS) {
          setError(`待读网页最多配置 ${MAX_WEB_BOOKMARK_URLS} 个。`);
          return;
        }
        nextBookmarks = [...nextBookmarks, verdict.url];
      }
    }

    const rawLimit = maxTopicExploreDraft.trim();
    const parsedLimit = rawLimit === "" ? NaN : Number(rawLimit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 0 || parsedLimit > 10) {
      setError("每日自主探索上限必须是 0–10 之间的整数。");
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await actions.updateLifeSettings({
        webExploreEnabled,
        webTopicExploreEnabled,
        maxTopicExplorationsPerDay: parsedLimit,
        webFeedUrls: nextFeeds,
        webBookmarkUrls: nextBookmarks,
      });
      applyLifeSettings(saved);
      if (pendingFeed) setFeedDraft("");
      if (pendingBookmark) setBookmarkDraft("");
      const refreshedStatus = await actions.getWebStatus().catch(() => null);
      if (refreshedStatus) setStatus(refreshedStatus);
      await onReload?.().catch(() => undefined);
      setNotice("自主网页探索与订阅配置已保存。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runTopicExploreNow(): Promise<void> {
    const topic = exploreTopicDraft.trim();
    const question = exploreQuestionDraft.trim();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await actions.exploreTopicNow({
        ...(topic ? { topic } : {}),
        ...(question ? { question } : {}),
      });
      if (result.activity && result.activity.status === "completed") {
        setExploreTopicDraft("");
        setExploreQuestionDraft("");
        setNotice(result.activity.summary);
      } else {
        setError(result.skippedReason ?? result.activity?.summary ?? "未能完成本次主题探索。");
      }
      const refreshedStatus = await actions.getWebStatus().catch(() => null);
      if (refreshedStatus) setStatus(refreshedStatus);
      const refreshedRecs = await actions
        .listSourceRecommendations("pending")
        .catch(() => null);
      if (refreshedRecs) setPendingSources(refreshedRecs);
      await onReload?.().catch(() => undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function decidePendingSource(
    rec: SourceRecommendationView,
    decision: "approve" | "dismiss",
    kind?: "feed" | "bookmark",
  ): Promise<void> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await actions.decideSourceRecommendation({
        id: rec.id,
        decision,
        ...(kind === undefined ? {} : { kind }),
      });
      // 仅增量合并已确认加入的 URL，避免覆盖用户尚未点击「保存配置」的开关或草稿。
      if (result.addedToList === "feed") {
        const canonical = normalizeUrlForCompare(result.recommendation.url);
        setFeedUrls((prev) =>
          prev.some((u) => normalizeUrlForCompare(u) === canonical)
            ? prev
            : [...prev, result.recommendation.url],
        );
      } else if (result.addedToList === "bookmark") {
        const canonical = normalizeUrlForCompare(result.recommendation.url);
        setBookmarkUrls((prev) =>
          prev.some((u) => normalizeUrlForCompare(u) === canonical)
            ? prev
            : [...prev, result.recommendation.url],
        );
      }
      const refreshedRecs = await actions
        .listSourceRecommendations("pending")
        .catch(() => null);
      if (refreshedRecs) setPendingSources(refreshedRecs);
      const refreshedStatus = await actions.getWebStatus().catch(() => null);
      if (refreshedStatus) setStatus(refreshedStatus);
      await onReload?.().catch(() => undefined);
      setNotice(
        decision === "approve"
          ? `已将「${result.recommendation.title}」加入${result.addedToList === "feed" ? "订阅源" : "待读网页"}。`
          : `已忽略「${result.recommendation.title}」。`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  if (loading && !status) {
    return (
      <EmptyState
        title="正在读取网络探索状态…"
        hint="读取只读状态快照与自主订阅源设置。"
      />
    );
  }

  const waterlineLabel = status?.waterline
    ? WEB_WATERLINE_LABELS[status.waterline]
    : "未启用预算网关";
  const searchName = status?.searchProvider
    ? WEB_SEARCH_PROVIDER_LABELS[status.searchProvider]
    : status?.searchConfigured
      ? "已配置"
      : "未配置";

  return (
    <div className="space-y-4">
      {/* 只读状态总览 */}
      <div className="grid gap-3 md:grid-cols-3">
        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-desk-muted">
              门禁与预算水位
            </span>
            <StatusChip tone={status?.paused ? "bad" : "ok"}>
              {status?.paused ? "已急停" : "正常放行"}
            </StatusChip>
          </div>
          <p className="mt-2 text-[18px] font-semibold text-desk-ink">
            {waterlineLabel}
          </p>
          <div className="mt-2 flex flex-wrap gap-2 font-mono text-[11px] text-desk-ink-2">
            <span className="rounded-lg bg-desk-surface-2 px-2 py-1">
              急停拦截 {status?.counters.blockedByPause ?? 0}
            </span>
            <span className="rounded-lg bg-desk-surface-2 px-2 py-1">
              预算拦截 {status?.counters.blockedByBudget ?? 0}
            </span>
          </div>
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-desk-muted">
              安全策略与本地缓存
            </span>
            <ShieldCheck className="size-4 text-desk-teal" aria-hidden="true" />
          </div>
          <p className="mt-2 text-[14px] font-semibold text-desk-ink">
            代理 Fake-IP 放行：{status?.allowProxyFakeIp ? "已开启" : "已关闭"}
          </p>
          <p className="mt-1.5 text-[11.5px] text-desk-ink-2">
            磁盘缓存：{status?.cacheEnabled ? "已开启" : "已关闭"}
          </p>
          {status?.cacheDir ? (
            <p className="mt-1 break-all font-mono text-[10.5px] text-desk-muted">
              {status.cacheDir}
            </p>
          ) : null}
        </div>

        <div
          className="rounded-2xl border border-desk-line bg-desk-surface p-4"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-desk-muted">
              联网搜索源
            </span>
            <StatusChip tone={status?.searchConfigured ? "ok" : "warn"}>
              {status?.searchConfigured ? "已就绪" : "未配置"}
            </StatusChip>
          </div>
          <p className="mt-2 text-[15px] font-semibold text-desk-ink">
            {searchName}
          </p>
          <p className="mt-1.5 text-[11.5px] leading-5 text-desk-muted">
            {status?.searchConfigError
              ? status.searchConfigError
              : status?.searchConfigured
                ? "密钥仅保留在内存环境变量中，不写入任何配置文件。"
                : "可直接读取用户提供的网页链接；配置搜索源后支持关键词检索。"}
          </p>
        </div>
      </div>

      {/* 累计调用计数 */}
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="累计网络探索计数"
          hint="当前运行周期内通过门禁的实际请求次数"
          right={
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => void loadAll()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[11.5px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
            >
              <RefreshCw
                className={loading ? "size-3 animate-spin" : "size-3"}
                aria-hidden="true"
              />
              刷新状态
            </button>
          }
        />
        <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-5">
          {[
            { label: "地址预检", value: status?.counters.inspect ?? 0 },
            { label: "网页阅读", value: status?.counters.read ?? 0 },
            { label: "链接提取", value: status?.counters.links ?? 0 },
            { label: "订阅解析", value: status?.counters.feed ?? 0 },
            { label: "关键词检索", value: status?.counters.search ?? 0 },
          ].map((item) => (
            <div
              key={item.label}
              className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2.5"
            >
              <p className="text-[11px] text-desk-muted">{item.label}</p>
              <p className="mt-1 font-mono text-[20px] font-semibold text-desk-ink">
                {item.value}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* 宿主侧网络探索与搜索源配置（非敏感项写入 config.json，热生效） */}
      <WebExplorerConfigCard
        getWebConfig={actions.getWebConfig}
        updateWebConfig={actions.updateWebConfig}
        onUpdated={async () => {
          const refreshedStatus = await actions.getWebStatus().catch(() => null);
          if (refreshedStatus) {
            setStatus(refreshedStatus);
          }
          await onReload?.().catch(() => undefined);
        }}
      />

      {/* 自主网页探索与订阅配置 */}
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="自主网页探索与订阅源"
          hint="开启后，空闲自主活动会按冷却周期轮转阅读订阅源新条目与待读网页"
        />
        <div className="space-y-4 p-4 text-[12px]">
          <label className="flex items-center justify-between gap-3 rounded-xl border border-desk-line bg-desk-surface-2 px-3.5 py-2.5">
            <div>
              <p className="font-medium text-desk-ink">启用自主网页探索</p>
              <p className="text-[11px] text-desk-muted">
                默认关闭；同时受「启用自主生活引擎」与「允许自主活动按需调用模型」开关约束。
              </p>
            </div>
            <input
              type="checkbox"
              checked={webExploreEnabled}
              onChange={(e) => setWebExploreEnabled(e.target.checked)}
              className="size-4 accent-desk-teal"
            />
          </label>

          {/* 好奇心自主主题探索 */}
          <div className="space-y-2 rounded-xl border border-desk-line bg-desk-surface-2 p-3.5">
            <label className="flex items-center justify-between gap-3">
              <div>
                <p className="inline-flex items-center gap-1.5 font-medium text-desk-ink">
                  <Compass className="size-3.5 text-desk-teal" aria-hidden="true" />
                  启用好奇心自主主题探索
                </p>
                <p className="text-[11px] text-desk-muted">
                  默认关闭；开启后会围绕待求证疑问自动查资料、阅读 1–2 篇安全网页并沉淀简报至 Collection/。
                  {status?.searchConfigured
                    ? ` 当前搜索源：${searchName}。`
                    : " 当前未配置搜索源，将仅尝试从已添加的待读网页外链追踪。"}
                </p>
              </div>
              <input
                type="checkbox"
                checked={webTopicExploreEnabled}
                onChange={(e) => setWebTopicExploreEnabled(e.target.checked)}
                className="size-4 accent-desk-teal"
              />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-desk-line pt-2.5">
              <span className="text-[11.5px] text-desk-ink-2">
                每日自主探索上限（0–10 次）
              </span>
              <input
                type="number"
                min={0}
                max={10}
                step={1}
                value={maxTopicExploreDraft}
                onChange={(e) => setMaxTopicExploreDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = maxTopicExploreDraft.trim();
                  const num = trimmed === "" ? NaN : Number(trimmed);
                  if (Number.isInteger(num) && num >= 0 && num <= 10) {
                    setMaxTopicExploreDraft(String(num));
                  }
                }}
                className="h-7 w-20 rounded-lg border border-desk-line bg-desk-surface px-2 text-right font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
              />
            </div>
          </div>

          {/* RSS / Atom 订阅源 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 font-medium text-desk-ink">
                <Rss className="size-3.5 text-desk-teal" aria-hidden="true" />
                RSS / Atom 订阅源
              </span>
              <span className="font-mono text-[11px] text-desk-muted">
                {feedUrls.length} / {MAX_WEB_FEED_URLS}
              </span>
            </div>
            <div className="flex gap-2">
              <input
                type="url"
                value={feedDraft}
                onChange={(e) => setFeedDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (busy) return;
                    addFeed();
                  }
                }}
                placeholder="https://example.com/feed.xml"
                className="h-8 min-w-0 flex-1 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
              />
              <button
                type="button"
                disabled={busy || feedUrls.length >= MAX_WEB_FEED_URLS}
                onClick={addFeed}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                添加
              </button>
            </div>
            {feedUrls.length === 0 ? (
              <p className="rounded-lg border border-dashed border-desk-line px-3 py-2 text-[11.5px] text-desk-muted">
                尚未添加订阅源。
              </p>
            ) : (
              <ul className="space-y-1.5">
                {feedUrls.map((url) => (
                  <li
                    key={url}
                    className="flex items-center justify-between gap-2 rounded-lg border border-desk-line bg-desk-surface-2 px-3 py-1.5"
                  >
                    <span className="min-w-0 break-all font-mono text-[11.5px] text-desk-ink-2">
                      {url}
                    </span>
                    <button
                      type="button"
                      aria-label={`删除订阅源 ${url}`}
                      onClick={() =>
                        setFeedUrls((prev) => prev.filter((item) => item !== url))
                      }
                      className="shrink-0 rounded-md p-1 text-desk-muted transition hover:bg-desk-red-soft hover:text-desk-red"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 待读网页书签 */}
          <div className="space-y-2 border-t border-desk-line pt-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 font-medium text-desk-ink">
                <Globe className="size-3.5 text-desk-teal" aria-hidden="true" />
                待读网页书签
              </span>
              <span className="font-mono text-[11px] text-desk-muted">
                {bookmarkUrls.length} / {MAX_WEB_BOOKMARK_URLS}
              </span>
            </div>
            <div className="flex gap-2">
              <input
                type="url"
                value={bookmarkDraft}
                onChange={(e) => setBookmarkDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (busy) return;
                    addBookmark();
                  }
                }}
                placeholder="https://example.com/article"
                className="h-8 min-w-0 flex-1 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal"
              />
              <button
                type="button"
                disabled={busy || bookmarkUrls.length >= MAX_WEB_BOOKMARK_URLS}
                onClick={addBookmark}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                添加
              </button>
            </div>
            {bookmarkUrls.length === 0 ? (
              <p className="rounded-lg border border-dashed border-desk-line px-3 py-2 text-[11.5px] text-desk-muted">
                尚未添加待读网页。
              </p>
            ) : (
              <ul className="space-y-1.5">
                {bookmarkUrls.map((url) => (
                  <li
                    key={url}
                    className="flex items-center justify-between gap-2 rounded-lg border border-desk-line bg-desk-surface-2 px-3 py-1.5"
                  >
                    <span className="min-w-0 break-all font-mono text-[11.5px] text-desk-ink-2">
                      {url}
                    </span>
                    <button
                      type="button"
                      aria-label={`删除待读网页 ${url}`}
                      onClick={() =>
                        setBookmarkUrls((prev) =>
                          prev.filter((item) => item !== url),
                        )
                      }
                      className="shrink-0 rounded-md p-1 text-desk-muted transition hover:bg-desk-red-soft hover:text-desk-red"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-desk-line pt-3">
            <span className="text-[11px] text-desk-muted">
              仅接受公开的 http:// 或 https:// 地址，不允许内嵌账号或密码。
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveConfig()}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
            >
              <Save className="size-3.5" aria-hidden="true" />
              保存配置
            </button>
          </div>
        </div>
      </div>

      {/* 立即探索一个主题 */}
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="立即探索一个主题"
          hint="手动发起一次只读主题查阅；留空时会自动选取一个待求证疑问目标"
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
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11px] text-desk-muted">
              出站前会检查仅限本地的私密记忆重叠与敏感特征；外部网页正文始终经过安全围栏清洗。
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runTopicExploreNow()}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-desk-teal bg-desk-teal-soft px-3.5 text-[12px] font-semibold text-desk-teal transition hover:opacity-90 disabled:opacity-50"
            >
              <Compass className="size-3.5" aria-hidden="true" />
              立即探索
            </button>
          </div>
        </div>
      </div>

      {/* 待确认候选资料源 */}
      <div
        className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        <PanelHead
          title="待确认候选资料源"
          hint="来自自主探索实际查阅过的网页，确认后自动写入上方订阅源或待读网页"
          right={<span className="font-mono">{pendingSources.length} 条</span>}
        />
        {pendingSources.length === 0 ? (
          <EmptyState
            title="当前没有待确认的候选资料源"
            hint="探索过程中发现值得长期关注的来源时，会出现在这里。"
          />
        ) : (
          <div className="divide-y divide-desk-line text-[12px]">
            {pendingSources.map((rec) => (
              <div
                key={rec.id}
                className="flex flex-wrap items-start justify-between gap-3 p-4"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-desk-ink">{rec.title}</span>
                    <span className="rounded-md bg-desk-surface-2 px-1.5 py-0.5 text-[10.5px] text-desk-muted">
                      {rec.kind === "feed" ? "订阅源" : "待读网页"}
                    </span>
                  </div>
                  <p className="break-all font-mono text-[11px] text-desk-muted">
                    {rec.url}
                  </p>
                  <p className="text-[11.5px] leading-5 text-desk-ink-2">
                    {rec.reason}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void decidePendingSource(rec, "approve", "bookmark")
                    }
                    className="inline-flex h-7 items-center rounded-lg border border-desk-teal bg-desk-teal-soft px-2.5 text-[11px] font-medium text-desk-teal transition hover:opacity-90 disabled:opacity-50"
                  >
                    加入待读网页
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void decidePendingSource(rec, "approve", "feed")
                    }
                    className="inline-flex h-7 items-center rounded-lg border border-desk-line-2 bg-desk-surface-2 px-2.5 text-[11px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
                  >
                    加入订阅源
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void decidePendingSource(rec, "dismiss")}
                    className="inline-flex h-7 items-center rounded-lg border border-desk-line bg-desk-surface px-2.5 text-[11px] text-desk-muted transition hover:border-desk-red hover:text-desk-red disabled:opacity-50"
                  >
                    忽略
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function normalizeUrlForCompare(raw: string): string {
  try {
    return new URL(raw.trim()).toString();
  } catch {
    return raw.trim();
  }
}
