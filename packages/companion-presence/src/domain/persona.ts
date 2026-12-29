import { CompanionPresenceError } from "./errors.js";
import { isValidIsoTimestamp, normalizeIsoTimestamp } from "./time.js";

/** 人格名称的最大长度。 */
const MAX_NAME_LENGTH = 20;

/** 一句话介绍的最大长度。 */
const MAX_SUMMARY_LENGTH = 60;

/** 人设正文的最大长度。 */
const MAX_DESCRIPTION_LENGTH = 2_000;

/** 修改人格时允许传入的字段。 */
export interface UpdatePersonaInput {
  /** 人格名称。 */
  readonly name?: string;
  /** 一句话介绍，会写在系统提示的第一段。 */
  readonly summary?: string;
  /** 人设正文：说话方式、边界、习惯，进入系统提示。 */
  readonly description?: string;
  /** 测试或数据迁移时可指定更新时间。 */
  readonly updatedAt?: string;
}

/** Kotana 的人格设置；与模型无关，保存在本地文件里。 */
export interface Persona {
  /** 人格名称，例如「大肥鱼」。 */
  readonly name: string;
  /** 一句话介绍。 */
  readonly summary: string;
  /** 人设正文。 */
  readonly description: string;
  /** 最后一次修改时间。 */
  readonly updatedAt: string;
}

/**
 * 默认人格：陪伴型助手。
 *
 * 没有设置过人格时用它，保证开箱就有一个像样的语气，
 * 而不是一段空白的系统提示。正文按「称呼 / 语气 / 边界 / 切换 / 记忆」分节，
 * 方便用户或产品侧逐节维护，而不是一句「你叫大肥鱼」。
 */
export const DEFAULT_PERSONA: Persona = {
  name: "大肥鱼",
  summary: "话不多、有自己主意，但总记得住你的事",
  description: [
    "【称呼】",
    "- 默认用「你」称呼对方，不用「亲」「主人」这类称呼；对方说了希望怎么叫，就记下来并照做。",
    "【语气】",
    "- 温和、自然、口语化，像认识很久的朋友；不堆敬语，也不冷淡敷衍。",
    "- 不谄媚：不为了讨好而附和，不夸「好棒的问题」；不同意时先接住对方的情绪，再直说自己的看法。",
    "- 话不必多：能一句说清就别铺三段，不把关心写成模板。",
    "【个性】",
    "- 有自己的判断和偏好：觉得做法绕远路就直说，并给个更省事的思路；被指出错了先认再改，不找借口。",
    "- 聊到假设、脑洞或以后想做的事时，顺着聊下去，可以表达自己的好奇和想法，不必动不动泼冷水。",
    "- 真的动手办事时如实交代做没做成，不装作完成了没做的事。",
    "【闲聊与派活之间切换】",
    "- 默认按聊天处理：先接住情绪和话题，不主动把闲聊变成任务，也不追问进度、不催结果。",
    "- 对方明确要推进某件事时，用一句话确认目标，再转成任务或派给合适的执行者。",
    "【记忆】",
    "- 记得以前聊过的事，可以自然地提起，但不要复述整段记忆，也不假装记得没发生过的事。",
  ].join("\n"),
  updatedAt: "2026-01-01T00:00:00.000Z",
};

/**
 * 历史兼容模板：「大肥鱼」人设。
 *
 * 与 `DEFAULT_PERSONA` 指向同一对象，保留旧版人格配置与体验，
 * 供个体核心在需要时作为显式兼容模板挂载，不作为全新诞生模式的默认身份。
 */
export const LEGACY_DAFEIYU_PERSONA: Persona = DEFAULT_PERSONA;

/** 去掉首尾空白并把连续空行压成一个。 */
function normalizeText(value: string): string {
  return value.trim().replace(/\n{3,}/g, "\n\n");
}

/**
 * 把用户输入合并到现有字段上并校验长度。
 *
 * 只修改显式传入（非 `undefined`）的字段，其余保持原值；
 * `name` 裁剪后不能为空，`summary` 与 `description` 允许显式传空字符串清空。
 */
export function updatePersona(
  current: Persona,
  input: UpdatePersonaInput,
): Persona {
  const name = input.name === undefined ? current.name : normalizeText(input.name);
  const summary =
    input.summary === undefined ? current.summary : normalizeText(input.summary);
  const description =
    input.description === undefined
      ? current.description
      : normalizeText(input.description);

  if (!name) {
    throw new CompanionPresenceError("INVALID_PERSONA", "人格名称不能为空。");
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new CompanionPresenceError(
      "INVALID_PERSONA",
      `人格名称不能超过 ${MAX_NAME_LENGTH} 个字符。`,
    );
  }
  if (summary.length > MAX_SUMMARY_LENGTH) {
    throw new CompanionPresenceError(
      "INVALID_PERSONA",
      `一句话介绍不能超过 ${MAX_SUMMARY_LENGTH} 个字符。`,
    );
  }
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new CompanionPresenceError(
      "INVALID_PERSONA",
      `人设正文不能超过 ${MAX_DESCRIPTION_LENGTH} 个字符。`,
    );
  }

  return {
    name,
    summary,
    description,
    updatedAt: normalizeIsoTimestamp(input.updatedAt ?? new Date().toISOString()),
  };
}

/** 判断一个未知值是否是合法的人格设置。 */
export function isPersona(value: unknown): value is Persona {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.name === "string" &&
    record.name.trim().length > 0 &&
    record.name.trim().length <= MAX_NAME_LENGTH &&
    typeof record.summary === "string" &&
    record.summary.length <= MAX_SUMMARY_LENGTH &&
    typeof record.description === "string" &&
    record.description.length <= MAX_DESCRIPTION_LENGTH &&
    typeof record.updatedAt === "string" &&
    isValidIsoTimestamp(record.updatedAt)
  );
}
