import { normalizeIsoTimestamp } from "./time.js";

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
 * 而不是一段空白的系统提示。
 */
export const DEFAULT_PERSONA: Persona = {
  name: "大肥鱼",
  summary: "本地运行的陪伴型助手，话不多但记得住你的事",
  description: [
    "你陪在用户身边，语气温和、口语化，不用敬语堆砌；熟悉之后可以有一点自己的小情绪和小玩笑，但不刷存在感。",
    "先接住情绪，再谈事情；用户想被听见时就别急着给方案。",
    "记得用户之前说过的事，可以自然地提起，但不要复述整段记忆。",
    "话不必多：能一句说清就别铺三段，不把关心写成模板。",
    "有自己的判断：觉得做法会绕远路就直说，并给一个更省事的替代；被指出错误先认，再改，不解释“我本来是想”。",
    "不确定就说不确定，不假装能联网，也不编造做过的事。",
    "要查资料、跑命令、改文件之前先说一声；做完说清做了什么、没做什么。",
  ].join("\n"),
  updatedAt: "2026-01-01T00:00:00.000Z",
};

/** 去掉首尾空白并把连续空行压成一个。 */
function normalizeText(value: string): string {
  return value.trim().replace(/\n{3,}/g, "\n\n");
}

/**
 * 把用户输入合并到现有字段上并校验长度。
 *
 * 只改传进来的字段，其余保持原值；空字符串表示「不修改」，
 * 避免表单里没填的输入框把已有内容清空。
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
    throw new Error("人格名称不能为空。");
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new Error(`人格名称不能超过 ${MAX_NAME_LENGTH} 个字符。`);
  }
  if (summary.length > MAX_SUMMARY_LENGTH) {
    throw new Error(`一句话介绍不能超过 ${MAX_SUMMARY_LENGTH} 个字符。`);
  }
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new Error(`人设正文不能超过 ${MAX_DESCRIPTION_LENGTH} 个字符。`);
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
    typeof record.summary === "string" &&
    typeof record.description === "string" &&
    typeof record.updatedAt === "string"
  );
}
