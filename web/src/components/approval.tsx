import { Button } from "@/components/ui/button";
import { describeCommand } from "@/lib/command";
import { formatClock } from "@/lib/format";
import { useKotanaSnapshot } from "@/lib/store";
import { useStore } from "@/lib/store-context";

/** 待审批命令的托盘：模型只能提提案，执行必须过这一道。 */
export function ApprovalTray() {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  if (snapshot.approvals.length === 0) return null;

  return (
    <div className="border-t border-border bg-accent/45 px-4 py-3">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
        {snapshot.approvals.map((request) => (
          <div
            key={request.command.id}
            className="flex items-start justify-between gap-3 rounded-lg border border-primary/25 bg-card px-3 py-2.5"
          >
            <div className="min-w-0">
              <p className="text-[12px] font-medium text-primary">需要你确认</p>
              <p className="mt-0.5 text-sm">{describeCommand(request.command)}</p>
              <p className="mt-0.5 font-mono text-[12px] text-muted-foreground">
                {request.command.kind} · {formatClock(request.requestedAt)}
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void store.decideApproval(request.command.id, false)}
              >
                拒绝
              </Button>
              <Button
                size="sm"
                onClick={() => void store.decideApproval(request.command.id, true)}
              >
                批准
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
