import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type {
  ApprovalOrigin,
  ApprovalRequest,
  ApprovalRespondResult,
} from "../lib/types";

/**
 * 统一审批收件箱。
 *
 * 任意渠道（CLI / QQ / 值班台）发起的桌面写操作都会出现在这里；
 * 值班台答复后，发起渠道的等待 Promise 会收敛到同一结果，不会重复执行。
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

  if (approvals.length === 0) return null;

  async function respond(id: string, approved: boolean): Promise<void> {
    setBusyId(id);

    try {
      const result = await onRespond(id, approved);

      if (!result.ok) {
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
          ? "pointer-events-none fixed right-4 top-16 z-50 flex w-[380px] max-w-[calc(100vw-2rem)] flex-col gap-2 max-[680px]:static max-[680px]:w-full max-[680px]:max-w-none max-[680px]:gap-1.5 max-[680px]:px-2 max-[680px]:pb-1"
          : "pointer-events-none fixed right-4 top-16 z-50 flex w-[250px] max-w-[calc(100vw-2rem)] max-[680px]:static max-[680px]:w-full max-[680px]:max-w-none max-[680px]:px-2 max-[680px]:pb-1"
      }
    >
      {expanded ? (
        <>
          <div className="pointer-events-auto flex items-center justify-between gap-2 rounded-lg border border-desk-line bg-white px-2.5 py-1.5 shadow-[0_8px_24px_rgba(17,24,39,.10)]">
            <span className="text-[11.5px] font-semibold text-[#7a4a0c]">
              待审批 {approvals.length} 条
            </span>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="flex items-center gap-0.5 text-[11px] text-desk-muted transition-colors hover:text-desk-ink"
            >
              收起
              <ChevronUp className="size-3" aria-hidden="true" />
            </button>
          </div>

          {notice ? (
            <div className="pointer-events-auto rounded-lg border border-desk-line bg-white px-3 py-2 text-[11.5px] text-desk-ink-2 shadow-lg">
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
            className="pointer-events-auto rounded-xl border border-desk-line bg-white p-3 shadow-[0_12px_32px_rgba(17,24,39,.14)]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="rounded-full bg-desk-teal-soft px-2 py-0.5 text-[10.5px] font-medium text-[#2f4dc4]">
                等待审批 · 来源 {originLabel(approval.origin)}
              </span>
              <span
                className={
                  remaining <= 10
                    ? "font-mono text-[10.5px] text-[#a52a2a]"
                    : "font-mono text-[10.5px] text-desk-muted"
                }
              >
                {remaining > 0 ? `剩余 ${remaining} 秒` : "已过期"}
              </span>
            </div>

            <p className="mt-1.5 text-[12.5px] font-medium text-desk-ink">
              {approval.title}
            </p>

            {approval.taskId ? (
              <p className="mt-1 text-[10.5px] text-desk-muted">工单：{approval.taskId}</p>
            ) : null}

            {approval.taskText ? (
              <p className="mt-1 line-clamp-2 text-[11.5px] leading-5 text-desk-ink-2">
                要做的事：{approval.taskText}
              </p>
            ) : null}

            <p className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap break-all rounded-lg bg-[#f7f9fe] px-2 py-1.5 font-mono text-[10.5px] leading-5 text-desk-ink-2">
              {approval.argsPreview ?? approval.detail}
            </p>

            {approval.preview ? (
              <div className="mt-1.5 rounded-lg border border-desk-amber/30 bg-desk-amber-soft/40 px-2 py-1.5 text-[11px] leading-5 text-desk-ink-2">
                <p className="font-semibold text-[#7a4a0c]">执行前预览</p>
                <PreviewRow label="将要执行" value={approval.preview.summary} />
                <PreviewRow label="目标应用" value={approval.preview.target} />
                <PreviewRow label="目标窗口" value={approval.preview.window} />
                <PreviewRow label="目标元素" value={approval.preview.element} />
                <PreviewRow label="输入或点击" value={approval.preview.content} />
                <PreviewRow label="打开地址" value={approval.preview.address} />
                <PreviewRow label="消息对象" value={approval.preview.recipient} />
              </div>
            ) : null}

            <div className="mt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void respond(approval.id, false)}
                className="rounded-lg border border-desk-line px-3 py-1 text-[11.5px] text-desk-ink-2 transition-colors hover:border-desk-red hover:text-desk-red disabled:cursor-progress disabled:opacity-60"
              >
                拒绝
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void respond(approval.id, true)}
                className="rounded-lg bg-desk-teal px-3 py-1 text-[11.5px] text-white transition-opacity hover:opacity-90 disabled:cursor-progress disabled:opacity-60"
              >
                批准并执行
              </button>
            </div>
          </article>
        );
      })}
        </>
      ) : (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="pointer-events-auto flex w-full items-center gap-2.5 rounded-xl border border-desk-amber/30 bg-white px-3 py-2 text-left shadow-[0_10px_28px_rgba(17,24,39,.14)] transition-colors hover:border-desk-amber/60"
        >
          <span className="grid size-6 flex-none place-items-center rounded-full bg-desk-amber-soft font-mono text-[10px] font-semibold text-[#7a4a0c]">
            {approvals.length}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[11.5px] font-semibold text-desk-ink">
              {approvals.length} 条等待审批
            </span>
            <span className="mt-px block text-[10.5px] text-desk-muted">
              {nearest > 0 ? `最早剩余 ${nearest} 秒` : "已过期"} · 展开处理
            </span>
          </span>
          <ChevronDown className="size-3.5 flex-none text-desk-muted" aria-hidden="true" />
        </button>
      )}
    </aside>
  );
}

/** 审批来源的中文名称。 */
function originLabel(origin: ApprovalOrigin): string {
  if (origin === "cli") return "CLI";
  if (origin === "qq") return "QQ";
  return "值班台";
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
