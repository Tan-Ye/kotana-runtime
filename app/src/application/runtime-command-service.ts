import { randomUUID } from "node:crypto";
import type { RuntimeCommand } from "../domain/runtime-command.js";
import {
  guardExperienceWrite,
  readExperienceMetadata,
  stripLegacyFlag,
  withExperienceMetadata,
} from "../domain/experience.js";
import type { RunLogger } from "../ports/run-logger.js";
import type { MemoryService } from "persistent-memory";
import type { ModeTaskService } from "./mode-task-service.js";
import {
  createRunLogEvent,
  type CreateRunLogEventInput,
} from "../domain/run-log.js";

/** 命令执行结果的状态。 */
export type RuntimeCommandExecutionStatus = "executed" | "failed";

/** 命令执行失败时的结构化错误。 */
export interface RuntimeCommandExecutionError {
  /** 错误分类。 */
  readonly code: "EXECUTION_FAILED";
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
  /** 执行失败时的结构化错误。 */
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
  /** 运行日志实现；未提供时不记录命令日志。 */
  readonly runLogger?: RunLogger;
  /** 当前时间函数，测试时可以注入固定时间。 */
  readonly now?: () => string;
}

/**
 * 运行命令执行服务。
 *
 * Provider 只能产生命令提案；本服务负责把提案落到 ModeTaskService 或
 * MemoryService。命令是模型自己的记忆与状态操作，不再走人工审批。
 */
export class RuntimeCommandService {
  /** 应用服务依赖。 */
  private readonly options: RuntimeCommandServiceOptions;

  /** 创建命令执行服务。 */
  constructor(options: RuntimeCommandServiceOptions) {
    this.options = options;
  }

  /** 直接执行一个命令提案。 */
  async execute(
    command: RuntimeCommand,
    context: RuntimeCommandExecutionContext = {},
  ): Promise<RuntimeCommandExecutionResult> {
    const runId = context.runId ?? randomUUID();

    try {
      const output = await this.executeCommand(command, {
        runId,
        ...(context.sessionId === undefined
          ? {}
          : { sessionId: context.sessionId }),
      });
      await this.appendCommandLog(runId, context.sessionId, command, {
        eventType: "command.executed",
        payload: { kind: command.kind },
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

  /** 按输入顺序执行多个命令，前一个结果完成后才处理下一个。 */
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

  /** 将命令映射到受控的领域服务操作。 */
  private async executeCommand(
    command: RuntimeCommand,
    context: { readonly runId: string; readonly sessionId?: string },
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
      case "memory.create": {
        const evidenceIds = [
          `run:${context.runId}`,
          ...(context.sessionId ? [`session:${context.sessionId}`] : []),
        ];
        const rawKotana = isPlainRecord(command.metadata?.["kotana"])
          ? (command.metadata["kotana"] as Record<string, unknown>)
          : undefined;
        const projected = readExperienceMetadata({
          type: command.type ?? "note",
          source: "system",
          createdAt: this.now(),
          ...(command.metadata === undefined
            ? {}
            : { metadata: command.metadata }),
        });
        const guarded = guardExperienceWrite({
          ...stripLegacyFlag(projected),
          content: command.content,
          ...(command.type === undefined ? {} : { type: command.type }),
          subjectType: rawKotana ? projected.subjectType : "unknown",
          subjectId: rawKotana ? projected.subjectId : "unknown",
          source: rawKotana ? projected.source : "conversation",
          verification: rawKotana ? projected.verification : "unverified",
          evidenceIds: [...projected.evidenceIds, ...evidenceIds],
          occurredAt: rawKotana ? projected.occurredAt : this.now(),
        });
        return this.requireMemoryService().create({
          content: command.content,
          ...(command.type === undefined ? {} : { type: command.type }),
          ...(command.tags === undefined ? {} : { tags: command.tags }),
          metadata: withExperienceMetadata(command.metadata, guarded.metadata),
        });
      }
      case "memory.update": {
        // 提示里给模型看的是 8 位短 ID，这里按前缀还原成完整 ID。
        const memoryId = await this.resolveMemoryId(command.memoryId);
        let nextMetadata = command.metadata;
        if (command.metadata !== undefined) {
          const existing = await this.requireMemoryService().get(memoryId);
          const projected = readExperienceMetadata({
            type: command.type ?? existing?.type ?? "note",
            source: existing?.source ?? "system",
            createdAt: existing?.createdAt ?? this.now(),
            metadata: command.metadata,
          });
          const guarded = guardExperienceWrite({
            ...stripLegacyFlag(projected),
            content: command.content ?? existing?.content ?? "",
            type: command.type ?? existing?.type ?? "note",
            evidenceIds: [
              ...projected.evidenceIds,
              `run:${context.runId}`,
              ...(context.sessionId ? [`session:${context.sessionId}`] : []),
            ],
          });
          nextMetadata = withExperienceMetadata(
            command.metadata,
            guarded.metadata,
          );
        }
        return this.requireMemoryService().update(memoryId, {
          ...(command.type === undefined ? {} : { type: command.type }),
          ...(command.content === undefined ? {} : { content: command.content }),
          ...(command.tags === undefined ? {} : { tags: command.tags }),
          ...(nextMetadata === undefined ? {} : { metadata: nextMetadata }),
        });
      }
      case "memory.archive": {
        const memoryId = await this.resolveMemoryId(command.memoryId);
        return this.requireMemoryService().archive(memoryId);
      }
    }
  }

  /**
   * 把提示里的短 ID 还原成完整记忆 ID。
   *
   * 优先按完整 ID 读取；读不到时按唯一前缀匹配。前缀命中多条时直接报错，
   * 避免模型改错记忆。
   */
  private async resolveMemoryId(memoryId: string): Promise<string> {
    const memoryService = this.requireMemoryService();
    const trimmed = memoryId.trim();

    if (!trimmed) {
      throw new Error("记忆 ID 不能为空");
    }

    const exact = await memoryService.get(trimmed);
    if (exact) return exact.id;

    const matches = (await memoryService.list()).filter((memory) =>
      memory.id.startsWith(trimmed),
    );

    if (matches.length === 1) {
      const [only] = matches;
      if (only) return only.id;
    }
    if (matches.length > 1) {
      throw new Error(`记忆短 ID「${trimmed}」匹配到多条，请使用更长的 ID`);
    }

    throw new Error(`记忆不存在：${trimmed}`);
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
