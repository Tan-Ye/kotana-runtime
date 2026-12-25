import { createDomainId } from "./identity.js";
import { normalizeIsoTimestamp } from "./time.js";

/** 单条记忆正文的默认最大字符数，与嵌入接口单条上限保持一致。 */
export const MAX_MEMORY_CONTENT_LENGTH = 1_000;

/** 第一阶段支持的记忆分类。 */
export type MemoryType =
  | "fact"
  | "preference"
  | "instruction"
  | "event"
  | "note";

/** 记忆的生命周期状态。 */
export type MemoryStatus = "active" | "archived";

/** 记忆来源渠道；用来区分这条记忆是从哪里进入长期记忆的。 */
export type MemorySource = "cli" | "qq" | "web" | "collector" | "system";

/** 记忆所属会话类型；长期聊天与工作任务分开标注，检索时可以区分语气。 */
export type MemorySessionKind = "companion" | "standard";

/** 创建记忆时允许传入的字段。 */
export interface CreateMemoryInput {
  /** 测试或数据迁移时可指定稳定 ID。 */
  readonly id?: string;
  /** 记忆分类，默认是 note。 */
  readonly type?: MemoryType;
  /** 模型无关的原始记忆内容。 */
  readonly content: string;
  /** 创建时的生命周期状态，默认是 active。 */
  readonly status?: MemoryStatus;
  /** 便于人工管理和基础检索的标签。 */
  readonly tags?: readonly string[];
  /** 记忆来源渠道。 */
  readonly source?: MemorySource;
  /** 记忆所属会话类型。 */
  readonly sessionKind?: MemorySessionKind;
  /** 显式归属主题键，用于同主题更替与检索。 */
  readonly topicKey?: string;
  /** 本条记忆所替代的旧记忆 ID（演化链前向指针）。 */
  readonly supersedes?: string;
  /** 替代本条记忆的新记忆 ID（演化链后向指针）。 */
  readonly supersededBy?: string;
  /** 可选过期时间（ISO 8601）；过期条目默认不参与活跃召回。 */
  readonly expiresAt?: string;
  /** 模型无关的扩展元数据。 */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** 测试或数据迁移时可指定创建时间。 */
  readonly createdAt?: string;
  /** 可选正文长度上限；默认使用 MAX_MEMORY_CONTENT_LENGTH（1000 字符）。 */
  readonly maxContentLength?: number;
}

/** 更新记忆时允许修改的字段。 */
export interface UpdateMemoryInput {
  /** 修改后的分类。 */
  readonly type?: MemoryType;
  /** 修改后的原始记忆内容。 */
  readonly content?: string;
  /** 修改后的标签。 */
  readonly tags?: readonly string[];
  /** 修改后的主题键；传入 null 表示清除。 */
  readonly topicKey?: string | null;
  /** 修改后的前向替代指针；传入 null 表示清除。 */
  readonly supersedes?: string | null;
  /** 修改后的后向替代指针；传入 null 表示清除。 */
  readonly supersededBy?: string | null;
  /** 修改后的过期时间；传入 null 表示清除。 */
  readonly expiresAt?: string | null;
  /** 替换后的模型无关扩展元数据。 */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** 测试或数据迁移时可指定更新时间。 */
  readonly updatedAt?: string;
  /** 可选正文长度上限；默认使用 MAX_MEMORY_CONTENT_LENGTH（1000 字符）。 */
  readonly maxContentLength?: number;
}

/** 归档记忆时的可选参数。 */
export interface ArchiveMemoryOptions {
  /** 若因被新记忆替代而归档，记录新记忆 ID。 */
  readonly supersededBy?: string;
}

/** 持久化保存的模型无关记忆领域模型。 */
export interface Memory {
  /** 记忆唯一标识。 */
  readonly id: string;
  /** 记忆分类。 */
  readonly type: MemoryType;
  /** 原始记忆内容，文件是其事实来源。 */
  readonly content: string;
  /** 当前生命周期状态。 */
  readonly status: MemoryStatus;
  /** 记忆标签。 */
  readonly tags?: readonly string[];
  /** 记忆来源渠道；旧文件没有该字段时视为未知来源。 */
  readonly source?: MemorySource;
  /** 记忆所属会话类型；旧文件没有该字段时不区分。 */
  readonly sessionKind?: MemorySessionKind;
  /** 显式归属主题键；旧文件无此字段时可回退读取 metadata.key。 */
  readonly topicKey?: string;
  /** 当前记忆替代的上一条记忆 ID。 */
  readonly supersedes?: string;
  /** 替代当前记忆的新记忆 ID。 */
  readonly supersededBy?: string;
  /** 可选过期时间（ISO 8601 UTC）；未设置表示长期有效。 */
  readonly expiresAt?: string;
  /** 模型无关的扩展元数据。 */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** 记忆创建时间。 */
  readonly createdAt: string;
  /** 记忆最近一次领域变化时间。 */
  readonly updatedAt: string;
}

