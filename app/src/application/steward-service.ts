import { DEFAULT_PERSONA } from "../domain/persona.js";
import type {
  AgentEvent,
  AgentExecutor,
  AgentOutcome,
  AgentResult,
} from "../ports/agent-executor.js";

/** 任务来源。 */
export type StewardTaskSource = "user" | "watch" | "schedule";

/** 任务在管家手里的状态。 */
export type StewardTaskStatus =
  | "pending"
  | "dispatched"
  | "done"
  | "failed"
  | "needs-approval"
  | "timed-out";

/** 管家收到的一份任务。 */
export interface StewardTask {
  readonly id: string;
  readonly source: StewardTaskSource;
  readonly text: string;
  readonly context: Readonly<Record<string, unknown>>;
  readonly priority: number;
  readonly createdAt: string;
}

/** 提交任务的输入。 */
export interface StewardTaskInput {
  readonly text: string;
  readonly source?: StewardTaskSource;
  readonly context?: Readonly<Record<string, unknown>>;
  readonly priority?: number;
}

/** 一次派活后的验收报告。 */
export interface StewardReport {
  readonly task: StewardTask;
  readonly outcome: AgentOutcome;
  /** 下属的原话。 */
  readonly text: string;
  /** 给用户的汇报话术。 */
  readonly speech: string;
  readonly durationMs: number;
  readonly eventCount: number;
}

/** 管家服务依赖。 */
export interface StewardServiceOptions {
  readonly executor: AgentExecutor;
  /** 按 agent id 路由的执行器；未命中时使用默认 executor。 */
  readonly executors?: Readonly<Record<string, AgentExecutor>>;
  /** 派活时下属的工作目录。 */
  readonly cwd: string;
  readonly now?: () => string;
  readonly generateId?: () => string;
}

/**
 * 管家编排服务。
 *
 * 职责只有一件事：把任务装成工单、派给下属、按回传格式验收、生成汇报话术。
 * 它不执行任务本身，也不做业务判断——那些属于「派给谁」的决策层。
 */
export class StewardService {
  private readonly executor: AgentExecutor;
  private readonly executors: Readonly<Record<string, AgentExecutor>>;
  private readonly cwd: string;
  private readonly now: () => string;
  private readonly generateId: () => string;

  constructor(options: StewardServiceOptions) {
    this.executor = options.executor;
    this.executors = options.executors ?? {};
    this.cwd = options.cwd;
    this.now = options.now ?? (() => new Date().toISOString());
    this.generateId =
      options.generateId ??
      (() => `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  }

  /** 把一条输入收敛成任务对象。 */
  submit(input: StewardTaskInput): StewardTask {
    return {
      id: this.generateId(),
      source: input.source ?? "user",
      text: input.text,
      context: input.context ?? {},
      priority: input.priority ?? defaultPriority(input.source ?? "user"),
      createdAt: this.now(),
    };
  }

  /** 把任务装成工单并派给下属，返回验收报告。 */
  async dispatch(
    task: StewardTask,
    onEvent?: (event: AgentEvent) => void,
  ): Promise<StewardReport> {
    const prompt = buildWorkOrder(task);
    const agentId = readContextText(task.context, "agentId");
    const executor =
      agentId === undefined
        ? this.executor
        : (this.executors[agentId] ?? this.executor);
    const result = await executor.run(
      {
        id: task.id,
        prompt,
        cwd: this.cwd,
        ...(agentId === undefined ? {} : { agentId }),
      },
      ...(onEvent === undefined ? [] : [onEvent]),
    );

    return {
      task,
      outcome: result.outcome,
      text: result.text,
      speech: buildSpeech(result),
      durationMs: result.durationMs,
      eventCount: result.events.length,
    };
  }
}

/**
 * 装配一份工单。
 *
 * 下属每次被唤起都是失忆的，因此工单必须自带人格、任务原文、汇报要求与回传格式。
 */
export function buildWorkOrder(task: StewardTask): string {
  const role = readContextText(task.context, "agentRole");
  const toolCatalog = readContextText(task.context, "toolCatalog");

  return [
    "你是我的执行助手。我是 Kotana，负责派活和验收；你负责执行，做完向我汇报。",
    "",
    "## 人格",
    `${DEFAULT_PERSONA.name}：${DEFAULT_PERSONA.summary}`,
    "",
    ...(role === undefined ? [] : ["## 你的岗位", role, ""]),
    "## 任务",
    task.text,
    "",
    ...(toolCatalog === undefined ? [] : [toolCatalog, ""]),
    "## 汇报要求",
    "1. 达不到、缺权限、缺数据：不要静默重试，直接在回答里说明。",
    "2. 需要授权（例如要动工作区之外的路径）：说明要动什么、为什么要动。",
    "3. 预计会超时：说明已经做到哪一步。",
    "4. 不要在回答里复述这份工单，直接给结果。",
    "",
    "## 回传格式",
    "第一行必须是下列之一：",
    "完成：<一句话结论>",
    "未完成：<原因 + 需要什么>",
    "需要授权：<具体路径或动作>",
    "第二行起给依据（路径、命令、数字）。",
  ].join("\n");
}

/** 从任务上下文读取非空字符串；缺失或空值返回 undefined。 */
function readContextText(
  context: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = context[key];
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

/** 按验收结论生成对用户的汇报话术。 */
export function buildSpeech(result: AgentResult): string {
  const firstLine = (result.text.split(/\r?\n/u)[0] ?? "").trim();

  switch (result.outcome) {
    case "done":
      return firstLine.startsWith("完成")
        ? `干完了：${firstLine.replace(/^完成[：:]\s*/u, "")}`
        : "干完了。";
    case "failed":
      return firstLine.startsWith("未完成")
        ? `没干成：${firstLine.replace(/^未完成[：:]\s*/u, "")}`
        : "没干成，他自己也没说清原因。";
    case "needs-approval":
      return firstLine.startsWith("需要授权")
        ? `这项需要你点头：${firstLine.replace(/^需要授权[：:]\s*/u, "")}`
        : "这项需要授权，但我没拿到具体说明。";
    case "timed-out":
      return "到时间没干完，我先把它停了。";
  }
}

/** 默认优先级：用户直接吩咐优先于观察触发，观察触发优先于定时任务。 */
function defaultPriority(source: StewardTaskSource): number {
  switch (source) {
    case "user":
      return 0;
    case "watch":
      return 1;
    case "schedule":
      return 2;
  }
}
