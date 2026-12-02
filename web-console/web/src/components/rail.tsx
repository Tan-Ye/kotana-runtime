import type { ViewName } from "@/lib/views";

/** 计数展示；undefined 时显示 “—”。 */
export type RailCounts = Record<ViewName, number | null>;

const NAV: readonly {
  readonly view: ViewName;
  readonly glyph: string;
  readonly label: string;
}[] = [
  { view: "overview", glyph: "◫", label: "总览" },
  { view: "orders", glyph: "☰", label: "工单" },
  { view: "memory", glyph: "◈", label: "记忆" },
  { view: "logs", glyph: "≡", label: "运行日志" },
  { view: "collector", glyph: "◔", label: "采集" },
  { view: "software", glyph: "▤", label: "软件" },
  { view: "settings", glyph: "⚙", label: "设置" },
];

/** 左侧值房导航：工作台、通道与只读说明。 */
export function Rail({
  view,
  counts,
  onChange,
}: {
  view: ViewName;
  counts: RailCounts;
  onChange: (view: ViewName) => void;
}) {
  return (
    <aside className="flex min-h-0 flex-col border-r border-desk-line bg-desk-surface-2 px-2.5 pb-3.5 pt-4 max-[760px]:flex-row max-[760px]:items-center max-[760px]:gap-2 max-[760px]:overflow-x-auto max-[760px]:border-r-0 max-[760px]:border-b max-[760px]:px-2.5 max-[760px]:py-2">
      <div className="flex items-center justify-between gap-2 px-[9px] pb-3 max-[760px]:hidden">
        <b className="text-[12.5px] font-semibold tracking-[.02em]">值房</b>
        <span className="rounded-[3px] border border-desk-teal-soft bg-desk-teal-soft px-1.5 py-px text-[11px] text-desk-teal">
          本地
        </span>
      </div>

      <div className="px-2.5 pb-1.5 pt-2 text-[11px] tracking-[.16em] text-[#8b9792] max-[760px]:hidden">
        工作台
      </div>

      <nav
        aria-label="主导航"
        className="flex flex-col gap-px max-[760px]:flex-row max-[760px]:gap-0.5"
      >
        {NAV.map((item) => {
          const active = item.view === view;
          const count = counts[item.view];

          return (
            <button
              key={item.view}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => onChange(item.view)}
              className={
                active
                  ? "flex h-[33px] w-full items-center gap-2.5 rounded-[5px] bg-desk-teal-soft px-2.5 text-left text-[12px] font-semibold text-desk-teal max-[760px]:h-[30px] max-[760px]:w-auto max-[760px]:flex-none max-[760px]:px-2.5 max-[760px]:text-[11px]"
                  : "flex h-[33px] w-full items-center gap-2.5 rounded-[5px] px-2.5 text-left text-[12px] text-desk-ink-2 transition-colors hover:bg-[#eef3f0] hover:text-desk-ink max-[760px]:h-[30px] max-[760px]:w-auto max-[760px]:flex-none max-[760px]:px-2.5 max-[760px]:text-[11px]"
              }
            >
              <span
                aria-hidden="true"
                className="w-[15px] text-center font-mono text-[11px] opacity-80 max-[760px]:hidden"
              >
                {item.glyph}
              </span>
              <span className="whitespace-nowrap">{item.label}</span>
              {count !== null ? (
                <span
                  className={
                    active
                      ? "ml-auto font-mono text-[11px] text-desk-teal max-[760px]:hidden"
                      : "ml-auto font-mono text-[11px] text-[#8b9792] max-[760px]:hidden"
                  }
                >
                  {count.toLocaleString("zh-CN")}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="mx-[9px] my-3 h-px bg-desk-line max-[760px]:hidden" />
      <div className="px-2.5 pb-1.5 pt-2 text-[11px] tracking-[.16em] text-[#8b9792] max-[760px]:hidden">
        通道
      </div>
      <div className="flex items-center gap-2 px-2.5 py-[3px] text-[11px] text-desk-ink-2 max-[760px]:hidden">
        <i aria-hidden="true" className="size-[5px] rounded-full bg-desk-line-2" />
        QQ 通道 · 设置中心绑定
      </div>
      <div className="flex items-center gap-2 px-2.5 py-[3px] text-[11px] text-desk-ink-2 max-[760px]:hidden">
        <i aria-hidden="true" className="size-[5px] rounded-full bg-desk-teal" />
        Web 对话 · 备用
      </div>

      <div className="mt-auto border-t border-desk-line px-[9px] pt-3 max-[760px]:hidden">
        <p className="text-[11px] leading-4 tracking-[.06em] text-[#8b9792]">
          Kotana 0.1 · 本地值房
          <br />
          数据只读 · 设置中心可写
        </p>
      </div>
    </aside>
  );
}
