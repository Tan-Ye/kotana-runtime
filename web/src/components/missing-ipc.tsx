import { Fish } from "lucide-react";
import { MISSING_TAURI_IPC_HINT } from "@/lib/ipc";

/**
 * 在普通浏览器里打开时显示的说明页。
 * 这里没有 Runtime 可连，所以只解释原因，不伪造任何交互。
 */
export function MissingIpc() {
  return (
    <main className="flex min-h-full items-center justify-center p-6">
      <section className="w-full max-w-xl rounded-xl border border-border bg-card p-8 shadow-sm">
        <div className="flex items-center gap-2 text-[12px] tracking-wide text-muted-foreground">
          <Fish className="size-4 text-primary" />
          <span className="font-mono">KOTANA</span>
          <span>本地运行时</span>
        </div>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">
          前端已加载，但这里没有 Tauri IPC
        </h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          {MISSING_TAURI_IPC_HINT}
        </p>
        <pre className="mt-5 overflow-x-auto rounded-md border border-border bg-secondary/60 px-3 py-2 font-mono text-[13px]">
          pnpm tauri:dev
        </pre>
        <p className="mt-4 text-sm leading-6 text-muted-foreground">
          桌面壳会启动一个独立的 Node 进程，聊天、记忆、任务都从这里读写本地文件。
        </p>
      </section>
    </main>
  );
}
