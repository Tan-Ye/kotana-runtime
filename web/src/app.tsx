import { Menu, Moon, Sun } from "lucide-react";
import { useEffect } from "react";
import { ApprovalTray } from "@/components/approval";
import { Composer } from "@/components/composer";
import { SettingsDialog } from "@/components/settings";
import { Sidebar } from "@/components/sidebar";
import { Transcript } from "@/components/transcript";
import { Button } from "@/components/ui/button";
import { formatClock, sessionTitle } from "@/lib/format";
import { isCompanionSession } from "../../src/domain/session.js";
import { useKotanaSnapshot } from "@/lib/store";
import { useStore } from "@/lib/store-context";

/** 桌面界面组合根。 */
export function App() {
  const store = useStore();

  // 首次挂载时拉取本地 Runtime 的现状。
  useEffect(() => {
    void store.init();
  }, [store]);

  return (
    <div className="flex h-full min-h-0 bg-background text-foreground">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header />
        <Banners />
        <Transcript />
        <ApprovalTray />
        <Composer />
      </div>
      <SettingsDialog />
    </div>
  );
}

/** 顶部信息与全局开关。 */
function Header() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const session = snapshot.session;

  return (
    <header className="flex items-center gap-3 border-b border-border px-4 py-3">
      <Button
        variant="ghost"
        size="icon-sm"
        className="md:hidden"
        aria-label="打开会话列表"
        onClick={() => store.toggleSidebar()}
      >
        <Menu />
      </Button>

      <div className="min-w-0 flex-1">
        <h1 className="truncate text-sm font-semibold">
          {session ? sessionTitle(session) : "新对话"}
        </h1>
        <p className="truncate text-[12px] text-muted-foreground">
          {session
            ? isCompanionSession(session)
              ? `${session.messages.length} 条消息 · 与 Kotana 的一对一聊天`
              : `${session.messages.length} 条消息 · 更新于 ${formatClock(session.updatedAt)}`
            : "发一句话就会创建本地会话"}
        </p>
      </div>

      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="切换深浅色"
        onClick={() => store.toggleTheme()}
      >
        {snapshot.theme === "dark" ? <Sun /> : <Moon />}
      </Button>

    </header>
  );
}

/** 顶部状态条：连接进度、错误和操作回执。 */
function Banners() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  if (snapshot.ready && !snapshot.error && !snapshot.notice) return null;

  return (
    <div className="border-b border-border">
      {!snapshot.ready ? (
        <div className="bg-secondary/50 px-4 py-2 text-[13px] text-muted-foreground">
          正在连接本地运行时…
        </div>
      ) : null}
      {snapshot.error ? (
        <div className="flex items-start justify-between gap-3 bg-destructive/10 px-4 py-2 text-[13px] text-destructive">
          <p className="min-w-0 break-words">
            <span className="font-medium">出错了 </span>
            {snapshot.error}
          </p>
          <button
            type="button"
            className="shrink-0 text-[12px] underline underline-offset-2"
            onClick={() => store.clearError()}
          >
            知道了
          </button>
        </div>
      ) : null}
      {snapshot.notice ? (
        <div className="flex items-start justify-between gap-3 bg-accent px-4 py-2 text-[13px] text-accent-foreground">
          <p className="min-w-0">{snapshot.notice}</p>
          <button
            type="button"
            className="shrink-0 text-[12px] underline underline-offset-2"
            onClick={() => store.clearNotice()}
          >
            好
          </button>
        </div>
      ) : null}
    </div>
  );
}
