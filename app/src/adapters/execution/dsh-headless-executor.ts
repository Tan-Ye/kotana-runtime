import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type {
  AgentEvent,
  AgentExecutor,
  AgentOutcome,
  AgentResult,
  AgentTask,
} from "../../ports/agent-executor.js";
import { evaluateExecutionResult } from "./result-classification.js";
import {
  DEFAULT_EVENTS_MAX_COUNT,
  DEFAULT_STDERR_TAIL_MAX_CHARS,
  DEFAULT_STDOUT_MAX_LINES,
  appendTailText,
  pushBoundedTail,
} from "./output-retention.js";

/** dsh headless 执行器配置。 */
export interface DshHeadlessExecutorOptions {
  /** dsh 可执行命令；Windows 下默认走 PATH 上的 dsh.cmd。 */
  readonly command?: string;
  /** 默认超时时间，单位为毫秒。 */
  readonly defaultTimeoutMs?: number;
  /** 子进程环境变量；默认继承当前进程，并补齐 dsh 自己的凭据。 */
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * 从 `~/.dsh/.credentials.yaml` 读取一条凭据。
 *
 * dsh 桌面版把 API Key 存在这里，而 headless 只认环境变量；
 * 读不到就返回 undefined，由调用方决定怎么提示。
 */
export function readDshCredential(key: string, home: string = homedir()): string | undefined {
  try {
    const content = readFileSync(join(home, ".dsh", ".credentials.yaml"), "utf8");
    const pattern = new RegExp(`^\\s{2}${key}:\\s*"?(.+?)"?\\s*$`, "mu");
    const match = pattern.exec(content);
    const value = match?.[1]?.trim();
    return value === undefined || value === "" ? undefined : value;
  } catch {
    return undefined;
  }
}

/** 给子进程补齐 DEEPSEEK_API_KEY：环境变量 > dsh 凭据文件 > KOTANA_API_KEY。 */
export function resolveHeadlessEnv(
  base: NodeJS.ProcessEnv = process.env,
  home?: string,
): NodeJS.ProcessEnv {
  if (base["DEEPSEEK_API_KEY"]) return base;
  const fallback =
    readDshCredential("DEEPSEEK_API_KEY", home) ?? base["KOTANA_API_KEY"];
  return fallback === undefined ? base : { ...base, DEEPSEEK_API_KEY: fallback };
}

/**
 * 用 `dsh headless --json -` 执行一份活。
 *
 * 任务原文从 stdin 传入，避免命令行转义问题；
 * 输出是逐行的 NDJSON 事件流，读到 `final` 事件即得到下属的结论。
 */
export class DshHeadlessExecutor implements AgentExecutor {
  private readonly command: string;
  private readonly defaultTimeoutMs: number;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: DshHeadlessExecutorOptions = {}) {
    this.command = options.command ?? "dsh";
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 120_000;
    this.env = resolveHeadlessEnv(options.env ?? process.env);
  }

