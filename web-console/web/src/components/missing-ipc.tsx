import { Fish } from "lucide-react";
import { MISSING_TAURI_IPC_HINT } from "@/lib/ipc";

/**
 * 在普通浏览器里打开时显示的说明页。
 * 这里没有 Runtime 可连，所以只解释原因，不伪造任何交互。
 */
export function MissingIpc() {
  return (
    <main className="flex min-h-full items-center justify-center p-6">
      <section className="w-full max-w-xl rounded-xl border border-border bg-card p-8">
        <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
          <Fish className="size-4 text-primary" />
          <span className="font-mono">KOTANA</span>
          <span>值班台</span>
        </div>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">
          前端已加载，但这里没有 Tauri IPC
        </h1>
        <p className="mt-3 text-[14px] leading-6 text-muted-foreground">
          {MISSING_TAURI_IPC_HINT}
        </p>
        <pre className="mt-5 overflow-x-auto rounded-md border border-border bg-secondary/60 px-3 py-2 font-mono text-[13px]">
          pnpm console:dev
        </pre>
        <p className="mt-4 text-[14px] leading-6 text-muted-foreground">
          值班台由 Kotana 启动并负责取数，这里只展示任务、日志、采集与软件清单，
          不提供写入入口。
        </p>
      </section>
    </main>
  );
}
