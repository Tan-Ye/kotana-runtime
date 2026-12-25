/**
 * 桌面任务应用服务。
 *
 * 把用户的一句桌面任务交给模型规划，模型通过受限的工具白名单
 * 观察和操作桌面，Kotana 负责执行、审批、结果脱敏和轮次上限。
 * 桌面工具只在这里被调用，不进入普通聊天或派活链路。
 */
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  createMessage,
  type Message,
  type MessageOrigin,
} from "../domain/message.js";
import {
  formatBlockedActionNotice,
  type BlockedActionDecision,
} from "../domain/risk-policy.js";
import type { BlockedActionAudit } from "../ports/blocked-action-audit.js";
import { RiskAssessmentService } from "./risk-assessment-service.js";
import {
  createRunLogEvent,
  type RunLogEventType,
} from "../domain/run-log.js";
import type {
  DesktopToolCall,
  DesktopToolDefinition,
  DesktopToolExecutor,
  DesktopToolResult,
} from "../ports/desktop-tool-executor.js";
import type { Provider, ProviderToolDefinition } from "../ports/provider.js";
import type { RunLogger } from "../ports/run-logger.js";
import type { ExecutionControl } from "../ports/execution-control.js";
import {
  buildDesktopActionPreview,
  type ActionPreview,
} from "../domain/action-preview.js";
import { redactSensitiveText } from "../adapters/desktop/desktop-result.js";

/** 桌面动作的生命周期事件；用于把「实际执行了什么」写进派活步骤。 */
export interface DesktopActionEvent {
  readonly phase: "start" | "done" | "failed";
  readonly tool: string;
  readonly preview: ActionPreview;
  readonly risk: "read" | "write";
  readonly ok?: boolean;
  readonly errorCode?: string;
}

/** 桌面任务依赖。 */
export interface DesktopTaskServiceOptions {
  /** 负责规划与总结的模型。 */
  readonly provider: Provider;
  /** 桌面工具执行器；通常是 MCP + CLI 组合。 */
  readonly executor: DesktopToolExecutor;
  /** 运行日志；未提供时不持久化。 */
  readonly runLogger?: RunLogger;
  /** 最多几轮模型调用，默认 8。 */
  readonly maxRounds?: number;
  /** 截图落盘目录；未提供时要求模型显式给出 output_path。 */
  readonly screenshotDir?: string;
  /** 被风险策略阻断的操作审计；未提供时阻断仍然生效。 */
  readonly blockedAudit?: BlockedActionAudit;
  /** 组合词表与模型的风险判定；未提供时按 blockedAudit 构造仅词表版本。 */
  readonly riskAssessment?: RiskAssessmentService;
  /** 全局执行控制；提供时桌面任务可被一键急停中止。 */
  readonly control?: ExecutionControl;
  /** 当前时间函数。 */
  readonly now?: () => string;
}

/** 一次桌面任务的输入。 */
export interface DesktopTaskInput {
  /** 用户任务原文。 */
  readonly text: string;
  /** 是否允许写操作；由调用方是否提供审批回调决定。 */
  readonly allowWrites: boolean;
  /** 发起渠道；只用于阻断审计。 */
  readonly channel?: MessageOrigin;
  /** 是否调用模型做风险分类；未提供时按输入内容自动判断。 */
  readonly invokeModelRisk?: boolean;
  /** 消息入口已经完成风险判定时跳过重复判定。 */
  readonly riskAlreadyAssessed?: boolean;
  /** 写操作审批回调；未提供时写操作一律拒绝。 */
  readonly approve?: (input: {
    readonly taskId: string;
    readonly tool: string;
    readonly arguments: Readonly<Record<string, unknown>>;
    /** 将要执行的具体内容；审批必须据此展示。 */
    readonly preview: ActionPreview;
  }) => Promise<boolean>;
  /** 动作生命周期回调；用于把实际执行的动作写进可回看的记录。 */
  readonly onAction?: (event: DesktopActionEvent) => void;
  /** 进度输出。 */
  readonly notify?: (text: string) => void;
  /** 取消信号。 */
  readonly signal?: AbortSignal;
}

/** 桌面任务结束状态；blocked 表示被风险策略直接阻断，没有开始规划。 */
export type DesktopTaskStatus =
  | "done"
  | "failed"
  | "cancelled"
  | "max-rounds"
  | "blocked";

