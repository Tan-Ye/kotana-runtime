import { randomUUID } from "node:crypto";
import type { RuntimeCommand } from "../domain/runtime-command.js";
import type { RunLogger } from "../ports/run-logger.js";
import type { MemoryService } from "./memory-service.js";
import type { ModeTaskService } from "./mode-task-service.js";
import {
  createRunLogEvent,
  type CreateRunLogEventInput,
} from "../domain/run-log.js";
import type {
  RuntimeCommandApproval,
  RuntimeCommandApprover,
} from "../ports/runtime-command-approver.js";

/** 命令执行结果的状态。 */
export type RuntimeCommandExecutionStatus =
  | "executed"
  | "rejected"
  | "failed";

/** 命令执行失败时的结构化错误。 */
export interface RuntimeCommandExecutionError {
  /** 错误分类。 */
  readonly code:
    | "APPROVAL_REJECTED"
    | "APPROVAL_FAILED"
    | "INVALID_APPROVAL"
    | "EXECUTION_FAILED";
  /** 面向调用方的错误说明。 */
  readonly message: string;
}

/** 一个命令提案的最终执行结果。 */
export interface RuntimeCommandExecutionResult {
  /** 命令唯一标识。 */
  readonly commandId: string;
  /** 命令类型。 */
  readonly kind: RuntimeCommand["kind"];
  /** 执行状态。 */
  readonly status: RuntimeCommandExecutionStatus;
  /** 执行成功后的领域结果。 */
  readonly output?: unknown;
  /** 拒绝或执行失败时的结构化错误。 */
  readonly error?: RuntimeCommandExecutionError;
}

/** 命令执行时的关联上下文。 */
export interface RuntimeCommandExecutionContext {
  /** 所属 Runtime 交互 ID；未提供时由命令服务生成。 */
  readonly runId?: string;
  /** 所属会话 ID。 */
  readonly sessionId?: string;
}

/** RuntimeCommandService 的依赖项。 */
export interface RuntimeCommandServiceOptions {
  /** Mode / Task 状态服务。 */
  readonly modeTaskService: ModeTaskService;
  /** 记忆应用服务；执行 memory.* 命令时必须配置。 */
  readonly memoryService?: MemoryService;
  /** 命令审批实现。 */
  readonly approver: RuntimeCommandApprover;
  /** 运行日志实现；未提供时不记录命令日志。 */
  readonly runLogger?: RunLogger;
  /** 当前时间函数，测试时可以注入固定时间。 */
  readonly now?: () => string;
}

/**
 * 运行命令审批和执行服务。
 *
 * Provider 只能产生命令提案；只有本服务收到 approved 决定后，
 * 才会调用 ModeTaskService 或 MemoryService 修改本地状态。
 */
export class RuntimeCommandService {
  /** 应用服务依赖。 */
  private readonly options: RuntimeCommandServiceOptions;

  /** 创建命令审批和执行服务。 */
  constructor(options: RuntimeCommandServiceOptions) {
    this.options = options;
  }

  /** 审批并执行一个命令提案。 */
  async execute(
    command: RuntimeCommand,
    context: RuntimeCommandExecutionContext = {},
  ): Promise<RuntimeCommandExecutionResult> {
    const runId = context.runId ?? randomUUID();

    await this.appendCommandLog(runId, context.sessionId, command, {
      eventType: "command.approval_requested",
      payload: { command },
    });

    let approval: RuntimeCommandApproval;

    try {
      approval = await this.options.approver.approve(command);
    } catch (error) {
      const message = `审批失败：${formatError(error)}`;
      await this.appendCommandLog(runId, context.sessionId, command, {
        eventType: "command.failed",
        level: "error",
        payload: { stage: "approval", error: message },
      });
      return failedResult(command, "APPROVAL_FAILED", message);
    }

    if (approval.commandId !== command.id) {
      const message = "审批结果与命令 ID 不匹配";
      await this.appendCommandLog(runId, context.sessionId, command, {
        eventType: "command.failed",
        level: "error",
        payload: { stage: "approval", error: message },
      });
      return failedResult(command, "INVALID_APPROVAL", message);
    }

    if (approval.status === "rejected") {
      const message = approval.reason?.trim() || "命令未获批准";
      await this.appendCommandLog(runId, context.sessionId, command, {
        eventType: "command.rejected",
        level: "warn",
        payload: { reason: message },
      });
      return {
        commandId: command.id,
        kind: command.kind,
        status: "rejected",
        error: {
          code: "APPROVAL_REJECTED",
          message,
        },
      };
    }

    await this.appendCommandLog(runId, context.sessionId, command, {
      eventType: "command.approved",
      payload: {},
    });

    try {
      const output = await this.executeApprovedCommand(command);
      await this.appendCommandLog(runId, context.sessionId, command, {
        eventType: "command.executed",
        payload: {},
      });
      return {
        commandId: command.id,
        kind: command.kind,
        status: "executed",
        output,
      };
    } catch (error) {
      const message = `命令执行失败：${formatError(error)}`;
      await this.appendCommandLog(runId, context.sessionId, command, {
        eventType: "command.failed",
        level: "error",
        payload: { stage: "execution", error: message },
      });
      return failedResult(command, "EXECUTION_FAILED", message);
    }
  }

