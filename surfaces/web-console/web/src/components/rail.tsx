import {
  Activity,
  Brain,
  ClipboardList,
  Compass,
  Eye,
  HeartHandshake,
  LayoutGrid,
  MessageSquare,
  Play,
  RefreshCw,
  Settings,
  Square,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  CapabilitiesView,
  ExecutionControlView,
  ProviderConfigView,
  Session,
} from "@/lib/types";
import type { ConsoleLayer, UiPreferencesSnapshot } from "@/lib/ui-preferences";
import {
  UI_FEATURE_FLAGS,
  isViewEnabled,
  type ViewName,
} from "@/lib/views";
import { formatTime } from "@/lib/format";
import { ButlerAvatar } from "./butler-avatar";

/** 计数展示；null 表示不显示数字。 */
export type RailCounts = Record<ViewName, number | null>;

interface NavItem {
  readonly view: ViewName;
  readonly icon: LucideIcon;
  readonly label: string;
  readonly primary?: boolean;
}

const DAILY_GROUPS: readonly {
  readonly label: string;
  readonly items: readonly NavItem[];
}[] = [
  {
    label: "日常交流",
    items: [
      { view: "chat", icon: MessageSquare, label: "chat", primary: true },
      { view: "life", icon: Compass, label: "生活与近况" },
      { view: "orders", icon: ClipboardList, label: "派活工单" },
      { view: "memory", icon: Brain, label: "记忆与人格" },
    ],
  },
  {
    label: "系统",
    items: [{ view: "system", icon: Settings, label: "设置" }],
  },
];

const DEVELOPER_GROUPS: readonly {
  readonly label: string;
  readonly items: readonly NavItem[];
}[] = [
  {
    label: "生命观测",
    items: [
      { view: "observer", icon: Eye, label: "生命观测", primary: true },
      { view: "overview", icon: LayoutGrid, label: "总览" },
    ],
  },
  {
    label: "自动化与运行",
    items: [
      { view: "automation", icon: Zap, label: "自动化与执行" },
      { view: "runtime", icon: Activity, label: "采集 · 软件 · 日志" },
    ],
  },
  {
    label: "系统与设置",
    items: [{ view: "system", icon: Settings, label: "系统设置" }],
  },
];