/** 一次桌面任务的结果。 */
export interface DesktopTaskOutcome {
  /** 结束状态。 */
  readonly status: DesktopTaskStatus;
  /** 给用户的结论文本。 */
  readonly text: string;
  /** 实际执行的模型轮次。 */
  readonly rounds: number;
  /** 实际执行的工具调用次数。 */
  readonly toolCalls: number;
  /** 被风险策略直接阻断时的判定结果。 */
  readonly blocked?: BlockedActionDecision;
  /** 失败或取消原因。 */
  readonly error?: string;
}

/** 默认最大轮次；防止模型在同一个界面上无限尝试。 */
const DEFAULT_MAX_ROUNDS = 8;

/** 桌面任务的系统提示。 */
const DESKTOP_SYSTEM_PROMPT = `你是 Kotana 的桌面操作助手，通过工具观察和操作本机 Windows 桌面应用。

工作规则：
1. 先观察再操作。用 desktop_list_windows 确定目标应用，用 desktop_snapshot 或 desktop_find 找到元素；不要凭猜测操作。
2. 每次操作后重新观察确认结果，不要连续盲操作；不要重复点击同一个没有反应的按钮。
3. ref 只属于生成它的快照。遇到 STALE_REF 或 AMBIGUOUS_TARGET 时重新 snapshot，使用新 ref。
4. 只做用户要求的事。不要关闭应用、删除文件、提交表单或修改设置，除非用户明确要求。
5. 不要读取或复述密码、密钥、令牌等敏感信息。如果界面中出现这类内容，只说明"检测到敏感信息"，不要输出原文。
6. 需要物理输入或前台焦点的动作可能失败；失败时如实报告原因，不要反复重试。
7. 无法完成时说明卡在哪一步、需要用户做什么，不要编造结果。
8. 最终用中文简要汇报：做了什么、结果如何、还有什么未完成。`;

/** 桌面工具调用循环。 */
export class DesktopTaskService {
  private readonly provider: Provider;
  private readonly executor: DesktopToolExecutor;
  private readonly runLogger: RunLogger | undefined;
  private readonly maxRounds: number;
  private readonly screenshotDir: string | undefined;
  private readonly riskAssessment: RiskAssessmentService;
  private readonly control: ExecutionControl | undefined;
  private readonly now: () => string;

  constructor(options: DesktopTaskServiceOptions) {
    this.provider = options.provider;
    this.executor = options.executor;
    this.runLogger = options.runLogger;
    this.maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS;
    this.screenshotDir = options.screenshotDir;
    this.control = options.control;
    this.now = options.now ?? (() => new Date().toISOString());
    this.riskAssessment =
      options.riskAssessment ??
      new RiskAssessmentService({
        ...(options.blockedAudit === undefined
          ? {}
          : { audit: options.blockedAudit }),
        now: this.now,
      });
  }

  /** 执行一次桌面任务。 */
  async run(input: DesktopTaskInput): Promise<DesktopTaskOutcome> {
    if (!input.text.trim()) {
      return {
        status: "failed",
        text: "桌面任务不能为空。",
        rounds: 0,
        toolCalls: 0,
        error: "EMPTY_TASK",
      };
    }

    // 高风险动作在模型规划前直接阻断：不列工具、不调用模型、不产生审批。
    if (input.riskAlreadyAssessed !== true) {
      const assessment = await this.riskAssessment.assess(input.text, {
        channel: input.channel ?? "unknown",
        ...(input.invokeModelRisk === undefined
          ? {}
          : { invokeModel: input.invokeModelRisk }),
      });

      if (assessment.decision !== null) {
        return {
          status: "blocked",
          text: formatBlockedActionNotice(assessment.decision),
          rounds: 0,
          toolCalls: 0,
          blocked: assessment.decision,
        };
      }
    }

    const runId = randomUUID();
    // 内部控制器同时响应显式取消信号与全局急停；桌面任务不经过派活链路时
    // 也必须能被一键停止。
    const controller = new AbortController();
    const detachRun = this.control?.registerRun(controller);
    const externalSignal = input.signal;
    const onExternalAbort = (): void => controller.abort(externalSignal?.reason);
    if (externalSignal !== undefined) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }
    const signal = controller.signal;
    let rounds = 0;
    let toolCallCount = 0;
    let messages: Message[] = [
      createMessage({
        role: "user",
        content: input.text,
        createdAt: this.now(),
      }),
    ];

