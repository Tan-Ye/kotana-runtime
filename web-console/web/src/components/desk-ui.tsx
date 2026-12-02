import type { ReactNode } from "react";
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

/** 面板内的空状态，不伪造数据。 */
export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-[120px] flex-1 flex-col items-center justify-center gap-1.5 px-6 py-8 text-center">
      <p className="text-[12.5px] font-medium text-desk-ink-2">{title}</p>
      {hint ? (
        <p className="max-w-[340px] text-[11.5px] leading-5 text-desk-muted">{hint}</p>
      ) : null}
      {action}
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
      <span className={`${base} border-desk-teal bg-desk-teal text-white`} aria-label="已验收">
        ✓
      </span>
    );
  }

  if (tone === "approval") {
    return (
      <span
        className={`${base} border-desk-amber bg-desk-amber-soft text-desk-amber`}
        aria-label="待批"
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

  return <span className={`${base} border-desk-line-2 bg-white`} aria-label="待办" />;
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

/** 分段筛选器。 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { readonly value: T; readonly label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex overflow-hidden rounded border border-desk-line bg-desk-surface-2"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={
            option.value === value
              ? "border-r border-desk-line bg-desk-ink px-2.5 py-1 text-[11px] text-white last:border-r-0"
              : "border-r border-desk-line px-2.5 py-1 text-[11px] text-desk-ink-2 last:border-r-0 hover:bg-white"
          }
        >
          {option.label}
        </button>
      ))}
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
    "inline-flex items-center gap-1.5 whitespace-nowrap rounded px-1.5 py-px text-[11px]";
  switch (tone) {
    case "running":
      return `${base} bg-desk-teal-soft text-desk-teal`;
    case "approval":
      return `${base} bg-desk-amber-soft text-desk-amber`;
    case "failed":
      return `${base} bg-desk-red-soft text-desk-red`;
    case "done":
      return `${base} bg-[#eef2f0] text-desk-muted`;
    default:
      return `${base} bg-desk-surface-2 text-desk-muted`;
  }
}

function dotClass(tone: OrderTone): string {
  const base = "size-1.5 rounded-full bg-current";
  return `${base}${tone === "running" ? " kn-pulse" : ""}`;
}
