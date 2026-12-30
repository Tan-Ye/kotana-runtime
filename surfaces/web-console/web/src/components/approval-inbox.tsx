import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type {
  ApprovalOrigin,
  ApprovalRequest,
  ApprovalRespondResult,
} from "../lib/types";
import { shouldRenderApprovalInbox } from "@/lib/view-helpers";

/**
 * 统一审批收件箱。
 *
 * 任意渠道（CLI / QQ / 主界面）发起的桌面写操作都会出现在这里；
 * 主界面答复后，发起渠道的等待 Promise 会收敛到同一结果，不会重复执行。
 */
export function ApprovalInbox({
  approvals,
  onRespond,
}: {
  approvals: readonly ApprovalRequest[];
  onRespond: (
    id: string,
    approved: boolean,
  ) => Promise<ApprovalRespondResult>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 默认收起，避免审批卡片遮住页面右上角的主操作；需要处理时再展开。 */
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (approvals.length === 0) setExpanded(false);
  }, [approvals.length]);

  useEffect(() => {
    if (approvals.length === 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [approvals.length]);

  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(() => setNotice(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // 响应完最后一条审批后仍保留提示条直到自动淡出，避免反馈被立刻卸载吞掉。
  if (!shouldRenderApprovalInbox(approvals.length, notice)) return null;

  async function respond(id: string, approved: boolean): Promise<void> {
    setBusyId(id);

    try {
      const result = await onRespond(id, approved);

      if (result.ok) {
        setNotice(approved ? "已批准并开始执行。" : "已拒绝这项操作。");
      } else {
        setNotice(
          result.reason === "already-handled"
            ? "这条审批在别的入口已经处理过了。"
            : result.reason === "forbidden"
              ? "这个入口没有权限处理这条审批，换 CLI 或 QQ 试试。"
              : "这条审批已过期失效，需要重新发起。",
        );
      }
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `${error.message}，再点一次试试。`
          : "审批没提交成功，再点一次试试。",
      );
    } finally {
      setBusyId(null);
    }
  }

  // 仅剩提示反馈、队列已空时，在原位置展示轻提示卡片。
  if (approvals.length === 0) {
    return (
      <aside
        aria-label="审批反馈"
        className="pointer-events-none fixed right-4 top-16 z-50 flex w-[320px] max-w-[calc(100vw-2rem)] flex-col gap-2 max-[680px]:static max-[680px]:w-full max-[680px]:max-w-none max-[680px]:px-2 max-[680px]:pb-1"
      >
        <div
          role="status"
          className="pointer-events-auto rounded-xl border border-desk-teal/35 bg-desk-surface px-3.5 py-2.5 text-[12px] text-desk-ink"
          style={{ boxShadow: "var(--k-shadow-dock)" }}
        >
          {notice}
        </div>
      </aside>
    );
  }

  const nearest = Math.min(
    ...approvals.map((approval) =>
      Math.max(0, Math.round((Date.parse(approval.expiresAt) - now) / 1000)),
    ),
  );

  return (
    <aside
      aria-label="待审批"
      className={
        expanded
          ? "pointer-events-none fixed right-4 top-16 z-50 flex w-[390px] max-w-[calc(100vw-2rem)] flex-col gap-2 max-[680px]:static max-[680px]:w-full max-[680px]:max-w-none max-[680px]:gap-1.5 max-[680px]:px-2 max-[680px]:pb-1"
          : "pointer-events-none fixed right-4 top-16 z-50 flex w-[260px] max-w-[calc(100vw-2rem)] flex-col gap-2 max-[680px]:static max-[680px]:w-full max-[680px]:max-w-none max-[680px]:gap-1.5 max-[680px]:px-2 max-[680px]:pb-1"
      }
    >
      {expanded ? (
        <>
          <div
            className="pointer-events-auto flex items-center justify-between gap-2 rounded-xl border border-desk-line bg-desk-surface px-3 py-2"
            style={{ boxShadow: "var(--k-shadow-dock)" }}
          >
            <span className="text-[12px] font-semibold text-desk-amber">
              待审批 {approvals.length} 条
            </span>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="flex items-center gap-0.5 text-[11.5px] text-desk-muted transition-colors hover:text-desk-ink"
            >
              收起
              <ChevronUp className="size-3.5" aria-hidden="true" />
            </button>
          </div>

          {notice ? (
            <div
              role="status"
              className="pointer-events-auto rounded-xl border border-desk-line bg-desk-surface px-3.5 py-2 text-[12px] text-desk-ink-2"
              style={{ boxShadow: "var(--k-shadow-dock)" }}
            >
              {notice}
            </div>
          ) : null}

          {approvals.map((approval) => {
            const remaining = Math.max(
              0,
              Math.round((Date.parse(approval.expiresAt) - now) / 1000),
            );
            const busy = busyId === approval.id;

            return (
              <article
                key={approval.id}
                className="pointer-events-auto rounded-2xl border border-desk-line bg-desk-surface p-3.5"
                style={{ boxShadow: "var(--k-shadow-dock)" }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-full bg-desk-teal-soft px-2 py-0.5 text-[11px] font-medium text-desk-teal">
                    等待审批 · 来源 {originLabel(approval.origin)}
                  </span>
                  <span
                    className={
                      remaining <= 10
                        ? "font-mono text-[11px] text-desk-red"
                        : "font-mono text-[11px] text-desk-muted"
                    }
                  >
                    {remaining > 0 ? `剩余 ${remaining} 秒` : "已过期"}
                  </span>
                </div>

                <p className="mt-2 text-[13px] font-medium text-desk-ink">
                  {approval.title}
                </p>

                {approval.taskId ? (
                  <p className="mt-1 font-mono text-[11px] text-desk-muted">
                    工单：{approval.taskId}
                  </p>
                ) : null}

                {approval.taskText ? (
                  <p className="mt-1 line-clamp-2 text-[12px] leading-5 text-desk-ink-2">
                    要做的事：{approval.taskText}
                  </p>
                ) : null}

                <p className="mt-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap break-all rounded-xl border border-desk-line bg-desk-surface-2 px-2.5 py-2 font-mono text-[11px] leading-5 text-desk-ink-2">
                  {approval.argsPreview ?? approval.detail}
                </p>

                {approval.preview ? (
                  <div className="mt-2 rounded-xl border border-desk-amber/30 bg-desk-amber-soft px-2.5 py-2 text-[11.5px] leading-5 text-desk-ink-2">
                    <p className="font-semibold text-desk-amber">执行前预览</p>
                    <PreviewRow label="将要执行" value={approval.preview.summary} />
                    <PreviewRow label="目标应用" value={approval.preview.target} />
                    <PreviewRow label="目标窗口" value={approval.preview.window} />
                    <PreviewRow label="目标元素" value={approval.preview.element} />
                    <PreviewRow label="输入或点击" value={approval.preview.content} />
                    <PreviewRow label="打开地址" value={approval.preview.address} />
                    <PreviewRow label="消息对象" value={approval.preview.recipient} />
                  </div>
                ) : null}

                <div className="mt-3 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void respond(approval.id, false)}
                    className="rounded-xl border border-desk-line-2 bg-desk-surface px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition-colors hover:border-desk-red hover:text-desk-red disabled:cursor-progress disabled:opacity-60"
                  >
                    拒绝
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void respond(approval.id, true)}
                    className="rounded-xl bg-desk-teal px-3.5 py-1.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-progress disabled:opacity-60"
                  >
                    批准并执行
                  </button>
                </div>
              </article>
            );
          })}
        </>
      ) : (
        <>
          {notice ? (
            <div
              role="status"
              className="pointer-events-auto rounded-xl border border-desk-line bg-desk-surface px-3 py-2 text-[11.5px] text-desk-ink-2"
              style={{ boxShadow: "var(--k-shadow-dock)" }}
            >
              {notice}
            </div>
          ) : null}
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="pointer-events-auto flex w-full items-center gap-2.5 rounded-2xl border border-desk-amber/40 bg-desk-surface px-3.5 py-2.5 text-left transition-colors hover:border-desk-amber"
            style={{ boxShadow: "var(--k-shadow-dock)" }}
          >
            <span className="grid size-6 flex-none place-items-center rounded-full bg-desk-amber-soft font-mono text-[11px] font-semibold text-desk-amber">
              {approvals.length}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[12px] font-semibold text-desk-ink">
                {approvals.length} 条等待审批
              </span>
              <span className="mt-px block text-[11px] text-desk-muted">
                {nearest > 0 ? `最早剩余 ${nearest} 秒` : "已过期"} · 展开处理
              </span>
            </span>
            <ChevronDown
              className="size-4 flex-none text-desk-muted"
              aria-hidden="true"
            />
          </button>
        </>
      )}
    </aside>
  );
}

/** 审批来源的中文名称。 */
function originLabel(origin: ApprovalOrigin): string {
  if (origin === "cli") return "CLI";
  if (origin === "qq") return "QQ";
  return "主界面";
}

/** 预览里的一行字段；没有值时整行省略。 */
function PreviewRow({
  label,
  value,
}: {
  label: string;
  value: string | undefined;
}) {
  if (value === undefined || value === "") return null;

  return (
    <p className="mt-0.5 break-all">
      <span className="text-desk-muted">{label}：</span>
      <span>{value}</span>
    </p>
  );
}