  run(
    task: AgentTask,
    onEvent?: (event: AgentEvent) => void,
  ): Promise<AgentResult> {
    return new Promise<AgentResult>((resolve) => {
      const startedAt = Date.now();
      const events: AgentEvent[] = [];
      const stdoutLines: string[] = [];
      let cancelled = false;
      let timedOut = false;
      let finalText = "";
      let reasonKind = "";
      let exitCode: number | null = null;
      let childExited = false;
      let settled = false;
      let stderrTail = "";

      let abortFallbackTimer: ReturnType<typeof setTimeout> | undefined;
      let timeoutFallbackTimer: ReturnType<typeof setTimeout> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finish = (): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        if (abortFallbackTimer !== undefined) clearTimeout(abortFallbackTimer);
        if (timeoutFallbackTimer !== undefined) clearTimeout(timeoutFallbackTimer);
        task.signal?.removeEventListener("abort", onAbort);
        // 下属没给结论时，把 stderr 末尾带回来，避免「失败了但不知道为什么」。
        const text = finalText.trim() === "" ? stderrTail.trim().slice(-600) : finalText;
        const conclusion = firstLine(text);
        const resultLayers = evaluateExecutionResult({
          timedOut,
          cancelled,
          exitCode,
          text,
          acceptUnformattedOnCompleted: reasonKind === "completed",
        });
        resolve({
          outcome: resultLayers.acceptance,
          ...(cancelled
            ? {
                cancellationState: childExited
                  ? "confirmed"
                  : "termination-unconfirmed",
              }
            : {}),
          resultLayers,
          text,
          events,
          exitCode,
          durationMs: Date.now() - startedAt,
          stdout: stdoutLines.join("\n"),
          stderr: stderrTail,
          toolCalls: events
            .filter((event) => event.kind === "tool_call")
            .map((event) => event.raw),
          ...(conclusion === undefined ? {} : { conclusion }),
        });
      };

      /** 用户取消时结束进程树并尽快结算。 */
      const onAbort = (): void => {
        cancelled = true;
        killTree(child);
        abortFallbackTimer = setTimeout(finish, 500);
        abortFallbackTimer.unref?.();
      };

      if (task.signal?.aborted === true) {
        cancelled = true;
        childExited = true;
        finish();
        return;
      }

      const useShell = process.platform === "win32";
      if (useShell && /[&|<>^%!\r\n"]/.test(this.command)) {
        stderrTail = "可执行命令路径包含非法 shell 元字符";
        finish();
        return;
      }
      const spawnCommand =
        useShell && /\s/.test(this.command) ? `"${this.command}"` : this.command;

      const child = spawn(spawnCommand, ["headless", "--json", "-"], {
        cwd: task.cwd,
        env: this.env,
        shell: useShell,
        windowsHide: true,
      });

      task.signal?.addEventListener("abort", onAbort, { once: true });

      timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
        // kill 后 close 事件不一定可靠，兜底直接结算。
        timeoutFallbackTimer = setTimeout(finish, 2_000);
        timeoutFallbackTimer.unref?.();
      }, task.timeoutMs ?? this.defaultTimeoutMs);

      const stdout = child.stdout;
      if (stdout) {
        const lines = createInterface({ input: stdout });
        lines.on("line", (line) => {
          pushBoundedTail(stdoutLines, line, DEFAULT_STDOUT_MAX_LINES);

          const event = parseHeadlessEvent(line);
          if (event === null) return;
          pushBoundedTail(events, event, DEFAULT_EVENTS_MAX_COUNT);
          if (event.kind === "final") {
            const raw = event.raw;
            if (typeof raw["text"] === "string") finalText = raw["text"];
            const reason = raw["reason"];
            if (
              reason !== null &&
              typeof reason === "object" &&
              typeof (reason as { kind?: unknown }).kind === "string"
            ) {
              reasonKind = (reason as { kind: string }).kind;
            }
          }
          onEvent?.(event);
        });
      }

      // stderr 一般只是诊断噪声，但下属完全没给结论时要靠真实尾部说明原因。
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrTail = appendTailText(
          stderrTail,
          chunk.toString("utf8"),
          DEFAULT_STDERR_TAIL_MAX_CHARS,
        );
      });

      child.on("error", () => {
        finish();
      });

      child.on("close", (code) => {
        childExited = true;
        exitCode = code;
        finish();
      });

      child.stdin?.on("error", () => undefined);
      child.stdin?.end(task.prompt, "utf8");
    });
  }
}

/** 把一行 NDJSON 解析成进度事件；空行、非 JSON、未知结构返回 null。 */
export function parseHeadlessEvent(
  line: string,
  now: () => string = () => new Date().toISOString(),
): AgentEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const raw = parsed as Record<string, unknown>;
  const type = raw["type"];
  const kind: AgentEvent["kind"] =
    type === "status"
      ? "status"
      : type === "thinking"
        ? "thinking"
        : type === "tool_call"
          ? "tool_call"
          : type === "tool_result"
            ? "tool_result"
            : type === "text"
              ? "text"
              : type === "final"
                ? "final"
                : "status";

  return { kind, raw, at: now() };
}

/**
 * 根据下属的回答与最终事件判定验收结论。
 *
 * 回传格式的约定：
 * 第一行以「完成 / 未完成 / 需要授权」开头。
 */
export function classifyHeadlessResult(input: {
  readonly timedOut: boolean;
  readonly cancelled?: boolean;
  readonly text: string;
  readonly reasonKind: string;
  readonly exitCode: number | null;
}): AgentOutcome {
  return evaluateExecutionResult({
    timedOut: input.timedOut,
    cancelled: input.cancelled === true,
    exitCode: input.exitCode,
    text: input.text,
    acceptUnformattedOnCompleted: input.reasonKind === "completed",
  }).acceptance;
}

/** 取回答的第一行非空文本，作为最终结论。 */
function firstLine(text: string): string | undefined {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find(Boolean);
}

/** 结束子进程；Windows 下要连同子进程树一起结束。 */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;

  if (process.platform === "win32") {
    spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
      windowsHide: true,
      stdio: "ignore",
    });
    return;
  }

  child.kill("SIGKILL");
}
