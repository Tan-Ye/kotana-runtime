import type { ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  Inbox,
  Loader2,
  Lock,
} from "lucide-react";
import type { OrderTone } from "@/lib/orders";

/** 面板标题栏：标题、说明与右侧操作。 */
export function PanelHead({
  title,
  hint,
  right,
  id,
}: {
  title: string;
  hint?: ReactNode;
  right?: ReactNode;
  id?: string;
}) {
  return (
    <div className="flex h-[41px] flex-none items-center gap-2.5 border-b border-desk-line bg-desk-surface px-3.5">
      <h2 id={id} className="text-[12.5px] font-semibold tracking-[.01em]">
        {title}
      </h2>
      {hint ? <span className="truncate text-[11px] text-desk-muted">{hint}</span> : null}
      {right ? (
        <div className="ml-auto flex flex-none items-center gap-2.5 text-[11px] text-desk-muted">
          {right}
        </div>
      ) : null}
    </div>
  );
}

/** 页面状态的统一分类；所有页面共用同一套视觉与位置。 */
export type StateKind = "empty" | "loading" | "running" | "error" | "permission";

const STATE_META: Record<
  StateKind,
  { readonly icon: typeof Inbox; readonly spin?: boolean; readonly tone: string }
> = {
  empty: { icon: Inbox, tone: "text-desk-muted" },
  loading: { icon: Loader2, spin: true, tone: "text-desk-teal" },
  running: { icon: Activity, tone: "text-desk-teal" },
  error: { icon: AlertTriangle, tone: "text-desk-red" },
  permission: { icon: Lock, tone: "text-desk-amber" },
};

/**
 * 统一状态块：加载中、空、出错、无权限、执行中。
 *
 * 固定出现在页面头下方、内容区中央；图标、字号、间距和操作按钮位置一致，
 * 用户不需要每页重新学习状态表达。
 */
export function StateView({
  kind = "empty",
  title,
  hint,
  action,
}: {
  kind?: StateKind;
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  const meta = STATE_META[kind];
  const Icon = meta.icon;

  return (
    <div className="flex min-h-[180px] flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <Icon
        className={`size-5 ${meta.tone} ${meta.spin ? "animate-spin" : ""}`}
        aria-hidden="true"
      />
      <p className="text-[12.5px] font-medium text-desk-ink-2">{title}</p>
      {hint ? (
        <p className="max-w-[360px] text-[11.5px] leading-5 text-desk-muted">{hint}</p>
      ) : null}
      {action ? <div className="mt-0.5">{action}</div> : null}
    </div>
  );
}

/** 面板内的空状态；保留旧名字，内部收敛到统一状态块。 */
export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return <StateView kind="empty" title={title} hint={hint} action={action} />;
}

/** 页头状态标签：同一套颜色与圆点，不用每页自定义胶囊。 */
export function StatusChip({
  tone = "neutral",
  children,
  dot = true,
}: {
  tone?: "ok" | "warn" | "bad" | "neutral" | "live";
  children: ReactNode;
  dot?: boolean;
}) {
  const styles: Record<string, string> = {
    ok: "border-desk-teal/25 bg-desk-teal-soft text-desk-teal",
    warn: "border-desk-amber/25 bg-desk-amber-soft text-desk-amber",
    bad: "border-desk-red/25 bg-desk-red-soft text-desk-red",
    neutral: "border-desk-line bg-desk-surface-2 text-desk-ink-2",
    live: "border-desk-teal/25 bg-desk-teal-soft text-desk-teal",
  };
  const dots: Record<string, string> = {
    ok: "bg-desk-teal",
    warn: "bg-desk-amber",
    bad: "bg-desk-red",
    neutral: "bg-desk-line-2",
    live: "bg-desk-teal kn-pulse",
  };

  return (
    <span
      className={`inline-flex flex-none items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11.5px] leading-5 ${styles[tone]}`}
    >
      {dot ? (
        <i aria-hidden="true" className={`size-1.5 rounded-full ${dots[tone]}`} />
      ) : null}
      {children}
    </span>
  );
}

