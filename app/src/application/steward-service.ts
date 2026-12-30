import type { ActionableError } from "../domain/actionable-error.js";
import { agentNotInstalledError } from "./error-catalog.js";
import type {
  AgentApprovalPolicy,
  AgentEvent,
  AgentExecutor,
  AgentNetworkPolicy,
  AgentOutcome,
  AgentResult,
  AgentResultLayers,
  CancellationState,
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
  /** 取消时的确认状态（区分已确认终止与仅停止等待）。 */
  readonly cancellationState?: CancellationState;
  /** 三层结果契约明细（进程退出、执行者自述、业务验收）。 */
  readonly resultLayers?: AgentResultLayers;
  /** 下属进程退出码；用于留痕。 */
  readonly exitCode?: number | null;
  /** 下属进程的原始标准输出。 */
  readonly stdout?: string;
  /** 下属进程的原始标准错误。 */
  readonly stderr?: string;
  /** 下属报告的工具调用。 */
  readonly toolCalls?: readonly Record<string, unknown>[];
  /** 最终结论。 */
  readonly conclusion?: string;
  /** 结构化的失败原因；例如未注册的 agent。 */
  readonly error?: ActionableError;
}

/** 传给下属的执行契约；缺省值由管家补齐。 */
export interface StewardExecutionContract {
  readonly cwd: string;
  readonly allowedPaths: readonly string[];
  readonly timeoutMs: number;
  readonly networkPolicy: AgentNetworkPolicy;
  readonly uiAccess: boolean;
  readonly approvalPolicy: AgentApprovalPolicy;
}

/** 一次派发的可选参数。 */
export interface StewardDispatchOptions {
  /** 下属进度事件回调。 */
  readonly onEvent?: (event: AgentEvent) => void;
  /** 取消信号。 */
  readonly signal?: AbortSignal;
  /** 覆盖默认执行契约。 */
  readonly contract?: Partial<StewardExecutionContract>;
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
    options: StewardDispatchOptions = {},
  ): Promise<StewardReport> {
    const agentId = readContextText(task.context, "agentId");
    const executor = this.resolveExecutor(agentId);

    // 未注册的 agent 不得静默回退到默认执行器：直接失败并说明原因。
    if (executor === undefined) {
      const text = `未注册的 agent：${agentId ?? "unknown"}；已注册：${
        Object.keys(this.executors).join("、") || "无"
      }`;

      return {
        task,
        outcome: "failed",
        text,
        speech: `没派出去：${text}`,
        durationMs: 0,
        eventCount: 0,
        error: agentNotInstalledError(
          agentId ?? "未知执行者",
          agentId,
          text,
        ),
      };
    }

    const contract = resolveContract(this.cwd, options.contract);
    const prompt = buildWorkOrder(task, contract);
    const result = await executor.run(
      {
        id: task.id,
        prompt,
        cwd: contract.cwd,
        timeoutMs: contract.timeoutMs,
        allowedPaths: contract.allowedPaths,
        networkPolicy: contract.networkPolicy,
        uiAccess: contract.uiAccess,
        approvalPolicy: contract.approvalPolicy,
        ...(agentId === undefined ? {} : { agentId }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
      ...(options.onEvent === undefined ? [] : [options.onEvent]),
    );

    return {
      task,
      outcome: result.outcome,
      text: result.text,
      speech: buildSpeech(result),
      durationMs: result.durationMs,
      eventCount: result.events.length,
      exitCode: result.exitCode,
      ...(result.cancellationState === undefined
        ? {}
        : { cancellationState: result.cancellationState }),
      ...(result.resultLayers === undefined
        ? {}
        : { resultLayers: result.resultLayers }),
      ...(result.stdout === undefined ? {} : { stdout: result.stdout }),
      ...(result.stderr === undefined ? {} : { stderr: result.stderr }),
      ...(result.toolCalls === undefined ? {} : { toolCalls: result.toolCalls }),
      ...(result.conclusion === undefined ? {} : { conclusion: result.conclusion }),
    };
  }

  /** 解析目标执行器；dsh 是默认执行器，未注册的其他 agent 返回 undefined。 */
  private resolveExecutor(agentId: string | undefined): AgentExecutor | undefined {
    if (agentId === undefined) {
      return this.executor;
    }

    return this.executors[agentId] ?? (agentId === "dsh" ? this.executor : undefined);
  }
}

/** 合并默认执行契约与调用方覆盖项。 */
export function resolveContract(
  cwd: string,
  overrides: Partial<StewardExecutionContract> = {},
): StewardExecutionContract {
  const resolvedCwd = overrides.cwd ?? cwd;

  return {
    cwd: resolvedCwd,
    allowedPaths: overrides.allowedPaths ?? [resolvedCwd],
    timeoutMs: overrides.timeoutMs ?? 120_000,
    networkPolicy: overrides.networkPolicy ?? "inherit",
    uiAccess: overrides.uiAccess ?? false,
    approvalPolicy: overrides.approvalPolicy ?? "before-write",
  };
}

/**
 * 装配一份工单。
 *
 * 下属每次被唤起都是失忆的，因此工单必须自带人格、任务原文、汇报要求与回传格式。
 */
export function buildWorkOrder(
  task: StewardTask,
  contract?: StewardExecutionContract,
): string {
  const role = readContextText(task.context, "agentRole");
  const toolCatalog = readContextText(task.context, "toolCatalog");
  const identityName = readContextText(task.context, "identityName") ?? "Kotana";
  const identitySummary =
    readContextText(task.context, "identitySummary") ??
    "本地运行、模型解耦的独立数字个体（工作协作模式）";

  return [
    `你是我的执行助手。我是 ${identityName}，负责派活和验收；你负责执行，做完向我汇报。`,
    "",
    "## 协作身份",
    `${identityName}：${identitySummary}`,
    "",
    ...(role === undefined ? [] : ["## 你的岗位", role, ""]),
    ...(contract === undefined
      ? []
      : [
          "## 执行约束",
          `- 工作目录：${contract.cwd}`,
          `- 允许访问：${contract.allowedPaths.join("、")}`,
          `- 超时：${contract.timeoutMs} 毫秒`,
          `- 网络：${networkPolicyLabel(contract.networkPolicy)}`,
          `- 桌面 UI：${contract.uiAccess ? "允许" : "不允许"}`,
          `- 授权：${approvalPolicyLabel(contract.approvalPolicy)}`,
          "",
        ]),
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
    case "cancelled":
      return result.cancellationState === "termination-unconfirmed"
        ? "已停止等待这项任务，但外部执行者可能仍在后台运行，请留意确认。"
        : "任务已取消。";
  }
}

/** 网络策略展示文本。 */
function networkPolicyLabel(policy: StewardExecutionContract["networkPolicy"]): string {
  switch (policy) {
    case "allow":
      return "允许";
    case "deny":
      return "禁止";
    case "inherit":
      return "沿用本机默认";
  }
}

/** 授权策略展示文本。 */
function approvalPolicyLabel(
  policy: StewardExecutionContract["approvalPolicy"],
): string {
  switch (policy) {
    case "none":
      return "不需要额外确认";
    case "before-write":
      return "写文件前先要授权";
    case "before-external":
      return "对外副作用前先要授权";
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
