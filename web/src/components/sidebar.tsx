import { MessageCircle, Plus, Settings2 } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { dayKey, formatDay, formatRelative, sessionTitle } from "@/lib/format";
import { useKotanaSnapshot } from "@/lib/store";
import { useStore } from "@/lib/store-context";
import { cn } from "@/lib/utils";
import type { Session } from "../../../src/domain/session.js";

/** 左侧会话栏。 */
export function Sidebar() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);

  const groups = useMemo(() => groupByDay(snapshot.sessions), [snapshot.sessions]);

  return (
    <>
      {snapshot.sidebarOpen ? (
        <button
          type="button"
          aria-label="关闭会话列表"
          className="fixed inset-0 z-30 bg-foreground/25 md:hidden"
          onClick={() => store.toggleSidebar()}
        />
      ) : null}

      <aside
        data-open={snapshot.sidebarOpen ? "true" : "false"}
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex w-[252px] shrink-0 flex-col border-r border-border bg-card",
          "transition-transform duration-200 md:static md:translate-x-0",
          snapshot.sidebarOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="border-b border-border px-4 pt-5 pb-4">
          <div className="flex items-center gap-2">
            <span className="grid size-8 place-items-center rounded-lg bg-primary/10 text-primary">
              <FishMark />
            </span>
            <div className="leading-tight">
              <div className="text-sm font-semibold">大肥鱼</div>
              <div className="text-[12px] text-muted-foreground">本地运行时</div>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="mt-4 w-full justify-start"
            onClick={() => void store.createSession()}
          >
            <Plus />
            新对话
          </Button>
          <button
            type="button"
            onClick={() => void store.openCompanionChat()}
            data-active={
              snapshot.companionSession?.id === snapshot.activeSessionId
                ? "true"
                : "false"
            }
            className={cn(
              "mt-2 flex w-full items-center gap-2 rounded-md px-3 py-2 text-left transition-colors",
              "hover:bg-secondary/70",
              "data-[active=true]:bg-accent data-[active=true]:text-accent-foreground",
            )}
          >
            <MessageCircle className="size-4 shrink-0 text-primary" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">聊天</span>
              <span className="block truncate font-mono text-[12px] text-muted-foreground">
                {snapshot.companionSession
                  ? `${snapshot.companionSession.messages.length} 条 · ${formatRelative(snapshot.companionSession.updatedAt)}`
                  : "长期保留的一对一聊天"}
              </span>
            </span>
          </button>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          <div className="px-2 py-3">
            {groups.length === 0 ? (
              <p className="px-3 py-6 text-[13px] leading-6 text-muted-foreground">
                还没有会话。发起一次对话，内容会写入本地
                <span className="font-mono"> sessions/</span> 目录。
              </p>
            ) : (
              groups.map(([key, sessions]) => (
                <section key={key} className="mt-3 first:mt-0">
                  <h2 className="px-3 pb-1 text-[12px] font-medium text-muted-foreground">
                    {formatDay(sessions[0]?.updatedAt ?? "")}
                  </h2>
                  <ul>
                    {sessions.map((session) => (
                      <li key={session.id}>
                        <button
                          type="button"
                          onClick={() => void store.selectSession(session.id)}
                          data-active={
                            session.id === snapshot.activeSessionId
                              ? "true"
                              : "false"
                          }
                          className={cn(
                            "flex w-full flex-col gap-0.5 rounded-md px-3 py-2 text-left transition-colors",
                            "hover:bg-secondary/70",
                            "data-[active=true]:bg-accent data-[active=true]:text-accent-foreground",
                          )}
                        >
                          <span className="truncate text-[13px] font-medium">
                            {sessionTitle(session)}
                          </span>
                          <span className="truncate font-mono text-[12px] text-muted-foreground">
                            {session.messages.length} 条 · {formatRelative(session.updatedAt)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))
            )}
          </div>
        </ScrollArea>

        <div className="border-t border-border p-2">
          <button
            type="button"
            onClick={() => store.openSettings("settings")}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] transition-colors hover:bg-secondary/70"
          >
            <Settings2 className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1">设置</span>
            <span className="font-mono text-[12px] text-muted-foreground">本机</span>
          </button>
        </div>
      </aside>
    </>
  );
}

/** 按最近更新时间分组，保持「今天 / 昨天 / 更早」的阅读顺序。 */
function groupByDay(sessions: readonly Session[]): Array<[string, Session[]]> {
  const groups = new Map<string, Session[]>();
  for (const session of sessions) {
    const key = dayKey(session.updatedAt);
    const bucket = groups.get(key);
    if (bucket) bucket.push(session);
    else groups.set(key, [session]);
  }
  return [...groups.entries()];
}

/** 品牌鱼形标，只用描边，不做插画主视觉。 */
function FishMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 12c3.2-4.2 6.6-6.3 10.2-6.3 3 0 5.6 1.4 7.8 4.2-2.2 2.8-4.8 4.2-7.8 4.2C9.6 14.1 6.2 12 3 12Z" />
      <path d="M17.6 9.9 21 7.6v8.8l-3.4-2.3" />
      <circle cx="8.4" cy="11" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
}
