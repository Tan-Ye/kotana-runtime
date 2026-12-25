import { Eye, Fish } from "lucide-react";
import { MISSING_TAURI_IPC_HINT } from "@/lib/ipc";

/**
 * 在普通浏览器里直接打开时显示的说明页。
 *
 * 默认不伪装已连接 Kotana 主程序；同时提供显式的「进入离线界面检视」入口，
 * 方便在不拉起主程序时独立检查界面布局、主题与交互。
 */
export function MissingIpc({
  onEnterStandalone,
}: {
  onEnterStandalone?: () => void;
}) {
  return (
    <main className="flex min-h-full items-center justify-center p-6">
      <section className="w-full max-w-xl rounded-2xl border border-border bg-card p-8 shadow-sm">
        <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
          <Fish className="size-4 text-primary" />
          <span className="font-mono font-semibold">KOTANA</span>
          <span>值班台</span>
        </div>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">
          页面打开了，但当前未连接 Tauri IPC
        </h1>
        <p className="mt-3 text-[14px] leading-6 text-muted-foreground">
          {MISSING_TAURI_IPC_HINT}
        </p>

        <div className="mt-5 space-y-2 rounded-xl border border-border bg-secondary/60 p-3.5 text-[12.5px]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">独立启动桌面窗口（带本地模拟宿主）</span>
            <code className="font-mono text-primary">pnpm console:standalone</code>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">浏览器秒开离线检视</span>
            <code className="font-mono text-primary">pnpm console:preview</code>
          </div>
        </div>

        {onEnterStandalone ? (
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onEnterStandalone}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-[13px] font-semibold text-primary-foreground transition hover:opacity-90"
            >
              <Eye className="size-4" aria-hidden="true" />
              进入离线界面检视（模拟数据）
            </button>
            <span className="text-[12px] text-muted-foreground">
              仅用于独立验收界面，不读写 Kotana 主程序真实数据
            </span>
          </div>
        ) : null}
      </section>
    </main>
  );
}
