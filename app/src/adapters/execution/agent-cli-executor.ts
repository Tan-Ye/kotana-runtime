import type {
  AgentEvent,
  AgentExecutor,
  AgentOutcome,
  AgentResult,
  AgentTask,
} from "../../ports/agent-executor.js";

/** 一次 agent 真实调用的结果（结构类型，匹配 agent-scanner 适配器）。 */
export interface AgentInvokeOutput {
  readonly ok: boolean;
  readonly text: string;
  readonly error?: string;
  readonly exitCode: number | null;
  readonly durationMs: number;
}

/** 真实调用 agent 的能力。 */
export interface AgentInvoker {
  invoke(
    id: string,
    options?: { text?: string; timeoutMs?: number },
  ): Promise<AgentInvokeOutput>;
}

/** 非 dsh agent 执行器选项。 */
export interface AgentCliExecutorOptions {
  /** 真实调用入口，通常是 agent-scanner 适配器。 */
  readonly invoker: AgentInvoker;
  /** 默认超时时间，单位为毫秒。 */
  readonly defaultTimeoutMs?: number;
  /** 当前时间函数，测试可注入。 */
  readonly now?: () => string;
}

/**
 * 用 agent-scanner 的真实调用能力执行非 dsh 的 CLI agent。
 *
 * dsh 仍有自己的流式执行器；本执行器覆盖 Claude Code、Antigravity 等
 * 只提供一次性文本结果的 agent。调用失败被收敛成验收结果，不向管家抛异常。
 */
export class AgentCliExecutor implements AgentExecutor {
  private readonly invoker: AgentInvoker;
  private readonly defaultTimeoutMs: number;
  private readonly now: () => string;

  /** 创建执行器。 */
  constructor(options: AgentCliExecutorOptions) {
    this.invoker = options.invoker;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 120_000;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 执行一份活；agent 业务失败用 outcome 表达。 */
  async run(
    task: AgentTask,
    onEvent?: (event: AgentEvent) => void,
  ): Promise<AgentResult> {
    const startedAt = Date.now();
    const events: AgentEvent[] = [];
    const emit = (event: AgentEvent): void => {
      events.push(event);
      onEvent?.(event);
    };

    if (task.agentId === undefined) {
      const text = "未指定要调用的 agent";
      emit({ kind: "final", raw: { type: "final", text, ok: false }, at: this.now() });
      return {
        outcome: "failed",
        text,
        events,
        exitCode: null,
        durationMs: 0,
      };
    }

    emit({
      kind: "status",
      raw: { type: "status", message: `调用 ${task.agentId}` },
      at: this.now(),
    });

    try {
      const result = await this.invoker.invoke(task.agentId, {
        text: task.prompt,
        timeoutMs: task.timeoutMs ?? this.defaultTimeoutMs,
      });
      const text = result.text.trim() === ""
        ? (result.error ?? "").trim()
        : result.text;
      emit({
        kind: "final",
        raw: {
          type: "final",
          text,
          ok: result.ok,
          ...(result.error === undefined ? {} : { error: result.error }),
        },
        at: this.now(),
      });

      return {
        outcome: classifyAgentResult({
          ok: result.ok,
          text,
          timedOut: isTimeoutError(result.error),
        }),
        text,
        events,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
      };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      emit({ kind: "final", raw: { type: "final", text, ok: false }, at: this.now() });
      return {
        outcome: "failed",
        text,
        events,
        exitCode: null,
        durationMs: Date.now() - startedAt,
      };
    }
  }
}

/** 按回传格式判定验收结论；没有「完成 / 未完成 / 需要授权」前缀视为失败。 */
export function classifyAgentResult(input: {
  readonly ok: boolean;
  readonly text: string;
  readonly timedOut: boolean;
}): AgentOutcome {
  if (input.timedOut) return "timed-out";
  if (!input.ok) return "failed";

  const firstLine = (input.text.split(/\r?\n/u)[0] ?? "").trim();
  if (firstLine.startsWith("需要授权")) return "needs-approval";
  if (firstLine.startsWith("未完成")) return "failed";
  if (firstLine.startsWith("完成")) return "done";

  return "failed";
}

/** 判断错误文本是否表示超时。 */
function isTimeoutError(error: string | undefined): boolean {
  if (error === undefined) return false;
  return /超时|timed?\s*out/iu.test(error);
}
