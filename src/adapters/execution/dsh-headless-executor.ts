import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type {
  AgentEvent,
  AgentExecutor,
  AgentOutcome,
  AgentResult,
  AgentTask,
} from "../../ports/agent-executor.js";

/** dsh headless 执行器配置。 */
export interface DshHeadlessExecutorOptions {
  /** dsh 可执行命令；Windows 下默认走 PATH 上的 dsh.cmd。 */
  readonly command?: string;
  /** 默认超时时间，单位为毫秒。 */
  readonly defaultTimeoutMs?: number;
  /** 子进程环境变量；默认继承当前进程。 */
  readonly env?: NodeJS.ProcessEnv;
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
    this.env = options.env ?? process.env;
  }

  run(
    task: AgentTask,
    onEvent?: (event: AgentEvent) => void,
  ): Promise<AgentResult> {
    return new Promise<AgentResult>((resolve) => {
      const startedAt = Date.now();
      const events: AgentEvent[] = [];
      let timedOut = false;
      let finalText = "";
      let reasonKind = "";
      let exitCode: number | null = null;
      let settled = false;

      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          outcome: classifyHeadlessResult({
            timedOut,
            text: finalText,
            reasonKind,
            exitCode,
          }),
          text: finalText,
          events,
          exitCode,
          durationMs: Date.now() - startedAt,
        });
      };

      const child = spawn(this.command, ["headless", "--json", "-"], {
        cwd: task.cwd,
        env: this.env,
        shell: process.platform === "win32",
        windowsHide: true,
      });

      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
        // kill 后 close 事件不一定可靠，兜底直接结算。
        setTimeout(finish, 2_000);
      }, task.timeoutMs ?? this.defaultTimeoutMs);

      const stdout = child.stdout;
      if (stdout) {
        const lines = createInterface({ input: stdout });
        lines.on("line", (line) => {
          const event = parseHeadlessEvent(line);
          if (event === null) return;
          events.push(event);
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

      // stderr 是 dsh 自身的诊断噪声，不影响任务结论。
      child.stderr?.on("data", () => undefined);

      child.on("error", () => {
        finish();
      });

      child.on("close", (code) => {
        exitCode = code;
        finish();
      });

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
 * 回传格式的约定见 docs/steward/03-work-order.md：
 * 第一行以「完成 / 未完成 / 需要授权」开头。
 */
export function classifyHeadlessResult(input: {
  readonly timedOut: boolean;
  readonly text: string;
  readonly reasonKind: string;
  readonly exitCode: number | null;
}): AgentOutcome {
  if (input.timedOut) return "timed-out";

  const firstLine = (input.text.split(/\r?\n/u)[0] ?? "").trim();
  if (firstLine.startsWith("需要授权")) return "needs-approval";
  if (firstLine.startsWith("未完成")) return "failed";
  if (firstLine.startsWith("完成")) return "done";

  if (input.reasonKind === "completed") return "done";
  return "failed";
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
