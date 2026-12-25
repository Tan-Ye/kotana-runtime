import type { SoftwareScanItem, SoftwareScanResult } from "../lib/types";
import { EmptyState, StateView, StatusChip } from "@/components/desk-ui";
import { PageHeader } from "@/components/page-header";
import { formatTime } from "@/lib/format";
import { callableItems, isCallable, softwareMethod } from "@/lib/software";

/** 软件视图：可调用与不可调用的完整清单。 */
export function SoftwareView({
  software,
  scanning,
  onScan,
}: {
  software: SoftwareScanResult | null;
  scanning: boolean;
  onScan: () => void;
}) {
  const callable = software ? callableItems(software) : [];
  const uncallable = software
    ? software.items.filter((item) => !callable.includes(item))
    : [];

  return (
    <section className="flex min-h-full flex-col">
      <PageHeader
        group="运行"
        title="软件"
        summary="本机可调用的软件与调用方式；不可调用的只给替代方案，不自动安装。"
        status={
          <>
            <StatusChip tone={callable.length > 0 ? "ok" : "neutral"}>
              可调用 {software ? callable.length : "—"}
            </StatusChip>
            <StatusChip tone="neutral">
              不可调用 {software ? uncallable.length : "—"}
            </StatusChip>
            {software ? (
              <StatusChip tone="neutral">扫描 {formatTime(software.scannedAt)}</StatusChip>
            ) : (
              <StatusChip tone={scanning ? "live" : "warn"}>
                {scanning ? "正在扫描" : "未扫描"}
              </StatusChip>
            )}
          </>
        }
        actions={
          <button
            type="button"
            onClick={onScan}
            disabled={scanning}
            className="rounded border border-desk-teal px-2.5 py-1 text-[11px] font-semibold text-desk-teal transition-colors hover:bg-desk-teal hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {scanning ? "扫描中…" : "重新扫描"}
          </button>
        }
        meta={
          software ? (
            <>
              <span>{software.items.length} 个条目</span>
              {software.drives && software.drives.length > 0 ? (
                <span>盘符 {software.drives.join(", ")}</span>
              ) : null}
              <span>扫描只读，不修改系统</span>
            </>
          ) : (
            <span>扫描只读 PATH、注册表与已知安装目录</span>
          )
        }
      />

      {!software ? (
        <div className="flex flex-1 items-center justify-center rounded-[10px] border border-desk-line bg-desk-surface shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)]">
          {scanning ? (
            <StateView
              kind="loading"
              title="正在扫描本机软件…"
              hint="扫描只读取 PATH、注册表与已知安装目录，不安装也不修改任何软件。"
            />
          ) : (
            <EmptyState
              title="还没有软件扫描结果"
              hint="扫描只读取 PATH、注册表与已知安装目录，不安装也不修改任何软件；点「扫描本机软件」开始。"
              action={
                <button
                  type="button"
                  onClick={onScan}
                  className="rounded border border-desk-teal px-2.5 py-1 text-[11px] font-semibold text-desk-teal transition-colors hover:bg-desk-teal hover:text-white"
                >
                  扫描本机软件
                </button>
              }
            />
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-[10px] border border-desk-line bg-desk-surface shadow-[0_1px_2px_rgba(21,26,24,.04),0_14px_34px_rgba(21,26,24,.06)]">
          <GroupTitle label="可调用" count={callable.length} />
          {callable.length === 0 ? (
            <EmptyState
              title="没有检测到可调用的软件"
              hint="确认 PATH 里有需要的命令；下方的不可调用条目里也列了替代方案。"
            />
          ) : (
            <SoftwareTable items={callable} mode="callable" />
          )}

          <GroupTitle label="不可调用" count={uncallable.length} />
          {uncallable.length === 0 ? (
            <p className="border-b border-desk-line px-3.5 py-4 text-[11.5px] text-desk-muted">
              没有检测到不可调用的软件。
            </p>
          ) : (
            <SoftwareTable items={uncallable} mode="uncallable" />
          )}
        </div>
      )}
    </section>
  );
}

/** 分组标题。 */
function GroupTitle({ label, count }: { label: string; count: number }) {
  return (
    <div className="flex items-center gap-1.5 border-b border-desk-line bg-desk-surface-3 px-3.5 pb-1.5 pt-2.5 text-[11px] tracking-[.08em] text-[#6b7280]">
      {label}
      <span className="font-mono text-[11px] text-[#6b7280]">{count}</span>
    </div>
  );
}

/** 软件表格。 */
function SoftwareTable({
  items,
  mode,
}: {
  items: readonly SoftwareScanItem[];
  mode: "callable" | "uncallable";
}) {
  const lastColumn = mode === "callable" ? "调用方式" : "替代方案";

  return (
    <table className="w-full border-collapse text-[11.5px]">
      <thead>
        <tr>
          {["名称", "类型", "版本", "能做什么", lastColumn, "状态"].map((title) => (
            <th
              key={title}
              className={`whitespace-nowrap border-b border-desk-line bg-desk-surface-3 px-3 py-2 text-left text-[11px] font-medium tracking-[.1em] text-[#6b7280] ${
                title === "能做什么" ? "max-[760px]:hidden" : ""
              }`}
            >
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {items.map((item) => {
          const state = softwareState(item);
          return (
            <tr key={item.id} className="hover:bg-[#f7f9fe]">
              <td className="border-b border-desk-line px-3 py-2">
                <b className="font-semibold">{item.name}</b>
                {item.publisher ? (
                  <span className="mt-0.5 block max-w-[220px] truncate text-[11px] text-desk-muted">
                    {item.publisher}
                  </span>
                ) : null}
              </td>
              <td className="whitespace-nowrap border-b border-desk-line px-3 py-2">
                {kindLabel(item.kind)}
              </td>
              <td className="whitespace-nowrap border-b border-desk-line px-3 py-2 font-mono text-[11px] text-desk-muted">
                {item.version ?? "—"}
              </td>
              <td className="border-b border-desk-line px-3 py-2 text-desk-ink-2 max-[760px]:hidden">
                <span className="block max-w-[360px]">
                  {item.capabilities.length > 0
                    ? item.capabilities.join("；")
                    : "未收录"}
                </span>
              </td>
              <td className="border-b border-desk-line px-3 py-2">
                <span className="block max-w-[280px] truncate font-mono text-[11px] text-desk-muted">
                  {mode === "callable"
                    ? softwareMethod(item)
                    : item.alternatives.join("；") || "未收录"}
                </span>
              </td>
              <td className="whitespace-nowrap border-b border-desk-line px-3 py-2">
                <span
                  className={
                    state.tone === "ok"
                      ? "inline-flex items-center gap-1.5 text-desk-teal"
                      : state.tone === "failed"
                        ? "inline-flex items-center gap-1.5 text-desk-red"
                        : "inline-flex items-center gap-1.5 text-[#6b7280]"
                  }
                >
                  <i
                    aria-hidden="true"
                    className={
                      state.tone === "ok"
                        ? "size-1.5 rounded-full bg-desk-teal"
                        : state.tone === "failed"
                          ? "size-1.5 rounded-full bg-desk-red"
                          : "size-1.5 rounded-full bg-desk-line-2"
                    }
                  />
                  {state.label}
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** 状态判定：可调用 / 连接失败 / 不可调用。 */
function softwareState(item: SoftwareScanItem): {
  readonly label: string;
  readonly tone: "ok" | "failed" | "off";
} {
  if (isCallable(item)) return { label: "可调用", tone: "ok" };
  if (item.connection?.status === "failed") {
    return { label: "连接失败", tone: "failed" };
  }
  return { label: "不可调用", tone: "off" };
}

function kindLabel(kind: SoftwareScanItem["kind"]): string {
  if (kind === "cli") return "CLI";
  if (kind === "app") return "GUI";
  return "程序";
}
