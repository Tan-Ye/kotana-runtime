/**
 * 人格与配色的「主题包」。
 *
 * 每个模型可以有一份自己的形象和配色：DeepSeek 用官方蓝 #4D6BFE 与它的鲸鱼，
 * 其他 Provider 先落到 Kotana 自己的墨绿。新增模型时在这里加一条，
 * 再在 index.css 里补对应的 `[data-persona="…"]` 变量块即可。
 */

/** 可用的形象主题。 */
export type PersonaId = "deepseek" | "kotana";

/** 上次生效的主题；页面首帧先按它画，避免先闪一下默认墨绿。 */
const PERSONA_STORAGE_KEY = "kotana.persona";

/** 一个主题包的元信息。 */
export interface PersonaDefinition {
  readonly id: PersonaId;
  /** 显示给用户的名字。 */
  readonly label: string;
  /** 一句话说明它为什么长这样。 */
  readonly hint: string;
}

export const PERSONAS: Readonly<Record<PersonaId, PersonaDefinition>> = {
  deepseek: {
    id: "deepseek",
    label: "大肥鱼 · DeepSeek",
    hint: "DeepSeek 蓝 #4D6BFE，形象取自它的蓝鲸标志",
  },
  kotana: {
    id: "kotana",
    label: "大肥鱼 · Kotana",
    hint: "Kotana 自己的墨绿色",
  },
};

/** 根据 Provider 名称挑一套主题；未识别的模型用 Kotana 自己的配色。 */
export function resolvePersona(provider: string | null | undefined): PersonaId {
  return provider === "deepseek" ? "deepseek" : "kotana";
}

/** 读取上次生效的主题；没有记录时返回 null。 */
export function readStoredPersona(): PersonaId | null {
  try {
    const stored = window.localStorage.getItem(PERSONA_STORAGE_KEY);
    return stored === "deepseek" || stored === "kotana" ? stored : null;
  } catch {
    return null;
  }
}

/**
 * 把主题写到根元素上，交给 CSS 变量生效；重复调用不产生额外开销。
 *
 * `persist: false` 用于「先用存档值画首帧」的场景——那只是一个猜测，
 * 不该反过来覆盖存档。
 */
export function applyPersona(
  persona: PersonaId,
  options: { readonly persist?: boolean } = {},
): void {
  if (typeof document === "undefined") return;

  const root = document.documentElement;

  if (root.dataset.persona !== persona) {
    root.dataset.persona = persona;
  }

  if (options.persist === false) return;

  try {
    window.localStorage.setItem(PERSONA_STORAGE_KEY, persona);
  } catch {
    // 隐私模式下 localStorage 可能不可写，主题照样生效，不影响功能。
  }
}
