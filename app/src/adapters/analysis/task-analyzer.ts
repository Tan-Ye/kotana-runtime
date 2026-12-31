import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

/** 任务复杂度。 */
export type TaskComplexity = "low" | "medium" | "high";

/** 任务类型。 */
export interface TaskTypeInfo {
  readonly id: string;
  readonly name: string;
}

/** task-analyzer 的结构化输出。 */
export interface TaskAnalysis {
  readonly schemaVersion: 1;
  readonly analyzedAt: string;
  readonly summary: string;
  readonly taskType: TaskTypeInfo;
  readonly complexity: TaskComplexity;
  readonly suggestedRole: string;
  /** 是否包含明确的动作或交付目标；旧版工具输出缺失时为 undefined。 */
  readonly actionable?: boolean;
  readonly skills: readonly string[];
  readonly keywords: readonly string[];
  readonly risks: readonly string[];
  readonly acceptanceCriteria: readonly string[];
}

/** 适配器选项。 */
export interface TaskAnalyzerOptions {
  /** 工具入口；默认解析 workspace 包 `task-analyzer/entry`。 */
  readonly entryPath?: string;
  /** 单次分析超时；默认 5 秒。 */
  readonly timeoutMs?: number;
  /** 测试注入：直接返回工具 stdout。 */
  readonly run?: (text: string) => Promise<string>;
}

/**
 * 派活文字分析工具适配器。
 *
 * 每次分析起一次短命子进程，文本通过 stdin 传入，JSON 从 stdout 读回；
 * 不在 Kotana 进程内执行关键词规则，保持工具边界。
 */
export class TaskAnalyzer {
  private readonly entryPath: string | undefined;
  private readonly timeoutMs: number;
  private readonly run: ((text: string) => Promise<string>) | undefined;

  /** 创建适配器。 */
  constructor(options: TaskAnalyzerOptions = {}) {
    this.entryPath = options.entryPath;
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.run = options.run;
  }

  /** 分析任务文本。 */
  async analyze(text: string): Promise<TaskAnalysis> {
    const trimmed = text.trim();

    if (!trimmed) {
      throw new Error("任务文本不能为空");
    }

    const stdout = this.run === undefined ? await this.runTool(trimmed) : await this.run(trimmed);
    return parseTaskAnalysis(stdout);
  }

  /** 调用独立工具并取 stdout。 */
  private runTool(text: string): Promise<string> {
    return new Promise((resolvePromise, reject) => {
      const child = spawn(
        process.execPath,
        [resolveEntry(this.entryPath), "analyze", "--json"],
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      let settled = false;
      let timer: NodeJS.Timeout | undefined;

      const finish = (error: Error | null, output: string): void => {
        if (settled) {
          return;
        }

        settled = true;

        if (timer !== undefined) {
          clearTimeout(timer);
        }

        if (error === null) {
          resolvePromise(output);
        } else {
          reject(error);
        }
      };

      timer = setTimeout(() => {
        child.kill();
        finish(new Error(`task-analyzer 执行超时（${this.timeoutMs}ms）`), "");
      }, this.timeoutMs);

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        finish(new Error(`task-analyzer 启动失败：${error.message}`), "");
      });
      child.on("close", (code) => {
        if (code === 0) {
          finish(null, stdout);
          return;
        }

        finish(new Error(`task-analyzer 执行失败：${stderr.trim() || `退出码 ${String(code)}`}`), "");
      });
      child.stdin.on("error", (error) => {
        finish(new Error(`task-analyzer 写入失败：${error.message}`), "");
      });
      child.stdin.end(text, "utf8");
    });
  }
}

/** 解析并校验工具输出。 */
export function parseTaskAnalysis(text: string): TaskAnalysis {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("task-analyzer 输出不是有效 JSON");
  }

  if (!isRecord(parsed) || parsed["schemaVersion"] !== 1) {
    throw new Error("task-analyzer 输出格式无效：缺少 schemaVersion=1");
  }

  const analyzedAt = parsed["analyzedAt"];
  const summary = parsed["summary"];
  const taskType = parsed["taskType"];
  const complexity = parsed["complexity"];
  const suggestedRole = parsed["suggestedRole"];
  const rawActionable = parsed["actionable"];
  if (rawActionable !== undefined && typeof rawActionable !== "boolean") {
    throw new Error("task-analyzer 输出格式无效：actionable 必须是布尔值");
  }

  if (
    typeof analyzedAt !== "string" ||
    typeof summary !== "string" ||
    !isRecord(taskType) ||
    typeof taskType["id"] !== "string" ||
    typeof taskType["name"] !== "string" ||
    (complexity !== "low" && complexity !== "medium" && complexity !== "high") ||
    typeof suggestedRole !== "string"
  ) {
    throw new Error("task-analyzer 输出格式无效：缺少任务类型、复杂度或建议岗位");
  }

  return {
    schemaVersion: 1,
    analyzedAt,
    summary,
    taskType: { id: taskType["id"], name: taskType["name"] },
    complexity,
    suggestedRole,
    ...(rawActionable === undefined ? {} : { actionable: rawActionable }),
    skills: readStringArray(parsed, "skills"),
    keywords: readStringArray(parsed, "keywords"),
    risks: readStringArray(parsed, "risks"),
    acceptanceCriteria: readStringArray(parsed, "acceptanceCriteria"),
  };
}

/** 读取必填的字符串数组字段。 */
function readStringArray(value: Record<string, unknown>, key: string): readonly string[] {
  const field = value[key];

  if (!Array.isArray(field) || !field.every((item) => typeof item === "string")) {
    throw new Error(`task-analyzer 输出格式无效：${key} 必须是字符串数组`);
  }

  return field;
}

/** 解析 workspace 包入口。 */
function resolveEntry(explicit: string | undefined): string {
  if (explicit !== undefined) {
    return path.resolve(explicit);
  }

  const require = createRequire(import.meta.url);
  return require.resolve("task-analyzer/entry");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
