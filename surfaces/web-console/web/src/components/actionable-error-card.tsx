import type { ActionableError, ErrorAction } from "@/lib/types";
import { errorActionLabel } from "@/lib/actions";

/** 可操作错误卡片：原因、下一步与直达动作。 */
export function ActionableErrorCard({
  error,
  onAction,
  busy = false,
}: {
  error: ActionableError;
  onAction: (action: ErrorAction) => void;
  busy?: boolean;
}) {
  return (
    <div className="rounded-xl border border-desk-red/40 bg-desk-red-soft/60 px-3.5 py-2.5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-[12px] font-semibold text-desk-red">{error.title}</span>
        <code className="rounded bg-desk-surface/80 px-1.5 py-px font-mono text-[10.5px] text-desk-muted">
          {error.code}
        </code>
        <span className="text-[11px] text-desk-muted">
          {error.retryable ? "可以重试" : "不能自动重试"}
        </span>
      </div>
      <p className="mt-1 text-[12px] leading-[1.7] text-desk-ink-2">{error.message}</p>
      {error.detail ? (
        <p className="mt-1 break-words font-mono text-[11px] leading-[1.6] text-desk-muted">
          {error.detail}
        </p>
      ) : null}
      {error.actions.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {error.actions.map((action, index) => (
            <button
              key={`${action.kind}-${index}`}
              type="button"
              disabled={busy && isAsyncAction(action)}
              onClick={() => onAction(action)}
              className="rounded-lg border border-desk-line-2 bg-desk-surface px-2.5 py-1 text-[11.5px] text-desk-ink-2 transition-colors hover:border-desk-teal hover:text-desk-teal disabled:cursor-not-allowed disabled:opacity-50"
            >
              {errorActionLabel(action)}
            </button>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-[11.5px] text-desk-muted">
          没有可直接执行的下一步；先按上面的原因处理，再重新派活。
        </p>
      )}
    </div>
  );
}

function isAsyncAction(action: ErrorAction): boolean {
  return action.kind === "retry-dispatch" || action.kind === "cancel-dispatch";
}
