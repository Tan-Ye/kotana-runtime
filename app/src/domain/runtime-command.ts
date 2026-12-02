import { createDomainId } from "./identity.js";
import type { MemoryType } from "persistent-memory";
import type { Mode } from "./mode.js";

/** 当前阶段允许 Provider 提出的应用命令类型。 */
export type RuntimeCommandKind =
  | "mode.switch"
  | "task.create"
  | "task.start"
  | "task.pause"
  | "task.resume"
  | "memory.create"
  | "memory.update"
  | "memory.archive";

/** 切换运行模式的命令提案。 */
export interface SwitchModeCommand {
  /** 命令唯一标识。 */
  readonly id: string;
  /** 命令类型。 */
  readonly kind: "mode.switch";
  /** 目标模式。 */
  readonly mode: Mode;
}

/** 创建任务的命令提案。 */
export interface CreateTaskCommand {
  /** 命令唯一标识。 */
  readonly id: string;
  /** 命令类型。 */
  readonly kind: "task.create";
  /** 任务标题。 */
  readonly title: string;
  /** 任务说明。 */
  readonly description?: string;
}

/** 对已有任务执行状态操作的命令提案。 */
export interface TaskCommand {
  /** 命令唯一标识。 */
  readonly id: string;
  /** 命令类型。 */
  readonly kind: "task.start" | "task.pause" | "task.resume";
  /** 目标任务 ID。 */
  readonly taskId: string;
}

/** 创建记忆的命令提案；新记忆默认由领域模型创建为 active。 */
export interface CreateMemoryRuntimeCommand {
  /** 命令唯一标识。 */
  readonly id: string;
  /** 命令类型。 */
  readonly kind: "memory.create";
  /** 记忆分类；未提供时由领域模型默认为 note。 */
  readonly type?: MemoryType;
  /** 记忆原始内容。 */
  readonly content: string;
  /** 记忆标签。 */
  readonly tags?: readonly string[];
  /** 模型无关的扩展元数据。 */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** 更新已有记忆的命令提案。 */
export interface UpdateMemoryRuntimeCommand {
  /** 命令唯一标识。 */
  readonly id: string;
  /** 命令类型。 */
  readonly kind: "memory.update";
  /** 目标记忆 ID。 */
  readonly memoryId: string;
  /** 修改后的记忆分类。 */
  readonly type?: MemoryType;
  /** 修改后的记忆原始内容。 */
  readonly content?: string;
  /** 替换后的记忆标签。 */
  readonly tags?: readonly string[];
  /** 替换后的模型无关扩展元数据。 */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** 归档已有记忆的命令提案。 */
export interface ArchiveMemoryRuntimeCommand {
  /** 命令唯一标识。 */
  readonly id: string;
  /** 命令类型。 */
  readonly kind: "memory.archive";
  /** 目标记忆 ID。 */
  readonly memoryId: string;
}

/** Provider 返回的模型无关应用命令提案。 */
export type RuntimeCommand =
  | SwitchModeCommand
  | CreateTaskCommand
  | TaskCommand
  | CreateMemoryRuntimeCommand
  | UpdateMemoryRuntimeCommand
  | ArchiveMemoryRuntimeCommand;

/** 创建命令提案时允许传入的字段。 */
export type CreateRuntimeCommandInput =
  | (Omit<SwitchModeCommand, "id"> & { id?: string })
  | (Omit<CreateTaskCommand, "id"> & { id?: string })
  | (Omit<TaskCommand, "id"> & { id?: string })
  | (Omit<CreateMemoryRuntimeCommand, "id"> & { id?: string })
  | (Omit<UpdateMemoryRuntimeCommand, "id"> & { id?: string })
  | (Omit<ArchiveMemoryRuntimeCommand, "id"> & { id?: string });

/** 创建并校验一个应用命令提案。 */
export function createRuntimeCommand(
  input: CreateRuntimeCommandInput,
): RuntimeCommand {
  const id = input.id?.trim() || createDomainId();

  switch (input.kind) {
    case "mode.switch": {
      if (input.mode !== "leisure" && input.mode !== "work") {
        throw new Error("mode.switch 命令的 mode 无效");
      }

      return { id, kind: input.kind, mode: input.mode };
    }
    case "task.create": {
      const title = input.title.trim();

      if (!title) {
        throw new Error("创建任务命令的标题不能为空");
      }

      const description = input.description?.trim();
      return {
        id,
        kind: input.kind,
        title,
        ...(description ? { description } : {}),
      };
    }
    case "task.start":
    case "task.pause":
    case "task.resume": {
      const taskId = input.taskId.trim();

      if (!taskId) {
        throw new Error(`${input.kind} 命令的 taskId 不能为空`);
      }

      return { id, kind: input.kind, taskId };
    }
    case "memory.create": {
      const content = input.content.trim();

      if (!content) {
        throw new Error("创建记忆命令的 content 不能为空");
      }

      return {
        id,
        kind: input.kind,
        ...(input.type === undefined ? {} : { type: input.type }),
        content,
        ...normalizeMemoryFields(input.tags, input.metadata),
      };
    }
    case "memory.update": {
      const memoryId = input.memoryId.trim();

      if (!memoryId) {
        throw new Error("memory.update 命令的 memoryId 不能为空");
      }

      if (
        input.type === undefined &&
        input.content === undefined &&
        input.tags === undefined &&
        input.metadata === undefined
      ) {
        throw new Error("memory.update 命令至少需要一个更新字段");
      }

      const content = input.content?.trim();

      if (input.content !== undefined && !content) {
        throw new Error("更新记忆命令的 content 不能为空");
      }

      return {
        id,
        kind: input.kind,
        memoryId,
        ...(input.type === undefined ? {} : { type: input.type }),
        ...(content === undefined ? {} : { content }),
        ...normalizeMemoryFields(input.tags, input.metadata),
      };
    }
    case "memory.archive": {
      const memoryId = input.memoryId.trim();

      if (!memoryId) {
        throw new Error("memory.archive 命令的 memoryId 不能为空");
      }

      return { id, kind: input.kind, memoryId };
    }
  }
}

/** 规范化记忆命令中的可选标签和元数据。 */
function normalizeMemoryFields(
  tags: readonly string[] | undefined,
  metadata: Readonly<Record<string, unknown>> | undefined,
): Pick<CreateMemoryRuntimeCommand, "tags" | "metadata"> {
  const normalizedTags =
    tags === undefined
      ? undefined
      : [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];

  return {
    ...(normalizedTags === undefined || normalizedTags.length === 0
      ? tags === undefined
        ? {}
        : { tags: [] }
      : { tags: normalizedTags }),
    ...(metadata === undefined ? {} : { metadata }),
  };
}


