import { useEffect, useState } from "react";
import { FileText, Folder, Loader2 } from "lucide-react";
import type {
  CapabilityScenarioView,
  DispatchArtifact,
  MemoryWriteHint,
} from "@/lib/types";
import { executionStage, memoryHintText } from "@/lib/first-success";
import { formatDuration } from "@/lib/format";

/**
 * 执行中的阶段反馈：正在做什么、派给了谁、大概还要多久。
 *
 * 只按已用时间切换阶段，不伪造进度百分比；审批挂起时优先展示等待确认。
 */
export function ExecutionProgress({
  text,
  scenario,
  startedAt,
  approvalPending = false,
}: {
  text: string;
  scenario: CapabilityScenarioView | null;
  startedAt: number;
  approvalPending?: boolean;
}) {
  const [elapsed, setElapsed] = useState(() => Date.now() - startedAt);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setElapsed(Date.now() - startedAt);
    }, 1_000);

    return () => window.clearInterval(timer);
  }, [startedAt]);

  const stage = executionStage(scenario, elapsed, approvalPending);

  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-xl border border-desk-teal/30 bg-desk-teal-soft/60 px-3.5 py-3"
    >
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-desk-teal">
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
        <b className="font-semibold">{stage.action}</b>
        <span className="font-mono text-[10.5px] text-desk-muted">
          已用 {formatDuration(elapsed)}
        </span>
      </div>
      <p className="mt-1.5 text-[12px] leading-6 text-desk-ink-2">
        <span className="text-desk-muted">做什么：</span>
        {text}
      </p>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-desk-muted">
        <span>
          <span className="text-desk-muted">派给谁：</span>
          <b className="font-medium text-desk-ink-2">{stage.executor}</b>
        </span>
        <span>
          <span className="text-desk-muted">还要多久：</span>
          <b className="font-medium text-desk-ink-2">{stage.eta}</b>
        </span>
      </div>
    </div>
  );
}

/**
 * 成功结果里的补充信息：产物、耗时与记忆提示。
 *
 * 结果正文由调用方渲染；这里只负责「看得见的产物」「花了多久」和
 * 「Kotana 记住了什么」。
 */
export function OutcomeDetails({
  artifacts = [],
  durationMs,
  memories = [],
}: {
  artifacts?: readonly DispatchArtifact[];
  durationMs?: number | undefined;
  memories?: readonly MemoryWriteHint[];
}) {
  if (artifacts.length === 0 && durationMs === undefined && memories.length === 0) {
    return null;
  }

  return (
    <div className="mt-2 flex flex-col gap-1.5">
      {artifacts.length > 0 ? (
        <div className="rounded-lg border border-desk-line bg-white/70 px-2.5 py-1.5">
          <p className="text-[10.5px] tracking-[.04em] text-desk-muted">产物</p>
          <ul className="mt-1 flex flex-col gap-0.5">
            {artifacts.map((artifact) => (
              <li
                key={`${artifact.kind}-${artifact.path}`}
                className="flex items-start gap-1.5 text-[11.5px] leading-5 text-desk-ink-2"
              >
                {artifact.kind === "directory" ? (
                  <Folder className="mt-1 size-3 flex-none text-desk-muted" aria-hidden="true" />
                ) : (
                  <FileText className="mt-1 size-3 flex-none text-desk-muted" aria-hidden="true" />
                )}
                <span className="min-w-0 break-all">
                  {artifact.label}
                  <span className="ml-1 text-[10.5px] text-desk-muted">
                    {artifact.path}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {durationMs !== undefined ? (
        <p className="font-mono text-[10.5px] text-desk-muted">
          耗时：{formatDuration(durationMs)}
        </p>
      ) : null}

      {memories.length > 0 ? (
        <div className="rounded-lg border border-desk-teal/25 bg-desk-teal-soft/50 px-2.5 py-1.5">
          <p className="text-[10.5px] tracking-[.04em] text-desk-teal">
            Kotana 记住了
          </p>
          <ul className="mt-0.5 flex flex-col gap-0.5">
            {memories.map((memory) => (
              <li
                key={memory.id}
                className="text-[11.5px] leading-5 text-desk-ink-2"
              >
                {memoryHintText(memory)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
