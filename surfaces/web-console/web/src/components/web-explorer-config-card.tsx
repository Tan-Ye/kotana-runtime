import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Save, ShieldCheck } from "lucide-react";
import { NoticeBanner, StatusChip } from "@/components/desk-ui";
import {
  WEB_ENV_OVERRIDE_LABELS,
  validateWebSearchEndpoint,
} from "@/lib/observer-helpers";
import type {
  UpdateWebExplorerConfigInputView,
  WebExplorerConfigSnapshotView,
  WebExplorerSearchDepthView,
  WebExplorerSearchSelectionView,
} from "@/lib/types";

/** 联网探索宿主配置卡片属性。 */
export interface WebExplorerConfigCardProps {
  readonly getWebConfig: () => Promise<WebExplorerConfigSnapshotView>;
  readonly updateWebConfig: (
    patch: UpdateWebExplorerConfigInputView,
  ) => Promise<WebExplorerConfigSnapshotView>;
  /** 外部禁用原因（如设置中心检测到 Kotana 主程序未运行）。 */
  readonly disabledReason?: string | null;
  /** 保存成功后回调，供外层刷新只读状态卡片。 */
  readonly onUpdated?: (snapshot: WebExplorerConfigSnapshotView) => void | Promise<void>;
}

/**
 * 联网探索宿主配置卡片（复用在设置中心与开发者观测「网络探索」页签）。
 *
 * 仅持久化非敏感字段（`allowProxyFakeIp`、`cacheEnabled`、搜索源类型/地址/深度）至 `<dataDir>/config.json`，
 * 搜索密钥始终仅从环境变量 `KOTANA_WEB_EXPLORER_SEARCH_API_KEY` 读取，不落盘、不回显。
 */