    try {
      if (this.screenshotDir !== undefined) {
        await mkdir(this.screenshotDir, { recursive: true });
      }

      await this.appendLog(runId, "run.started", {
        allowWrites: input.allowWrites,
        contentLength: input.text.length,
      });

      const tools = await this.executor.listTools({ signal });
      const providerTools = tools.map(toProviderTool);

      if (providerTools.length === 0) {
        return this.finish(runId, {
          status: "failed",
          text: "没有可用的桌面工具。请先在设置中心确认内置桌面工具是否就绪。",
          rounds: 0,
          toolCalls: 0,
          error: "NO_DESKTOP_TOOLS",
        });
      }

      input.notify?.(
        input.allowWrites
          ? "已连接桌面工具，写操作会逐次确认。\n"
          : "当前入口只执行只读操作，点击、输入等写操作会被拒绝。\n",
      );

      for (let round = 1; round <= this.maxRounds; round += 1) {
        throwIfCancelled(signal);
        rounds = round;

        const response = await this.provider.complete({
          messages,
          system: DESKTOP_SYSTEM_PROMPT,
          tools: providerTools,
          signal,
          metadata: { purpose: "desktop", channel: "system" },
        });

        throwIfCancelled(signal);

        if (response.toolCalls.length === 0) {
          const text = response.content.trim();
          return this.finish(runId, {
            status: "done",
            text: text || "桌面任务已结束，但模型没有给出结论。",
            rounds,
            toolCalls: toolCallCount,
          });
        }

        messages = [
          ...messages,
          createMessage({
            role: "assistant",
            content: response.content,
            toolCalls: response.toolCalls,
            createdAt: this.now(),
          }),
        ];

        for (const toolCall of response.toolCalls) {
          throwIfCancelled(signal);
          toolCallCount += 1;
          const tool = tools.find((item) => item.name === toolCall.name);
          const result = await this.executeTool(
            runId,
            toolCall,
            tool,
            input,
            signal,
          );

          messages = [
            ...messages,
            createMessage({
              role: "tool",
              content: formatToolMessage(result),
              toolCallId: toolCall.id,
              createdAt: this.now(),
            }),
          ];
        }
      }

      const outcome: DesktopTaskOutcome = {
        status: "max-rounds",
        text: `已达到最大工具调用轮次（${this.maxRounds} 轮），任务可能没有完成。请补充更明确的目标或缩小操作范围。`,
        rounds,
        toolCalls: toolCallCount,
        error: "MAX_ROUNDS",
      };

      return this.finish(runId, outcome);
    } catch (error) {
      if (isAbortError(error) || signal.aborted === true) {
        const outcome: DesktopTaskOutcome = {
          status: "cancelled",
          text: "桌面任务已取消。",
          rounds,
          toolCalls: toolCallCount,
          error: "CANCELLED",
        };

        await this.appendLog(runId, "run.cancelled", {
          rounds,
          toolCallCount,
        });
        return outcome;
      }

      const message = error instanceof Error ? error.message : String(error);
      const outcome: DesktopTaskOutcome = {
        status: "failed",
        text: `桌面任务失败：${redactSensitiveText(message)}`,
        rounds,
        toolCalls: toolCallCount,
        error: message,
      };

      await this.appendLog(runId, "run.failed", {
        error: redactSensitiveText(message),
        rounds,
        toolCallCount,
      });
      return outcome;
    } finally {
      externalSignal?.removeEventListener("abort", onExternalAbort);
      detachRun?.();
      await this.executor.dispose?.().catch(() => undefined);
    }
  }

  /** 执行一个工具调用，包含白名单、写操作审批和结果日志。 */
  private async executeTool(
    runId: string,
    toolCall: DesktopToolCall,
    tool: DesktopToolDefinition | undefined,
    input: DesktopTaskInput,
    signal: AbortSignal,
  ): Promise<DesktopToolResult> {
    const startedAt = Date.now();

    if (tool === undefined) {
      return {
        ok: false,
        tool: toolCall.name,
        text: "",
        error: {
          code: "TOOL_NOT_ALLOWED",
          message: `模型请求了不在白名单里的桌面工具：${toolCall.name}`,
        },
        durationMs: Date.now() - startedAt,
      };
    }

    // 参数在审批与执行之间必须完全一致：先补截图路径，再据此生成预览，
    // 后续审批、日志与真正调用都使用同一个对象。
    const finalCall = this.withScreenshotPath(toolCall);
    const preview = buildDesktopActionPreview(finalCall.name, finalCall.arguments);

    if (tool.risk === "write") {
      if (!input.allowWrites) {
        input.notify?.(`拒绝写操作（当前入口只读）：${toolCall.name}\n`);
        return {
          ok: false,
          tool: toolCall.name,
          text: "",
          error: {
            code: "WRITE_NOT_ALLOWED",
            message:
              "当前入口只允许只读操作。需要点击或输入时，请在 Kotana CLI 里执行这个任务。",
          },
          durationMs: Date.now() - startedAt,
        };
      }

      const approved =
        input.approve === undefined
          ? false
          : await input.approve({
              taskId: runId,
              tool: finalCall.name,
              arguments: finalCall.arguments,
              preview,
            });

      if (!approved) {
        input.notify?.(`已拒绝：${toolCall.name}\n`);
        return {
          ok: false,
          tool: toolCall.name,
          text: "",
          error: {
            code: "USER_REJECTED",
            message: "用户拒绝了这次桌面写操作，请不要重试同一动作。",
          },
          durationMs: Date.now() - startedAt,
        };
      }
    }

    input.onAction?.({
      phase: "start",
      tool: finalCall.name,
      preview,
      risk: tool.risk,
    });
    input.notify?.(`正在执行：${preview.summary}\n`);
    const result = await this.executor.call(finalCall, { signal });

    input.onAction?.({
      phase: result.ok ? "done" : "failed",
      tool: finalCall.name,
      preview,
      risk: tool.risk,
      ok: result.ok,
      ...(result.error === undefined ? {} : { errorCode: result.error.code }),
    });
    input.notify?.(
      result.ok
        ? `已完成 ${toolCall.name}（${result.durationMs}ms）\n`
        : `${toolCall.name} 失败：${result.error?.code ?? "UNKNOWN"}\n`,
    );

    await this.appendLog(
      runId,
      result.ok ? "tool.completed" : "tool.failed",
      {
        tool: toolCall.name,
        risk: tool.risk,
        durationMs: result.durationMs,
        target: preview.target ?? null,
        ...(preview.content === undefined ? {} : { content: preview.content }),
        ...(preview.address === undefined ? {} : { address: preview.address }),
        ...(result.error === undefined ? {} : { errorCode: result.error.code }),
      },
    );

    return result;
  }

  /** 给截图限定到数据目录内的安全路径，防止模型传入任意 output_path 覆写磁盘文件。 */
  private withScreenshotPath(toolCall: DesktopToolCall): DesktopToolCall {
    if (
      toolCall.name !== "desktop_screenshot" ||
      this.screenshotDir === undefined
    ) {
      return toolCall;
    }

    const baseDir = path.resolve(this.screenshotDir);
    const existing = toolCall.arguments["output_path"];

    if (typeof existing === "string" && existing.trim() !== "") {
      const resolved = path.resolve(baseDir, existing.trim());
      const rel = path.relative(baseDir, resolved);
      if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        return {
          ...toolCall,
          arguments: {
            ...toolCall.arguments,
            output_path: resolved,
          },
        };
      }
    }

    const fileName = `desktop-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}.png`;

    return {
      ...toolCall,
      arguments: {
        ...toolCall.arguments,
        output_path: path.join(baseDir, fileName),
      },
    };
  }

  /** 记录结束日志并返回结果。 */
  private async finish(
    runId: string,
    outcome: DesktopTaskOutcome,
  ): Promise<DesktopTaskOutcome> {
    await this.appendLog(runId, "run.completed", {
      status: outcome.status,
      rounds: outcome.rounds,
      toolCallCount: outcome.toolCalls,
      ...(outcome.error === undefined
        ? {}
        : { error: redactSensitiveText(outcome.error).slice(0, 500) }),
    });
    return outcome;
  }

  /** 向运行日志追加一条事件。 */
  private async appendLog(
    runId: string,
    eventType: RunLogEventType,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    if (this.runLogger === undefined) {
      return;
    }

    await this.runLogger.append(
      createRunLogEvent({
        runId,
        eventType,
        payload,
        occurredAt: this.now(),
      }),
    );
  }
}

/** 把桌面工具转换成 Provider 工具定义。 */
function toProviderTool(
  tool: DesktopToolDefinition,
): ProviderToolDefinition {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  };
}

/** 工具结果作为 tool 消息时的正文；保证非空。 */
function formatToolMessage(result: DesktopToolResult): string {
  if (result.ok) {
    return result.text.trim() || "{}";
  }

  const error = result.error;
  return `ERROR ${error?.code ?? "UNKNOWN"}: ${
    error?.message ?? "工具调用失败"
  }${result.text.trim() === "" ? "" : `\n${result.text}`}`;
}

/** 检查取消信号。 */
function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    const error = new Error("桌面任务已取消");
    error.name = "AbortError";
    throw error;
  }
}

/** 判断异常是否表示取消。 */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