/** 一体式管家左侧栏：品牌头像、双层视角切换、主导航、持久会话速切与全局急停。 */
export function Rail({
  layer,
  onChangeLayer,
  view,
  counts,
  approvals = 0,
  provider,
  personaName = "Kotana",
  prefs,
  onOpenAvatarModal,
  sessions,
  activeSessionId,
  switchingSession = false,
  onSelectSession,
  capabilities,
  refreshing,
  onRefresh,
  executionControl,
  onEmergencyStop,
  onResume,
  controlBusy = false,
  onChange,
}: {
  layer: ConsoleLayer;
  onChangeLayer: (next: ConsoleLayer) => void;
  view: ViewName;
  counts: RailCounts;
  approvals?: number;
  provider: ProviderConfigView | null;
  personaName?: string;
  prefs: Pick<UiPreferencesSnapshot, "activeAvatarId" | "savedAvatars">;
  onOpenAvatarModal: () => void;
  sessions: readonly Session[];
  activeSessionId: string | null;
  switchingSession?: boolean;
  onSelectSession: (sessionId: string) => void;
  capabilities: CapabilitiesView | null;
  refreshing: boolean;
  onRefresh: () => void;
  executionControl: ExecutionControlView;
  onEmergencyStop: () => void;
  onResume: () => void;
  controlBusy?: boolean;
  onChange: (view: ViewName) => void;
}) {
  const online = provider !== null;
  const readyExecutors =
    capabilities?.executors.filter((item) => item.status === "available")
      .length ?? null;
  const groups = layer === "developer" ? DEVELOPER_GROUPS : DAILY_GROUPS;
  const visibleGroups = groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => isViewEnabled(item.view, layer)),
    }))
    .filter((group) => group.items.length > 0);
  const showGroupHeaders = visibleGroups.length > 1;
  const sortedSessions = [...sessions].sort((left, right) => {
    const leftCompanion =
      left.kind === "companion" || left.id === "kotana-companion";
    const rightCompanion =
      right.kind === "companion" || right.id === "kotana-companion";
    if (leftCompanion !== rightCompanion) return leftCompanion ? -1 : 1;
    return right.updatedAt.localeCompare(left.updatedAt);
  });

  return (
    <aside
      aria-label="主导航侧栏"
      className="flex w-full shrink-0 flex-col justify-between px-3 py-2.5 lg:w-[232px]"
      style={{ background: "var(--k-rail-bg)" }}
    >
      <div className="flex min-h-0 flex-col">
        {/* 顶部品牌与可点击 Q 版管家头像 */}
        <div className="flex items-center gap-2.5 px-1.5 py-1">
          <div className="relative shrink-0">
            <ButlerAvatar
              prefs={prefs}
              alt={`${personaName}头像`}
              className="size-11 rounded-2xl shadow-[var(--k-shadow-sm)]"
              onClick={onOpenAvatarModal}
              editableHint
            />
            <span
              aria-hidden="true"
              title={online ? "Kotana 主程序在线" : "Kotana 主程序未连接"}
              className="pointer-events-none absolute -bottom-0.5 -right-0.5 size-3 rounded-full ring-2"
              style={{
                background: online ? "var(--k-ok)" : "var(--k-bad)",
                boxShadow: "0 0 0 2px var(--k-rail-bg)",
              }}
            />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="text-[14px] font-bold tracking-tight text-desk-ink">
                Kotana
              </span>
              <span className="truncate rounded-md bg-desk-teal-soft px-1.5 py-0.5 text-[11px] font-semibold text-desk-teal">
                {personaName}
              </span>
            </div>
            <p className="mt-0.5 truncate font-mono text-[11px] text-desk-muted">
              {provider
                ? `${provider.model ?? provider.provider} · 在线`
                : "主程序未连接"}
            </p>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            aria-label="重新同步全部数据"
            title="重新同步全部数据"
            className="grid size-7 shrink-0 place-items-center rounded-xl border border-transparent text-desk-muted transition hover:border-desk-line hover:bg-desk-surface hover:text-desk-ink"
          >
            <RefreshCw
              className={refreshing ? "size-3.5 animate-spin" : "size-3.5"}
            />
          </button>
        </div>

        {/* 双层视角切换：日常交流 / 生命观测 */}
        <div
          role="group"
          aria-label="切换视角层"
          className="mt-2.5 grid grid-cols-2 gap-1 rounded-xl border border-desk-line bg-desk-surface-2 p-1"
        >
          <button
            type="button"
            aria-pressed={layer === "daily"}
            onClick={() => onChangeLayer("daily")}
            className={
              layer === "daily"
                ? "inline-flex items-center justify-center gap-1 rounded-lg bg-desk-surface px-2 py-1 text-[11.5px] font-semibold text-desk-teal shadow-[var(--k-shadow-sm)]"
                : "inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-desk-muted transition hover:text-desk-ink"
            }
          >
            <HeartHandshake className="size-3.5" aria-hidden="true" />
            <span>日常交流</span>
          </button>
          <button
            type="button"
            aria-pressed={layer === "developer"}
            onClick={() => onChangeLayer("developer")}
            className={
              layer === "developer"
                ? "inline-flex items-center justify-center gap-1 rounded-lg bg-desk-surface px-2 py-1 text-[11.5px] font-semibold text-desk-teal shadow-[var(--k-shadow-sm)]"
                : "inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-desk-muted transition hover:text-desk-ink"
            }
          >
            <Eye className="size-3.5" aria-hidden="true" />
            <span>生命观测</span>
          </button>
        </div>

        {/* 窄屏急停快捷按钮 */}
        <div className="mt-2 flex items-center gap-2 lg:hidden">
          {executionControl.paused ? (
            <button
              type="button"
              onClick={onResume}
              disabled={controlBusy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-desk-amber-soft px-3 py-1 text-[11.5px] font-semibold text-desk-amber disabled:opacity-50"
            >
              <Play className="size-3" />
              已急停 · 恢复
            </button>
          ) : (
            <button
              type="button"
              onClick={onEmergencyStop}
              disabled={controlBusy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-desk-red-soft px-3 py-1 text-[11.5px] font-semibold text-desk-red disabled:opacity-50"
            >
              <Square className="size-3" />
              急停
            </button>
          )}
        </div>

        {/* 主导航 */}
        <nav
          aria-label="主导航"
          className="mt-3 flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0"
        >
          {visibleGroups.map((group, groupIndex) => (
            <div key={group.label} className="flex flex-col gap-1 max-lg:contents">
              {showGroupHeaders ? (
                <div className="hidden px-2.5 pb-0.5 pt-1 text-[11px] font-medium text-desk-muted lg:block">
                  {group.label}
                </div>
              ) : null}

              {group.items.map((item) => {
                const active = item.view === view;
                const count = counts[item.view];
                const Icon = item.icon;
                const alert = item.view === "orders" && approvals > 0;

                return (
                  <button
                    key={item.view}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => onChange(item.view)}
                    className={
                      active
                        ? "flex shrink-0 items-center gap-2.5 rounded-xl border border-desk-line bg-desk-surface px-3 py-2 text-left text-[12.5px] font-semibold text-desk-teal shadow-[var(--k-shadow-sm)]"
                        : "flex shrink-0 items-center gap-2.5 rounded-xl border border-transparent px-3 py-2 text-left text-[12.5px] font-medium text-desk-ink-2 transition hover:bg-desk-surface/60 hover:text-desk-ink"
                    }
                  >
                    <Icon className="size-4 shrink-0" aria-hidden="true" />
                    <span className="whitespace-nowrap">{item.label}</span>

                    {alert ? (
                      <span
                        aria-label={`${approvals} 条待审批`}
                        className="ml-auto grid h-5 min-w-5 place-items-center rounded-full bg-desk-red px-1.5 font-mono text-[10.5px] font-semibold text-white"
                      >
                        {approvals > 9 ? "9+" : approvals}
                      </span>
                    ) : UI_FEATURE_FLAGS.showRailBadges && item.primary ? (
                      <span className="ml-auto hidden rounded-full bg-desk-teal-soft px-2 py-0.5 text-[10.5px] font-medium text-desk-teal lg:inline">
                        主入口
                      </span>
                    ) : UI_FEATURE_FLAGS.showRailBadges &&
                      item.view === "automation" &&
                      readyExecutors !== null ? (
                      <span
                        className="ml-auto hidden font-mono text-[11px] lg:inline"
                        style={{ color: "var(--k-ok)" }}
                      >
                        {readyExecutors + 1} 就绪
                      </span>
                    ) : UI_FEATURE_FLAGS.showRailBadges && count !== null ? (
                      <span className="ml-auto hidden rounded-full border border-desk-line bg-desk-surface px-2 py-0.5 font-mono text-[11px] text-desk-muted lg:inline">
                        {count.toLocaleString("zh-CN")}
                      </span>
                    ) : null}
                  </button>
                );
              })}

              {showGroupHeaders && groupIndex < visibleGroups.length - 1 ? (
                <div className="my-1.5 hidden h-px bg-desk-line lg:block" />
              ) : null}
            </div>
          ))}
        </nav>

        {/* 桌面端持久会话速切列表（日常交流层常驻） */}
        {layer === "daily" && sortedSessions.length > 0 ? (
          <div className="mt-3.5 hidden min-h-0 flex-1 flex-col lg:flex">
            <div className="flex items-center justify-between px-2.5 pb-1.5 text-[11px] font-medium text-desk-muted">
              <span>持久会话</span>
              <span className="font-mono text-[10.5px]">
                {switchingSession ? "切换中…" : "全局同步"}
              </span>
            </div>
            <div className="min-h-0 space-y-1 overflow-y-auto pr-0.5">
              {sortedSessions.slice(0, 6).map((session) => {
                const isActive =
                  activeSessionId !== null
                    ? session.id === activeSessionId
                    : session === sortedSessions[0];
                const isCompanion =
                  session.kind === "companion" ||
                  session.id === "kotana-companion";
                const title =
                  session.title?.trim() ||
                  (isCompanion ? "长期主对话" : session.id);

                return (
                  <button
                    key={session.id}
                    type="button"
                    disabled={switchingSession}
                    onClick={() => {
                      onSelectSession(session.id);
                      if (view !== "chat") onChange("chat");
                    }}
                    className={
                      isActive
                        ? "flex w-full flex-col gap-0.5 rounded-xl border border-desk-line bg-desk-surface px-3 py-2 text-left shadow-[var(--k-shadow-sm)]"
                        : "flex w-full flex-col gap-0.5 rounded-xl border border-transparent px-3 py-2 text-left transition hover:bg-desk-surface/55"
                    }
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className={
                          isActive
                            ? "truncate text-[12px] font-semibold text-desk-ink"
                            : "truncate text-[12px] font-medium text-desk-ink-2"
                        }
                      >
                        {title}
                      </span>
                      {isActive ? (
                        <span className="size-1.5 shrink-0 rounded-full bg-desk-teal" />
                      ) : (
                        <span className="shrink-0 font-mono text-[10.5px] text-desk-muted">
                          {formatTime(session.updatedAt)}
                        </span>
                      )}
                    </div>
                    <span className="truncate text-[11px] text-desk-muted">
                      {isCompanion ? "QQ · CLI · 主界面共享" : "普通会话"} ·{" "}
                      {session.messages.length} 条
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      {/* 左栏底部：多端状态卡（按开关展示） + 一键急停保险 */}
      <div className="mt-3 hidden flex-col gap-2 lg:flex">
        {UI_FEATURE_FLAGS.showRailMultiChannelCard ? (
          <div className="rounded-xl border border-desk-line bg-desk-surface px-3 py-2.5 text-[11.5px]">
            <div className="flex items-center justify-between">
              <span className="text-desk-muted">多端会话</span>
              <span
                className="inline-flex items-center gap-1 font-medium"
                style={{ color: online ? "var(--k-ok)" : "var(--k-muted)" }}
              >
                <i
                  className="size-1.5 rounded-full"
                  style={{
                    background: online ? "var(--k-ok)" : "var(--k-border-strong)",
                  }}
                />
                {online ? "QQ / CLI 同步" : "离线"}
              </span>
            </div>
            <div className="mt-1.5 flex items-center justify-between">
              <span className="text-desk-muted">模型状态</span>
              <span className="truncate pl-2 text-desk-ink-2">
                {provider?.hasApiKey ? "凭据已就绪" : "待配置 Key"}
              </span>
            </div>
          </div>
        ) : null}

        {executionControl.paused ? (
          <button
            type="button"
            onClick={onResume}
            disabled={controlBusy}
            title="已急停：已暂停派活、自主生活活动与受控操作。点击恢复"
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-desk-amber/40 bg-desk-amber-soft px-3 py-2 text-[12px] font-semibold text-desk-amber transition hover:opacity-90 disabled:opacity-50"
          >
            <Play className="size-3.5" aria-hidden="true" />
            <span>已急停 · 点击恢复</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onEmergencyStop}
            disabled={controlBusy}
            title="急停：暂停派活、自主生活活动、活跃计时与受控电脑操作"
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-desk-red/25 bg-desk-red-soft px-3 py-2 text-[12px] font-semibold text-desk-red transition hover:opacity-90 disabled:opacity-50"
          >
            <Square className="size-3.5" aria-hidden="true" />
            <span>一键急停</span>
          </button>
        )}
      </div>
    </aside>
  );
}
