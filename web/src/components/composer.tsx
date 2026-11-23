import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useKotanaSnapshot } from "@/lib/store";
import { useStore } from "@/lib/store-context";

/** 底部输入区。 */
export function Composer() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const [value, setValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const busy = snapshot.phase !== "idle";

  // 输入时自动增高，最高 200px。
  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [value]);

  const submit = () => {
    const text = value.trim();
    if (!text || busy) return;
    setValue("");
    void store.send(text);
  };

  return (
    <div className="border-t border-border bg-background px-4 pt-3 pb-4">
      <div className="mx-auto w-full max-w-3xl">
        <div className="rounded-xl border border-border bg-card shadow-sm transition-colors focus-within:border-primary/45">
          <Textarea
            ref={textareaRef}
            rows={1}
            value={value}
            placeholder="说点什么，回车发送"
            className="min-h-[54px] resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <div className="flex items-center justify-between gap-3 border-t border-border/70 px-3 py-2">
            <p className="text-[12px] text-muted-foreground">
              Enter 发送 · Shift+Enter 换行 · 内容会写入本地会话文件
            </p>
            {busy ? (
              <Button size="sm" variant="outline" onClick={() => store.cancel()}>
                停止
              </Button>
            ) : (
              <Button size="sm" onClick={submit} disabled={value.trim().length === 0}>
                发送
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
