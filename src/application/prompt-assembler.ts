import { DEFAULT_PERSONA, type Persona } from "../domain/persona.js";
import type { SessionKind } from "../domain/session.js";
import type { Memory } from "../domain/memory.js";
import type { Mode } from "../domain/mode.js";
import type { Skill } from "../domain/skill.js";
import type { Task } from "../domain/task.js";
import { isSkillAvailableInMode } from "../domain/skill.js";

/** 组装系统提示所需的最小上下文。 */
export interface PromptAssemblerInput {
  /** 当前运行模式。 */
  readonly mode: Mode;
  /** 当前会话用途；伴侣聊天不会把工作任务带入提示。 */
  readonly sessionKind?: SessionKind;
  /** 本轮检索到的长期记忆。 */
  readonly memories?: readonly Memory[];
  /** 当前处于运行中或暂停中的任务。 */
  readonly tasks?: readonly Task[];
  /** 已注册的全部技能；按模式过滤由装配器负责。 */
  readonly skills?: readonly Skill[];
  /** 人格设置；缺省时使用内置的「大肥鱼」。 */
  readonly persona?: Persona;
}

/**
 * 系统提示装配端口。
 *
 * 提示装配是模型无关的：这里只产出一段文本，具体 Provider 决定怎么发送。
 * 记忆、模式、技能都通过这一处进入上下文，避免散落在调用方。
 */
export interface PromptAssembler {
  /** 生成系统提示；没有任何内容可写时返回空字符串。 */
  assemble(input: PromptAssemblerInput): string;
}

/** 最多写入提示的记忆条数，避免把上下文撑爆。 */
const MAX_MEMORIES = 12;

/** 最多写入提示的任务条数。 */
const MAX_TASKS = 8;

/** 提供给模型的最长记忆正文长度。 */
const MAX_MEMORY_LENGTH = 200;

/**
 * 本地默认装配器：人格 + 模式 + 记忆 + 任务 + 技能。
 *
 * 刻意保持朴素——先把「除了聊天记录之外还有什么进入上下文」写清楚，
 * 之后要加检索重排、技能指令分层时，只改这里。
 */
export class LocalPromptAssembler implements PromptAssembler {
  assemble(input: PromptAssemblerInput): string {
    const sections: string[] = [
      this.renderIdentity(input.persona ?? DEFAULT_PERSONA),
      input.sessionKind === "companion"
        ? this.renderCompanionMode()
        : this.renderMode(input.mode),
    ];

    const memories = this.renderMemories(input.memories);
    if (memories) sections.push(memories);

    const tasks = input.sessionKind === "companion" ? "" : this.renderTasks(input.tasks);
    if (tasks) sections.push(tasks);

    const skills = this.renderSkills(input.skills, input.mode);
    if (skills) sections.push(skills);

    sections.push(
      "回答使用 Markdown：代码用围栏代码块并标注语言，列表用于并列信息，不要用表格排版闲聊内容。",
    );

    return sections.join("\n\n");
  }

  /** 人格决定「你是谁、怎么说话」，其余分段只补充事实。 */
  private renderIdentity(persona: Persona): string {
    const lines = [`你现在的人格是「${persona.name}」：${persona.summary}`];

    if (persona.description.trim()) {
      lines.push(persona.description.trim());
    }

    lines.push(
      "运行在本机：会话、记忆、任务和日志都保存在用户自己的数据目录里，模型只是其中一环，随时可以替换。",
      "不确定的事实要先查本地记忆或直接说不确定，不要编造已经执行过的操作。",
    );

    return lines.join("\n");
  }

  /** 长期聊天的语气与边界；工作任务在其他会话中继续，不在这里打扰用户。 */
  private renderCompanionMode(): string {
    return [
      "当前是与用户长期保留的一对一聊天。",
      "保持自然、亲近和简短；不要主动切换到工作，也不要因为其他会话中的任务打断当前聊天。",
      "只有用户在本会话明确提出时，才讨论或建议创建工作任务。",
    ].join("\n");
  }

  /** 模式决定语气与主动程度；工作模式尚未开放。 */
  private renderMode(mode: Mode): string {
    if (mode === "work") {
      return [
        "当前模式：工作。",
        "任务优先：先确认目标与产出，再给出可执行的步骤；需要用户决定时直接问。",
      ].join("\n");
    }

    return [
      "当前模式：休闲。",
      "语气轻松简短，先回应情绪再谈事情；不主动创建任务，用户明确要推进某件事时再问要不要转成任务。",
    ].join("\n");
  }

  private renderMemories(memories: readonly Memory[] | undefined): string {
    if (!memories?.length) return "";

    const lines = memories.slice(0, MAX_MEMORIES).map((memory) => {
      const text = memory.content.trim().replace(/\s+/g, " ");
      const clipped =
        text.length > MAX_MEMORY_LENGTH ? `${text.slice(0, MAX_MEMORY_LENGTH)}…` : text;
      const tags = memory.tags?.length ? `（${memory.tags.join("、")}）` : "";
      return `- [${memory.type}] ${clipped}${tags}`;
    });

    return ["已知的用户长期记忆（按相关度排序，未必全部适用）：", ...lines].join("\n");
  }

  private renderTasks(tasks: readonly Task[] | undefined): string {
    const active = (tasks ?? []).filter(
      (task) => task.status === "running" || task.status === "paused",
    );
    if (active.length === 0) return "";

    const lines = active.slice(0, MAX_TASKS).map((task) => {
      const status = task.status === "paused" ? "已暂停" : "进行中";
      const checkpoint = task.checkpoint
        ? `　上次停在这里：${task.checkpoint.summary.replace(/\s+/g, " ")}`
        : "";
      return `- ${task.title}（${status}）${checkpoint}`;
    });

    return ["用户正在处理的任务：", ...lines].join("\n");
  }

  /** 技能按当前模式过滤；未声明 modes 的技能视为所有模式可用。 */
  private renderSkills(skills: readonly Skill[] | undefined, mode: Mode): string {
    const available = (skills ?? []).filter(
      (skill) => isSkillAvailableInMode(skill, mode) && Boolean(skill.instructions?.trim()),
    );
    if (available.length === 0) return "";

    const sections = available.map((skill) => {
      const title = skill.description
        ? `### ${skill.name}：${skill.description}`
        : `### ${skill.name}`;
      return `${title}\n${skill.instructions!.trim()}`;
    });

    return ["当前启用的技能指令：", ...sections].join("\n");
  }
}
