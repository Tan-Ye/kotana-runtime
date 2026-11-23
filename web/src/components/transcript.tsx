import { memo, useEffect, useRef } from "react";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Markdown } from "@/components/markdown";
import { PersonaAvatar } from "@/components/persona-avatar";
import { formatClock, roleLabel } from "@/lib/format";
import { resolvePersona } from "@/lib/persona";
import { useKotanaSnapshot } from "@/lib/store";
import { useStore } from "@/lib/store-context";
import { cn } from "@/lib/utils";
import type { Message } from "../../../src/domain/message.js";

/** 主对话区。 */
export function Transcript() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messages = snapshot.session?.messages ?? [];
  const streaming = snapshot.streamText.length > 0 || snapshot.streamTools.length > 0;
  const busy = snapshot.phase !== "idle";

  // 有新内容时贴到底部；用户往回翻时不强制拉回来。
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, snapshot.streamText, snapshot.streamTools.length]);

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto w-full max-w-3xl px-4 py-6">
        {messages.length === 0 && !busy ? (
          <EmptyState />
        ) : (
          <div className="flex flex-col gap-3">
            {messages.map((message) => (
              <MessageRow key={message.id} message={message} />
            ))}
          </div>
        )}

        {streaming ? (
          <div className="mt-3 rounded-xl border border-border bg-card px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-medium text-primary">大肥鱼正在回复</span>
              {snapshot.streamTools.map((tool) => (
                <Badge key={tool.callId} tone={tool.status === "error" ? "danger" : "neutral"}>
                  <span className="font-mono text-[12px]">{tool.toolName}</span>
                  <span>{tool.status === "running" ? "执行中" : tool.status === "ok" ? "完成" : "失败"}</span>
                </Badge>
              ))}
            </div>
            {snapshot.streamText ? (
              <div className="mt-2">
                <Markdown content={snapshot.streamText} />
                <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-primary align-middle" />
              </div>
            ) : (
              <p className="mt-2 text-[13px] text-muted-foreground">正在准备回答…</p>
            )}
          </div>
        ) : null}

        <div ref={bottomRef} />
      </div>
    </ScrollArea>
  );
}

/** 单条消息；只有内容变化时才重渲染。 */
const MessageRow = memo(function MessageRow({ message }: { message: Message }) {
  const isUser = message.role === "user";
  const isTool = message.role === "tool";
  return (
    <article
      className={cn(
        "rounded-xl px-4 py-3",
        isUser && "border border-border bg-card",
        !isUser && !isTool && "bg-transparent",
        isTool && "border border-dashed border-border/80 bg-secondary/40",
      )}
    >
      <header className="flex items-center gap-2 text-[12px] text-muted-foreground">
        <span className={cn("font-medium", isUser ? "text-foreground/70" : "text-primary")}>
          {roleLabel(message.role)}
        </span>
        <span className="font-mono">{formatClock(message.createdAt)}</span>
      </header>
      {message.content ? (
        isUser ? (
          // 用户输入按原样显示，避免把自己的换行和星号解释成格式。
          <p className="mt-1.5 whitespace-pre-wrap break-words text-[14px] leading-6">
            {message.content}
          </p>
        ) : isTool ? (
          <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[12.5px] leading-5 text-muted-foreground">
            {message.content}
          </pre>
        ) : (
          <Markdown className="mt-1.5" content={message.content} />
        )
      ) : null}
      {message.toolCalls?.length ? (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {message.toolCalls.map((call) => (
            <li key={call.id}>
              <Badge tone="neutral">
                <span className="font-mono text-[12px]">{call.name}</span>
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
});

/** 空会话的引导。 */
function EmptyState() {
  const snapshot = useKotanaSnapshot(useStore());
  const persona = resolvePersona(snapshot.provider?.provider);

  return (
    <div className="rounded-xl border border-border bg-card/60 px-6 py-10">
      <div className="flex items-start gap-4">
        <PersonaAvatar persona={persona} className="size-16 shrink-0" />
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">今天想做点什么</h2>
          <p className="mt-2 max-w-md text-[14px] leading-6 text-muted-foreground">
            对话会写进本地会话文件，记忆保存在你自己的数据目录里。模型只是其中一环，随时可以换。
          </p>
        </div>
      </div>
      <ul className="mt-5 grid gap-2 text-[13px] text-muted-foreground">
        <li>把最近在忙的事说一遍，让它先记住。</li>
        <li>让它把一件工作拆成任务，之后随时暂停和继续。</li>
        <li>问它「上次那个改到哪了」，它会先翻本地记忆。</li>
      </ul>
    </div>
  );
}
