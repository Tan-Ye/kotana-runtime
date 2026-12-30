import type {
  AgentEvent,
  AgentExecutor,
  AgentOutcome,
  AgentResult,
  AgentTask,
  CancellationState,
} from "../../ports/agent-executor.js";
import { evaluateExecutionResult } from "./result-classification.js";
import {
  DEFAULT_STDERR_TAIL_MAX_CHARS,
  DEFAULT_STDOUT_TAIL_MAX_CHARS,
  truncateTailText,
} from "./output-retention.js";

/** 一次 agent 真实调用的结果（结构类型，匹配 agent-scanner 适配器）。 */
export interface AgentInvokeOutput {
  readonly ok: boolean;
  readonly text: string;
  readonly error?: string;
  readonly exitCode: number | null;
  readonly durationMs: number;
  /** agent 工具回传的标准输出；没有时为 undefined。 */
  readonly stdout?: string;
  /** agent 工具回传的标准错误；没有时为 undefined。 */
  readonly stderr?: string;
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
        resultLayers: evaluateExecutionResult({
          timedOut: false,
          ok: false,
          exitCode: null,
          text,
        }),
      };
    }

    emit({
      kind: "status",
      raw: { type: "status", message: `调用 ${task.agentId}` },
      at: this.now(),
    });

    if (task.signal?.aborted === true) {
      return cancelledResult(
        events,
        startedAt,
        this.now(),
        "任务在启动前已取消",
        "confirmed",
        emit,
      );
    }


    try {
      const invocation = this.invoker.invoke(task.agentId, {
        text: task.prompt,
        timeoutMs: task.timeoutMs ?? this.defaultTimeoutMs,
      });
      const result = await raceWithAbort(invocation, task.signal);

      if (result === undefined) {
        // 外部调用无法中途注入 AbortSignal，吞掉后续迟到异常以免变成未处理的 Promise 拒绝。
        void invocation.catch(() => undefined);
        return cancelledResult(
          events,
          startedAt,
          this.now(),
          "已停止等待该任务，但未能确认外部执行者已终止（termination-unconfirmed）",
          "termination-unconfirmed",
          emit,
        );
      }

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

      const conclusion = firstLine(text);
      const resultLayers = evaluateExecutionResult({
        timedOut: isTimeoutError(result.error),
        ok: result.ok,
        exitCode: result.exitCode,
        text,
      });

      return {
        outcome: resultLayers.acceptance,
        text,
        events,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        resultLayers,
        stdout: truncateTailText(
          result.stdout ?? result.text,
          DEFAULT_STDOUT_TAIL_MAX_CHARS,
        ),
        stderr: truncateTailText(
          result.stderr ?? result.error ?? "",
          DEFAULT_STDERR_TAIL_MAX_CHARS,
        ),
        toolCalls: [],
        ...(conclusion === undefined ? {} : { conclusion }),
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
        resultLayers: evaluateExecutionResult({
          timedOut: false,
          ok: false,
          exitCode: null,
          text,
        }),
        stderr: text,
        toolCalls: [],
      };
    }
  }
}

/** 按回传格式判定验收结论；没有「完成 / 未完成 / 需要授权」前缀视为失败。 */
export function classifyAgentResult(input: {
  readonly ok: boolean;
  readonly text: string;
  readonly timedOut: boolean;
  readonly exitCode?: number | null;
}): AgentOutcome {
  return evaluateExecutionResult({
    timedOut: input.timedOut,
    ok: input.ok,
    exitCode: input.exitCode ?? (input.ok ? 0 : null),
    text: input.text,
  }).acceptance;
}

/** 判断错误文本是否表示超时。 */
function isTimeoutError(error: string | undefined): boolean {
  if (error === undefined) return false;
  return /超时|timed?\s*out/iu.test(error);
}

/** 取消时返回统一的验收结果，并明确标注是否确认外部执行者已终止。 */
function cancelledResult(
  events: AgentEvent[],
  startedAt: number,
  at: string,
  text: string,
  cancellationState: CancellationState,
  emit: (event: AgentEvent) => void,
): AgentResult {
  const event: AgentEvent = {
    kind: "final",
    raw: { type: "final", text, ok: false, cancelled: true, cancellationState },
    at,
  };
  emit(event);

  return {
    outcome: "cancelled",
    cancellationState,
    resultLayers: evaluateExecutionResult({
      timedOut: false,
      cancelled: true,
      exitCode: null,
      text: "",
    }),
    text,
    events,
    exitCode: null,
    durationMs: Date.now() - startedAt,
    stderr: "",
    toolCalls: [],
  };
}

/**
 * 等待调用完成；收到取消信号时返回 undefined。
 *
 * agent-scanner 的一次性调用无法中途注入信号，这里只保证管家侧及时收尾。
 */
function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | undefined> {
  if (signal === undefined) {
    return promise;
  }

  if (signal.aborted) {
    return Promise.resolve(undefined);
  }

  return new Promise<T | undefined>((resolve, reject) => {
    const onAbort = (): void => {
      resolve(undefined);
    };

    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** 取第一行非空文本。 */
function firstLine(text: string): string | undefined {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find(Boolean);
}