  /** 按输入顺序审批并执行多个命令，前一个结果完成后才处理下一个。 */
  async executeAll(
    commands: readonly RuntimeCommand[],
    context: RuntimeCommandExecutionContext = {},
  ): Promise<readonly RuntimeCommandExecutionResult[]> {
    const runId = context.runId ?? randomUUID();
    const results: RuntimeCommandExecutionResult[] = [];

    for (const command of commands) {
      results.push(
        await this.execute(command, {
          ...context,
          runId,
        }),
      );
    }

    return results;
  }

  /** 将已批准的命令映射到受控的领域服务操作。 */
  private async executeApprovedCommand(
    command: RuntimeCommand,
  ): Promise<unknown> {
    switch (command.kind) {
      case "mode.switch":
        return this.options.modeTaskService.switchMode(command.mode);
      case "task.create":
        return this.options.modeTaskService.createTask({
          title: command.title,
          ...(command.description ? { description: command.description } : {}),
        });
      case "task.start":
        return this.options.modeTaskService.startTask(command.taskId);
      case "task.pause":
        return this.options.modeTaskService.pauseTask(command.taskId);
      case "task.resume":
        return this.options.modeTaskService.resumeTask(command.taskId);
      case "memory.create":
        return this.requireMemoryService().create({
          content: command.content,
          ...(command.type === undefined ? {} : { type: command.type }),
          ...(command.tags === undefined ? {} : { tags: command.tags }),
          ...(command.metadata === undefined
            ? {}
            : { metadata: command.metadata }),
        });
      case "memory.update":
        return this.requireMemoryService().update(command.memoryId, {
          ...(command.type === undefined ? {} : { type: command.type }),
          ...(command.content === undefined ? {} : { content: command.content }),
          ...(command.tags === undefined ? {} : { tags: command.tags }),
          ...(command.metadata === undefined
            ? {}
            : { metadata: command.metadata }),
        });
      case "memory.archive":
        return this.requireMemoryService().archive(command.memoryId);
    }
  }

  /** 获取记忆应用服务；旧的任务-only 调用方仍可继续使用本服务。 */
  private requireMemoryService(): MemoryService {
    if (!this.options.memoryService) {
      throw new Error("记忆命令需要配置 MemoryService");
    }

    return this.options.memoryService;
  }

  /** 写入一条命令生命周期日志。 */
  private async appendCommandLog(
    runId: string,
    sessionId: string | undefined,
    command: RuntimeCommand,
    input: Omit<CreateRunLogEventInput, "runId" | "occurredAt" | "sessionId" | "taskId">,
  ): Promise<void> {
    if (!this.options.runLogger) {
      return;
    }

    await this.options.runLogger.append(
      createRunLogEvent({
        ...input,
        runId,
        ...(sessionId ? { sessionId } : {}),
        ...(isTaskCommand(command) ? { taskId: command.taskId } : {}),
        occurredAt: this.now(),
      }),
    );
  }

  /** 获取当前时间。 */
  private now(): string {
    return (this.options.now ?? (() => new Date().toISOString()))();
  }
}

/** 创建执行失败结果。 */
function failedResult(
  command: RuntimeCommand,
  code: RuntimeCommandExecutionError["code"],
  message: string,
): RuntimeCommandExecutionResult {
  return {
    commandId: command.id,
    kind: command.kind,
    status: "failed",
    error: { code, message },
  };
}

/** 判断命令是否包含目标任务 ID。 */
function isTaskCommand(
  command: RuntimeCommand,
): command is Extract<RuntimeCommand, { taskId: string }> {
  return "taskId" in command;
}

/** 将未知异常转换为稳定的错误文本。 */
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}



