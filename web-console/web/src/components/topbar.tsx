import { useEffect, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import type { ProviderConfigView } from "../lib/types";
import { WhaleAvatar } from "./whale-avatar";

/** 顶部命令条：品牌、备用对话入口与 Runtime 状态。 */
export function Topbar({
  provider,
  refreshing,
  onRefresh,
  onOpenChat,
}: {
  provider: ProviderConfigView | null;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenChat: () => void;
}) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const online = provider !== null;

  return (
    <header className="flex h-14 flex-none items-center gap-5 border-b border-desk-line bg-white/90 px-5 backdrop-blur max-[760px]:h-auto max-[760px]:flex-wrap max-[760px]:gap-2 max-[760px]:py-2">
      <div className="flex flex-none items-center gap-2.5">
        <WhaleAvatar className="h-[26px] w-[30px]" />
        <b className="text-[14px] font-semibold tracking-[.01em]">KOTANA</b>
        <span className="text-[11px] tracking-[.1em] text-desk-muted max-[760px]:hidden">
          大肥鱼
        </span>
      </div>

      <button
        type="button"
        onClick={onOpenChat}
        className="flex h-[34px] w-[380px] max-w-[380px] items-center gap-2 rounded-[7px] border border-desk-line bg-desk-surface-2 px-2.5 text-left text-[12px] text-desk-muted transition-colors hover:border-desk-line-2 hover:bg-white max-[760px]:order-3 max-[760px]:w-full"
      >
        <Search className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
        <span className="truncate">问大肥鱼…</span>
        <span className="rounded-[3px] border border-desk-amber-soft bg-desk-amber-soft px-1.5 py-px text-[11px] tracking-[.06em] text-desk-amber">
          备用
        </span>
        <kbd className="ml-auto rounded border border-desk-line bg-white px-1.5 py-px font-mono text-[11px]">
          Ctrl K
        </kbd>
      </button>

      <div className="ml-auto flex items-center gap-3.5 text-[11px] text-desk-muted">
        <span
          className={
            online
              ? "flex items-center gap-1.5 whitespace-nowrap font-semibold text-desk-teal"
              : "flex items-center gap-1.5 whitespace-nowrap font-semibold text-desk-red"
          }
        >
          <i
            aria-hidden="true"
            className={
              online
                ? "size-1.5 rounded-full bg-desk-teal shadow-[0_0_0_3px_var(--desk-teal-soft)]"
                : "size-1.5 rounded-full bg-desk-red"
            }
          />
          {online ? "Runtime 在线" : "Runtime 未连接"}
        </span>
        <span className="whitespace-nowrap font-mono text-desk-ink-2 max-[760px]:hidden">
          {provider ? `${provider.provider} · ${provider.model ?? "未配置模型"}` : "Provider 未配置"}
        </span>
        <time className="whitespace-nowrap font-mono text-[11px] text-desk-ink-2">
          {now.toLocaleTimeString("zh-CN", { hour12: false })}
        </time>
        <button
          type="button"
          onClick={onRefresh}
          aria-label="重新读取全部数据"
          title="重新读取全部数据"
          className="grid size-7 flex-none place-items-center rounded border border-desk-line text-desk-muted transition-colors hover:bg-desk-surface-2 hover:text-desk-ink"
        >
          <RefreshCw className={refreshing ? "size-3.5 animate-spin" : "size-3.5"} />
        </button>
      </div>
    </header>
  );
}