/** 创建一条 active 记忆。 */
export function createMemory(input: CreateMemoryInput): Memory {
  const content = validateContent(input.content, input.maxContentLength);
  const createdAt = normalizeIsoTimestamp(input.createdAt, "记忆创建时间");
  const topicKey = normalizeOptionalNonEmptyString(input.topicKey);
  const supersedes = normalizeOptionalNonEmptyString(input.supersedes);
  const supersededBy = normalizeOptionalNonEmptyString(input.supersededBy);
  const expiresAt =
    input.expiresAt === undefined
      ? undefined
      : normalizeIsoTimestamp(input.expiresAt, "记忆过期时间");

  return {
    id: input.id?.trim() || createDomainId(),
    type: input.type ?? "note",
    content,
    status: input.status ?? "active",
    ...createOptionalTags(input.tags),
    ...(input.source ? { source: input.source } : {}),
    ...(input.sessionKind ? { sessionKind: input.sessionKind } : {}),
    ...(topicKey === undefined ? {} : { topicKey }),
    ...(supersedes === undefined ? {} : { supersedes }),
    ...(supersededBy === undefined ? {} : { supersededBy }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(input.metadata ? { metadata: input.metadata } : {}),
    createdAt,
    updatedAt: createdAt,
  };
}

/** 修改记忆内容，但不改变其生命周期状态。 */
export function updateMemory(
  memory: Memory,
  input: UpdateMemoryInput,
): Memory {
  const content =
    input.content === undefined
      ? memory.content
      : validateContent(input.content, input.maxContentLength);

  const next: Record<string, unknown> = {
    ...memory,
    ...(input.type === undefined ? {} : { type: input.type }),
    content,
    ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    updatedAt: normalizeIsoTimestamp(input.updatedAt, "记忆更新时间"),
  };

  if (input.tags !== undefined) {
    const normalized = createOptionalTags(input.tags);
    if (normalized.tags === undefined) {
      delete next["tags"];
    } else {
      next["tags"] = normalized.tags;
    }
  }

  applyOptionalStringField(next, "topicKey", input.topicKey);
  applyOptionalStringField(next, "supersedes", input.supersedes);
  applyOptionalStringField(next, "supersededBy", input.supersededBy);

  if (input.expiresAt !== undefined) {
    if (input.expiresAt === null) {
      delete next["expiresAt"];
    } else {
      next["expiresAt"] = normalizeIsoTimestamp(input.expiresAt, "记忆过期时间");
    }
  }

  return next as unknown as Memory;
}

/** 将 active 记忆归档，保留原始内容和历史字段；可选记录替代者 ID。 */
export function archiveMemory(
  memory: Memory,
  archivedAt?: string,
  options?: ArchiveMemoryOptions,
): Memory {
  const supersededBy = normalizeOptionalNonEmptyString(options?.supersededBy);

  if (
    memory.status === "archived" &&
    (supersededBy === undefined || memory.supersededBy === supersededBy)
  ) {
    return memory;
  }

  return {
    ...memory,
    status: "archived",
    ...(supersededBy === undefined ? {} : { supersededBy }),
    updatedAt: normalizeIsoTimestamp(archivedAt, "记忆归档时间"),
  };
}

/**
 * 判断记忆在指定时间点是否已过期。
 *
 * 未设置 `expiresAt` 的记忆永不过期；`expiresAt <= now` 视为已过期。
 */
export function isMemoryExpired(
  memory: Pick<Memory, "expiresAt">,
  now?: string,
): boolean {
  if (memory.expiresAt === undefined) {
    return false;
  }

  const expiresMs = Date.parse(memory.expiresAt);
  if (Number.isNaN(expiresMs)) {
    return false;
  }

  const nowMs = Date.parse(normalizeIsoTimestamp(now, "当前时间"));
  return expiresMs <= nowMs;
}

/** 读取记忆的主题键：优先取领域字段 `topicKey`，旧数据回退读 `metadata.key`。 */
export function readMemoryTopicKey(memory: Pick<Memory, "topicKey" | "metadata">): string | undefined {
  const direct = normalizeOptionalNonEmptyString(memory.topicKey);
  if (direct !== undefined) {
    return direct;
  }

  const legacy = memory.metadata?.["key"];
  return typeof legacy === "string"
    ? normalizeOptionalNonEmptyString(legacy)
    : undefined;
}

/** 校验记忆正文非空且未超过单条长度上限。 */
function validateContent(
  rawContent: string,
  maxContentLength = MAX_MEMORY_CONTENT_LENGTH,
): string {
  const content = rawContent.trim();

  if (!content) {
    throw new Error("记忆内容不能为空");
  }

  if (
    !Number.isFinite(maxContentLength) &&
    maxContentLength !== Number.POSITIVE_INFINITY
  ) {
    throw new Error("记忆最大长度配置必须是正数");
  }

  if (maxContentLength <= 0) {
    throw new Error("记忆最大长度配置必须是正数");
  }

  if (content.length > maxContentLength) {
    throw new Error(
      `记忆内容长度不能超过 ${maxContentLength} 个字符（当前 ${content.length} 个字符），请拆分为更简短的原子事实`,
    );
  }

  return content;
}

/** 规范化可选非空字符串；空白字符串视为未设置。 */
function normalizeOptionalNonEmptyString(
  value: string | undefined,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 更新对象上的可选字符串字段；传入 null 或空白时清除该字段。 */
function applyOptionalStringField(
  target: Record<string, unknown>,
  field: string,
  value: string | null | undefined,
): void {
  if (value === undefined) {
    return;
  }

  if (value === null) {
    delete target[field];
    return;
  }

  const normalized = value.trim();
  if (normalized.length === 0) {
    delete target[field];
  } else {
    target[field] = normalized;
  }
}

/** 规范化标签并去除空标签和重复项。 */
function createOptionalTags(
  tags: readonly string[] | undefined,
): Pick<Memory, "tags"> {
  if (tags === undefined) {
    return {};
  }

  const normalizedTags = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
  return normalizedTags.length > 0 ? { tags: normalizedTags } : {};
}
