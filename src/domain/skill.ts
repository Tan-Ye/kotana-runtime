import type { Mode } from "./mode.js";
import type { ToolPermission } from "./tool-permission.js";

/** 工具处理函数接收的参数对象。 */
export type ToolInput = Readonly<Record<string, unknown>>;

/** 工具执行时由 Runtime 注入的受控上下文。 */
export interface ToolExecutionContext {
  /** 当前工具调用的取消信号；工具应主动监听该信号。 */
  readonly signal: AbortSignal;
  /** 当前工具已经通过 Runtime 权限检查的能力。 */
  readonly permissions: readonly ToolPermission[];
  /** Provider 生成的工具调用 ID。 */
  readonly callId: string;
  /** 工具稳定名称。 */
  readonly toolName: string;
  /** 所属技能名称。 */
  readonly skillName: string;
}

/** 工具处理函数；第二个参数用于超时、取消和受控权限上下文。 */
export type SkillToolHandler = (
  input: ToolInput,
  context: ToolExecutionContext,
) => unknown | Promise<unknown>;

/** 技能中包含的一个可被模型发现和执行的工具。 */
export interface SkillTool {
  /** 工具的稳定名称，在所有技能中必须唯一。 */
  readonly name: string;
  /** 工具用途说明。 */
  readonly description?: string;
  /** 工具输入参数的 JSON Schema。 */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** 工具需要的能力权限；未声明时只允许安全能力。 */
  readonly permissions?: readonly ToolPermission[];
  /** 工具独立的超时时间，单位为毫秒。 */
  readonly timeoutMs?: number;
  /** 工具执行函数；只有需要运行时执行的工具才提供。 */
  readonly handler?: SkillToolHandler;
}

/** Kotana 的技能能力包描述。 */
export interface Skill {
  /** 技能的稳定名称。 */
  readonly name: string;
  /** 技能版本，暂时使用自由文本表示。 */
  readonly version: string;
  /** 技能用途说明。 */
  readonly description?: string;
  /** 技能生效的模式；未声明时视为全部模式可用。 */
  readonly modes?: readonly Mode[];
  /**
   * 技能注入系统提示的指令正文。
   * 只有声明了指令的技能才会影响模型行为；纯工具型技能可以省略。
   */
  readonly instructions?: string;
  /** 技能对外提供的工具列表。 */
  readonly tools: readonly SkillTool[];
}

/**
 * 判断技能在指定模式下是否生效。
 *
 * 未声明模式的技能对所有模式开放；声明了空数组的技能则永不生效。
 */
export function isSkillAvailableInMode(skill: Skill, mode: Mode): boolean {
  if (!skill.modes) return true;
  return skill.modes.includes(mode);
}

/** 创建技能时的输入。 */
export interface CreateSkillInput {
  /** 技能名称；必填，去掉首尾空白后不能为空。 */
  readonly name: string;
  /** 技能版本；缺省为 1.0.0。 */
  readonly version?: string;
  /** 技能用途说明。 */
  readonly description?: string;
  /** 技能生效的模式；缺省表示所有模式可用。 */
  readonly modes?: readonly Mode[];
  /** 注入系统提示的指令正文。 */
  readonly instructions?: string;
  /** 技能包含的工具；文件技能第一阶段不允许声明可执行工具。 */
  readonly tools?: readonly SkillTool[];
}

/** 技能名称的最大长度，避免文件名和提示里出现异常长的键。 */
const MAX_SKILL_NAME_LENGTH = 40;

/** 技能指令的最大长度，防止一条技能撑爆系统提示。 */
const MAX_INSTRUCTION_LENGTH = 4000;

/**
 * 校验并规范化一个技能。
 *
 * 技能是用户可编辑的本地数据，因此这里把所有约束集中到领域层，
 * 适配器和界面只负责搬运。
 */
export function createSkill(input: CreateSkillInput): Skill {
  const name = input.name.trim();

  if (!name) {
    throw new Error("技能名称不能为空");
  }

  if (name.length > MAX_SKILL_NAME_LENGTH) {
    throw new Error(`技能名称不能超过 ${MAX_SKILL_NAME_LENGTH} 个字符：${name}`);
  }

  const version = input.version?.trim() || "1.0.0";
  const description = input.description?.trim();
  const instructions = input.instructions?.trim();

  if (instructions && instructions.length > MAX_INSTRUCTION_LENGTH) {
    throw new Error(`技能指令不能超过 ${MAX_INSTRUCTION_LENGTH} 个字符：${name}`);
  }

  const modes = input.modes ? [...new Set(input.modes)] : undefined;

  return {
    name,
    version,
    ...(description ? { description } : {}),
    ...(modes ? { modes } : {}),
    ...(instructions ? { instructions } : {}),
    tools: input.tools ? [...input.tools] : [],
  };
}
