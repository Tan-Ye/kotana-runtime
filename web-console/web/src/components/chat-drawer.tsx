import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import type { Session } from "../lib/types";
import { formatTime } from "@/lib/format";
import { WhaleAvatar } from "./whale-avatar";

/** 对话抽屉：只展示历史会话，发送仍走 QQ 或 CLI。 */
export function ChatDrawer({
  open,
  sessions,
  onClose,
}: {
  open: boolean;
  sessions: readonly Session[];
  onClose: () => void;
}) {
  const sorted = useMemo(
    () =>
      [...sessions].sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    [sessions],
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const messageRef = useRef<HTMLDivElement | null>(null);

  const active =
    sorted.find((session) => session.id === selectedId) ?? sorted[0] ?? null;
  const messages = active
    ? active.messages.filter(
        (message) => message.role === "user" || message.role === "assistant",
      )
    : [];

  useEffect(() => {
    if (!open) return;
    const node = messageRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [open, active?.id, messages.length]);

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className={
          open
            ? "fixed inset-0 z-20 bg-[rgba(21,26,24,.26)] opacity-100 transition-opacity"
            : "pointer-events-none fixed inset-0 z-20 bg-[rgba(21,26,24,.26)] opacity-0 transition-opacity"
        }
      />
      <aside
        aria-label="对话备用通道"
        aria-hidden={!open}
        className={
          open
            ? "fixed inset-y-0 right-0 z-30 flex w-[min(408px,100vw)] translate-x-0 flex-col border-l border-desk-line-2 bg-desk-surface shadow-[-24px_0_60px_rgba(21,26,24,.14)] transition-transform duration-300"
            : "fixed inset-y-0 right-0 z-30 flex w-[min(408px,100vw)] translate-x-full flex-col border-l border-desk-line-2 bg-desk-surface shadow-[-24px_0_60px_rgba(21,26,24,.14)] transition-transform duration-300"
        }
      >
        <header className="flex h-[58px] flex-none items-center gap-2.5 border-b border-desk-line px-[18px]">
          <h2 className="text-[15px] font-semibold">对话</h2>
          <span className="rounded-[3px] bg-desk-amber-soft px-1.5 py-px text-[11px] text-desk-amber">
            备用
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭对话"
            className="ml-auto grid size-7 place-items-center rounded-[5px] border border-desk-line text-[15px] text-desk-muted hover:bg-desk-surface-2 hover:text-desk-ink"
          >
            <X className="size-4" />
          </button>
        </header>

        <p className="mx-[18px] mt-2.5 border-l-2 border-desk-amber bg-desk-amber-soft px-2.5 py-1.5 text-[11px] leading-[1.55] text-desk-amber">
          主通道是 QQ。值班台只读：这里只展示历史会话，发送请走 QQ 或 CLI。
        </p>

        {sorted.length > 0 ? (
          <div className="mt-3 px-[18px]">
            <label className="mb-1 block text-[11px] tracking-[.12em] text-[#8b9792]" htmlFor="chat-session">
              历史会话
            </label>
            <select
              id="chat-session"
              value={active?.id ?? ""}
              onChange={(event) => setSelectedId(event.target.value)}
              className="w-full rounded border border-desk-line bg-white px-2 py-1.5 text-[11.5px] text-desk-ink-2"
            >
              {sorted.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.title ?? `会话 ${session.id.slice(0, 8)}`} · {formatTime(session.createdAt)}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div
          ref={messageRef}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-[18px] pb-4 pt-3.5"
        >
          {sorted.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center">
              <WhaleAvatar className="size-12 opacity-70" />
              <p className="text-[12px] text-desk-muted">还没有会话记录。</p>
              <p className="max-w-[260px] text-[11px] leading-5 text-[#9aa5a0]">
                在 CLI 里聊一句，或在 QQ 里发条消息，历史会话会出现在这里。
              </p>
            </div>
          ) : messages.length === 0 ? (
            <p className="text-[11.5px] text-desk-muted">这个会话还没有用户或助手消息。</p>
          ) : (
            messages.map((message) => {
              const mine = message.role === "user";
              return (
                <div
                  key={message.id}
                  className={
                    mine
                      ? "flex max-w-[88%] flex-row-reverse items-start gap-2 self-end"
                      : "flex max-w-[88%] items-start gap-2"
                  }
                >
                  <span
                    className={
                      mine
                        ? "grid size-[22px] flex-none place-items-center rounded-full bg-[#e8eeeb] text-[9px] font-semibold text-desk-ink-2"
                        : "grid size-[22px] flex-none place-items-center overflow-hidden rounded-full bg-desk-teal-soft"
                    }
                  >
                    {mine ? "你" : <WhaleAvatar className="h-4 w-[18px]" />}
                  </span>
                  <div className="min-w-0">
                    <div
                      className={
                        mine
                          ? "mb-0.5 flex items-baseline justify-end gap-1.5 text-[11px] text-[#8b9792]"
                          : "mb-0.5 flex items-baseline gap-1.5 text-[11px] text-[#8b9792]"
                      }
                    >
                      <b className="text-[11px] font-semibold text-desk-ink-2">
                        {mine ? "你" : "大肥鱼"}
                      </b>
                      <span>{formatTime(message.createdAt)}</span>
                    </div>
                    <div
                      className={
                        mine
                          ? "whitespace-pre-wrap rounded-lg border border-desk-teal bg-desk-teal px-2.5 py-2 text-[11.5px] leading-[1.65] text-[#f4faf8]"
                          : "whitespace-pre-wrap rounded-lg border border-desk-line bg-desk-surface-2 px-2.5 py-2 text-[11.5px] leading-[1.65] text-desk-ink-2"
                      }
                    >
                      {message.content}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex-none border-t border-desk-line bg-desk-surface-2 px-[18px] pb-3.5 pt-2.5">
          <textarea
            aria-label="对话输入（只读）"
            disabled
            placeholder="值班台只读 · 发送请走 QQ 或 CLI"
            className="min-h-[54px] w-full resize-none rounded-[7px] border border-desk-line bg-white px-2.5 py-2 text-[11.5px] leading-[1.6] text-desk-ink placeholder:text-[#9aa5a0] disabled:cursor-not-allowed"
          />
          <div className="mt-1.5 flex items-center justify-between gap-2.5">
            <span className="text-[11px] text-[#8b9792]">Ctrl K 打开 · Esc 关闭 · 桌面端只读</span>
            <span className="cursor-not-allowed rounded-[5px] border border-desk-line px-3 py-1 text-[11px] font-semibold text-[#9aa5a0]">
              发送
            </span>
          </div>
        </div>
      </aside>
    </>
  );
}
