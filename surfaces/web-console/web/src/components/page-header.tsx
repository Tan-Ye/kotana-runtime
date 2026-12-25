import type { ReactNode } from "react";

/**
 * 统一页面头。
 *
 * 第一屏先回答「现在是什么状态、下一步做什么」：
 * 分组小字 → 标题 → 一句话现状 → 状态标签 → 主操作；
 * 统计、扫描时间等次要信息放到 meta 行，不占第一眼的位置。
 */
export function PageHeader({
  group,
  title,
  summary,
  status,
  actions,
  meta,
}: {
  /** 一级导航分组，例如「日常工作」「系统」。 */
  group?: string;
  title: string;
  /** 一句话现状：告诉用户现在怎么样。 */
  summary?: ReactNode;
  /** 状态标签行；统一使用 StatusChip。 */
  status?: ReactNode;
  /** 主操作；窄窗口自动换行。 */
  actions?: ReactNode;
  /** 次要信息：统计、扫描时间、数据目录等。 */
  meta?: ReactNode;
}) {
  return (
    <header className="mb-4 flex flex-col gap-2">
      <div className="min-w-0">
        {group ? (
          <p className="text-[11px] font-medium tracking-[.16em] text-desk-muted">{group}</p>
        ) : null}
        <h1 className="mt-0.5 text-[22px] font-semibold leading-[1.25] tracking-[-.02em] text-desk-ink max-[760px]:text-[19px]">
          {title}
        </h1>
        {summary ? (
          <p className="mt-1 max-w-[72ch] text-[12px] leading-5 text-desk-muted">
            {summary}
          </p>
        ) : null}
      </div>

      {status ? <div className="flex flex-wrap items-center gap-1.5">{status}</div> : null}

      {actions ? (
        <div className="flex flex-wrap items-center gap-2 max-[760px]:w-full">{actions}</div>
      ) : null}

      {meta ? (
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 font-mono text-[11px] leading-[1.7] text-desk-muted">
          {meta}
        </div>
      ) : null}
    </header>
  );
}

/** 页头里的次要信息分隔符。 */
export function MetaDot() {
  return <span aria-hidden="true" className="text-desk-line-2">·</span>;
}