/** 统一提示条：信息、成功、警告、错误都放在页头下方同一位置。 */
export function NoticeBanner({
  tone = "info",
  children,
  action,
}: {
  tone?: "info" | "success" | "warn" | "error";
  children: ReactNode;
  action?: ReactNode;
}) {
  const styles: Record<string, string> = {
    info: "border-desk-line bg-desk-surface-2 text-desk-ink-2",
    success: "border-desk-teal/30 bg-desk-teal-soft text-desk-teal",
    warn: "border-desk-amber/30 bg-desk-amber-soft text-desk-amber",
    error: "border-desk-red/30 bg-desk-red-soft text-desk-red",
  };

  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3.5 py-2 text-[12px] leading-5 ${styles[tone]}`}
    >
      <span className="min-w-0 flex-1">{children}</span>
      {action ? <span className="flex-none">{action}</span> : null}
    </div>
  );
}

/** 二级页签：一级入口下的页面切换，窄窗口横向滚动而不换行。 */
export function SectionTabs<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: readonly { readonly value: T; readonly label: string; readonly count?: number }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      // shrink-0：页签栏带 overflow-x-auto，flex 列里最小高度会被算成 0，
      // 下面内容较高时（如「人格与关心」）会被挤没，必须禁止收缩。
      className="mb-3.5 flex shrink-0 gap-1 overflow-x-auto border-b border-desk-line"
    >
      {items.map((item) => {
        const active = item.value === value;

        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={
              active
                ? "relative -mb-px flex h-8 flex-none items-center gap-1.5 border-b-2 border-desk-teal px-3 text-[12px] font-semibold text-desk-teal"
                : "relative -mb-px flex h-8 flex-none items-center gap-1.5 border-b-2 border-transparent px-3 text-[12px] text-desk-muted transition-colors hover:text-desk-ink"
            }
          >
            {item.label}
            {item.count !== undefined ? (
              <span className="font-mono text-[10.5px] opacity-70">
                {item.count.toLocaleString("zh-CN")}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** 状态圆点 + 文案。 */
export function StatusBadge({ tone, label }: { tone: OrderTone; label: string }) {
  return (
    <span className={badgeClass(tone)}>
      <i className={dotClass(tone)} aria-hidden="true" />
      {label}
    </span>
  );
}

/** 队列行左侧的圆形状态标记。 */
export function StatusMark({ tone }: { tone: OrderTone }) {
  const base =
    "grid size-3.5 shrink-0 place-items-center rounded-full border text-[9px] leading-none";

  if (tone === "running") {
    return (
      <span className={`${base} border-desk-teal`} aria-label="进行中">
        <i className="kn-pulse size-[5px] rounded-full bg-desk-teal" />
      </span>
    );
  }

  if (tone === "done") {
    return (
      <span className={`${base} border-desk-teal bg-desk-teal text-white`} aria-label="已完成">
        ✓
      </span>
    );
  }

  if (tone === "approval") {
    return (
      <span
        className={`${base} border-desk-amber bg-desk-amber-soft text-desk-amber`}
        aria-label="等待审批"
      >
        !
      </span>
    );
  }

  if (tone === "failed") {
    return (
      <span
        className={`${base} border-desk-red bg-desk-red-soft text-desk-red`}
        aria-label="失败"
      >
        ×
      </span>
    );
  }

  return <span className={`${base} border-desk-line-2 bg-desk-surface`} aria-label="待办" />;
}

/** 语义按钮：轻量文字链接。 */
export function LinkButton({
  children,
  onClick,
  ariaLabel,
}: {
  children: ReactNode;
  onClick?: () => void;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      className="border-b border-desk-line-2 pb-px text-[11px] text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal"
    >
      {children}
    </button>
  );
}

/** 分段筛选器（适配三档主题的胶囊样式，可选带计数）。 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly {
    readonly value: T;
    readonly label: string;
    readonly count?: number;
  }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex flex-wrap items-center gap-0.5 rounded-xl border border-desk-line bg-desk-surface-2 p-1"
    >
      {options.map((option) => {
        const active = option.value === value;

        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={
              active
                ? "inline-flex items-center gap-1.5 rounded-lg bg-desk-surface px-2.5 py-1 text-[12px] font-semibold text-desk-teal shadow-[var(--k-shadow-sm)]"
                : "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] font-medium text-desk-muted transition-colors hover:text-desk-ink"
            }
          >
            <span>{option.label}</span>
            {option.count !== undefined ? (
              <span
                className={
                  active
                    ? "font-mono text-[10.5px] text-desk-teal/80"
                    : "font-mono text-[10.5px] text-desk-muted/80"
                }
              >
                {option.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** 小圆点，用于软件可用状态。 */
export function TinyDot({ off = false }: { off?: boolean }) {
  return (
    <i
      aria-hidden="true"
      className={
        off
          ? "ml-[3px] size-1.5 shrink-0 rounded-full bg-desk-line-2"
          : "ml-[3px] size-1.5 shrink-0 rounded-full bg-desk-teal"
      }
    />
  );
}

function badgeClass(tone: OrderTone): string {
  const base =
    "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium";
  switch (tone) {
    case "running":
      return `${base} bg-desk-teal-soft text-desk-teal`;
    case "approval":
      return `${base} bg-desk-amber-soft text-desk-amber`;
    case "failed":
      return `${base} bg-desk-red-soft text-desk-red`;
    case "done":
      return `${base} bg-desk-surface-2 text-desk-ink-2`;
    default:
      return `${base} bg-desk-surface-2 text-desk-muted`;
  }
}

function dotClass(tone: OrderTone): string {
  const base = "size-1.5 rounded-full bg-current";
  return `${base}${tone === "running" ? " kn-pulse" : ""}`;
}