export function WebExplorerConfigCard({
  getWebConfig,
  updateWebConfig,
  disabledReason = null,
  onUpdated,
}: WebExplorerConfigCardProps) {
  const [snapshot, setSnapshot] =
    useState<WebExplorerConfigSnapshotView | null>(null);
  const [allowProxyFakeIp, setAllowProxyFakeIp] = useState(false);
  const [cacheEnabled, setCacheEnabled] = useState(true);
  const [searchProvider, setSearchProvider] =
    useState<WebExplorerSearchSelectionView>("none");
  const [searchEndpoint, setSearchEndpoint] = useState("");
  const [searchDepth, setSearchDepth] =
    useState<WebExplorerSearchDepthView>("basic");
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const applySnapshot = useCallback((next: WebExplorerConfigSnapshotView) => {
    setSnapshot(next);
    setAllowProxyFakeIp(next.persisted.allowProxyFakeIp);
    setCacheEnabled(next.persisted.cacheEnabled);
    setSearchProvider(next.persisted.searchProvider);
    setSearchEndpoint(next.persisted.searchEndpoint ?? "");
    setSearchDepth(next.persisted.searchDepth ?? "basic");
    setDirty(false);
  }, []);

  const getWebConfigRef = useRef(getWebConfig);
  const updateWebConfigRef = useRef(updateWebConfig);
  getWebConfigRef.current = getWebConfig;
  updateWebConfigRef.current = updateWebConfig;

  const loadConfig = useCallback(async () => {
    if (disabledReason) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await getWebConfigRef.current();
      applySnapshot(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [applySnapshot, disabledReason]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  function handleProviderChange(next: WebExplorerSearchSelectionView): void {
    setSearchProvider(next);
    // 切换搜索源时清空旧地址草稿，防止误把旧服务地址保存到新搜索源下。
    if (next !== snapshot?.persisted.searchProvider) {
      setSearchEndpoint("");
    } else {
      setSearchEndpoint(snapshot?.persisted.searchEndpoint ?? "");
    }
    if (next === "tavily") {
      setSearchDepth(
        next === snapshot?.persisted.searchProvider
          ? (snapshot.persisted.searchDepth ?? "basic")
          : "basic",
      );
    }
    setDirty(true);
    setNotice(null);
  }

  async function handleSave(): Promise<void> {
    if (disabledReason) {
      return;
    }
    const endpointCheck = validateWebSearchEndpoint(
      searchEndpoint,
      searchProvider,
    );
    if (!endpointCheck.ok) {
      setError(endpointCheck.error);
      setNotice(null);
      return;
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const patch: UpdateWebExplorerConfigInputView = {
        allowProxyFakeIp,
        cacheEnabled,
        searchProvider,
        searchEndpoint:
          searchProvider === "none" ? null : endpointCheck.endpoint,
        searchDepth: searchProvider === "tavily" ? searchDepth : null,
      };
      const updated = await updateWebConfigRef.current(patch);
      applySnapshot(updated);
      await onUpdated?.(updated);
      setNotice("联网探索配置已保存并生效。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  const controlsDisabled = Boolean(disabledReason) || saving || loading;
  const needsApiKey = searchProvider === "brave" || searchProvider === "tavily";

  return (
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-desk-line bg-desk-surface-2 px-4 py-3">
        <ShieldCheck className="size-4 text-desk-teal" aria-hidden="true" />
        <h2 className="text-[13px] font-semibold text-desk-ink">
          联网探索与搜索源
        </h2>
        <StatusChip
          tone={
            snapshot?.effective.searchConfigured
              ? "ok"
              : disabledReason
                ? "neutral"
                : "warn"
          }
        >
          {disabledReason
            ? "未连接"
            : snapshot?.effective.searchConfigured
              ? "搜索已就绪"
              : "仅支持读网页"}
        </StatusChip>
        <button
          type="button"
          disabled={Boolean(disabledReason) || loading || saving}
          onClick={() => void loadConfig()}
          className="ml-auto inline-flex h-7 items-center gap-1 rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 text-[11.5px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
        >
          <RefreshCw
            className={loading ? "size-3 animate-spin" : "size-3"}
            aria-hidden="true"
          />
          重新读取
        </button>
      </header>

      <div className="space-y-3.5 px-4 py-3.5 text-[12px]">
        {disabledReason ? (
          <p className="rounded-xl border border-dashed border-desk-line bg-desk-surface-2 px-3 py-2 text-[11.5px] text-desk-muted">
            {disabledReason}
          </p>
        ) : null}

        {snapshot && snapshot.envOverrides.length > 0 ? (
          <NoticeBanner tone="warn">
            以下配置当前正由环境变量覆盖，保存文件后需移除对应环境变量才会按此处设置生效：
            {snapshot.envOverrides
              .map((key) => WEB_ENV_OVERRIDE_LABELS[key])
              .join("、")}
            。
          </NoticeBanner>
        ) : null}

        {error ? <NoticeBanner tone="error">{error}</NoticeBanner> : null}
        {notice ? <NoticeBanner tone="success">{notice}</NoticeBanner> : null}

        <div className="grid gap-2.5 sm:grid-cols-2">
          <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2.5">
            <div className="min-w-0">
              <p className="font-medium text-desk-ink">代理 Fake-IP 放行</p>
              <p className="mt-0.5 text-[11px] leading-4 text-desk-muted">
                本机开启 TUN 代理（域名解析到 198.18.0.0/15）时可开启；默认关闭。
              </p>
            </div>
            <input
              type="checkbox"
              checked={allowProxyFakeIp}
              disabled={controlsDisabled}
              onChange={(e) => {
                setAllowProxyFakeIp(e.target.checked);
                setDirty(true);
                setNotice(null);
              }}
              className="mt-0.5 size-4 shrink-0 accent-desk-teal"
            />
          </label>

          <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2.5">
            <div className="min-w-0">
              <p className="font-medium text-desk-ink">本地网页缓存</p>
              <p className="mt-0.5 text-[11px] leading-4 text-desk-muted">
                减少重复抓取相同公开网页，提升响应速度。
              </p>
            </div>
            <input
              type="checkbox"
              checked={cacheEnabled}
              disabled={controlsDisabled}
              onChange={(e) => {
                setCacheEnabled(e.target.checked);
                setDirty(true);
                setNotice(null);
              }}
              className="mt-0.5 size-4 shrink-0 accent-desk-teal"
            />
          </label>
        </div>

        {snapshot?.effective.cacheDir ? (
          <p className="break-all font-mono text-[10.5px] text-desk-muted">
            缓存目录：{snapshot.effective.cacheDir}
          </p>
        ) : null}

        <div className="grid gap-3 border-t border-desk-line pt-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-[11.5px] font-medium text-desk-ink">
              联网搜索源
            </span>
            <select
              value={searchProvider}
              disabled={controlsDisabled}
              onChange={(e) =>
                handleProviderChange(
                  e.target.value as WebExplorerSearchSelectionView,
                )
              }
              className="h-8 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal disabled:opacity-50"
            >
              <option value="none">关闭（仅读取指定链接）</option>
              <option value="searxng">SearXNG（自托管）</option>
              <option value="brave">Brave Search</option>
              <option value="tavily">Tavily</option>
            </select>
          </label>

          {searchProvider === "tavily" ? (
            <label className="flex flex-col gap-1.5">
              <span className="text-[11.5px] font-medium text-desk-ink">
                Tavily 搜索深度
              </span>
              <select
                value={searchDepth}
                disabled={controlsDisabled}
                onChange={(e) => {
                  setSearchDepth(e.target.value as WebExplorerSearchDepthView);
                  setDirty(true);
                  setNotice(null);
                }}
                className="h-8 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 text-[12px] text-desk-ink outline-none focus:border-desk-teal disabled:opacity-50"
              >
                <option value="basic">基础检索</option>
                <option value="advanced">深度检索</option>
              </select>
            </label>
          ) : null}

          {searchProvider !== "none" ? (
            <label className="flex flex-col gap-1.5 sm:col-span-2">
              <span className="text-[11.5px] font-medium text-desk-ink">
                {searchProvider === "searxng"
                  ? "SearXNG 服务地址（必填）"
                  : "自定义搜索服务地址（可选，留空用默认地址）"}
              </span>
              <input
                type="url"
                value={searchEndpoint}
                disabled={controlsDisabled}
                onChange={(e) => {
                  setSearchEndpoint(e.target.value);
                  setDirty(true);
                  setNotice(null);
                }}
                placeholder={
                  searchProvider === "searxng"
                    ? "http://127.0.0.1:8080"
                    : "留空使用官方默认地址"
                }
                className="h-8 rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 font-mono text-[12px] text-desk-ink outline-none focus:border-desk-teal disabled:opacity-50"
              />
            </label>
          ) : null}
        </div>

        {needsApiKey ? (
          <div className="rounded-xl border border-desk-line bg-desk-surface-2 px-3 py-2 text-[11.5px] leading-5 text-desk-ink-2">
            <span className="font-medium text-desk-ink">搜索密钥状态：</span>
            {snapshot?.effective.searchApiKeyConfigured
              ? "已从环境变量检测到密钥。"
              : "未检测到密钥。"}
            <span className="text-desk-muted">
              {" "}
              出于安全考虑，密钥不写入配置文件；请通过环境变量
              KOTANA_WEB_EXPLORER_SEARCH_API_KEY 注入。
            </span>
          </div>
        ) : null}

        {snapshot?.effective.searchConfigError && !needsApiKey ? (
          <p className="text-[11.5px] leading-5 text-desk-muted">
            {snapshot.effective.searchConfigError}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-desk-line pt-3">
          <span className="text-[11px] text-desk-muted">
            {dirty
              ? "有未保存的改动。"
              : "仅保存非敏感参数到 config.json，不包含任何密钥。"}
          </span>
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={() => void handleSave()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
          >
            <Save className="size-3.5" aria-hidden="true" />
            {saving ? "正在保存…" : "保存联网设置"}
          </button>
        </div>
      </div>
    </section>
  );
}
