import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Download,
  Loader2,
  Play,
  RefreshCw,
  Save,
  X,
} from "lucide-react";
import {
  EmptyState,
  NoticeBanner,
  Segmented,
  StateView,
  StatusChip,
} from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import {
  createLauncherTransport,
  type AgentActionView,
  type AgentCardView,
  type AgentCardStatus,
  type AgentInstallScope,
  type AgentsStatusView,
} from "@/lib/launcher-transport";
import type { CapabilitiesView } from "@/lib/types";

/** 执行者列表的状态筛选。 */
type AgentFilter = "all" | AgentCardStatus;

const FILTER_LABELS: readonly { readonly value: AgentFilter; readonly label: string }[] = [
  { value: "all", label: "全部" },
  { value: "available", label: "可用" },
  { value: "missing", label: "未安装" },
  { value: "needs_login", label: "已安装未登录" },
  { value: "error", label: "异常" },
];

/**
 * 执行者一级页面。
 *
 * 状态与版本复用本机扫描结果；安装、测试与指定路径都通过
 * 启动器控制面转发给 Kotana 主程序。列表只做总览与筛选，具体操作在卡片详情里。
 */
export function AgentsView({
  capabilities = null,
  capabilitiesLoading = false,
  focusAgentId = null,
  onRefreshCapabilities,
  onOpenSoftware,
  onOpenOnboarding,
}: {
  /** 能力分工与示例；由主程序按能力表、扫描结果与软件清单生成。 */
  capabilities?: CapabilitiesView | null;
  capabilitiesLoading?: boolean;
  /** 从错误卡或示例修复入口跳转过来时，直接展开对应执行者。 */
  focusAgentId?: string | null;
  onRefreshCapabilities?: () => void | Promise<void>;
  onOpenSoftware?: () => void;
  /** 从首次使用引导跳过来安装后，可以回到引导继续试第一句。 */
  onOpenOnboarding?: () => void;
} = {}) {
  const launcher = useMemo(() => createLauncherTransport(), []);
  const [data, setData] = useState<AgentsStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<AgentFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [installFor, setInstallFor] = useState<string | null>(null);
  const [scope, setScope] = useState<AgentInstallScope>("private");
  const [pathFor, setPathFor] = useState<string | null>(null);
  const [pathValue, setPathValue] = useState("");

  async function refresh(): Promise<void> {
    setBusy("刷新执行者状态");
    setError(null);

    try {
      setData(await launcher.agentsStatus());
      void onRefreshCapabilities?.();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  // 从错误卡或示例修复入口切到执行者页时，直接打开对应卡片。
  useEffect(() => {
    if (focusAgentId) setSelectedId(focusAgentId);
  }, [focusAgentId]);

  // 切换卡片或返回列表时，清理未提交的安装/路径编辑面板。
  useEffect(() => {
    setInstallFor(null);
    setPathFor(null);
    setError(null);
    setNotice(null);
  }, [selectedId]);

  useEffect(() => {
    let active = true;

    launcher
      .agentsStatus()
      .then((next) => {
        if (active) setData(next);
      })
      .catch((cause) => {
        if (active) setError(describeError(cause));
      });

    return () => {
      active = false;
    };
    // launcher 在组件生命周期内稳定，只需在挂载时读取一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 串行执行一个执行者操作。 */
  async function act(
    label: string,
    action: () => Promise<AgentActionView>,
  ): Promise<void> {
    setBusy(label);
    setError(null);
    setNotice(null);

    try {
      const result = await action();
      setData(result.status);
      setNotice(result.message);
      setInstallFor(null);
      setPathFor(null);
      // 安装、测试或指定路径都会改变能力状态；同步刷新能力分工面板。
      void onRefreshCapabilities?.();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(null);
    }
  }

  async function install(card: AgentCardView): Promise<void> {
    await act(`安装 ${card.name}`, () => launcher.agentsInstall(card.id, scope));
  }

  async function test(card: AgentCardView): Promise<void> {
    await act(`测试 ${card.name}`, () => launcher.agentsTest(card.id));
  }

  async function savePath(card: AgentCardView): Promise<void> {
    await act(`保存 ${card.name} 路径`, () =>
      launcher.agentsSetPath(card.id, pathValue.trim()),
    );
  }

  const counts = useMemo(() => summarize(data?.items ?? []), [data]);
  const filterOptions = useMemo(
    () =>
      FILTER_LABELS.map((item) => ({
        ...item,
        count:
          item.value === "all"
            ? data?.items.length ?? 0
            : item.value === "available"
              ? counts.available
              : item.value === "missing"
                ? counts.missing
                : item.value === "needs_login"
                  ? counts.needsLogin
                  : counts.issue,
      })),
    [data, counts],
  );
  const selected = data?.items.find((card) => card.id === selectedId) ?? null;
  const filtered = (data?.items ?? []).filter((card) =>
    matchesFilter(card, filter),
  );

  if (selected) {
    return (
      <section className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        <div>
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="mb-2.5 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] font-medium text-desk-muted transition-colors hover:bg-desk-surface-2 hover:text-desk-ink"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            返回执行者列表
          </button>
          <h1 className="text-[22px] font-semibold tracking-[-.02em] text-desk-ink">
            {selected.name}
          </h1>
          <p className="mt-1 text-[12px] text-desk-muted">
            状态与版本由本机扫描得出；私有安装目录为
            <span className="ml-1 break-all font-mono text-desk-ink-2">
              {data?.privateToolsDir ?? "读取中…"}
            </span>
            。
          </p>
        </div>

        <Feedback error={error} notice={notice} />

        <AgentDetail
          card={selected}
          busy={busy}
          installOpen={installFor === selected.id}
          pathOpen={pathFor === selected.id}
          pathValue={pathValue}
          scope={scope}
          onOpenInstall={() => {
            setInstallFor(selected.id);
            setPathFor(null);
            setScope("private");
          }}
          onCloseInstall={() => setInstallFor(null)}
          onScopeChange={setScope}
          onConfirmInstall={() => void install(selected)}
          onTest={() => void test(selected)}
          onOpenPath={() => {
            setPathFor(selected.id);
            setInstallFor(null);
            setPathValue(selected.path ?? "");
          }}
          onClosePath={() => setPathFor(null)}
          onPathChange={setPathValue}
          onSavePath={() => void savePath(selected)}
        />
      </section>
    );
  }

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        group="能力与自动化"
        title="执行者"
        summary="本机可调用的执行者与内置工具；点卡片查看详情并安装、测试或指定路径。"
        status={
          <>
            <StatusChip tone={data && counts.available > 0 ? "ok" : "neutral"}>
              可用 {data ? counts.available : "—"}
            </StatusChip>
            <StatusChip tone={data && counts.missing > 0 ? "warn" : "neutral"}>
              未安装 {data ? counts.missing : "—"}
            </StatusChip>
            <StatusChip tone={data && counts.issue > 0 ? "bad" : "neutral"}>
              异常 {data ? counts.issue : "—"}
            </StatusChip>
            {data && counts.needsLogin > 0 ? (
              <StatusChip tone="warn">已安装未登录 {counts.needsLogin}</StatusChip>
            ) : null}
          </>
        }
        actions={
          <>
            {onOpenOnboarding ? (
              <button
                type="button"
                onClick={onOpenOnboarding}
                className="rounded-xl px-2.5 py-1.5 text-[12px] font-medium text-desk-teal transition-colors hover:bg-desk-teal-soft"
              >
                返回首次引导
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void refresh()}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
            >
              {busy === "刷新执行者状态" ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="size-3.5" aria-hidden="true" />
              )}
              刷新
            </button>
          </>
        }
        meta={
          data ? (
            <>
              <span>扫描于 {formatScanTime(data.scannedAt)}</span>
              <span className="break-all">私有目录 {data.privateToolsDir}</span>
            </>
          ) : undefined
        }
      />

      <CapabilityPanel
        capabilities={capabilities}
        loading={capabilitiesLoading}
        onSelectAgent={setSelectedId}
        onOpenSoftware={onOpenSoftware}
      />

      <div className="mb-3.5 flex flex-wrap items-center gap-3">
        <Segmented
          label="按状态筛选执行者"
          options={filterOptions}
          value={filter}
          onChange={setFilter}
        />
        <span className="font-mono text-[11.5px] text-desk-muted">
          显示 {filtered.length} / {data?.items.length ?? 0} 个
          {data ? ` · 扫描于 ${formatScanTime(data.scannedAt)}` : ""}
        </span>
      </div>

      <Feedback error={error} notice={notice} />

      {!data ? (
        <div
          className="rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <StateView
            kind="loading"
            title="正在扫描本机执行者…"
            hint="状态来自启动自检与按需扫描；装好或登录后点刷新。"
          />
        </div>
      ) : filtered.length === 0 ? (
        <div
          className="rounded-2xl border border-desk-line bg-desk-surface"
          style={{ boxShadow: "var(--k-shadow-sm)" }}
        >
          <EmptyState
            title="这个状态下没有执行者"
            hint="切回「全部」看看其它条目。"
            action={
              filter !== "all" ? (
                <button
                  type="button"
                  onClick={() => setFilter("all")}
                  className="rounded-xl border border-desk-line-2 bg-desk-surface px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal"
                >
                  查看全部
                </button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filtered.map((card) => (
            <AgentSummaryCard
              key={card.id}
              card={card}
              onOpen={() => setSelectedId(card.id)}
            />
          ))}
        </div>
      )}

      <p className="mt-4 text-[11.5px] leading-5 text-desk-muted">
        登录只提供文字指引，不在值班台内做二维码轮询。装完会自动探测一次版本，
        并真实调用一次来确认可用，结果保留在卡片详情上。
      </p>
    </section>
  );
}

/**
 * 能力分工面板。
 *
 * 数据全部来自 Kotana 主程序的能力接口：执行者与能力来自能力表，
 * 状态来自执行者扫描，示例里的可启动软件来自软件清单。界面不另写静态清单。
 */
function CapabilityPanel({
  capabilities,
  loading,
  onSelectAgent,
  onOpenSoftware,
}: {
  capabilities: CapabilitiesView | null;
  loading: boolean;
  onSelectAgent: (id: string) => void;
  onOpenSoftware?: () => void;
}) {
  if (capabilities === null) {
    return (
      <div
        className="mb-4 rounded-2xl border border-desk-line bg-desk-surface px-4 py-3 text-[12px] text-desk-muted"
        style={{ boxShadow: "var(--k-shadow-sm)" }}
      >
        {loading ? (
          <span className="flex items-center gap-2">
            <Loader2 className="size-3.5 animate-spin text-desk-teal" aria-hidden="true" />
            正在检测能力分工…
          </span>
        ) : (
          "还没读到能力分工；点右上角「刷新」会重新生成。"
        )}
      </div>
    );
  }

  const available = capabilities.executors.filter((item) => item.status === "available");
  const keyRules = capabilities.rules.filter((rule) =>
    ["app.launch", "browser.open", "code.dev", "doc.process"].includes(rule.capability),
  );
  // 会被拒绝的是「能力」而不是执行者：某项能力没有任何可用执行者时才算拒绝。
  const refused = capabilities.rules
    .filter((rule) => rule.executorKind === "agent")
    .filter(
      (rule) =>
        !available.some((executor) =>
          executor.capabilities.some((item) => item.capability === rule.capability),
        ),
    )
    .filter(
      (rule, index, all) =>
        all.findIndex((item) => item.capability === rule.capability) === index,
    );

  return (
    <section
      className="mb-4 overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <header className="flex flex-wrap items-baseline gap-2 border-b border-desk-line px-4 py-3">
        <h2 className="text-[13.5px] font-semibold text-desk-ink">能力分工</h2>
        <span className="text-[11.5px] text-desk-muted">
          能力来自能力表，状态来自执行者扫描，示例只给当前可用的能力。
        </span>
      </header>

      <div className="grid gap-3 p-4 sm:grid-cols-3">
        <CapabilityColumn title="Kotana 自己做" tone="teal">
          <div className="flex flex-wrap items-center gap-1.5">
            {capabilities.self.capabilities.map((item) =>
              item.available === false ? (
                <span
                  key={item.capability}
                  className="inline-flex items-center gap-1 rounded-full border border-dashed border-desk-amber/40 bg-desk-amber-soft px-2 py-0.5 text-[11px] text-desk-amber"
                >
                  {item.label}
                  {item.fix ? (
                    <button
                      type="button"
                      onClick={() => {
                        const fix = item.fix;
                        if (fix === undefined) return;
                        if (fix.view === "software") {
                          onOpenSoftware?.();
                          return;
                        }
                        if (fix.agentId) onSelectAgent(fix.agentId);
                      }}
                      className="border-b border-desk-amber/40 pb-px text-[10.5px] font-medium transition-colors hover:border-desk-amber"
                    >
                      去处理
                    </button>
                  ) : null}
                </span>
              ) : (
                <CapabilityTag key={item.capability}>{item.label}</CapabilityTag>
              ),
            )}
          </div>
          {capabilities.self.note ? (
            <p className="mt-2 text-[11px] leading-5 text-desk-muted">
              {capabilities.self.note}
            </p>
          ) : null}
        </CapabilityColumn>

        <CapabilityColumn title="交给执行者" tone="teal">
          {capabilities.executors.length === 0 ? (
            <p className="text-[11.5px] leading-5 text-desk-muted">
              当前没有声明能力的执行者。
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {capabilities.executors.map((executor) => (
                <li key={executor.id} className="text-[12px] leading-5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <b className="font-semibold text-desk-ink">{executor.name}</b>
                    <span
                      className={
                        executor.status === "available"
                          ? "rounded-full border border-desk-teal/30 bg-desk-teal-soft px-1.5 py-px text-[10.5px] font-medium text-desk-teal"
                          : "rounded-full border border-desk-amber/30 bg-desk-amber-soft px-1.5 py-px text-[10.5px] font-medium text-desk-amber"
                      }
                    >
                      {executor.statusLabel}
                    </span>
                    {executor.role ? (
                      <span className="text-[11px] text-desk-muted">
                        （{executor.role}）
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {executor.capabilities.map((item) => (
                      <CapabilityTag key={item.capability}>{item.label}</CapabilityTag>
                    ))}
                    {executor.status !== "available" ? (
                      <button
                        type="button"
                        onClick={() => onSelectAgent(executor.id)}
                        className="ml-0.5 border-b border-desk-line-2 pb-px text-[11px] text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
                      >
                        去处理
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CapabilityColumn>

        <CapabilityColumn title="现在会被拒绝" tone="amber">
          {refused.length === 0 ? (
            <p className="text-[11.5px] leading-5 text-desk-muted">
              当前所有声明能力都有可用执行者，不会被直接拒绝。
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {refused.map((rule) => {
                const declarations = capabilities.executors.filter((executor) =>
                  executor.capabilities.some((item) => item.capability === rule.capability),
                );
                const preferred = declarations[0];

                return (
                  <li key={rule.capability} className="text-[12px] leading-5">
                    <b className="font-semibold text-desk-ink">{rule.label}</b>
                    <span className="ml-1.5 text-[11px] text-desk-amber">
                      {declarations
                        .map((executor) => `${executor.name} ${executor.statusLabel}`)
                        .join(" / ")}
                    </span>
                    {preferred ? (
                      <button
                        type="button"
                        onClick={() => onSelectAgent(preferred.id)}
                        className="ml-1.5 border-b border-desk-line-2 pb-px text-[11px] text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
                      >
                        去处理
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CapabilityColumn>
      </div>

      <div className="border-t border-desk-line px-4 py-2.5">
        <p className="text-[11px] font-medium tracking-[.04em] text-desk-muted">
          为什么这样分
        </p>
        <ul className="mt-1 flex flex-col gap-0.5">
          {keyRules.map((rule) => (
            <li key={rule.capability} className="text-[11.5px] leading-5 text-desk-ink-2">
              {rule.text}
            </li>
          ))}
        </ul>
      </div>

      <div className="border-t border-desk-line px-4 py-2.5">
        <p className="text-[11px] font-medium tracking-[.04em] text-desk-muted">
          示例话术
        </p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {capabilities.examples.map((example) => {
            const fix = example.fix;

            if (example.available) {
              return (
                <span
                  key={example.id}
                  className="rounded-full border border-desk-line bg-desk-surface-2 px-2.5 py-1 text-[11.5px] text-desk-ink-2"
                >
                  {example.text}
                  <span className="ml-1.5 text-[10.5px] text-desk-muted">
                    {example.executorId === "kotana" ? "自己做" : example.executorName}
                  </span>
                </span>
              );
            }

            return (
              <span
                key={example.id}
                className="flex flex-wrap items-center gap-1 rounded-full border border-dashed border-desk-line-2 bg-desk-surface-2/60 px-2.5 py-1 text-[11.5px] text-desk-muted"
              >
                {example.text}
                <span className="rounded-full border border-desk-amber/30 bg-desk-amber-soft px-1.5 py-px text-[10.5px] text-desk-amber">
                  {example.statusLabel}
                </span>
                {fix ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (fix.view === "software") {
                        onOpenSoftware?.();
                        return;
                      }
                      if (fix.agentId) onSelectAgent(fix.agentId);
                    }}
                    className="border-b border-desk-line-2 pb-px text-[10.5px] text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
                  >
                    {fix.label}
                  </button>
                ) : null}
              </span>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** 能力面板的一列。 */
function CapabilityColumn({
  title,
  tone,
  children,
}: {
  title: string;
  tone: "teal" | "amber";
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-desk-line bg-desk-surface-2 p-3.5">
      <h3
        className={
          tone === "amber"
            ? "mb-2 text-[11.5px] font-semibold tracking-[.04em] text-desk-amber"
            : "mb-2 text-[11.5px] font-semibold tracking-[.04em] text-desk-teal"
        }
      >
        {title}
      </h3>
      {children}
    </section>
  );
}

/** 能力小标签。 */
function CapabilityTag({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full border border-desk-line bg-desk-surface px-2 py-0.5 text-[11px] text-desk-ink-2">
      {children}
    </span>
  );
}

/** 筛选匹配；「异常」与页头总览一致，包含已装未登录。 */
function matchesFilter(card: AgentCardView, filter: AgentFilter): boolean {
  if (filter === "all") return true;
  if (filter === "error") {
    return card.status === "error" || card.status === "needs_login";
  }
  return card.status === filter;
}

/** 三个状态各自的数量。 */
function summarize(items: readonly AgentCardView[]) {
  return {
    available: items.filter((item) => item.status === "available").length,
    missing: items.filter((item) => item.status === "missing").length,
    needsLogin: items.filter((item) => item.status === "needs_login").length,
    // 「异常」覆盖已安装但不可用的情况：未登录或探测失败。
    issue: items.filter(
      (item) => item.status === "needs_login" || item.status === "error",
    ).length,
  };
}

/** 列表里的单张卡片：只做摘要，点击进入详情。 */
function AgentSummaryCard({
  card,
  onOpen,
}: {
  card: AgentCardView;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-[144px] w-full flex-col gap-2.5 rounded-2xl border border-desk-line bg-desk-surface p-4 text-left transition-colors hover:border-desk-teal/40 hover:bg-desk-surface-2"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <span className="flex flex-wrap items-center gap-2">
        <b className="text-[13.5px] font-semibold text-desk-ink">{card.name}</b>
        <StatusBadge status={card.status} builtin={card.builtin} />
        <span className="ml-auto font-mono text-[11px] text-desk-muted">
          {card.version ? `v${card.version.replace(/^v/iu, "")}` : "版本未知"}
        </span>
      </span>

      <span className="break-all font-mono text-[11px] leading-5 text-desk-ink-2">
        {card.path ?? (card.builtin ? "Kotana 内置工具" : "未检测到安装路径")}
      </span>

      {card.capabilities.length > 0 ? (
        <span className="flex flex-wrap gap-1">
          {card.capabilities.slice(0, 4).map((capability) => (
            <span
              key={capability}
              className="rounded-full border border-desk-line bg-desk-surface-2 px-2 py-0.5 text-[11px] text-desk-ink-2"
            >
              {capability}
            </span>
          ))}
        </span>
      ) : null}

      <span className="mt-auto flex items-center justify-between gap-2 pt-1 text-[11px] text-desk-muted">
        <span className="truncate">{summaryHealth(card)}</span>
        <span className="shrink-0 font-medium text-desk-teal">查看详情 →</span>
      </span>
    </button>
  );
}

/** 单张执行者详情：完整信息与安装、测试、指定路径操作。 */
function AgentDetail({
  card,
  busy,
  installOpen,
  pathOpen,
  pathValue,
  scope,
  onOpenInstall,
  onCloseInstall,
  onScopeChange,
  onConfirmInstall,
  onTest,
  onOpenPath,
  onClosePath,
  onPathChange,
  onSavePath,
}: {
  card: AgentCardView;
  busy: string | null;
  installOpen: boolean;
  pathOpen: boolean;
  pathValue: string;
  scope: AgentInstallScope;
  onOpenInstall: () => void;
  onCloseInstall: () => void;
  onScopeChange: (scope: AgentInstallScope) => void;
  onConfirmInstall: () => void;
  onTest: () => void;
  onOpenPath: () => void;
  onClosePath: () => void;
  onPathChange: (value: string) => void;
  onSavePath: () => void;
}) {
  const disabled = busy !== null;
  const canTest = card.invokable && card.status !== "missing";

  return (
    <section
      className="overflow-hidden rounded-2xl border border-desk-line bg-desk-surface"
      style={{ boxShadow: "var(--k-shadow-sm)" }}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-desk-line bg-desk-surface-2 px-4 py-3">
        <h3 className="text-[14px] font-semibold text-desk-ink">{card.name}</h3>
        <StatusBadge status={card.status} builtin={card.builtin} />
        <span className="ml-auto font-mono text-[11.5px] text-desk-muted">
          {card.version ? `v${card.version.replace(/^v/iu, "")}` : "版本未知"}
        </span>
      </header>

      {card.builtin ? (
        <div className="px-4 py-4 text-[12px] leading-6 text-desk-muted">
          {card.note ?? "Kotana 内置工具，只展示状态与版本。"}
        </div>
      ) : (
        <div className="grid gap-3 px-4 py-4 text-[12.5px]">
          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
            <span className="text-desk-muted">路径</span>
            <span className="break-all font-mono text-[11.5px] text-desk-ink-2">
              {card.path ?? "未检测到"}
            </span>
          </div>

          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
            <span className="text-desk-muted">能力</span>
            <span className="flex flex-wrap gap-1.5">
              {card.capabilities.map((capability) => (
                <span
                  key={capability}
                  className="rounded-full border border-desk-line bg-desk-surface-2 px-2 py-0.5 text-[11px] text-desk-ink-2"
                >
                  {capability}
                </span>
              ))}
            </span>
          </div>

          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
            <span className="text-desk-muted">健康巡检</span>
            <LastHealth health={card.health} />
          </div>

          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
            <span className="text-desk-muted">最近测试</span>
            <LastTest result={card.lastTest} />
          </div>

          <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
            <span className="text-desk-muted">登录</span>
            <span className="leading-5 text-desk-muted">{card.loginHint}</span>
          </div>

          {card.note ? (
            <p className="rounded-xl bg-desk-surface-2 px-3 py-2 text-[11.5px] leading-5 text-desk-muted">
              {card.note}
            </p>
          ) : null}
        </div>
      )}

      {installOpen && card.install ? (
        <InstallConfirm
          card={card}
          scope={scope}
          busy={disabled}
          onScopeChange={onScopeChange}
          onConfirm={onConfirmInstall}
          onCancel={onCloseInstall}
        />
      ) : null}

      {pathOpen ? (
        <div className="border-t border-desk-line bg-desk-surface-2 px-4 py-3.5">
          <p className="mb-2 text-[11.5px] leading-5 text-desk-muted">
            只接受能匹配执行者命令的可执行文件路径；保存后会重新检测。留空保存表示清除。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={pathValue}
              onChange={(event) => onPathChange(event.target.value)}
              placeholder="例如 C:\Tools\dsh\dsh.exe"
              className="h-8 min-w-0 flex-1 rounded-xl border border-desk-line bg-desk-surface px-3 font-mono text-[11.5px] text-desk-ink outline-none placeholder:text-desk-muted focus:border-desk-teal"
            />
            <button
              type="button"
              disabled={disabled}
              onClick={onSavePath}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Save className="size-3.5" aria-hidden="true" />
              保存路径
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={onClosePath}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:text-desk-ink disabled:opacity-50"
            >
              <X className="size-3.5" aria-hidden="true" />
              取消
            </button>
          </div>
        </div>
      ) : null}

      {card.builtin ? null : (
        <footer className="flex flex-wrap items-center gap-2 border-t border-desk-line bg-desk-surface-2/60 px-4 py-3">
          <button
            type="button"
            disabled={
              disabled ||
              card.install === undefined ||
              card.install.unavailableReason !== undefined
            }
            title={card.install?.unavailableReason}
            onClick={onOpenInstall}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Download className="size-3.5" aria-hidden="true" />
            安装
          </button>
          <button
            type="button"
            disabled={disabled || !canTest}
            onClick={onTest}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
          >
            <Play className="size-3.5" aria-hidden="true" />
            测试
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onOpenPath}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:opacity-50"
          >
            指定已有安装路径
          </button>
          {busy ? (
            <span className="ml-auto flex items-center gap-1.5 text-[11.5px] text-desk-muted">
              <Loader2 className="size-3.5 animate-spin text-desk-teal" aria-hidden="true" />
              {busy}…
            </span>
          ) : null}
        </footer>
      )}
    </section>
  );
}

/** 安装二次确认：显示包名、作用域与将执行的命令。 */
function InstallConfirm({
  card,
  scope,
  busy,
  onScopeChange,
  onConfirm,
  onCancel,
}: {
  card: AgentCardView;
  scope: AgentInstallScope;
  busy: boolean;
  onScopeChange: (scope: AgentInstallScope) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const plan = card.install;

  if (!plan) {
    return null;
  }

  const command =
    plan.kind === "installer"
      ? plan.url
      : scope === "private"
        ? plan.privateCommand
        : plan.globalCommand;

  return (
    <div className="border-t border-desk-amber/30 bg-desk-amber-soft px-4 py-3.5">
      <p className="mb-2 text-[12px] font-semibold text-desk-amber">
        安装前请确认以下内容；这一步才会真正执行命令。
      </p>

      {plan.kind === "npm" ? (
        <>
          <div className="mb-2.5 flex flex-wrap items-center gap-3 text-[11.5px] text-desk-ink-2">
            <span className="text-desk-muted">包名</span>
            <code className="rounded-lg border border-desk-line bg-desk-surface px-2 py-0.5 font-mono text-[11px] text-desk-ink">
              {plan.packageName}
            </code>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                name={`scope-${card.id}`}
                checked={scope === "private"}
                onChange={() => onScopeChange("private")}
                className="size-3.5 accent-desk-teal"
              />
              私有目录（推荐）
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                name={`scope-${card.id}`}
                checked={scope === "global"}
                onChange={() => onScopeChange("global")}
                className="size-3.5 accent-desk-teal"
              />
              全局安装（修改系统环境）
            </label>
          </div>

          <p className="mb-1 text-[11px] text-desk-muted">将执行</p>
          <pre className="mb-3 overflow-auto rounded-xl border border-desk-line bg-desk-surface px-3 py-2 font-mono text-[11.5px] leading-5 text-desk-ink">
            {command ?? "包管理器不可用"}
          </pre>
        </>
      ) : (
        <>
          <p className="mb-1.5 text-[11.5px] text-desk-muted">
            {plan.label ?? "官方安装器"}：这是桌面应用，无法安装到 Kotana 私有目录。
          </p>
          <pre className="mb-3 overflow-auto rounded-xl border border-desk-line bg-desk-surface px-3 py-2 font-mono text-[11.5px] leading-5 text-desk-ink">
            {command}
          </pre>
        </>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || command === undefined}
          onClick={onConfirm}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-desk-amber px-3.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="size-3.5" aria-hidden="true" />
          )}
          确认安装
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-desk-line-2 bg-desk-surface px-3 text-[12px] font-medium text-desk-ink-2 transition-colors hover:text-desk-ink disabled:opacity-50"
        >
          <X className="size-3.5" aria-hidden="true" />
          取消
        </button>
      </div>
    </div>
  );
}

/** 状态徽标。 */
function StatusBadge({
  status,
  builtin,
}: {
  status: AgentCardStatus;
  builtin: boolean;
}) {
  const text = builtin
    ? status === "available"
      ? "可用 · 内置"
      : "内置工具缺失"
    : statusLabel(status);
  const className =
    status === "available"
      ? "border-desk-teal/30 bg-desk-teal-soft text-desk-teal"
      : status === "needs_login"
        ? "border-desk-amber/30 bg-desk-amber-soft text-desk-amber"
        : "border-desk-red/30 bg-desk-red-soft text-desk-red";

  return (
    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${className}`}>
      {text}
    </span>
  );
}

/** 状态文案。 */
function statusLabel(status: AgentCardStatus): string {
  switch (status) {
    case "missing":
      return "未安装";
    case "needs_login":
      return "已安装未登录";
    case "available":
      return "可用";
    case "error":
      return "异常";
  }
}

/** 列表卡片上的一句话巡检摘要。 */
function summaryHealth(card: AgentCardView): string {
  if (card.health === undefined) {
    return card.lastTest === undefined
      ? "尚未巡检 · 点开可手动测试"
      : `尚未巡检 · ${summaryTest(card.lastTest)}`;
  }

  return `${card.health.label} · ${formatScanTime(card.health.checkedAt)}`;
}

/** 列表卡片上的一句话测试摘要。 */
function summaryTest(result: AgentCardView["lastTest"]): string {
  if (result === undefined) return "尚未测试";
  return result.ok ? "最近测试成功" : "最近测试失败";
}

/** 最近一次健康巡检结论。 */
function LastHealth({ health }: { health: AgentCardView["health"] }) {
  if (health === undefined) {
    return (
      <span className="text-desk-muted">
        尚未巡检；点页面右上角「刷新」再检测一次。
      </span>
    );
  }

  const tone =
    health.state === "healthy"
      ? "text-desk-teal"
      : health.state === "needs-login"
        ? "text-desk-amber"
        : "text-desk-red";

  return (
    <span className="leading-5">
      <span className={`font-medium ${tone}`}>{health.label}</span>
      <span className="ml-2 text-desk-muted">
        {new Date(health.checkedAt).toLocaleString("zh-CN")}
      </span>
      <span className="mt-0.5 block break-all text-[11.5px] text-desk-ink-2">
        {health.detail}
      </span>
      {health.hints && health.hints.length > 0 ? (
        <span className="mt-0.5 block text-[11.5px] text-desk-muted">
          可能原因：{health.hints.join("；")}。处理后点「刷新」再确认一次。
        </span>
      ) : null}
    </span>
  );
}

/** 最近一次测试结果。 */
function LastTest({ result }: { result: AgentCardView["lastTest"] }) {
  if (result === undefined) {
    return (
      <span className="text-desk-muted">
        尚未测试；装好后点「测试」真实调用一次。
      </span>
    );
  }

  const seconds = (result.durationMs / 1_000).toFixed(1);

  return (
    <span className="leading-5">
      <span className={result.ok ? "font-medium text-desk-teal" : "font-medium text-desk-red"}>
        {result.ok ? "成功" : "失败"}
      </span>
      <span className="ml-2 text-desk-muted">
        {new Date(result.at).toLocaleString("zh-CN")} · {seconds} 秒
      </span>
      {result.ok === false && result.error ? (
        <span className="mt-0.5 block break-all text-[11.5px] text-desk-red">
          {result.error}
        </span>
      ) : null}
      {result.ok && result.text ? (
        <span className="mt-0.5 block break-all font-mono text-[11.5px] text-desk-ink-2">
          {result.text.slice(0, 160)}
        </span>
      ) : null}
      {result.hints && result.hints.length > 0 ? (
        <span className="mt-0.5 block text-[11.5px] text-desk-muted">
          可能原因：{result.hints.join("；")}。按提示处理后重新测试。
        </span>
      ) : null}
    </span>
  );
}

/** 错误与操作结果提示。 */
function Feedback({ error, notice }: { error: string | null; notice: string | null }) {
  return (
    <>
      {error ? <NoticeBanner tone="error">{error}</NoticeBanner> : null}
      {notice ? <NoticeBanner tone="success">{notice}</NoticeBanner> : null}
    </>
  );
}

/** 扫描时间只展示到分钟。 */
function formatScanTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
}

/** 把异常转成可以展示的一句话。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "发生了未知错误。重试一次；如果还不行，打开运行日志看看原因。";
}
